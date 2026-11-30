import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Repo } from '../src/sources/repos.ts';
import type { ReviewRecord } from '../src/review.ts';
import type { PackageChecker } from '../src/sources/packages.ts';
import { type SessionView, type StateInputs, buildState, sessionView } from '../src/state.ts';
import { workedIn } from '../src/parsers/agents.ts';
import { background } from './helpers.ts';

const REVIEWS = '/home/dev/.config/bulbboard/reviews';
const repo = (path: string): Repo =>
  ({ path, name: path.split('/').pop()!, root: path.split('/').slice(0, -1).join('/'), cloud: { git: false, npm: false }, git: null, gitError: null, origin: null, hasPackageJson: false, hasNodeModules: false }) as Repo;
const view = (name: string, cwd: string): SessionView =>
  sessionView(background({ id: name.slice(0, 8).padEnd(8, '0'), sessionId: `sid-${name}`, name, cwd, status: 'busy', state: 'working', activity: 'busy' }), { context: null, limit: null, apiError: null }, null);

function inputs(repos: Repo[], sessions: SessionView[], roots: string[] = ['/home/dev/Documents']): StateInputs {
  const snap = <T>(data: T) => ({ data, updatedAt: 1, attemptedAt: 1, error: null, running: false });
  return {
    roots,
    repos: snap(repos),
    hiddenRepos: [],
    sessions: snap({ sessions, skipped: 0 }),
    mcp: snap({ servers: [], unparsed: [] }),
    findings: snap(null),
    tokensSource: snap(null),
    packages: { status: () => null, queue: { running: 0, queued: 0 } } as unknown as PackageChecker,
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
    reviews: { dir: REVIEWS, files: [], catalog: null },
    operator: 'Ada',
  } as StateInputs;
}

describe('a session in the folder above its repo', () => {
  const adaLabs = repo('/home/dev/Documents/ada-labs/ada-labs');

  it('lands on the one repo below, marked, and is not outside', () => {
    const state = buildState(inputs([adaLabs], [view('up', '/home/dev/Documents/ada-labs'), view('in', '/home/dev/Documents/ada-labs/ada-labs')]));
    assert.deepEqual(state.outsideSessions, []);
    const sessions = state.repos[0]!.sessions;
    assert.deepEqual(sessions.map((s) => [s.name, s.inParentFolder ?? false]).sort(), [['in', false], ['up', true]]);
  });

  it('stays outside when two repos sit below, and in a scan root', () => {
    const two = [repo('/home/dev/Documents/pair/a'), repo('/home/dev/Documents/pair/b'), repo('/home/dev/Documents/solo-parent/x')];
    const state = buildState(inputs(two, [view('pair', '/home/dev/Documents/pair'), view('root', '/home/dev/Documents'), view('empty', '/home/dev/Documents/nothing')]));
    assert.deepEqual(state.outsideSessions.map((s) => s.name).sort(), ['empty', 'pair', 'root']);
    assert.ok(state.repos.every((r) => r.sessions.length === 0));
  });

  it('does not change the shared session objects', () => {
    const up = view('up', '/home/dev/Documents/ada-labs');
    buildState(inputs([adaLabs], [up]));
    assert.equal(up.inParentFolder, undefined);
  });
});

describe('review sessions', () => {
  it('are not outside sessions; they are listed apart, with their needs labelled "review"', () => {
    const waiting = { ...view('rev', `${REVIEWS}/r1`), activity: 'waiting' as const, status: 'waiting', fresh: false };
    const folder = view('legacy', REVIEWS);
    const loose = view('loose', '/home/dev/elsewhere');
    const state = buildState(inputs([], [waiting, folder, loose]));
    assert.deepEqual(state.outsideSessions.map((s) => s.name), ['loose']);
    assert.deepEqual(state.reviewSessions.map((s) => s.name).sort(), ['legacy', 'rev']);
    const need = state.needsYou.find((n) => n.kind === 'waiting');
    assert.equal(need?.kind === 'waiting' && need.where, 'review');
  });

  it('are told as the send lock tells them: by the folder a link leads to, and by their record', () => {
    const REAL = '/private/home/dev/.config/bulbboard/reviews';
    const record = { id: '2026-11-12-named', title: 't', createdAt: 1, target: {}, seats: [], session: { name: 'named-rev', id: 'cc000001' }, status: 'started', error: null } as unknown as ReviewRecord;
    const base = inputs([], [view('linked', `${REAL}/r3`), view('named-rev', '/home/dev/elsewhere'), view('loose', '/home/dev/loose')]);
    const state = buildState({
      ...base,
      reviews: { dir: REVIEWS, roots: [REVIEWS, REAL], files: [{ record, result: null, resultProblem: null }], catalog: null },
    } as StateInputs);
    assert.deepEqual(state.reviewSessions.map((s) => s.name).sort(), ['linked', 'named-rev']);
    assert.deepEqual(state.outsideSessions.map((s) => s.name), ['loose']);
    assert.deepEqual(state.tasks.unplanned.map((u) => u.name), ['loose'], 'neither is offered as a task of the plan');
  });

  it('are only listed while live', () => {
    const stopped = { ...view('done', `${REVIEWS}/r2`), live: false };
    const state = buildState(inputs([], [stopped]));
    assert.deepEqual(state.reviewSessions, []);
    assert.deepEqual(state.outsideSessions, []);
  });
});

