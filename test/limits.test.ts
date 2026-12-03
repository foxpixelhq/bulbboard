import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { type PauseState, PauseNotices, pauseState, readLimits } from '../src/limits.ts';
import { latestReply } from '../src/transcripts.ts';
import { scratch } from './helpers.ts';

const NOW = 1_800_000_000_000;
const sec = (ms: number) => ms / 1000;
const statusline = fileURLToPath(new URL('../bin/statusline.mjs', import.meta.url));
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

function limitsDir(readings: Record<string, unknown>): string {
  const dir = scratch(null, 'limits');
  for (const [name, reading] of Object.entries(readings)) writeFileSync(path.join(dir, name), JSON.stringify(reading));
  return dir;
}

describe('readLimits', () => {
  it('reads each window from every session and drops windows that have reset', async () => {
    const dir = limitsDir({
      'old.json': { writtenAt: NOW - 60_000, fiveHour: { used_percentage: 10, resets_at: sec(NOW + 3_600_000) } },
      'new.json': {
        writtenAt: NOW - 1_000,
        fiveHour: { used_percentage: 42, resets_at: sec(NOW + 3_600_000) },
        sevenDay: { used_percentage: 90, resets_at: sec(NOW - 1) },
      },
      'stale-week.json': { writtenAt: NOW - 5_000, sevenDay: { used_percentage: 18, resets_at: sec(NOW + 86_400_000) } },
      'broken.json': '{',
      '.tmp.json': { writtenAt: NOW },
    });
    const limits = await readLimits(dir, NOW);
    assert.deepEqual(limits, {
      fiveHour: { usedPercent: 42, resetsAt: NOW + 3_600_000 },
      sevenDay: { usedPercent: 18, resetsAt: NOW + 86_400_000 },
      readAt: NOW - 1_000,
    });
  });

  it('takes the reading of the latest reply, not the newest file and not the highest value', async () => {
    // Every open session's status line runs every 30 seconds and rewrites the usage from its own last
    // reply with a fresh writtenAt. Here the worker that just replied says 9%, while idle sessions
    // repeat their old, higher 36%, 26% and 12% with the same resetsAt and a newer writtenAt.
    const week = sec(NOW + 2 * 86_400_000);
    const dir = limitsDir({
      'worker.json': { observedAt: NOW - 60_000, writtenAt: NOW - 20_000, sevenDay: { used_percentage: 9, resets_at: week } },
      'idle-a.json': { observedAt: NOW - 3_600_000, writtenAt: NOW - 1_000, sevenDay: { used_percentage: 36, resets_at: week } },
      'idle-b.json': { observedAt: NOW - 7_200_000, writtenAt: NOW - 2_000, sevenDay: { used_percentage: 26, resets_at: week } },
      'idle-c.json': { observedAt: NOW - 9_000_000, writtenAt: NOW, sevenDay: { used_percentage: 12, resets_at: week } },
    });
    assert.deepEqual(await readLimits(dir, NOW), {
      fiveHour: null,
      sevenDay: { usedPercent: 9, resetsAt: NOW + 2 * 86_400_000 },
      readAt: NOW,
      weeklyOnly: true, // no reading names a 5-hour window
    });
  });

  it('follows usage that dropped inside a window', async () => {
    const week = sec(NOW + 86_400_000);
    const dir = limitsDir({
      'before.json': { observedAt: NOW - 600_000, writtenAt: NOW, fiveHour: { used_percentage: 80, resets_at: week }, sevenDay: { used_percentage: 70, resets_at: week } },
      'after.json': { observedAt: NOW - 5_000, writtenAt: NOW - 5_000, fiveHour: { used_percentage: 30, resets_at: week }, sevenDay: { used_percentage: 20, resets_at: week } },
    });
    const limits = await readLimits(dir, NOW);
    assert.equal(limits.fiveHour?.usedPercent, 30);
    assert.equal(limits.sevenDay?.usedPercent, 20);
  });

  it('treats files without observedAt as the oldest', async () => {
    const week = sec(NOW + 86_400_000);
    const dir = limitsDir({
      'legacy.json': { writtenAt: NOW, sevenDay: { used_percentage: 90, resets_at: week } },
      'current.json': { observedAt: NOW - 3_600_000, writtenAt: NOW - 30_000, sevenDay: { used_percentage: 15, resets_at: week } },
    });
    assert.equal((await readLimits(dir, NOW)).sevenDay?.usedPercent, 15);
    const only = limitsDir({ 'legacy.json': { writtenAt: NOW, sevenDay: { used_percentage: 90, resets_at: week } } });
    assert.equal((await readLimits(only, NOW)).sevenDay?.usedPercent, 90);
  });

  it('takes a later window over an earlier one, even with less used', async () => {
    const dir = limitsDir({
      'earlier.json': { writtenAt: NOW, fiveHour: { used_percentage: 95, resets_at: sec(NOW + 600_000) } },
      'later.json': { writtenAt: NOW - 30_000, fiveHour: { used_percentage: 4, resets_at: sec(NOW + 5 * 3_600_000) } },
    });
    assert.deepEqual((await readLimits(dir, NOW)).fiveHour, { usedPercent: 4, resetsAt: NOW + 5 * 3_600_000 });
  });

  // An Ultra login has no 5-hour limit (docs: statusline, each window may be absent): its replies carry only the weekly one.
  it('says weeklyOnly when the latest reply carries a weekly window and no 5-hour one, and not for a plan between two 5-hour windows', async () => {
    const week = { used_percentage: 31, resets_at: sec(NOW + 86_400_000) };
    const open5 = { used_percentage: 20, resets_at: sec(NOW + 3_600_000) };
    const reset5 = { used_percentage: 20, resets_at: sec(NOW - 60_000) };
    const rows: Array<[string, Record<string, unknown>, boolean]> = [
      ['an Ultra reply: weekly only', { 'a.json': { observedAt: NOW - 1000, writtenAt: NOW, sevenDay: week } }, true],
      ['a Pro reply with its 5-hour window open', { 'a.json': { observedAt: NOW - 1000, writtenAt: NOW, fiveHour: open5, sevenDay: week } }, false],
      ['a Pro reply whose 5-hour window has reset since (between windows)', { 'a.json': { observedAt: NOW - 1_000_000, writtenAt: NOW, fiveHour: reset5, sevenDay: week } }, false],
      ['an Ultra reply after an older Pro one whose 5-hour window has reset', { 'old.json': { observedAt: NOW - 9_000_000, writtenAt: NOW, fiveHour: reset5, sevenDay: week }, 'new.json': { observedAt: NOW - 1000, writtenAt: NOW, sevenDay: week } }, true],
      ['a weekly reply while an older reply still has a 5-hour window open', { 'old.json': { observedAt: NOW - 9_000_000, writtenAt: NOW, fiveHour: open5, sevenDay: week }, 'new.json': { observedAt: NOW - 1000, writtenAt: NOW, sevenDay: week } }, false],
      ['no window at all', { 'a.json': { observedAt: NOW - 1000, writtenAt: NOW } }, false],
    ];
    for (const [what, readings, expected] of rows) {
      const limits = await readLimits(limitsDir(readings), NOW);
      assert.equal(limits.weeklyOnly === true, expected, what);
      assert.equal(limits.fiveHour === null || !expected, true, what);
    }
  });

  it('reports no reading when the folder is missing', async () => {
    assert.deepEqual(await readLimits('/nonexistent/limits', NOW), { fiveHour: null, sevenDay: null, readAt: null });
  });
});

