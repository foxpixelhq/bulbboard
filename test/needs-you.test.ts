// What buildState puts on the "needs you" list and in the repo and session lists. Each case closes a
// gap that scripts/mutation-check.ts found: the code could be changed there and no test noticed.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Session } from '../src/parsers/agents.ts';
import type { Repo } from '../src/sources/repos.ts';
import type { PackageChecker } from '../src/sources/packages.ts';
import { type Need, type NeedWeight, type SessionView, type StateInputs, buildState, needWeight, sessionView } from '../src/state.ts';
import type { TranscriptReading } from '../src/transcripts.ts';
import { background } from './helpers.ts';

const ORCHESTRATOR = '/home/dev/.config/bulbboard/orchestrator';
const NO_READING: TranscriptReading = { context: null, limit: null, apiError: null };
const repo = (path: string, extra: Partial<Repo> = {}): Repo =>
  ({
    path,
    name: path.split('/').pop()!,
    root: '/home/dev/Documents',
    cloud: { git: false, npm: false },
    git: null,
    gitError: null,
    origin: null,
    hasPackageJson: false,
    hasNodeModules: false,
    ...extra,
  }) as Repo;
const view = (extra: Partial<Session>, transcript: TranscriptReading = NO_READING): SessionView =>
  sessionView(background({ id: 'aaaaaaaa', sessionId: 'sid-1', name: 'worker', cwd: '/home/dev/Documents/api', ...extra }), transcript, null);

function inputs(over: Partial<Omit<StateInputs, 'sessions' | 'repos'>> & { sessions?: SessionView[]; repos?: Repo[] } = {}): StateInputs {
  const snap = <T>(data: T) => ({ data, updatedAt: 1, attemptedAt: 1, error: null, running: false });
  const { sessions = [], repos = [repo('/home/dev/Documents/api')], ...rest } = over;
  return {
    roots: ['/home/dev/Documents'],
    repos: snap(repos),
    hiddenRepos: [],
    sessions: snap({ sessions, skipped: 0 }),
    mcp: snap({ servers: [], unparsed: [] }),
    findings: snap(null),
    tokensSource: snap(null),
    packages: { status: () => null, queue: { running: 0, queued: 0 } } as unknown as PackageChecker,
    orchestratorDir: ORCHESTRATOR,
    terminals: [],
    fleet: { maxBackground: 4, busy: false },
    limits: { fiveHour: null, sevenDay: null, readAt: null },
    pause: { paused: false, window: null, usedPercent: null, resetsAt: null, resumed: false },
    settings: { values: { pauseAtFiveHour: 90, pauseAtWeek: 85 }, restartNeeded: [], specs: [] } as unknown as StateInputs['settings'],
    setup: null,
    checkup: null,
    tokens: null,
    guardrails: { file: '', max: 40, items: [] },
    operator: 'Ada',
    ...rest,
  } as StateInputs;
}

const waiting = (extra: Partial<Session> = {}, transcript = NO_READING) =>
  view({ status: 'idle', state: 'blocked', activity: 'waiting', ...extra }, transcript);
const kinds = (state: ReturnType<typeof buildState>) => state.needsYou.map((n) => n.kind);

describe('sessionView', () => {
  it('reports a plan limit or an API error, never both', () => {
    const both = { context: null, limit: { text: 'limit', window: 'five_hour', resetsAt: null, at: null }, apiError: { text: 'error', error: 'server_error', at: null } };
    const s = waiting({}, both);
    assert.equal(s.activity, 'limited');
    assert.notEqual(s.limit, null);
    assert.equal(s.apiError, null, 'the limit explains the stop; the error is not reported beside it');
  });

  it('calls only a background session that has not replied "fresh"', () => {
    const interactive = view({ kind: 'interactive', id: null, status: 'waiting', state: null, activity: 'waiting' });
    assert.equal(interactive.fresh, false, 'a session in a terminal of its own waits on a prompt');
    assert.equal(waiting().fresh, true);
  });
});

