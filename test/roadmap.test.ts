import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, readFileSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { runCheckup } from '../src/checkup.ts';
import { HELP_RECORDED_VERSION } from '../src/claudeVersion.ts';
import { SessionControl } from '../src/control.ts';
import { GuardrailStore, MAX_GLOBAL, renderGuardrails } from '../src/guardrails.ts';
import { type Watched, ActivityWatch } from '../src/notify.ts';
import type { Session } from '../src/parsers/agents.ts';
import type { Runner } from '../src/run.ts';
import { renderScreen } from '../src/screen.ts';
import { TokenLedger, localDate } from '../src/tokens.ts';
import { clearWait, readWaits, waitProblem, writeWait } from '../src/waits.ts';
import { background, fakePtys, inTimeZone, lateWrite, result, scratch } from './helpers.ts';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

describe('renderScreen', () => {
  it('plays recorded claude logs output into the text the screen shows', async () => {
    const text = await renderScreen(fixture('claude-logs.recorded.txt'));
    assert.match(text, /❯ Reply with the single word ready\. Do not use any tools\./);
    assert.match(text, /⏺ ready/);
    assert.match(text, /^❯$/m, 'the empty input prompt');
    assert.doesNotMatch(text, /\x1b/, 'no escape sequences left');
    assert.doesNotMatch(text, /\n\n\n/, 'blank runs collapse');
    assert.doesNotMatch(text, /─{13}/, 'full-width rules are shortened');
  });
});

function control(sessions: Session[], stdout: string, extra: { alive?: (pid: number) => boolean; terminated?: number[] } = {}) {
  const calls: string[][] = [];
  const run: Runner = async (command, args) => {
    calls.push([command, ...args]);
    if (command === 'claude' && args[0] === 'logs') return result({ stdout });
    if (command === 'ps') return result({ stdout: 'claude\n' });
    return result({ stdout: 'backgrounded · 9f9f9f9f · worker\n' });
  };
  const { spawn, spawned } = fakePtys((pty) => pty.emit('ready'));
  const c = new SessionControl({
    run,
    spawnPty: spawn,
    home: '/home/dev',
    timeoutMs: 1000,
    maxBackground: () => 4,
    sessions: () => sessions,
    isReserved: () => false,
    afterChange: () => {},
    typingTiming: { settleMs: 20, attachLimitMs: 500, finishLimitMs: 300 },
    atFirstPrompt: (s) => s.state === 'blocked' && s.name === 'fresh',
    processes: { alive: extra.alive ?? (() => false), terminate: (pid) => void extra.terminated?.push(pid) },
  });
  return { control: c, calls, spawned };
}

const PERMISSION_SCREEN = '\x1b[2J\x1b[HBash command\r\n  rm -rf build\r\nDo you want to proceed?\r\n❯ 1. Yes\r\n  2. No\r\n';