describe('pauseState', () => {
  const limits = {
    fiveHour: { usedPercent: 82, resetsAt: NOW + 3_600_000 },
    sevenDay: { usedPercent: 40, resetsAt: NOW + 86_400_000 },
    readAt: NOW,
  };

  it('pauses at the threshold, never at 0, and resuming lasts until that window resets', () => {
    assert.equal(pauseState(limits, 0, null, NOW).paused, false);
    assert.equal(pauseState(limits, 85, null, NOW).paused, false);
    const paused = pauseState(limits, 80, null, NOW);
    assert.deepEqual(paused, { paused: true, window: 'fiveHour', usedPercent: 82, resetsAt: NOW + 3_600_000, resumed: false });
    assert.equal(pauseState(limits, 80, NOW + 3_600_000, NOW).paused, false);
    assert.equal(pauseState(limits, 80, NOW + 3_600_000, NOW).resumed, true);
    // No 5-hour window (an Ultra login): the weekly one alone pauses, and resuming lasts until it resets.
    const weekly = { fiveHour: null, sevenDay: { usedPercent: 85, resetsAt: NOW + 86_400_000 }, weeklyOnly: true, readAt: NOW };
    assert.deepEqual(pauseState(weekly, 80, null, NOW), { paused: true, window: 'sevenDay', usedPercent: 85, resetsAt: NOW + 86_400_000, resumed: false });
    assert.equal(pauseState(weekly, 90, null, NOW).paused, false);
    assert.equal(pauseState(weekly, 80, NOW + 86_400_000, NOW).resumed, true);
  });

  // Each window has a line of its own (the 5-hour and the weekly pause settings), and 0 turns only that window's line off.
  it('pauses each window on its own line: one over its line pauses, one under its own does not, and 0 turns off that window only', () => {
    const at = (fiveHour: number, sevenDay: number) => ({ fiveHour, sevenDay });
    const high = { ...limits, fiveHour: { usedPercent: 82, resetsAt: NOW + 3_600_000 }, sevenDay: { usedPercent: 91, resetsAt: NOW + 86_400_000 } };
    assert.equal(pauseState(high, at(80, 95), null, NOW).window, 'fiveHour', 'the 5-hour window is over its line, the week is not over its own');
    assert.equal(pauseState(high, at(90, 90), null, NOW).window, 'sevenDay', 'the week is over its line, the 5-hour window is not over its own');
    assert.equal(pauseState(high, at(85, 95), null, NOW).paused, false, 'neither is over its own line');
    assert.equal(pauseState(high, at(0, 95), null, NOW).paused, false, 'the 5-hour line is off and the week is under its own');
    assert.equal(pauseState(high, at(0, 90), null, NOW).window, 'sevenDay', 'the 5-hour line is off, the week still pauses');
    assert.equal(pauseState(high, at(80, 0), null, NOW).window, 'fiveHour', 'the weekly line is off, the 5-hour window still pauses');
    assert.equal(pauseState(high, at(0, 0), null, NOW).paused, false, 'both lines off');
  });

  it('pauses again when a later window crosses the line after resuming', () => {
    const both = { ...limits, sevenDay: { usedPercent: 95, resetsAt: NOW + 86_400_000 } };
    const state = pauseState(both, 80, NOW + 3_600_000, NOW);
    assert.equal(state.paused, true);
    assert.equal(state.window, 'sevenDay');
  });
});

