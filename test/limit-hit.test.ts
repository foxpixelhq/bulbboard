import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SessionControl } from '../src/control.ts';
import { ActivityWatch } from '../src/notify.ts';
import type { Runner } from '../src/run.ts';
import type { PackageChecker } from '../src/sources/packages.ts';
import { type SessionView, type StateInputs, buildState, sessionView } from '../src/state.ts';
import { type LimitHit, latestReply, limitHit } from '../src/transcripts.ts';
import { background, fakePtys, result } from './helpers.ts';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

// What Claude Code 2.1.316 wrote when a background worker hit the 5-hour limit: the transcript ends on
// a synthetic reply (`isApiErrorMessage`, `error: "rate_limit"`) and `claude agents` reports the
// session as `status: "idle"`, `state: "blocked"`, the same pair as a question in the reply's text.
const RESET = Date.parse('2026-11-02T11:10:00Z');
const LIMIT: LimitHit = {
  text: "You've hit your 5-hour limit · resets 12:10pm (Europe/Warsaw)",
  window: 'five_hour',
  resetsAt: RESET,
  at: Date.parse('2026-11-02T09:55:57.728Z'),
};
const userLine = (content: string, extra: Record<string, unknown> = {}) =>
  `${JSON.stringify({ type: 'user', isSidechain: false, timestamp: '2026-11-02T11:13:12.148Z', ...extra, message: { role: 'user', content } })}\n`;

describe('limitHit', () => {
  it('reads the plan limit a transcript ends on, with its reset time', () => {
    const text = fixture('transcript.limit-hit.synthetic.jsonl');
    assert.deepEqual(limitHit(text), LIMIT);
    assert.equal(latestReply(text)?.model, 'claude-opus-5-5', 'the context reading still comes from the last real reply');
  });

  it('is over once a newer message follows, and a subagent hitting the limit is not the session', () => {
    const text = fixture('transcript.limit-hit.synthetic.jsonl');
    assert.equal(limitHit(text + userLine('continue')), null);
    const resumed = userLine('Your claude.ai usage limit has reset. Continue the task you were working on.', { isMeta: true });
    assert.equal(limitHit(text + resumed), null, 'Claude Code continuing by itself after the reset');
    assert.equal(limitHit(fixture('transcript.synthetic.jsonl')), null, 'a turn that ended normally');
    const subagent = JSON.parse(text.trim().split('\n').at(-3)!);
    assert.equal(subagent.isApiErrorMessage, true);
    assert.equal(limitHit(`${fixture('transcript.synthetic.jsonl')}${JSON.stringify({ ...subagent, isSidechain: true })}\n`), null);
  });

  it('keeps the message when the reset time is missing', () => {
    const line = JSON.parse(fixture('transcript.limit-hit.synthetic.jsonl').trim().split('\n').at(-3)!);
    delete line.quotaLimits;
    delete line.apiErrorParams;
    assert.deepEqual(limitHit(`${JSON.stringify(line)}\n`), { ...LIMIT, window: null, resetsAt: null });
  });
});

describe('sessionView', () => {
  const blocked = background({ status: 'idle', state: 'blocked', activity: 'waiting' });

  it('shows a blocked session whose transcript ends on the plan limit as limited, not waiting for you', () => {
    const view = sessionView(blocked, { context: null, limit: LIMIT, apiError: null }, null);
    assert.equal(view.activity, 'limited');
    assert.deepEqual(view.limit, LIMIT);
    assert.equal(view.fresh, false, 'a limit on the first turn is not "ready for a task"');
  });

  it('leaves an open dialog, a running turn and a first prompt as they were', () => {
    const dialog = sessionView({ ...blocked, status: 'waiting' }, { context: null, limit: LIMIT, apiError: null }, null);
    assert.equal(dialog.activity, 'waiting', 'Claude Code says a dialog is open');
    assert.equal(dialog.limit, null);
    const working = sessionView(background({ status: 'busy', state: 'working', activity: 'busy' }), { context: null, limit: LIMIT, apiError: null }, null);
    assert.equal(working.activity, 'busy');
    const fresh = sessionView(blocked, { context: null, limit: null, apiError: null }, null);
    assert.deepEqual([fresh.activity, fresh.fresh], ['waiting', true]);
  });
});

describe('a session at the plan limit on the page', () => {
  it('is not in "Calls for you" and raises no "waiting for you" notification', () => {
    const limited = sessionView(background({ status: 'idle', state: 'blocked', activity: 'waiting' }), { context: null, limit: LIMIT, apiError: null }, null);
    const asking = sessionView(background({ id: 'bbbbbbbb', name: 'asking', status: 'waiting', state: 'blocked', activity: 'waiting' }), { context: null, limit: null, apiError: null }, null);
    const state = buildState(inputs([{ ...asking, fresh: false }, limited]));
    assert.deepEqual(state.needsYou.map((n) => n.kind === 'waiting' && n.name), ['asking']);

    const watch = new ActivityWatch();
    const watched = (activity: SessionView['activity']) => [{ sessionId: 'one', name: 'worker', kind: 'background' as const, activity, live: true, fresh: false, where: 'app' }];
    watch.changes(watched('busy'), 'waiting');
    assert.deepEqual(watch.changes(watched('limited'), 'waiting'), []);
  });
});

