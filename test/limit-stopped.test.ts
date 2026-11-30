import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { ActionResult } from '../src/control.ts';
import { decideAwake, keepsAwake } from '../src/keepAwake.ts';
import { type ContinueRun, HandledStops, LimitContinue } from '../src/limitContinue.ts';
import { type LimitEnd, type PlanLimits, endedAtLimit, fullAtLines, fullAtPercent, pauseState, readSessionLimits } from '../src/limits.ts';
import { instructions } from '../src/orchestrator.ts';
import type { PackageChecker } from '../src/sources/packages.ts';
import { type SessionView, type StateInputs, apiSession, buildState, sessionView } from '../src/state.ts';
import { type ContextReading, NO_READING, type TranscriptReading } from '../src/transcripts.ts';
import { background, scratch } from './helpers.ts';

// Seen once: the 5-hour window stood at 100% when the orchestrator ended its turn at ~13:23 (12:23Z).
// Claude Code showed it idle, not at the limit; Keep awake let the Mac sleep, the window reset at 13:30
// during the sleep, and nothing sent "continue" until its owner woke the Mac at 14:05.
const ENDED = Date.parse('2026-11-12T12:23:00Z');
const RESET = Date.parse('2026-11-12T12:30:00Z');
const WEEK_RESET = Date.parse('2026-11-13T18:00:00Z');
const WOKE = Date.parse('2026-11-12T13:05:00Z');
const sec = (ms: number) => ms / 1000;
const ORCH = '/home/dev/.config/bulbboard/orchestrator';


/** A session's own status line reading, as bin/statusline.mjs writes it: the windows of its last reply. */
function writeReading(dir: string, sessionId: string, fiveHour: number, sevenDay = 39, observedAt = ENDED): void {
  const reading = {
    id: sessionId,
    fiveHour: { used_percentage: fiveHour, resets_at: sec(RESET) },
    sevenDay: { used_percentage: sevenDay, resets_at: sec(WEEK_RESET) },
    observedAt,
    // An idle session's status line rewrites the same old numbers on every refresh.
    writtenAt: WOKE,
  };
  writeFileSync(path.join(dir, `${sessionId}.json`), JSON.stringify(reading));
}

const STOP: LimitEnd = { window: 'fiveHour', usedPercent: 100, resetsAt: RESET, endedAt: ENDED };
const replied = (at = ENDED): TranscriptReading => ({ ...NO_READING, context: { model: 'claude-opus-5-5', effort: null, tokens: 9000, at } satisfies ContextReading });