describe('who is waiting for you', () => {
  it('names a background session by its id and one in a terminal by none', () => {
    const replied: TranscriptReading = { ...NO_READING, context: { model: null, effort: null, tokens: 1, at: 1 } };
    const terminal = view({ kind: 'interactive', id: null, sessionId: 'sid-2', name: 'terminal', status: 'waiting', state: null, activity: 'waiting' }, replied);
    const state = buildState(inputs({ sessions: [waiting({}, replied), terminal] }));
    const needs = state.needsYou.filter((n) => n.kind === 'waiting');
    assert.deepEqual(needs.map((n) => n.kind === 'waiting' && [n.name, n.id]), [['worker', 'aaaaaaaa'], ['terminal', null]]);
  });

  // A worker that ended its turn with a question or a wait and shows no dialog waits on the orchestrator first
  // (src/workerAsks.ts): only a dialog, a startup dialog, a session nobody routes and a question passed on are calls.
  it('leaves a worker that waits on the orchestrator out of Calls for you, and keeps the person\'s', () => {
    const replied: TranscriptReading = { ...NO_READING, context: { model: null, effort: null, tokens: 1, at: 1 } };
    const routed = (askedTo: SessionView['askedTo'], extra: Partial<SessionView> = {}) => ({ ...waiting({}, replied), askedTo, ...extra });
    const dialog = { ...view({ id: 'dddddddd', sessionId: 'sid-d', name: 'dialog', status: 'waiting', state: 'blocked', activity: 'waiting', waitingFor: 'permission prompt' }, replied), askedTo: null };
    assert.equal(waiting({}, { ...replied, lastLine: 'Waiting for the rebase.' }).lastLine, 'Waiting for the rebase.', 'the last line of its reply travels with the view, for the notice to the orchestrator');
    const names = (list: SessionView[]) => buildState(inputs({ sessions: list })).needsYou.flatMap((n) => (n.kind === 'waiting' ? [[n.name, n.asked, n.question ?? null]] : []));
    assert.deepEqual(names([routed('orchestrator')]), [], 'asked, routed to the orchestrator: no call');
    assert.deepEqual(names([routed('orchestrator'), dialog]), [['dialog', false, null]], 'a permission prompt is the person\'s all the same');
    assert.deepEqual(names([routed('person')]), [['worker', true, null]]);
    assert.deepEqual(names([routed(undefined)]), [['worker', true, null]], 'a read nobody routed is the person\'s');
    assert.deepEqual(names([routed('person', { passedQuestion: 'Push it?' })]), [['worker', true, 'Push it?']], 'passed on by the orchestrator');
    const state = buildState(inputs({ sessions: [routed('orchestrator')] }));
    assert.equal(state.needsYou.some((n) => n.kind === 'waiting'), false);
    assert.equal(state.repos.flatMap((r) => r.sessions).find((s) => s.sessionId === 'sid-1')?.askedTo, 'orchestrator', 'the page still sees whom it waits on');
  });

  it('does not count a fresh orchestrator, waiting for its first request, as a hold-up', () => {
    const orchestrator = waiting({ cwd: ORCHESTRATOR, name: 'bulbboard-orchestrator', sessionId: 'sid-orch' });
    assert.equal(orchestrator.fresh, true);
    assert.deepEqual(kinds(buildState(inputs({ sessions: [orchestrator] }))), []);
  });

  it('puts an orchestrator that outlived the login in Calls for you with its id, and leaves a worker that did to its own line', () => {
    const orchestrator = { ...view({ id: 'orchorch', cwd: ORCHESTRATOR, name: 'bulbboard-orchestrator', sessionId: 'sid-orch', status: 'busy', state: 'working', activity: 'busy' }), outlived: { why: 'orphaned' as const } };
    const worker = { ...view({ id: 'wwwwwwww', sessionId: 'sid-w' }), outlived: { why: 'before-login' as const } };
    const state = buildState(inputs({ sessions: [orchestrator, worker] }));
    assert.deepEqual(
      state.needsYou.filter((n) => n.kind === 'outlived'),
      [{ kind: 'outlived', sessionId: 'sid-orch', id: 'orchorch', name: 'Orchestrator', why: 'orphaned', weight: 'blocking' }],
    );
    const stopped = { ...orchestrator, live: false };
    assert.deepEqual(kinds(buildState(inputs({ sessions: [stopped] }))), [], 'a stopped orchestrator has nothing to restart');
    assert.deepEqual(kinds(buildState(inputs({ sessions: [{ ...orchestrator, outlived: null }] }))), [], 'one under this login is no hold-up');
  });

  it('leaves the outlived check out of the checkup entry: the orchestrator has its own, a worker its line', () => {
    const checkup = { version: '2.1.325', checkedAt: 1, agent: 'claude', checks: [{ surface: 'Background sessions run under this login', ok: false, detail: 'x' }] } as unknown as StateInputs['checkup'];
    assert.deepEqual(kinds(buildState(inputs({ checkup }))), []);
  });

  it('counts a conversation open twice once, and ignores a stopped copy', () => {
    const live = view({ id: 'aaaaaaaa', sessionId: 'same', status: 'busy', state: null, activity: 'busy' });
    const other = view({ id: 'bbbbbbbb', sessionId: 'same', status: 'busy', state: null, activity: 'busy' });
    const stopped = view({ id: 'cccccccc', sessionId: 'same', pid: null, live: false, status: 'stopped', state: 'done', activity: 'stopped' });
    assert.equal(stopped.live, false);
    assert.deepEqual(buildState(inputs({ sessions: [live, stopped] })).duplicates, [], 'a stopped copy is not a second session');
    assert.deepEqual(buildState(inputs({ sessions: [live, other] })).duplicates, ['same']);
  });
});