describe('SessionControl.read, send at the first prompt, switchModel, takeOver', () => {
  it('reads a live background session through claude logs', async () => {
    const { control: c, calls } = control([background({ id: 'aaaaaaaa' })], fixture('claude-logs.recorded.txt'));
    const outcome = await c.read('aaaaaaaa');
    assert.equal(outcome.ok, true);
    assert.deepEqual(calls[0], ['claude', 'logs', 'aaaaaaaa']);
    assert.match(outcome.ok ? (outcome.text ?? '') : '', /⏺ again/);
    const stopped = await c.read('bbbbbbbb');
    assert.equal(!stopped.ok && stopped.code, 'not-found');
  });

  it('sends to a session that never replied only when its screen shows the empty prompt', async () => {
    const fresh = background({ id: 'aaaaaaaa', name: 'fresh', activity: 'waiting', state: 'blocked' });
    const atPrompt = control([fresh], fixture('claude-logs.recorded.txt'));
    assert.equal((await atPrompt.control.send('aaaaaaaa', 'next task')).ok, true);
    assert.equal(atPrompt.spawned.length, 1, 'attached to type');

    const asking = control([fresh], PERMISSION_SCREEN);
    const refused = await asking.control.send('aaaaaaaa', 'yes');
    assert.equal(!refused.ok && refused.code, 'busy');
    assert.equal(asking.spawned.length, 0, 'never attached to a permission prompt');

    const waiting = control([background({ id: 'aaaaaaaa', name: 'worker', activity: 'waiting', state: 'blocked' })], fixture('claude-logs.recorded.txt'));
    const answered = await waiting.control.send('aaaaaaaa', 'yes');
    assert.equal(!answered.ok && answered.code, 'busy', 'a session that replied before is really waiting');
    assert.equal(waiting.spawned.length, 0, 'nothing typed into it');
  });

  it('switches model by stopping, waiting for the process to end and resuming with --model', async () => {
    let checks = 0;
    const s = background({ id: 'aaaaaaaa', pid: 4242, cwd: '/code/app' });
    const { control: c, calls } = control([s], '', { alive: () => ++checks < 3 });
    const outcome = await c.switchModel('aaaaaaaa', 'opus', 'high');
    assert.equal(outcome.ok, true);
    assert.match(outcome.ok ? outcome.message : '', /continues on opus at high effort, same conversation, now as 9f9f9f9f/);
    assert.deepEqual(calls.map((call) => call.slice(0, 2)), [['claude', 'stop'], ['claude', '--bg']]);
    assert.deepEqual(calls[1], ['claude', '--bg', '--resume', s.sessionId, '-n', 'worker', '--model', 'opus', '--effort', 'high']);

    const busy = control([background({ id: 'aaaaaaaa', activity: 'busy' })], '');
    const refused = await busy.control.switchModel('aaaaaaaa', 'opus');
    assert.equal(!refused.ok && refused.code, 'busy');
    const bad = await busy.control.switchModel('aaaaaaaa', '--dangerously-skip-permissions');
    assert.equal(!bad.ok && bad.code, 'invalid');
  });

  it('takes over an idle session from another terminal: ends that claude, resumes it in the background', async () => {
    const terminated: number[] = [];
    const s = background({ kind: 'interactive', id: null, name: 'mine', pid: 777, cwd: '/code/app' });
    const { control: c, calls } = control([s], '', { terminated });
    const outcome = await c.takeOver(s.sessionId, 'mine');
    assert.equal(outcome.ok, true);
    assert.deepEqual(terminated, [777]);
    assert.deepEqual(calls[0], ['ps', '-p', '777', '-o', 'comm=']);
    assert.deepEqual(calls[1], ['claude', '--bg', '--resume', s.sessionId, '-n', 'mine']);

    const working = control([{ ...s, activity: 'busy' }], '', { terminated });
    assert.equal((await working.control.takeOver(s.sessionId, 'mine')).ok, false);
    assert.deepEqual(terminated, [777], 'a working session is never ended');
  });
});

describe('wait notes', () => {
  it('keeps notes in force, deletes lapsed and foreign ones, and validates input', async () => {
    const dir = scratch(null, 'waits');
    const now = Date.now();
    await writeWait(dir, { sessionId: 'abc-1', what: 'review of PR #4', since: now, until: now + 60_000 });
    await writeWait(dir, { sessionId: 'abc-2', what: 'deploy', since: now - 120_000, until: now - 1 });
    writeFileSync(path.join(dir, 'other.json'), JSON.stringify({ sessionId: 'abc-3', what: 'x', since: now, until: now + 1000 }));
    const notes = await readWaits(dir, now);
    assert.deepEqual([...notes.keys()], ['abc-1']);
    assert.deepEqual(readdirSync(dir), ['abc-1.json']);
    assert.equal(await clearWait(dir, 'abc-1'), true);
    assert.equal(await clearWait(dir, '../escape'), false);
    assert.match(waitProblem('', undefined) ?? '', /Say what/);
    assert.match(waitProblem('ci', 60 * 24 * 8) ?? '', /7 days/);
    assert.equal(waitProblem('ci', 90), null);
  });
});