describe('a session whose turn ended while a plan window was full', () => {
  it('reads its own reading, also a window that has reset since', async () => {
    const dir = scratch(null, 'limit-stop');
    writeReading(dir, 'c4d5e6f7-0000-4000-8000-000000000000', 100);
    assert.deepEqual(await readSessionLimits(dir, 'c4d5e6f7-0000-4000-8000-000000000000'), {
      fiveHour: { usedPercent: 100, resetsAt: RESET },
      sevenDay: { usedPercent: 39, resetsAt: WEEK_RESET },
      observedAt: ENDED,
    });
    assert.equal(await readSessionLimits(dir, 'no-such-session'), null);
    const inner = path.join(dir, 'limits');
    mkdirSync(inner);
    assert.equal(await readSessionLimits(inner, '../c4d5e6f7-0000-4000-8000-000000000000'), null, 'only a session id names a file, never one outside the folder');
  });

  // Decided 2026-11-12: 95%, a margin for a reading taken a little before the window filled up (the
  // orchestrator's turn at 13:23 ended at "99-100%"); a pause line below 95% counts from there.
  it('counts as stopped at the limit when a window was at 95% or more, or at a lower pause line, until that window resets', () => {
    const reading = (five: number, week = 39) => ({ fiveHour: { usedPercent: five, resetsAt: RESET }, sevenDay: { usedPercent: week, resetsAt: WEEK_RESET }, observedAt: ENDED });
    assert.deepEqual(endedAtLimit(reading(100), ENDED, fullAtPercent(100)), STOP);
    assert.deepEqual(endedAtLimit(reading(99), ENDED, fullAtPercent(100)), { ...STOP, usedPercent: 99 }, 'the 13:23 reading, pause line 100%');
    assert.deepEqual(endedAtLimit(reading(95), ENDED, fullAtPercent(100)), { ...STOP, usedPercent: 95 }, 'at 95%');
    assert.equal(endedAtLimit(reading(94), ENDED, fullAtPercent(100)), null, 'below 95%');
    assert.deepEqual(endedAtLimit(reading(92), ENDED, fullAtPercent(90)), { ...STOP, usedPercent: 92 }, 'over a pause line below 95%');
    assert.deepEqual(endedAtLimit(reading(95), ENDED, fullAtPercent(0)), { ...STOP, usedPercent: 95 }, 'no pause line: 95%');
    assert.deepEqual([fullAtPercent(100), fullAtPercent(97), fullAtPercent(90), fullAtPercent(0)], [95, 95, 90, 95]);
    // Each window counts against its own pause line: a weekly line of 90 makes a weekly 92% a stop, a 5-hour line of 100 (95) does not make a 5-hour 92% one.
    const lines = fullAtLines({ fiveHour: 100, sevenDay: 90 });
    assert.deepEqual(endedAtLimit(reading(50, 92), ENDED, lines), { window: 'sevenDay', usedPercent: 92, resetsAt: WEEK_RESET, endedAt: ENDED }, 'the weekly line');
    assert.equal(endedAtLimit(reading(92, 50), ENDED, lines), null, 'the weekly line does not move the 5-hour one');
    assert.deepEqual(endedAtLimit(reading(92, 50), ENDED, fullAtLines({ fiveHour: 90, sevenDay: 100 })), { ...STOP, usedPercent: 92 }, 'the 5-hour line');
    assert.deepEqual(endedAtLimit(reading(100, 100), ENDED, 100), { window: 'sevenDay', usedPercent: 100, resetsAt: WEEK_RESET, endedAt: ENDED }, 'both full: the later reset');
    assert.equal(endedAtLimit(reading(100), RESET + 60_000, 100), null, 'the turn ended after that window had reset');
    // No 5-hour window (an Ultra login): the turn ended at the weekly limit, which names the stop.
    assert.deepEqual(endedAtLimit({ fiveHour: null, sevenDay: { usedPercent: 99, resetsAt: WEEK_RESET }, observedAt: ENDED }, ENDED, 95), { window: 'sevenDay', usedPercent: 99, resetsAt: WEEK_RESET, endedAt: ENDED }, 'weekly only');
    assert.equal(endedAtLimit({ fiveHour: null, sevenDay: { usedPercent: 50, resetsAt: WEEK_RESET }, observedAt: ENDED }, ENDED, 95), null, 'weekly only, not full');
    assert.equal(endedAtLimit(null, ENDED, 100), null, 'no reading');
    assert.equal(endedAtLimit(reading(100), null, 100), null, 'no reply yet');
  });

  it('stays idle, keeps the Mac awake, and says so to the CLI', () => {
    const orchestrator = background({ id: 'c4d5e6f7', name: 'bulbboard-orchestrator', cwd: ORCH });
    const view = sessionView(orchestrator, replied(), null, null, STOP);
    assert.equal(view.activity, 'idle', 'Claude Code calls it idle, and send treats it so');
    assert.deepEqual(view.endedAtLimit, STOP);
    assert.equal(view.keepsAwake, true);
    assert.equal(keepsAwake({ live: true, activity: 'idle', waitingOn: null, endedAtLimit: STOP }), true);
    const awake = decideAwake({ mode: 'while-working', sessions: [view], readAt: ENDED + 60_000, lastWorkAt: null, now: ENDED + 61_000 });
    assert.deepEqual([awake.awake, awake.working, awake.stopsAt], [true, 1, null], 'no linger countdown while it stands at the limit');
    assert.deepEqual(apiSession(view, { name: 'bulbboard-orchestrator', repo: null }).endedAtLimit, { window: 'fiveHour', usedPercent: 100, resetsAt: RESET });

    const plain = sessionView(orchestrator, replied(), null);
    assert.deepEqual([plain.endedAtLimit ?? null, plain.keepsAwake], [null, false], 'an idle session otherwise lets the Mac sleep');
    assert.equal(apiSession(plain, { name: null, repo: null }).endedAtLimit, null);
  });

  it('applies only to a session idle after its turn: not one working, waiting for you, or stopped', () => {
    const working = sessionView(background({ status: 'busy', state: 'working', activity: 'busy' }), replied(), null, null, STOP);
    const asked = sessionView(background({ status: 'idle', state: 'blocked', activity: 'waiting' }), replied(), null, null, STOP);
    const stopped = sessionView(background({ live: false, pid: null, activity: 'stopped' }), replied(), null, null, STOP);
    const interactive = sessionView(background({ kind: 'interactive', id: null }), replied(), null, null, STOP);
    for (const view of [working, asked, stopped, interactive]) assert.equal(view.endedAtLimit ?? null, null, `${view.kind} ${view.activity}`);
    assert.deepEqual([asked.activity, asked.asked, asked.keepsAwake], ['waiting', true, false], 'a question in its reply still waits for you');
  });
});