describe('send to a session stopped at the plan limit', () => {
  const limited = background({ id: 'aaaaaaaa', name: 'worker', status: 'idle', state: 'blocked', activity: 'limited' });

  /** `screen` is what `claude logs` prints, or null when it fails. */
  function control(screen: string | null, resetsAt: number | null) {
    const calls: string[][] = [];
    const run: Runner = async (command, args) => {
      calls.push([command, ...args]);
      return screen === null ? result({ code: 1, stderr: 'no such session' }) : result({ stdout: screen });
    };
    const ptys = fakePtys((pty) => pty.emit('❯ '));
    const c = new SessionControl({
      run,
      spawnPty: ptys.spawn,
      home: '/home/dev',
      timeoutMs: 1000,
      maxBackground: () => 4,
      sessions: () => [limited],
      isReserved: () => false,
      afterChange: () => {},
      typingTiming: { settleMs: 20, attachLimitMs: 500, finishLimitMs: 300 },
      limitResetsAt: (s) => (s.id === limited.id ? resetsAt : null),
    });
    return { control: c, calls, spawned: ptys.spawned };
  }

  it('sends once the screen shows the limit and the empty input prompt, even before the reset', async () => {
    const { control: c, calls, spawned } = control(fixture('claude-logs.limit-hit.synthetic.txt'), Date.now() + 3_600_000);
    assert.deepEqual(await c.send('aaaaaaaa', 'continue'), { ok: true, message: 'Sent to worker.', id: 'aaaaaaaa' });
    assert.deepEqual(calls[0], ['claude', 'logs', 'aaaaaaaa'], 'the screen is read first');
    assert.deepEqual(spawned[0]?.writes, ['\x1b[200~continue\x1b[201~', '\r']);
  });

  it('refuses while a permission prompt or a question shows, even after the reset', async () => {
    for (const screen of ['claude-logs.permission.synthetic.txt', 'claude-logs.question.synthetic.txt']) {
      const { control: c, spawned } = control(fixture(screen), Date.now() - 60_000);
      const refused = await c.send('aaaaaaaa', 'yes');
      assert.equal(!refused.ok && refused.code, 'busy', screen);
      assert.match(!refused.ok ? refused.message : '', /^worker shows a question or a permission prompt\. Answer it in its terminal\.$/, screen);
      assert.equal(spawned.length, 0, `${screen}: text typed there would answer it`);
    }
  });

  it('refuses while the input field holds text someone typed and never sent, even after the reset', async () => {
    const field = '\x1b[2m❯\x1b[22m \x1b[7md\x1b[27m\x1b[2mure, merge the changes and close the task\x1b[22m';
    const screen = fixture('claude-logs.hint.synthetic.txt');
    assert.ok(screen.includes(field));
    const { control: c, spawned } = control(screen.replace(field, '❯ half a sentence'), Date.now() - 60_000);
    const refused = await c.send('aaaaaaaa', 'continue');
    assert.match(!refused.ok ? refused.message : '', /^worker has unsent text in its input field\. Send or clear it in its terminal\.$/);
    assert.equal(spawned.length, 0, 'the message would have joined the draft');
  });

  it('without a readable screen, sends only after the reset', async () => {
    const after = control(null, Date.now() - 60_000);
    assert.equal((await after.control.send('aaaaaaaa', 'continue')).ok, true);
    assert.equal(after.spawned.length, 1);

    const before = control(null, Date.now() + 3_600_000);
    const refused = await before.control.send('aaaaaaaa', 'continue');
    assert.equal(!refused.ok && refused.code, 'busy');
    assert.match(!refused.ok ? refused.message : '', /^worker is stopped at the plan limit until .+\. Send it after the reset\.$/);
    assert.equal(before.spawned.length, 0);

    const unknown = control(null, null);
    const noTime = await unknown.control.send('aaaaaaaa', 'continue');
    assert.match(!noTime.ok ? noTime.message : '', /^worker is stopped at the plan limit\. Send it after the reset\.$/);
  });

  // Bulbboard's own "continue" after the reset (src/limitContinue.ts) goes out only when it sees the field.
  it('with onlyAtInput, sends only while the screen shows the free input field, reset or not', async () => {
    const unread = control(null, Date.now() - 60_000);
    const refused = await unread.control.send('aaaaaaaa', 'continue', { onlyAtInput: true });
    assert.deepEqual(refused, { ok: false, code: 'busy', message: 'worker is stopped at the plan limit, and its input field is not on the screen. Open it to see what it shows.' });
    assert.equal(unread.spawned.length, 0);

    const field = control(fixture('claude-logs.limit-hit.synthetic.txt'), Date.now() - 60_000);
    assert.equal((await field.control.send('aaaaaaaa', 'continue', { onlyAtInput: true })).ok, true);
    assert.equal(field.spawned.length, 1);
  });

  // The replay of a real screen after a long turn: neither rule of the field drawn, the cursor in it
  // (test/asked-in-text.test.ts). The "continue" after the reset reads the screen the same way.
  it('with onlyAtInput, finds the field on a replay that lacks both of its rules (recorded)', async () => {
    const replay = control(fixture('claude-logs.asked-tail.recorded.txt'), Date.now() - 60_000);
    assert.deepEqual(await replay.control.send('aaaaaaaa', 'continue', { onlyAtInput: true }), { ok: true, message: 'Sent to worker.', id: 'aaaaaaaa' });
    assert.deepEqual(replay.spawned[0]?.writes, ['\x1b[200~continue\x1b[201~', '\r']);
  });
});