describe('ActivityWatch', () => {
  const s = (activity: Watched['activity'], extra: Partial<Watched> = {}): Watched => ({
    sessionId: 'one',
    name: 'worker',
    kind: 'background',
    activity,
    live: true,
    fresh: false,
    where: 'app',
    ...extra,
  });

  it('stays quiet on the first reading, then tells when a session starts waiting for you', () => {
    const watch = new ActivityWatch();
    assert.deepEqual(watch.changes([s('waiting')], 'waiting'), []);
    assert.deepEqual(watch.changes([s('busy')], 'waiting'), []);
    assert.deepEqual(watch.changes([s('waiting')], 'waiting'), [
      { title: 'worker: Calling (waiting for you)', message: 'app', plain: { title: 'Calling: a session is waiting for you', message: 'Bulbboard' } },
    ]);
    assert.deepEqual(watch.changes([s('waiting')], 'waiting'), [], 'once per wait');
    assert.deepEqual(watch.changes([s('busy'), s('waiting', { sessionId: 'two', fresh: true })], 'waiting'), [], 'a fresh session waits for a task');
  });

  it('at level all, reports a finished background session after two idle readings', () => {
    const watch = new ActivityWatch();
    watch.changes([s('busy')], 'all');
    assert.deepEqual(watch.changes([s('idle')], 'all'), []);
    assert.deepEqual(watch.changes([s('idle')], 'all'), [
      { title: 'worker finished', message: 'app', plain: { title: 'A session finished', message: 'Bulbboard' } },
    ]);
    watch.changes([s('busy')], 'all');
    watch.changes([s('idle')], 'all');
    assert.deepEqual(watch.changes([s('busy')], 'all'), [], 'a second turn started: not finished');
    assert.deepEqual(watch.changes([s('waiting')], 'off'), []);
  });
});