function view(extra: Partial<SessionView>): SessionView {
  const base = background({ ...extra });
  return { ...base, context: null, waitingOn: null, fresh: false, asked: false, limit: null, apiError: null, keepsAwake: true, endedAtLimit: STOP, ...extra } as SessionView;
}

/** A LimitContinue over `list` at `clock.now`, remembering handled stops in `handled`; `setting` is continueAfterLimit. */
function setup(list: SessionView[], handled: HandledStops, start = RESET + 61_000, setting = () => true) {
  const clock = { now: start };
  const sent: Array<{ id: string; text: string; at: number }> = [];
  const logs: string[] = [];
  const runs: ContinueRun[] = [];
  const watcher = new LimitContinue({
    enabled: setting,
    setting,
    sessions: () => list,
    isOrchestrator: (s) => s.cwd === ORCH,
    send: async (id, text): Promise<ActionResult> => {
      sent.push({ id, text, at: clock.now });
      return { ok: true, message: `Sent to ${id}.`, id };
    },
    log: (line) => void logs.push(line),
    onRun: (run) => void runs.push(run),
    handled,
    now: () => clock.now,
    wait: async (ms) => {
      clock.now += ms;
    },
  });
  return { watcher, clock, sent, logs, runs };
}

describe('LimitContinue for a session whose turn ended at the limit', () => {
  const orchestrator = () => view({ id: 'c4d5e6f7', name: 'bulbboard-orchestrator', cwd: ORCH, sessionId: 'c4d5e6f7-0000-4000-8000-000000000000' });
  const worker = () => view({ id: 'aaaaaaa1', name: 'app-fix', sessionId: 's-1', activity: 'limited', endedAtLimit: null, limit: { text: "You've hit your 5-hour limit", window: 'five_hour', resetsAt: RESET, at: ENDED } });

  it('sends "continue" a minute after the reset, the orchestrator first, and not before', async () => {
    const { watcher, clock, sent, logs, runs } = setup([worker(), orchestrator()], new HandledStops());
    clock.now = RESET + 30_000;
    await watcher.check();
    assert.equal(sent.length, 0, 'not before a minute past the reset');
    clock.now = RESET + 61_000;
    await watcher.check();
    assert.deepEqual(sent.map((s) => [s.id, s.text]), [
      ['c4d5e6f7', 'continue'],
      ['aaaaaaa1', 'continue'],
    ]);
    assert.match(logs[0]!, /\[limit\] sent "continue" to bulbboard-orchestrator \(c4d5e6f7\): the 5-hour limit reset at /);
    assert.equal(runs[0]!.resetAt, RESET);
    await watcher.check();
    assert.equal(sent.length, 2, 'once per stop');
  });

  it('continues after the weekly reset when the plan has no 5-hour window, and says it is the weekly limit', async () => {
    const weekStop: LimitEnd = { window: 'sevenDay', usedPercent: 100, resetsAt: WEEK_RESET, endedAt: ENDED };
    const { watcher, clock, sent, logs } = setup([view({ id: 'c4d5e6f7', name: 'bulbboard-orchestrator', cwd: ORCH, sessionId: 'c4d5e6f7-0000-4000-8000-000000000000', endedAtLimit: weekStop })], new HandledStops(), RESET + 61_000);
    await watcher.check();
    assert.equal(sent.length, 0, 'the 5-hour reset time passed, the weekly one did not');
    clock.now = WEEK_RESET + 61_000;
    await watcher.check();
    assert.deepEqual(sent.map((s) => [s.id, s.text]), [['c4d5e6f7', 'continue']]);
    assert.match(logs[0]!, /the weekly limit reset at /);
  });

  it('skips it once it started another turn (someone sent it a message) before the round reached it', async () => {
    // The orchestrator's conversation open twice (the page's "duplicate"): the second copy moves on during the gap.
    const list = [orchestrator(), view({ id: 'd4c84b55', name: 'bulbboard-orchestrator', cwd: ORCH, sessionId: 'd4c84b55-0000-4000-8000-000000000000' })];
    const { watcher, sent } = setup(list, new HandledStops());
    const round = watcher.check();
    list[1] = { ...list[1]!, status: 'busy', state: 'working', activity: 'busy', endedAtLimit: null };
    await round;
    assert.deepEqual(sent.map((s) => s.id), ['c4d5e6f7'], 'the second had moved on');
  });

  // Decided 2026-11-12: "idle at a full limit" is for the orchestrator only; a worker gets "continue" when
  // Claude Code itself stopped it at the limit ("limited"), as before.
  it('applies to the orchestrator only: a worker idle after a turn at a full window is left alone', async () => {
    const dir = scratch(null, 'limit-stop');
    writeReading(dir, 'c4d5e6f7-0000-4000-8000-000000000000', 100);
    writeReading(dir, 'aaaaaaa2-0000-4000-8000-000000000000', 100);
    const reading = (id: string) => readSessionLimits(dir, `${id}-0000-4000-8000-000000000000`);
    const { watcher } = setup([], new HandledStops(), ENDED + 60_000);
    const orch = background({ id: 'c4d5e6f7', cwd: ORCH });
    const idleOne = background({ id: 'aaaaaaa2' });
    const lines = { fiveHour: 100, sevenDay: 100 };
    assert.deepEqual(watcher.turnAtLimit(orch, await reading('c4d5e6f7'), ENDED, lines, true), STOP);
    assert.equal(watcher.turnAtLimit(idleOne, await reading('aaaaaaa2'), ENDED, lines, true), null, 'a worker');
    assert.equal(watcher.turnAtLimit({ ...orch, live: false, pid: null }, await reading('c4d5e6f7'), ENDED, lines, true), null, 'a stopped orchestrator');

    // Even when a worker's view says so, the round skips it; a worker Claude Code stopped at the limit still gets "continue".
    const idleWorker = view({ id: 'aaaaaaa2', name: 'api-docs', sessionId: 's-2' });
    const { watcher: round, sent } = setup([idleWorker, worker()], new HandledStops());
    await round.check();
    assert.deepEqual(sent.map((s) => s.id), ['aaaaaaa1']);
  });

  it('counts it as at the limit until the window resets, then until its round, only with the setting on', () => {
    const handled = new HandledStops();
    const { watcher, clock } = setup([], handled);
    clock.now = RESET - 60_000;
    assert.equal(watcher.counts('s-o', STOP, false), true, 'before the reset, whatever the setting');
    clock.now = RESET + 5 * 60_000;
    assert.equal(watcher.counts('s-o', STOP, true), true, 'reset, its "continue" still to go out');
    assert.equal(watcher.counts('s-o', STOP, false), false, 'reset, and nothing will continue it');
  });

  it('after the round, no longer counts as at the limit', async () => {
    const list = [orchestrator()];
    const { watcher } = setup(list, new HandledStops());
    await watcher.check();
    assert.equal(watcher.counts(list[0]!.sessionId, STOP, true), false);
  });
});