describe('PauseNotices', () => {
  const FIVE = NOW + 3_600_000;
  const WEEK = NOW + 4 * 86_400_000;
  const paused = (window: 'fiveHour' | 'sevenDay', usedPercent: number): PauseState => ({
    paused: true,
    window,
    usedPercent,
    resetsAt: window === 'fiveHour' ? FIVE : WEEK,
    resumed: false,
  });
  const running: PauseState = { paused: false, window: null, usedPercent: null, resetsAt: null, resumed: false };
  /** Tells every pending pause, the way the server does, and returns what it told. */
  const tellAll = (notices: PauseNotices, states: PauseState[]) =>
    states.flatMap((state) => {
      if (!notices.pending(state)) return [];
      notices.told(state);
      return [`${state.window} ${state.usedPercent}%`];
    });

  it('tells each window\'s pause once, also when readings switch between the windows', () => {
    // What the orchestrator got, with nothing running in between.
    const states = [paused('fiveHour', 81), paused('sevenDay', 89), paused('fiveHour', 82), paused('sevenDay', 89), paused('sevenDay', 90)];
    assert.deepEqual(tellAll(new PauseNotices(), states), ['fiveHour 81%', 'sevenDay 89%']);
  });

  it('tells again after the pause ended, after resuming, and for a new window', () => {
    const notices = new PauseNotices();
    const resumed: PauseState = { ...paused('fiveHour', 85), paused: false, resumed: true };
    const nextWindow: PauseState = { ...paused('fiveHour', 80), resetsAt: FIVE + 5 * 3_600_000 };
    const states = [paused('fiveHour', 81), running, paused('fiveHour', 84), resumed, paused('sevenDay', 90), nextWindow];
    assert.deepEqual(tellAll(notices, states), ['fiveHour 81%', 'fiveHour 84%', 'sevenDay 90%', 'fiveHour 80%']);
  });

  it('tells again when the notice did not get through', () => {
    const notices = new PauseNotices();
    const state = paused('sevenDay', 91);
    assert.equal(notices.pending(state), true);
    notices.told(state);
    notices.forget(state);
    assert.equal(notices.pending(state), true);
  });
});