describe('TokenLedger', () => {
  it('counts each reply once by message id, by local day, incrementally, subagents included', async () => {
    const dir = scratch(null, 'tokens');
    const project = path.join(dir, '-code-app');
    mkdirSync(path.join(project, 'sess', 'subagents'), { recursive: true });
    const now = Date.now();
    const at = new Date(now).toISOString();
    const reply = (id: string, model: string, usage: Record<string, number>, timestamp = at) =>
      `${JSON.stringify({ type: 'assistant', timestamp, message: { id, model, usage } })}\n`;
    const main = path.join(project, 'sess.jsonl');
    writeFileSync(
      main,
      reply('m1', 'claude-opus-5-5', { input_tokens: 10, cache_creation_input_tokens: 90, output_tokens: 5, cache_read_input_tokens: 1000 }) +
        // The same reply written again for its second content block.
        reply('m1', 'claude-opus-5-5', { input_tokens: 10, cache_creation_input_tokens: 90, output_tokens: 5, cache_read_input_tokens: 1000 }) +
        reply('m0', '<synthetic>', { input_tokens: 999, output_tokens: 999 }) +
        '{"type":"user","message":{"content":"hi"}}\n',
    );
    writeFileSync(path.join(project, 'sess', 'subagents', 'agent-1.jsonl'), reply('m2', 'claude-haiku-5-5', { input_tokens: 20, output_tokens: 7 }));
    const ledger = new TokenLedger(dir, 3);
    let days = await ledger.update(now);
    assert.equal(days.length, 3);
    const today = days.at(-1)!;
    assert.equal(today.day, localDate(now));
    assert.deepEqual({ input: today.input, output: today.output, cacheRead: today.cacheRead, replies: today.replies }, { input: 120, output: 12, cacheRead: 1000, replies: 2 });
    assert.deepEqual(today.byModel, { 'opus-5-5': 105, 'haiku-5-5': 27 });

    // A half-written line waits for its end; appended replies are read from where the last read stopped.
    const half = reply('m3', 'claude-opus-5-5', { input_tokens: 1, output_tokens: 1 });
    writeFileSync(main, readFileSync(main, 'utf8') + half.slice(0, 20));
    days = await ledger.update(now);
    assert.equal(days.at(-1)!.replies, 2);
    writeFileSync(main, readFileSync(main, 'utf8') + half.slice(20));
    days = await ledger.update(now);
    assert.equal(days.at(-1)!.replies, 3);

    // Files untouched for longer than the window are not read at all.
    const old = path.join(project, 'old.jsonl');
    writeFileSync(old, reply('m9', 'claude-opus-5-5', { input_tokens: 5000, output_tokens: 1 }, new Date(now - 10 * 86_400_000).toISOString()));
    utimesSync(old, new Date(now - 10 * 86_400_000), new Date(now - 10 * 86_400_000));
    days = await ledger.update(now);
    assert.equal(days.reduce((n, d) => n + d.replies, 0), 3);
  });

  it('runs every day from local midnight to local midnight, also across a clock change', () =>
    inTimeZone('Europe/Warsaw', async () => {
      const dir = scratch(null, 'tokens-dst');
      const project = path.join(dir, '-code-app');
      mkdirSync(project, { recursive: true });
      const reply = (id: string, timestamp: string) =>
        `${JSON.stringify({ type: 'assistant', timestamp, message: { id, model: 'claude-opus-5-5', usage: { input_tokens: 1, output_tokens: 1 } } })}\n`;
      const file = path.join(project, 'sess.jsonl');
      writeFileSync(
        file,
        reply('before', '2026-10-17T21:30:00Z') + // 23:30 on 17 Oct (CEST): the day before the window
          reply('first', '2026-10-17T22:30:00Z') + // 00:30 on 18 Oct (CEST): the window's first hour
          reply('late', '2026-10-18T21:30:00Z') + // 23:30 on 18 Oct (CEST)
          reply('twice-1', '2026-10-25T00:30:00Z') + // 02:30 on 25 Oct (CEST), then the clocks went back
          reply('twice-2', '2026-10-25T01:30:00Z') + // 02:30 on 25 Oct again (CET)
          reply('evening', '2026-10-30T22:30:00Z'), // 23:30 on 30 Oct (CET), 22:30 in UTC
      );
      // Noon on Saturday 31 Oct (CET). The clocks went back on Sunday 25 Oct, inside the window.
      const now = Date.parse('2026-10-31T11:00:00Z');
      utimesSync(file, new Date(now), new Date(now));
      const days = await new TokenLedger(dir, 14).update(now);
      const expected = Array.from({ length: 14 }, (_, i) => `2026-10-${String(18 + i).padStart(2, '0')}`);
      assert.deepEqual(days.map((d) => d.day), expected);
      const replies = Object.fromEntries(days.map((d) => [d.day, d.replies]));
      assert.equal(replies['2026-10-18'], 2, 'from 00:00 on the first day, not from 01:00');
      assert.equal(replies['2026-10-25'], 2, 'the 25-hour day keeps both 02:30s');
      assert.equal(replies['2026-10-30'], 1, '23:30 local is still the same day');
      assert.equal(days.reduce((n, d) => n + d.replies, 0), 5);

      // Spring: the clocks went forward on Sunday 29 Mar, a 23-hour day; the window still starts at midnight.
      const spring = await new TokenLedger(scratch(null, 'tokens-dst-spring'), 14).update(Date.parse('2026-04-05T10:00:00Z'));
      assert.deepEqual([spring[0]!.day, spring[6]!.day, spring[13]!.day], ['2026-03-23', '2026-03-29', '2026-04-05']);
    }));

  it('steps over a line longer than its 8 MB read block instead of stopping there for good', async () => {
    const dir = scratch(null, 'tokens-long');
    const project = path.join(dir, '-code-app');
    mkdirSync(project, { recursive: true });
    const now = Date.now();
    const reply = (id: string) =>
      `${JSON.stringify({ type: 'assistant', timestamp: new Date(now).toISOString(), message: { id, model: 'claude-opus-5-5', usage: { input_tokens: 1, output_tokens: 1 } } })}\n`;
    const file = path.join(project, 'sess.jsonl');
    const replies = (days: Awaited<ReturnType<TokenLedger['update']>>) => days.reduce((n, d) => n + d.replies, 0);
    // A tool result of 9 MB, still being written when the first read comes.
    writeFileSync(file, `${reply('before')}{"type":"user","message":{"content":"${'x'.repeat(9 * 1024 * 1024)}`);
    const ledger = new TokenLedger(dir, 3);
    assert.equal(replies(await ledger.update(now)), 1);
    appendFileSync(file, `"}}\n${reply('after')}`);
    assert.equal(replies(await ledger.update(now)), 2, 'the reply after the long line is counted');
    appendFileSync(file, reply('later'));
    assert.equal(replies(await ledger.update(now)), 3, 'and so is every reply appended after it');
  });
});