describe('catching up after the Mac slept or the server was not running', () => {
  const orchestrator = () => view({ id: 'c4d5e6f7', name: 'bulbboard-orchestrator', cwd: ORCH, sessionId: 'c4d5e6f7-0000-4000-8000-000000000000' });

  it('runs the round on the first reading after waking, when the reset passed during the sleep', async () => {
    const file = path.join(scratch(null, 'limit-stop'), 'limit-continue.json');
    const { watcher, clock, sent } = setup([orchestrator()], await HandledStops.load(file, ENDED + 60_000), ENDED + 60_000);
    await watcher.check();
    assert.equal(sent.length, 0, 'still before the reset');
    // Asleep from 13:2x; the clock jumps past the reset at 13:30 to 14:05.
    clock.now = WOKE;
    await watcher.check();
    assert.deepEqual(sent.map((s) => [s.id, s.at]), [['c4d5e6f7', WOKE]], 'at once, not a minute after waking');
  });

  it('remembers on disk which stops it handled: a restart does not send again, and does send what is left', async () => {
    const file = path.join(scratch(null, 'limit-stop'), 'limit-continue.json');
    const first = setup([orchestrator()], await HandledStops.load(file, WOKE), WOKE);
    await first.watcher.check();
    assert.equal(first.sent.length, 1);
    assert.ok(readFileSync(file, 'utf8').includes('c4d5e6f7-0000-4000-8000-000000000000'), 'written to disk');

    // The restart's own time: the stop handled an hour before is within the week it is kept.
    const again = setup([orchestrator()], await HandledStops.load(file, WOKE + 3_600_000), WOKE + 3_600_000);
    await again.watcher.check();
    assert.deepEqual(again.sent, [], 'handled before the restart');

    // The server was not running at the reset: nothing handled yet, so the round runs after the start.
    const fresh = setup([orchestrator()], await HandledStops.load(path.join(scratch(null, 'limit-stop'), 'limit-continue.json'), WOKE + 3_600_000), WOKE + 3_600_000);
    await fresh.watcher.check();
    assert.deepEqual(fresh.sent.map((s) => s.id), ['c4d5e6f7']);
  });

  it('forgets handled stops after a week, and starts empty from a missing or broken file', async () => {
    const dir = scratch(null, 'limit-stop');
    const file = path.join(dir, 'limit-continue.json');
    writeFileSync(file, JSON.stringify({ handled: { 'old:1': ENDED - 8 * 86_400_000, 'new:1': ENDED } }));
    const stops = await HandledStops.load(file, ENDED);
    assert.deepEqual([stops.has('old:1'), stops.has('new:1')], [false, true]);
    writeFileSync(file, '{');
    assert.equal((await HandledStops.load(file, ENDED)).has('new:1'), false);
    assert.equal((await HandledStops.load(path.join(dir, 'missing.json'), ENDED)).has('new:1'), false);
  });

  it('does not count a pause on a window whose reset has passed (a reading from before the sleep)', () => {
    const stale: PlanLimits = { fiveHour: { usedPercent: 100, resetsAt: RESET }, sevenDay: { usedPercent: 39, resetsAt: WEEK_RESET }, readAt: ENDED };
    assert.equal(pauseState(stale, 100, null, ENDED).paused, true, 'before the reset');
    assert.equal(pauseState(stale, 100, null, WOKE).paused, false, 'after it, until the next reading');
  });
});

