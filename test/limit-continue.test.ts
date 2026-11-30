import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ActionResult } from '../src/control.ts';
import { CONTINUE_TEXT, type ContinueRun, LimitContinue } from '../src/limitContinue.ts';
import { SETTINGS } from '../src/settings.ts';
import type { PackageChecker } from '../src/sources/packages.ts';
import { type SessionView, type StateInputs, buildState } from '../src/state.ts';
import type { LimitHit } from '../src/transcripts.ts';
import { background } from './helpers.ts';

// Seen once: the 5-hour limit stopped the orchestrator and its workers at 00:10; it reset at 00:30
// and nothing woke them until morning.
const RESET = Date.parse('2026-11-10T23:30:00Z');
const HIT: LimitHit = { text: "You've hit your 5-hour limit · resets 12:30am (Europe/Warsaw)", window: 'five_hour', resetsAt: RESET, at: Date.parse('2026-11-10T23:10:00Z') };

function view(extra: Partial<SessionView>): SessionView {
  return {
    ...background({ status: 'idle', state: 'blocked', activity: 'limited', ...extra }),
    context: null,
    waitingOn: null,
    fresh: false,
    asked: false,
    limit: HIT,
    apiError: null,
    keepsAwake: false,
    ...extra,
  } as SessionView;
}

const ORCH = '/home/dev/.config/bulbboard/orchestrator';

/**
 * A LimitContinue over `list` at `clock.now`. `answers` decides what each send returns by session id;
 * every wait moves the clock and is recorded.
 */
function setup(list: SessionView[], options: { enabled?: () => boolean; answers?: Record<string, ActionResult> } = {}) {
  const clock = { now: RESET + 61_000 };
  const sent: Array<{ id: string; text: string; at: number }> = [];
  const waits: number[] = [];
  const logs: string[] = [];
  const runs: ContinueRun[] = [];
  const watcher = new LimitContinue({
    enabled: options.enabled ?? (() => true),
    sessions: () => list,
    isOrchestrator: (s) => s.cwd === ORCH,
    send: async (id, text) => {
      sent.push({ id, text, at: clock.now });
      return options.answers?.[id] ?? { ok: true, message: `Sent to ${id}.`, id };
    },
    log: (line) => void logs.push(line),
    onRun: (run) => void runs.push(run),
    now: () => clock.now,
    wait: async (ms) => {
      waits.push(ms);
      clock.now += ms;
    },
  });
  return { watcher, clock, sent, waits, logs, runs };
}