describe('Bulbboard\'s "continue" to an idle session (its turn ended at the plan limit)', () => {
  const idle = background({ id: 'aaaaaaaa', name: 'worker' });

  function control(screen: string | null) {
    const calls: string[][] = [];
    const run: Runner = async (command, args) => {
      calls.push([command, ...args]);
      return screen === null ? result({ code: 1, stderr: 'no such session' }) : result({ stdout: screen });
    };
    const ptys = fakePtys((pty) => pty.emit('❯ '));
    const c = new SessionControl({
      run,
      spawnPty: ptys.spawn,
      home: '/home/dev',
      timeoutMs: 1000,
      maxBackground: () => 4,
      sessions: () => [idle],
      isReserved: () => false,
      afterChange: () => {},
      typingTiming: { settleMs: 20, attachLimitMs: 500, finishLimitMs: 300 },
    });
    return { control: c, calls, spawned: ptys.spawned };
  }

  it('with onlyAtInput, reads its screen first and types only into the free field', async () => {
    const free = control(fixture('claude-logs.asked-tail.recorded.txt'));
    assert.equal((await free.control.send('aaaaaaaa', 'continue', { onlyAtInput: true })).ok, true);
    assert.deepEqual(free.calls[0], ['claude', 'logs', 'aaaaaaaa'], 'the screen is read first');

    const draft = control(fixture('claude-logs.hint.synthetic.txt').replace(/\x1b\[2m❯\x1b\[22m \x1b\[7md\x1b\[27m\x1b\[2m[^\x1b]*\x1b\[22m/, '❯ half a sentence'));
    const refused = await draft.control.send('aaaaaaaa', 'continue', { onlyAtInput: true });
    assert.deepEqual(refused, { ok: false, code: 'busy', message: 'worker has unsent text in its input field. Send or clear it in its terminal.' });
    assert.equal(draft.spawned.length, 0, 'the message would have joined the draft');

    const unread = control(null);
    const blind = await unread.control.send('aaaaaaaa', 'continue', { onlyAtInput: true });
    assert.deepEqual(blind, { ok: false, code: 'busy', message: 'worker is idle, but its input field is not on the screen. Open it to see what it shows.' });
    assert.equal(unread.spawned.length, 0);
  });

  // After the session published an Artifact, Claude Code draws "· ⧉ title" right-aligned on the idle field.
  it('with onlyAtInput, sends to an idle session whose field holds only the artifact chip, and still refuses a draft before the chip', async () => {
    const chip = fixture('claude-logs.artifact-chip.synthetic.txt');
    const idle = control(chip);
    assert.equal((await idle.control.send('aaaaaaaa', 'continue', { onlyAtInput: true })).ok, true);
    assert.equal(idle.spawned.length, 1, 'the message was typed');

    const draft = control(chip.replace(`❯${' '.repeat(150)}`, `❯ half a sentence${' '.repeat(133)}`));
    const refused = await draft.control.send('aaaaaaaa', 'continue', { onlyAtInput: true });
    assert.deepEqual(refused, { ok: false, code: 'busy', message: 'worker has unsent text in its input field. Send or clear it in its terminal.' });
    assert.equal(draft.spawned.length, 0);
  });

  it('without onlyAtInput, sends to an idle session as before, without reading its screen', async () => {
    const plain = control(null);
    assert.equal((await plain.control.send('aaaaaaaa', 'next task')).ok, true);
    assert.deepEqual(plain.calls, []);
  });
});

function inputs(sessions: SessionView[]): StateInputs {
  const snap = <T>(data: T) => ({ data, updatedAt: 1, attemptedAt: 1, error: null, running: false });
  return {
    roots: [],
    repos: snap([]),
    hiddenRepos: [],
    sessions: snap({ sessions, skipped: 0 }),
    mcp: snap({ servers: [], unparsed: [] }),
    findings: snap(null),
    tokensSource: snap(null),
    packages: {} as PackageChecker,
    orchestratorDir: '/home/dev/.config/bulbboard/orchestrator',
    terminals: [],
    fleet: { maxBackground: 4, busy: false },
    limits: { fiveHour: null, sevenDay: null, readAt: null },
    pause: { paused: false, window: null, usedPercent: null, resetsAt: null, resumed: false },
    settings: { values: { pauseAtFiveHour: 90, pauseAtWeek: 90 }, restartNeeded: [], specs: [] } as unknown as StateInputs['settings'],
    setup: null,
    checkup: null,
    tokens: null,
    guardrails: { file: '', max: 40, items: [] },
    operator: 'Ada',
  } as StateInputs;
}