describe('bin/statusline.mjs', () => {
  it('saves the usage windows per session and prints a short line', () => {
    const home = scratch(null, 'home');
    const input = JSON.stringify({
      session_id: 'abc-123',
      model: { display_name: 'Opus' },
      context_window: { used_percentage: 33.4 },
      rate_limits: { five_hour: { used_percentage: 41.6, resets_at: 1_900_000_000 }, seven_day: { used_percentage: 12, resets_at: 1_900_100_000 } },
    });
    const out = execFileSync(process.execPath, [statusline], { input, env: { ...process.env, BULBBOARD_HOME: home } }).toString();
    assert.equal(out, 'Opus · context 33% · 5h 42% · week 12%');
    const saved = JSON.parse(readFileSync(path.join(home, 'limits', 'abc-123.json'), 'utf8'));
    assert.deepEqual(saved.fiveHour, { used_percentage: 41.6, resets_at: 1_900_000_000 });
    assert.equal(typeof saved.writtenAt, 'number');
  });

  it('records observedAt from the last assistant reply in the transcript, and keeps it while the numbers repeat', () => {
    const home = scratch(null, 'home');
    const env = { ...process.env, BULBBOARD_HOME: home };
    const transcript = path.join(home, 't.jsonl');
    const lines = [
      { type: 'assistant', timestamp: '2026-11-11T13:00:00.000Z' },
      { type: 'user', timestamp: '2026-11-11T13:30:00.000Z' },
      { type: 'assistant', timestamp: '2026-11-11T13:50:00.000Z' },
      { type: 'user', timestamp: '2026-11-11T14:00:00.000Z' },
    ];
    writeFileSync(transcript, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    const rate_limits = { seven_day: { used_percentage: 9, resets_at: 1_900_100_000 } };
    const run = (extra: object) => execFileSync(process.execPath, [statusline], { input: JSON.stringify({ session_id: 's1', rate_limits, ...extra }), env });
    const saved = () => JSON.parse(readFileSync(path.join(home, 'limits', 's1.json'), 'utf8'));
    run({ transcript_path: transcript });
    assert.equal(saved().observedAt, Date.parse('2026-11-11T13:50:00.000Z'));
    run({}); // no transcript: the earlier observation stays while the numbers are unchanged
    assert.equal(saved().observedAt, Date.parse('2026-11-11T13:50:00.000Z'));
  });

  it('never fails on input it cannot use, and refuses a session id that is a path', () => {
    // Home one folder down, so a path that climbs out of limits/ lands where this test can see it.
    const outer = scratch(null, 'home');
    const home = path.join(outer, 'home');
    mkdirSync(path.join(home, 'limits'), { recursive: true });
    const env = { ...process.env, BULBBOARD_HOME: home };
    assert.equal(execFileSync(process.execPath, [statusline], { input: 'not json', env }).toString(), '');
    // A reading it would save under a plain id: only the id that is a path keeps it from being written.
    const rate_limits = { seven_day: { used_percentage: 9, resets_at: 1_900_100_000 } };
    execFileSync(process.execPath, [statusline], { input: JSON.stringify({ session_id: '../../evil', rate_limits }), env });
    assert.deepEqual(readdirSync(path.join(home, 'limits')), []);
    assert.deepEqual(readdirSync(outer), ['home'], 'nothing written outside limits/ either');
    execFileSync(process.execPath, [statusline], { input: JSON.stringify({ session_id: 'plain-1', rate_limits }), env });
    assert.deepEqual(readdirSync(path.join(home, 'limits')), ['plain-1.json'], 'the same reading under a plain id is saved');
  });

  it('prints nothing, and does not fail, on JSON that is not an object', () => {
    const home = scratch(null, 'home');
    const env = { ...process.env, BULBBOARD_HOME: home };
    for (const input of ['null', '42', '"text"', 'true']) {
      assert.equal(execFileSync(process.execPath, [statusline], { input, env }).toString(), '', input);
    }
  });

  it('--wrap runs your command with the same input and prints what it prints, whatever it prints, and the reading is saved even when it fails', () => {
    const home = scratch(null, 'home');
    const env = { ...process.env, BULBBOARD_HOME: home };
    const rate_limits = { five_hour: { used_percentage: 7, resets_at: 1_900_000_000 } };
    const input = `${JSON.stringify({ session_id: 'wrap-1', model: { display_name: 'Opus' }, rate_limits })}\n`;
    const run = (command: string) => spawnSync(process.execPath, [statusline, '--wrap', command], { input, env });
    // Rows: what it prints on stdout (bytes, nothing, an input echo), and its exit code, which is ours; stderr is not stdout.
    const rows: Array<[string, string, Buffer, number]> = [
      ['bytes that are not UTF-8, colour codes, no newline', `printf '\\033[1mx\\033[0m \\377'`, Buffer.from([0x1b, 0x5b, 0x31, 0x6d, 0x78, 0x1b, 0x5b, 0x30, 0x6d, 0x20, 0xff]), 0],
      ['what it reads is the input as it came', 'cat', Buffer.from(input), 0],
      ['nothing', 'true', Buffer.alloc(0), 0],
      ['a failing command', `printf 'half'; echo oops >&2; exit 3`, Buffer.from('half'), 3],
      ['a command that does not exist', 'no-such-command-for-bulbboard 2>/dev/null', Buffer.alloc(0), 127],
    ];
    for (const [what, command, out, code] of rows) {
      rmSync(path.join(home, 'limits'), { recursive: true, force: true });
      const got = run(command);
      assert.ok(got.stdout.equals(out), `${what}: stdout`);
      assert.equal(got.status, code, `${what}: exit code`);
      assert.deepEqual(JSON.parse(readFileSync(path.join(home, 'limits', 'wrap-1.json'), 'utf8')).fiveHour, { used_percentage: 7, resets_at: 1_900_000_000 }, `${what}: the reading`);
    }
    // Without --wrap, the line is its own, as before.
    assert.equal(execFileSync(process.execPath, [statusline], { input, env }).toString(), 'Opus · 5h 7%');
  });
});

describe('latestReply', () => {
  it('reads model, effort and context size from the last main-conversation reply', () => {
    assert.deepEqual(latestReply(fixture('transcript.synthetic.jsonl')), {
      model: 'claude-opus-5-5',
      effort: 'high',
      tokens: 2 + 164_472 + 3_051,
      at: Date.parse('2026-10-30T13:37:11.075Z'),
    });
  });

  it('skips a cut-off first line, side chains and synthetic replies', () => {
    const lines = fixture('transcript.synthetic.jsonl').split('\n');
    const cut = `${lines[0]!.slice(20)}\n${lines.slice(1).join('\n')}`;
    assert.equal(latestReply(cut), null);
    assert.equal(latestReply(''), null);
  });
});