describe('LimitContinue: after the plan limit resets', () => {
  it('sends "continue" to the orchestrator first, then to each worker, one at a time with a gap', async () => {
    const list = [
      view({ id: 'aaaaaaa1', name: 'app-fix', sessionId: 's-1' }),
      view({ id: 'ooooooo1', name: 'bulbboard-orchestrator', cwd: ORCH, sessionId: 's-o' }),
      view({ id: 'aaaaaaa2', name: 'api-docs', sessionId: 's-2' }),
    ];
    const { watcher, sent, waits, logs, runs } = setup(list);
    await watcher.check();
    assert.equal(CONTINUE_TEXT, 'continue');
    assert.deepEqual(sent.map((s) => [s.id, s.text]), [
      ['ooooooo1', 'continue'],
      ['aaaaaaa1', 'continue'],
      ['aaaaaaa2', 'continue'],
    ]);
    assert.deepEqual(waits, [20_000, 20_000], 'a gap between two sessions, none before the first');
    assert.equal(runs.length, 1);
    assert.deepEqual(runs[0]!.outcomes.map((o) => [o.name, o.ok]), [
      ['bulbboard-orchestrator', true],
      ['app-fix', true],
      ['api-docs', true],
    ]);
    assert.equal(runs[0]!.resetAt, RESET);
    assert.equal(logs.length, 3, logs.join('\n'));
    assert.match(logs[0]!, /^\S+ \[limit\] sent "continue" to bulbboard-orchestrator \(ooooooo1\): the 5-hour limit reset at /);
  });

  it('waits a minute past the reset time, and does nothing before', async () => {
    const { watcher, clock, sent } = setup([view({ id: 'aaaaaaa1' })]);
    clock.now = RESET + 30_000;
    await watcher.check();
    assert.deepEqual(sent, []);
    clock.now = RESET + 60_000;
    await watcher.check();
    assert.equal(sent.length, 1);
  });

  it('sends once per stop at the limit, not on every read of the list', async () => {
    const { watcher, sent } = setup([view({ id: 'aaaaaaa1' })]);
    await watcher.check();
    await watcher.check();
    assert.equal(sent.length, 1);
  });

  it('runs one round at a time when the list is read again during the gap', async () => {
    const list = [view({ id: 'aaaaaaa1', sessionId: 's-1' }), view({ id: 'aaaaaaa2', sessionId: 's-2' })];
    const { watcher, sent } = setup(list);
    await Promise.all([watcher.check(), watcher.check()]);
    assert.deepEqual(sent.map((s) => s.id), ['aaaaaaa1', 'aaaaaaa2']);
  });

  it('leaves alone sessions not at the limit, a limit that has not reset, one with no reset time, and stopped ones', async () => {
    const list = [
      view({ id: 'aaaaaaa1', activity: 'idle', limit: null }),
      view({ id: 'aaaaaaa2', activity: 'waiting', status: 'waiting', waitingFor: 'permission prompt', limit: null }),
      view({ id: 'aaaaaaa3', limit: { ...HIT, resetsAt: RESET + 7 * 86_400_000, window: 'seven_day' } }),
      view({ id: 'aaaaaaa4', limit: { ...HIT, resetsAt: null } }),
      view({ id: 'aaaaaaa5', live: false, pid: null }),
      view({ id: 'ccccccc1', kind: 'interactive' }),
    ];
    const { watcher, sent, runs } = setup(list);
    await watcher.check();
    assert.deepEqual(sent, []);
    assert.deepEqual(runs, [], 'no round, no entry');
  });

  it('records a refusal (a dialog, a draft) without sending, and goes on with the next', async () => {
    const list = [view({ id: 'aaaaaaa1', name: 'one', sessionId: 's-1' }), view({ id: 'aaaaaaa2', name: 'two', sessionId: 's-2' })];
    const refused: ActionResult = { ok: false, code: 'busy', message: 'one has unsent text in its input field. Send or clear it in its terminal.' };
    const { watcher, sent, runs, logs } = setup(list, { answers: { aaaaaaa1: refused } });
    await watcher.check();
    assert.deepEqual(sent.map((s) => s.id), ['aaaaaaa1', 'aaaaaaa2'], 'asked for both; the refusal is the send’s own');
    assert.deepEqual(runs[0]!.outcomes.map((o) => [o.name, o.ok, o.message]), [
      ['one', false, refused.message],
      ['two', true, 'Sent to aaaaaaa2.'],
    ]);
    assert.match(logs[0]!, /\[limit\] did not send "continue" to one \(aaaaaaa1\): one has unsent text/);
    await watcher.check();
    assert.equal(sent.length, 2, 'not asked again for the same stop');
  });

  it('skips a session that moved on during the gap (someone typed into it, or it stopped)', async () => {
    const list = [view({ id: 'aaaaaaa1', sessionId: 's-1' }), view({ id: 'aaaaaaa2', sessionId: 's-2' })];
    const { watcher, sent } = setup(list);
    const first = watcher.check();
    list[1] = { ...list[1]!, activity: 'busy', limit: null };
    await first;
    assert.deepEqual(sent.map((s) => s.id), ['aaaaaaa1']);
  });

  it('does nothing while the setting is off, and stops a round when it is switched off', async () => {
    let on = false;
    const list = [view({ id: 'aaaaaaa1', sessionId: 's-1' }), view({ id: 'aaaaaaa2', sessionId: 's-2' })];
    const { watcher, sent } = setup(list, { enabled: () => on });
    await watcher.check();
    assert.equal(sent.length, 0);
    on = true;
    const round = watcher.check();
    on = false;
    await round;
    assert.deepEqual(sent.map((s) => s.id), ['aaaaaaa1'], 'the first went before the switch; the second is left');
  });

  it('reports each round once, with the reset it answers', async () => {
    const list = [view({ id: 'aaaaaaa1', sessionId: 's-1' })];
    const { watcher, clock, runs } = setup(list);
    await watcher.check();
    list[0] = view({ id: 'aaaaaaa1', sessionId: 's-1', limit: { ...HIT, at: HIT.at! + 1, resetsAt: RESET + 5 * 3_600_000 } });
    clock.now = RESET + 5 * 3_600_000 + 61_000;
    await watcher.check();
    assert.deepEqual(runs.map((r) => r.resetAt), [RESET, RESET + 5 * 3_600_000]);
  });
});

describe('the Activity entry', () => {
  function inputs(extra: Partial<StateInputs>): StateInputs {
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
      settings: settingsWith('on'),
      setup: null,
      checkup: null,
      tokens: null,
      guardrails: { file: '', max: 40, items: [] },
      operator: 'Ada',
      ...extra,
    } as StateInputs;
  }
  const settingsWith = (value: string) => ({ values: { pauseAtFiveHour: 90, pauseAtWeek: 90, continueAfterLimit: value }, restartNeeded: [], specs: [] }) as unknown as StateInputs['settings'];

  it('is a setting in the Limits group, on unless switched off', () => {
    const spec = SETTINGS.continueAfterLimit;
    assert.equal(spec.group, 'limits');
    assert.equal(spec.default, 'on');
    assert.deepEqual(spec.options.map((o) => o.value), ['on', 'off']);
  });
});