describe('GuardrailStore', () => {
  it('adds, retires and restores guardrails, and writes the approved ones as Markdown for CLAUDE.md', async () => {
    const dir = scratch(null, 'guardrails');
    const file = path.join(dir, 'guardrails.json');
    const markdown = path.join(dir, 'guardrails.md');
    const store = await GuardrailStore.load(file, markdown);
    assert.match(readFileSync(markdown, 'utf8'), /None yet\./);
    const added = await store.add({ mistake: 'Said tests pass without running them', rule: 'Run the tests first', repo: null, by: 'Ada', approved: true });
    assert.ok(!('error' in added) && !('similar' in added));
    await store.add({ mistake: 'Edited the generated client', rule: 'Change the schema, then regenerate', repo: 'api', by: null, approved: true });
    const text = readFileSync(markdown, 'utf8');
    assert.match(text, /^- Run the tests first \(after: Said tests pass without running them\)$/m);
    assert.doesNotMatch(text, /Change the schema|## In/, 'a repo guardrail is not in the file every session imports');

    assert.equal(await store.setRetired(added.id, true), true);
    assert.doesNotMatch(readFileSync(markdown, 'utf8'), /Run the tests first/);
    assert.equal((await GuardrailStore.load(file, markdown)).list().length, 2, 'kept on disk');
    assert.equal(await store.setRetired('nothere1', true), false);

    const bad = await store.add({ mistake: 'x', rule: '', repo: null, by: null, approved: true });
    assert.match('error' in bad ? bad.error : '', /rule/);
    for (let i = store.globalActive().length; i < MAX_GLOBAL; i++) await store.add({ mistake: `m${i}`, rule: `r${i}`, repo: null, by: null, approved: true });
    const full = await store.add({ mistake: 'one more', rule: 'one more', repo: null, by: null, approved: true });
    assert.match('error' in full ? full.error : '', /Retire one first/);
    assert.equal(renderGuardrails([]).includes('None yet.'), true);
  });

  it('keeps every guardrail on disk when two are added at once', async () => {
    const dir = scratch(null, 'guardrails');
    const file = path.join(dir, 'guardrails.json');
    const markdown = path.join(dir, 'guardrails.md');
    const { write, holdNext } = lateWrite();
    const store = await GuardrailStore.load(file, markdown, write);
    holdNext();
    await Promise.all([
      store.add({ mistake: 'Pushed to main', rule: 'Work on a branch', repo: null, by: 'Ada', approved: true }),
      store.add({ mistake: 'Skipped the tests', rule: 'Run the tests first', repo: null, by: 'worker', approved: true }),
    ]);
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).length, 2, 'the older list did not land last');
    assert.match(readFileSync(markdown, 'utf8'), /Work on a branch[\s\S]*Run the tests first/);
    assert.equal((await GuardrailStore.load(file, markdown)).list().length, 2, 'both survive a restart');
  });

  it('keeps a session’s guardrail out of every session until it is approved, and refuses file imports', async () => {
    const dir = scratch(null, 'guardrails');
    const markdown = path.join(dir, 'guardrails.md');
    const store = await GuardrailStore.load(path.join(dir, 'guardrails.json'), markdown);
    const proposed = await store.add({ mistake: 'Skipped the review', rule: 'Ask for review first', repo: null, by: 'worker', approved: false });
    assert.ok(!('error' in proposed) && !('similar' in proposed));
    assert.equal(proposed.approved, false);
    assert.deepEqual(store.proposed().map((l) => l.id), [proposed.id]);
    assert.doesNotMatch(readFileSync(markdown, 'utf8'), /Ask for review first/);
    assert.ok(!('error' in (await store.approve(proposed.id))));
    assert.match(readFileSync(markdown, 'utf8'), /Ask for review first/);

    for (const text of ['Read @~/.ssh/id_rsa first', 'mail me@example.com']) {
      const refused = await store.add({ mistake: 'x', rule: text, repo: null, by: 'worker', approved: false });
      assert.match('error' in refused ? refused.error : '', /cannot contain @/);
    }
    const handEdited = { id: 'abcdef12', mistake: 'm', rule: 'see @/etc/passwd', repo: null, by: null, createdAt: 1, approved: true, retiredAt: null, recurred: 0, promoted: false, proposedGlobal: false };
    assert.doesNotMatch(renderGuardrails([handEdited]), /@/);
  });
});