// The rule: catch up by itself only when the reset passed at most 12 hours ago; an older one
// waits in Calls for you with a Continue button.
describe('a reset more than 12 hours ago', () => {
  const orchestrator = () => view({ id: 'c4d5e6f7', name: 'bulbboard-orchestrator', cwd: ORCH, sessionId: 'c4d5e6f7-0000-4000-8000-000000000000' });
  const worker = () => view({ id: 'aaaaaaa1', name: 'app-fix', sessionId: 's-1', activity: 'limited', endedAtLimit: null, limit: { text: "You've hit your 5-hour limit", window: 'five_hour', resetsAt: RESET, at: ENDED } });
  const HOUR = 3_600_000;

  it('is caught up by itself up to 12 hours after the reset, and not later', async () => {
    const inTime = setup([worker(), orchestrator()], new HandledStops(), RESET + 12 * HOUR);
    await inTime.watcher.check();
    assert.deepEqual(inTime.sent.map((s) => s.id), ['c4d5e6f7', 'aaaaaaa1'], '12 hours on the dot');

    const late = setup([worker(), orchestrator()], new HandledStops(), RESET + 12 * HOUR + 60_000);
    await late.watcher.check();
    assert.equal(late.sent.length, 0, 'nothing typed by itself');
    assert.deepEqual(late.watcher.waiting(), [
      { id: 'c4d5e6f7', sessionId: 'c4d5e6f7-0000-4000-8000-000000000000', name: 'bulbboard-orchestrator', orchestrator: true, window: 'fiveHour', resetsAt: RESET },
      { id: 'aaaaaaa1', sessionId: 's-1', name: 'app-fix', orchestrator: false, window: 'fiveHour', resetsAt: RESET },
    ]);
    assert.deepEqual(inTime.watcher.waiting(), [], 'none left once the round went out');
  });

  it('is continued by the Continue button, once, through the same send, with a log line and an Activity round', async () => {
    const { watcher, sent, logs, runs } = setup([worker(), orchestrator()], new HandledStops(), RESET + 20 * HOUR);
    const done = await watcher.continueNow('c4d5e6f7');
    assert.deepEqual(done, { ok: true, message: 'Sent to c4d5e6f7.', id: 'c4d5e6f7' });
    assert.deepEqual(sent.map((s) => [s.id, s.text]), [['c4d5e6f7', 'continue']]);
    assert.match(logs[0]!, /\[limit\] sent "continue" to bulbboard-orchestrator \(c4d5e6f7\): the 5-hour limit reset at /);
    assert.deepEqual(runs.map((r) => r.outcomes.map((o) => o.name)), [['bulbboard-orchestrator']]);
    assert.deepEqual(watcher.waiting().map((w) => w.id), ['aaaaaaa1'], 'the other still waits');
    const again = await watcher.continueNow('c4d5e6f7');
    assert.deepEqual([again.ok, !again.ok && again.code], [false, 'not-found'], 'handled already');
    assert.equal(sent.length, 1);
    assert.equal(watcher.counts('c4d5e6f7-0000-4000-8000-000000000000', STOP, true), false, 'no longer at the limit');
  });

  it('is not listed while the setting is off', () => {
    const { watcher } = setup([orchestrator()], new HandledStops(), RESET + 20 * HOUR, () => false);
    assert.deepEqual(watcher.waiting(), []);
  });

  it('shows in Calls for you, one entry per session, the orchestrator by its role', () => {
    const waiting = setup([worker(), orchestrator()], new HandledStops(), RESET + 20 * HOUR).watcher.waiting();
    const state = buildState(stateInputs({ toContinue: waiting }));
    assert.deepEqual(
      state.needsYou.filter((n) => n.kind === 'limit-continue'),
      [
        { kind: 'limit-continue', id: 'c4d5e6f7', sessionId: 'c4d5e6f7-0000-4000-8000-000000000000', name: 'Orchestrator', window: 'fiveHour', resetsAt: RESET, weight: 'blocking' },
        { kind: 'limit-continue', id: 'aaaaaaa1', sessionId: 's-1', name: 'app-fix', window: 'fiveHour', resetsAt: RESET, weight: 'blocking' },
      ],
    );
  });
});