describe('the other things that need you', () => {
  const resumed = { paused: false, window: 'fiveHour' as const, usedPercent: 91, resetsAt: 1_900_000_000_000, resumed: true };

  it('asks about a pause, but not one you resumed', () => {
    assert.deepEqual(kinds(buildState(inputs({ pause: resumed }))), []);
    assert.deepEqual(kinds(buildState(inputs({ pause: { ...resumed, paused: true, resumed: false } }))), ['paused']);
  });

  it('lists an orchestrator that did not hand off in time, and not one asked a moment ago', () => {
    const ask = { sessionId: 'o-1', id: 'ooooooo1', at: 1_900_000_000_000, contextTokens: 412_000, by: 'limit' as const };
    const fresh = buildState(inputs({ handoff: { limit: 300_000, asked: { ...ask, overdue: false }, waiting: false, recent: [] } }));
    assert.deepEqual(kinds(fresh), []);
    const late = buildState(inputs({ handoff: { limit: 300_000, asked: { ...ask, overdue: true }, waiting: false, recent: [] } }));
    assert.deepEqual(late.needsYou, [{ kind: 'handoff-overdue', askedAt: ask.at, contextTokens: 412_000, by: 'limit', weight: 'blocking' }]);
  });

  it('counts only new findings', () => {
    const finding = (status: string) => ({ file: `${status}.json`, status, evidence: 'proof' });
    const findings = { data: { dir: '/f', exists: true, findings: [finding('new'), finding('accepted'), finding('done')], invalid: [] }, updatedAt: 1, attemptedAt: 1, error: null, running: false };
    const needs = buildState(inputs({ findings: findings as never })).needsYou;
    assert.deepEqual(needs, [{ kind: 'findings', count: 1, weight: 'informational' }]);
  });

  it('lists an MCP server that failed, and not one that works or is only not signed in (calm, docs/design-system.md)', () => {
    const server = (name: string, health: string) => ({ name, target: 't', transport: 'http', origin: 'local', health, statusText: health, npmPackage: null });
    const servers = [server('a', 'connected'), server('b', 'needs-auth'), server('c', 'failed'), server('d', 'unknown')];
    const mcp = { data: { servers, unparsed: [] }, updatedAt: 1, attemptedAt: 1, error: null, running: false };
    const needs = buildState(inputs({ mcp: mcp as never })).needsYou;
    assert.deepEqual(needs, [{ kind: 'mcp', name: 'c', health: 'failed', weight: 'informational' }]);
  });

  it('passes the items of modules on, in their place', () => {
    const need = { kind: 'module' as const, module: 'tally', moduleName: 'Tally', key: 'k', title: '2 entries to review', detail: null, link: null };
    const finding = { file: 'new.json', status: 'new', evidence: 'proof' };
    const findings = { data: { dir: '/f', exists: true, findings: [finding], invalid: [] }, updatedAt: 1, attemptedAt: 1, error: null, running: false };
    const needs = buildState(inputs({ moduleNeeds: [need], findings: findings as never })).needsYou;
    assert.deepEqual(needs, [{ kind: 'findings', count: 1, weight: 'informational' }, { ...need, weight: 'blocking' }]);
  });

  it('asks you to accept task proposals: one entry with the count and the newest, none when nothing is proposed', () => {
    const task = (id: string, state: string, addedAt: number, addedBy: unknown, title = id) => ({ id, title, note: '', state, order: 1, addedAt, addedBy, changes: [], worker: null, sessionId: null, repo: null, model: null, effort: null, branch: null, release: null, startedAt: null, finishedAt: null });
    const tasks = [
      task('t1', 'next', 5, null),
      task('t2', 'proposed', 10, { kind: 'session', sessionId: 'abcdef123456', name: 'w5' }, 'Old idea'),
      task('t3', 'proposed', 30, { kind: 'session', sessionId: 'abcdef123456', name: null }, 'Newest `idea`'),
      task('t4', 'dropped', 40, null),
    ];
    const needs = buildState(inputs({ tasks: tasks as never })).needsYou;
    assert.deepEqual(needs, [{ kind: 'task-proposals', count: 2, newest: { id: 't3', title: 'Newest `idea`', by: 'session abcdef12' }, weight: 'blocking' }]);
    assert.deepEqual(kinds(buildState(inputs({ tasks: [tasks[0]!, tasks[3]!] as never }))), []);
  });

  it('asks you to approve guardrails that are not approved and not retired', () => {
    const guardrail = (approved: boolean, retiredAt: number | null) => ({ id: 'x', repo: null, promoted: false, approved, retiredAt });
    const guardrails = { file: '', max: 40, items: [guardrail(false, null), guardrail(false, 5), guardrail(true, null)] };
    assert.deepEqual(buildState(inputs({ guardrails: guardrails as never })).needsYou, [{ kind: 'guardrails', count: 1, weight: 'informational' }]);
    // A repo guardrail the orchestrator made active waits for no tap: the Inbox line never comes from it.
    const auto = { file: '', max: 40, items: [{ id: 'r', repo: '/r', promoted: false, approved: false, autoActive: true, retiredAt: null }] };
    assert.deepEqual(buildState(inputs({ guardrails: auto as never })).needsYou, []);
    // Nor does a worker's proposal for one repo (it waits in Agent notes); one promoted to every session does.
    const own = { id: 'o', repo: '/r', promoted: false, approved: false, retiredAt: null };
    assert.deepEqual(buildState(inputs({ guardrails: { file: '', max: 40, items: [own] } as never })).needsYou, []);
    assert.deepEqual(buildState(inputs({ guardrails: { file: '', max: 40, items: [own, { ...own, id: 'p', promoted: true }] } as never })).needsYou, [{ kind: 'guardrails', count: 1, weight: 'informational' }]);
  });

  it('asks for the first cleanup once, and shows kept sessions only while cleanup is on', () => {
    const cleanup = { enabled: true, confirmed: false, pending: 3, afterDays: 3, keepPerRepo: 10, maxPerRun: 5, kept: [] };
    assert.deepEqual(kinds(buildState(inputs({ cleanup: cleanup as never }))), ['cleanup']);
    assert.deepEqual(kinds(buildState(inputs({ cleanup: { ...cleanup, confirmed: true } as never }))), [], 'asked once');
    const kept = [{ id: 'dddddddd', name: 'old', reason: 'unpushed work' }];
    assert.deepEqual(kinds(buildState(inputs({ cleanup: { ...cleanup, enabled: false, kept } as never }))), []);
    assert.deepEqual(kinds(buildState(inputs({ cleanup: { ...cleanup, confirmed: true, kept } as never }))), ['cleanup-kept']);
    // The archive's OK is its own question: asked also while the cleanup is off.
    const archive = { pending: { folders: 2, bytes: 5 } };
    assert.deepEqual(kinds(buildState(inputs({ cleanup: { ...cleanup, enabled: false, archive } as never }))), ['archive-prune']);
    assert.deepEqual(kinds(buildState(inputs({ cleanup: { ...cleanup, confirmed: true, archive: { pending: null } } as never }))), []);
  });
});