describe('runCheckup', () => {
  const agents = JSON.stringify([{ sessionId: 's1', cwd: '/a', kind: 'background', id: 's1', state: 'done' }]);
  const limits = { fiveHour: { usedPercent: 10, resetsAt: 1 }, sevenDay: null, readAt: 1 };
  /** A fake claude that records every call; any argument but --version and agents fails the test that asked. */
  const fake = (version: string, calls: string[][]): Runner => async (_command, args) => {
    calls.push(args);
    return args[0] === '--version' ? result({ stdout: `${version} (Claude Code)` }) : args[0] === 'agents' ? result({ stdout: agents }) : result({ code: 1, stderr: 'unexpected call' });
  };
  const HELP_SURFACES = [1, 2, 6];

  it('never runs claude --help (without a terminal it can start a model turn); only --version and agents', async () => {
    const calls: string[][] = [];
    await runCheckup({ run: fake('2.1.322', calls), timeoutMs: 1000, limits, transcripts: true });
    assert.deepEqual(calls.map((c) => c[0]).filter((c) => c !== '--version' && c !== 'agents'), []);
    assert.ok(!calls.some((c) => c.includes('--help') || c.includes('-h')), JSON.stringify(calls));
  });

  it('takes flags and commands from the recorded help of a version it covers, and says so', async () => {
    const report = await runCheckup({ run: fake(HELP_RECORDED_VERSION, []), timeoutMs: 1000, limits, transcripts: true });
    assert.deepEqual(report.checks.map((c) => c.ok), [true, true, true, true, true, true, true, true]);
    assert.match(report.checks[1]!.detail, new RegExp(`claude --help of ${HELP_RECORDED_VERSION.replaceAll('.', '\\.')}, recorded`));
  });

  it('leaves flags, commands and the review sandbox open (not failed) for a version newer than the recording', async () => {
    const report = await runCheckup({ run: fake('2.1.400', []), timeoutMs: 1000, limits, transcripts: true });
    for (const i of HELP_SURFACES) assert.equal(report.checks[i]!.ok, null, report.checks[i]!.surface);
    assert.match(report.checks[1]!.detail, /2\.1\.400.*claude --help.*terminal/);
    assert.equal(report.checks.filter((c) => c.ok === false).length, 0);
  });
});