function stateInputs(extra: Partial<StateInputs>): StateInputs {
  const snap = <T>(data: T) => ({ data, updatedAt: 1, attemptedAt: 1, error: null, running: false });
  return {
    roots: [],
    repos: snap([]),
    hiddenRepos: [],
    sessions: snap({ sessions: [], skipped: 0 }),
    mcp: snap({ servers: [], unparsed: [] }),
    findings: snap(null),
    tokensSource: snap(null),
    packages: {} as PackageChecker,
    orchestratorDir: ORCH,
    terminals: [],
    fleet: { maxBackground: 4, busy: false },
    limits: { fiveHour: null, sevenDay: null, readAt: null },
    pause: { paused: false, window: null, usedPercent: null, resetsAt: null, resumed: false },
    settings: { values: { pauseAtFiveHour: 100, pauseAtWeek: 100, continueAfterLimit: 'on' }, restartNeeded: [], specs: [] } as unknown as StateInputs['settings'],
    setup: null,
    checkup: null,
    tokens: null,
    guardrails: { file: '', max: 40, items: [] },
    operator: 'Ada',
    ...extra,
  } as StateInputs;
}

describe('the orchestrator at the plan limit', () => {
  const brief = { operator: 'Ada', roots: ['/code'], findingsDir: '/f', maxBackground: 4, cli: 'bulbboard', deliveryFlow: 'pull-request' as const };

  it('is told it need do nothing when the limit is used up: Bulbboard wakes it', () => {
    const text = instructions({ ...brief, continueAfterLimit: true }).replace(/\s+/g, ' ');
    assert.match(text, /When the plan limit is used up, you need not do anything: Bulbboard wakes you with "continue" once it resets\./);
    const off = instructions({ ...brief, continueAfterLimit: false }).replace(/\s+/g, ' ');
    assert.doesNotMatch(off, /Bulbboard wakes you/, 'not when the setting is off');
  });
});