describe('the weight of a need', () => {
  // One sample per kind, typed so a new kind cannot be left out: whether it blocks is decided once, here and in needWeight.
  const samples: Record<Need['kind'], [Need, NeedWeight]> = {
    waiting: [{ kind: 'waiting', sessionId: 's', id: null, name: 'w', where: 'api', fresh: false, asked: false }, 'blocking'],
    duplicate: [{ kind: 'duplicate', sessionId: 's', name: 'w', count: 2 }, 'blocking'],
    outlived: [{ kind: 'outlived', sessionId: 's', id: 'i', name: 'Orchestrator', why: 'orphaned' }, 'blocking'],
    paused: [{ kind: 'paused', usedPercent: 91, window: 'fiveHour', resetsAt: 1 }, 'blocking'],
    'limit-continue': [{ kind: 'limit-continue', id: 'i', sessionId: 's', name: 'w', window: null, resetsAt: 1 }, 'blocking'],
    'handoff-overdue': [{ kind: 'handoff-overdue', askedAt: 1, contextTokens: null, by: 'limit' }, 'blocking'],
    queued: [{ kind: 'queued', names: ['a'], why: 'no room' }, 'informational'],
    findings: [{ kind: 'findings', count: 1 }, 'informational'],
    'task-proposals': [{ kind: 'task-proposals', count: 1, newest: { id: 't1', title: 't', by: null } }, 'blocking'],
    mcp: [{ kind: 'mcp', name: 'm', health: 'failed' }, 'informational'],
    'tabs-unreadable': [{ kind: 'tabs-unreadable', savedAt: null, setAside: '/x' }, 'blocking'],
    module: [{ kind: 'module', module: 'm', moduleName: 'M', key: 'k', title: 't', detail: null, link: null }, 'blocking'],
    checkup: [{ kind: 'checkup', version: null, failed: ['x'] }, 'blocking'],
    'claude-old': [{ kind: 'claude-old', version: '2.0.0', minimum: '2.1.0' }, 'informational'],
    'agent-view-off': [{ kind: 'agent-view-off', detail: 'd' }, 'blocking'],
    untrusted: [{ kind: 'untrusted', folders: [] }, 'blocking'],
    guardrails: [{ kind: 'guardrails', count: 1 }, 'informational'],
    'review-rejected': [{ kind: 'review-rejected', count: 1, newest: { id: 'r', title: 't', verdict: 'changes-required', must: 0 } }, 'informational'],
    cleanup: [{ kind: 'cleanup', count: 1, afterDays: 3, keepPerRepo: 10, maxPerRun: 5 }, 'blocking'],
    'cleanup-kept': [{ kind: 'cleanup-kept', sessions: [] }, 'informational'],
    'archive-prune': [{ kind: 'archive-prune', folders: 1, bytes: 1 }, 'blocking'],
    'folder-access': [{ kind: 'folder-access', folders: [], sessions: [], probe: null, version: null }, 'blocking'],
  };

  it('weighs each kind of need once: only what the person must move blocks; notices and what agents work on do not', () => {
    for (const [kind, [need, weight]] of Object.entries(samples)) assert.equal(needWeight(need), weight, kind);
    assert.equal(needWeight({ ...(samples.waiting[0] as Extract<Need, { kind: 'waiting' }>), fresh: true }), 'informational', 'a session that has not got its task yet is no hold-up');
  });

  it('puts the weight on every need the state lists, the one the Inbox, its badge and the briefing read', () => {
    const tasks = [{ id: 't1', title: 't', note: '', state: 'proposed', order: 1, addedAt: 1, addedBy: null, changes: [], worker: null, sessionId: null, repo: null, model: null, effort: null, branch: null, release: null, startedAt: null, finishedAt: null }];
    const fresh = waiting();
    const state = buildState(
      inputs({
        sessions: [waiting({ sessionId: 'sid-2', id: 'bbbbbbbb' }, { ...NO_READING, context: { model: null, effort: null, tokens: 1, at: 1 } }), fresh],
        tasks: tasks as never,
        guardrails: { file: '', max: 40, items: [{ id: 'x', repo: null, promoted: false, approved: false, retiredAt: null }] } as never,
        cleanup: { enabled: true, confirmed: true, pending: 0, afterDays: 3, keepPerRepo: 10, maxPerRun: 5, kept: [{ id: 'dddddddd', name: 'old', reason: 'unpushed work' }] } as never,
      }),
    );
    assert.deepEqual(
      state.needsYou.map((n) => [n.kind, n.kind === 'waiting' ? n.fresh : null, n.weight]),
      [
        ['waiting', false, 'blocking'],
        ['waiting', true, 'informational'],
        ['task-proposals', null, 'blocking'],
        ['guardrails', null, 'informational'],
        ['cleanup-kept', null, 'informational'],
      ],
    );
  });
});