describe('the orchestrator after a Stop and Wake', () => {
  const ORCH = '/home/dev/.config/bulbboard/orchestrator';
  const at = (s: SessionView, startedAt: number, live = true): SessionView => ({ ...s, startedAt, live, pid: live ? s.pid : null });

  it('is recognized by its folder, under the new id and the name Claude Code generated', () => {
    // Claude Code 2.1.3xx: the woken conversation runs under a new id, and its name follows the title
    // Claude Code generates from the conversation, not the -n bulbboard-orchestrator it started with.
    const old = at(view('bulbboard-orchestrator', ORCH), 1, false);
    const woken = at(view('auto-open-browser-port-fallback', ORCH), 2);
    const worker = view('worker', '/home/dev/elsewhere');
    const state = buildState(inputs([], [old, woken, worker]));
    assert.equal(state.orchestrator.session?.sessionId, woken.sessionId);
    assert.deepEqual(state.outsideSessions.map((s) => s.name), ['worker'], 'not an outside session');
    assert.equal(state.fleet.liveBackground, 1, 'not counted as a worker');
  });

  it('of two live ones in its folder, is the one started last', () => {
    const first = at(view('auto-open-browser-port-fallback', ORCH), 1);
    const second = at(view('bulbboard-orchestrator', ORCH), 2);
    assert.equal(buildState(inputs([], [second, first])).orchestrator.session?.sessionId, second.sessionId);
    assert.equal(buildState(inputs([], [first, second])).orchestrator.session?.sessionId, second.sessionId);
  });

  it('is never a session in your own terminal there', () => {
    const own = { ...view('bulbboard-orchestrator', ORCH), kind: 'interactive' as const, id: null };
    assert.equal(buildState(inputs([], [own])).orchestrator.session, null);
  });
});

// Claude Code 2.1.331: `claude agents --json` lists a live session started with `-w` in its worktree, and the same
// session once stopped (--all) in the folder it was started from (here another worktree of the repo), with no pid.
describe('a stopped session started with -w', () => {
  const app = repo('/home/dev/Documents/app');
  const started = '/home/dev/Documents/app/.claude/worktrees/launch';
  const worktree = '/home/dev/Documents/app/.claude/worktrees/probe';
  const stopped = background({ id: 'ab5d2e91', sessionId: 'sid-probe', name: 'probe', cwd: started, status: 'stopped', state: 'stopped', activity: 'stopped', live: false, pid: null });

  it('is placed in the worktree it worked in, from the last folder its transcript names', () => {
    const cases: Array<[string, Parameters<typeof workedIn>[0], string | null, string]> = [
      ['stopped, the transcript names its worktree', stopped, worktree, worktree],
      ['stopped, the worktree with a trailing slash', stopped, `${worktree}/`, worktree],
      ['stopped, no transcript', stopped, null, started],
      ['stopped, the folder it was listed in', stopped, started, started],
      ['stopped, a folder that is no worktree', stopped, '/home/dev/Documents/other', started],
      ['live: claude agents has it right', { ...stopped, live: true, pid: 7 }, worktree, started],
      ['in a terminal', { ...stopped, kind: 'interactive' }, worktree, started],
    ];
    for (const [name, session, seen, expected] of cases) assert.equal(workedIn(session, seen), expected, name);
    const placed = sessionView({ ...stopped, cwd: workedIn(stopped, worktree) }, { context: null, limit: null, apiError: null }, null);
    assert.equal(placed.cwd, worktree, 'the view, which the page and the CLI read, carries it');
    const state = buildState(inputs([app], [placed]));
    assert.deepEqual(state.repos[0]!.sessions.map((s) => [s.name, s.cwd]), [['probe', worktree]], 'on the board, in its repo');
  });
});