describe('warnings', () => {
  it('say nothing when no session entry was set aside, and count them when some were', () => {
    assert.deepEqual(buildState(inputs()).warnings, []);
    const some = inputs();
    some.sessions = { ...some.sessions, data: { sessions: [], skipped: 2 } };
    assert.deepEqual(buildState(some).warnings, ['2 session entries had no id or folder and are not shown.']);
  });
});

describe('the lists of sessions and repos', () => {
  it('lists live sessions before stopped ones in a repo', () => {
    const stopped = view({ id: 'cccccccc', sessionId: 'sid-stopped', name: 'stopped', pid: null, live: false, status: 'stopped', state: 'done', activity: 'stopped' });
    const live = view({ id: 'aaaaaaaa', sessionId: 'sid-live', name: 'live', status: 'busy', state: null, activity: 'busy' });
    const names = buildState(inputs({ sessions: [stopped, live] })).repos[0]!.sessions.map((s) => s.name);
    assert.deepEqual(names, ['live', 'stopped']);
  });

  it('leaves stopped sessions outside every repo off the list', () => {
    const stopped = view({ id: 'cccccccc', sessionId: 'sid-stopped', cwd: '/elsewhere', pid: null, live: false, status: 'stopped', state: 'done', activity: 'stopped' });
    const live = view({ id: 'aaaaaaaa', sessionId: 'sid-live', name: 'live', cwd: '/elsewhere', status: 'busy', state: null, activity: 'busy' });
    assert.deepEqual(buildState(inputs({ sessions: [stopped, live] })).outsideSessions.map((s) => s.name), ['live']);
  });

  it('marks the hidden repos and asks for packages only where there is a package.json', () => {
    const asked: string[] = [];
    const packages = { status: (p: string) => (asked.push(p), { check: null, pending: false }), queue: { running: 0, queued: 0 } } as unknown as PackageChecker;
    const repos = [repo('/home/dev/Documents/api', { hasPackageJson: true }), repo('/home/dev/Documents/docs')];
    const state = buildState(inputs({ repos, packages, hiddenRepos: ['/home/dev/Documents/docs'] }));
    assert.deepEqual(state.repos.map((r) => [r.name, r.hidden, r.packages === null]), [['api', false, false], ['docs', true, true]]);
    assert.deepEqual(asked, ['/home/dev/Documents/api']);
  });

  it('shows the pause line of each window from the settings next to the limits', () => {
    assert.deepEqual(buildState(inputs()).limits.pauseAt, { fiveHour: 90, sevenDay: 85 });
  });
});
