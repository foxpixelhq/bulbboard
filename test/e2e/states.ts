// The demo states the page tests make (the demoState option, app.demo.useState): the demo's own machine
// (src/demo.ts) with what a test needs changed. Each builder starts from a fresh demoState(Date.now()); the page
// moves every time in it to its own clock (public/demo.js), so "waiting 10 min" stays true whenever a test runs.
import { type DemoState, demoState } from '../../src/demo.ts';
import type { Build } from '../../src/build.ts';
import { type Need, type SessionView, type WeighedNeed, needWeight } from '../../src/state.ts';
import type { Release } from '../../src/updates.ts';
import type { Task, TaskView } from '../../src/tasks.ts';
import type { TokenSignal, UsageView } from '../../src/tokenUse.ts';

export const MIN = 60_000;
export const HOUR = 3_600_000;

/** The demo with its setup guide finished, so nothing opens over the page. */
export function finishedGuide(state: DemoState = demoState(Date.now())): DemoState {
  state.guide = { auto: false, status: 'finished', tour: 'seen' };
  return state;
}

/** Needs as buildState lists them: each with its weight (needWeight), unless the test gave one. The weights themselves are tested in test/needs-you.test.ts. */
export const weigh = (needs: Array<Need | WeighedNeed>): WeighedNeed[] => needs.map((n) => ('weight' in n ? n : { ...n, weight: needWeight(n) }));

/** The demo with nothing in the Inbox but what a test adds: no call, finding, guardrail or review of its own. */
export function quietInbox(needs: Need[] = []): DemoState {
  const state = finishedGuide();
  state.needsYou = weigh(needs);
  state.findings = null;
  state.guardrails.items = [];
  state.reviews!.items = [];
  return state;
}

/** The demo's nothing-else-to-decide Inbox, with these guardrails: `proposed` ones wait, the others are in force. */
export function withGuardrails(approveAll: boolean): DemoState {
  const state = quietInbox();
  const base = demoState(Date.now()).guardrails.items[0]!;
  state.guardrails.items = [
    { ...base, id: 'g-active', rule: 'Always run the typecheck first', approved: true, retiredAt: null, repo: null },
    { ...base, id: 'g-wait-1', rule: 'Never edit the lockfile by hand', approved: approveAll, retiredAt: null, repo: null },
    { ...base, id: 'g-wait-2', rule: 'Ask before deleting a branch', approved: approveAll, retiredAt: null, repo: null },
  ];
  return state;
}

export const LEGAL_ID = '2026-11-17-legal-do-we-need-an-imprint';

/** The demo with a finished legal research first among its reviews: a question, a verdict with what is required and recommended. */
export function withLegalResearch(): DemoState {
  const state = finishedGuide();
  const items = state.reviews!.items;
  const analysis = items.find((r) => r.kind === 'analysis')!;
  const legal: typeof analysis = {
    ...analysis,
    id: LEGAL_ID,
    title: 'Do we need an imprint on the waitlist page?',
    kind: 'legal',
    seats: [{ role: 'legal-advisor', name: 'Legal advisor', model: 'opus' }],
    seenAt: null,
    challenge: false,
    result: { ...analysis.result!, verdict: 'changes-required', must: 1, should: 2, consider: 1, challenges: [] },
  };
  state.reviews!.items = [legal, ...items];
  state.orchestrator.session = null;
  return state;
}

/** A session of the demo's first repo, with these fields changed. */
export const session = (name: string, fields: Partial<SessionView> = {}): SessionView => {
  const base = demoState(Date.now()).repos[0]!.sessions[0]!;
  return { ...base, id: name.slice(0, 8), sessionId: `${name}-0000-4000-8000-000000000000`, name, live: true, activity: 'idle', fresh: false, waitingOn: null, limit: null, endedAtLimit: null, ...fields } as SessionView;
};

/** The demo machine with these sessions in its first repo and nowhere else. */
export function machine(sessions: SessionView[]): DemoState {
  const state = demoState(Date.now());
  for (const repo of state.repos) repo.sessions = [];
  state.repos[0]!.sessions = sessions;
  state.outsideSessions = [];
  state.reviewSessions = [];
  state.orchestrator.session = null;
  return state;
}

/** The page's clock for the orchestrator's tests: mid-afternoon, so that three hours back is still the same day. */
export const ORCH_NOW = new Date(2026, 10, 16, 14, 0).getTime();
export const ORCH_ID = '5e1f0a77';

/** The demo with the orchestrator working. */
export function orchestratorWorking(now = ORCH_NOW): DemoState {
  const state = demoState(now);
  state.orchestrator.session = { ...state.orchestrator.session!, status: 'busy', state: 'running', activity: 'busy' };
  return state;
}

/** The orchestrator started before the login it runs under (src/outlived.ts). */
export function orchestratorOutlived(): DemoState {
  const state = orchestratorWorking();
  state.orchestrator.session = { ...state.orchestrator.session!, outlived: { why: 'orphaned' as const } };
  return state;
}

export const STOREFRONT = '/Users/ada/code/storefront';
const TREE = `${STOREFRONT}/.claude/worktrees/checkout`;

/** The demo where storefront's two workers run: one in a worktree with two subagents and a shell, one in the repo with a subagent. */
export function withWork(): DemoState {
  const state = demoState(Date.now());
  const storefront = state.repos.find((r) => r.name === 'storefront')!;
  const [checkout, review] = storefront.sessions as [SessionView, SessionView];
  const at = state.generatedAt;
  Object.assign(checkout, {
    cwd: TREE,
    branch: 'worktree-checkout',
    work: {
      agents: [
        { id: 'a1', type: 'general-purpose', description: 'Fix the flaky refund test', startedAt: at - 28 * MIN - 40_000, tokens: 364_600 },
        { id: 'a2', type: 'Explore', description: 'Find the callers of charge()', startedAt: at - 90_000, tokens: 1_200 },
      ],
      shells: [{ taskId: 'bz1', command: 'npm run gate', startedAt: at - 5 * MIN }],
    },
  });
  Object.assign(review, { work: { agents: [{ id: 'a3', type: 'Plan', description: 'Plan the review', startedAt: at - MIN, tokens: 800 }], shells: [] } });
  return state;
}

/** The two workers of storefront in `state`: the one in the worktree first. */
export const storefrontWorkers = (state: DemoState) => state.repos.find((r) => r.name === 'storefront')!.sessions as [SessionView, SessionView];

/** Every worker of the demo: the repos' sessions and the ones outside them. */
export const workers = (state: DemoState): SessionView[] => [...state.repos.flatMap((r) => r.sessions), ...state.outsideSessions];
export const named = (state: DemoState, name: string): SessionView => workers(state).find((s) => s.name === name)!;
const repoOf = (state: DemoState, s: SessionView) => state.repos.find((r) => r.sessions.includes(s))?.name ?? s.cwd;

/**
 * Makes a live session a call for you: a permission prompt, a dialog or a question in its reply, since `ago` ms
 * before the state's own time. The page moves every time by its clock minus generatedAt (demo.js), so a time taken
 * from a later Date.now() would come out a few ms short: "waiting 9 min" for 10 on a busy machine.
 */
export function call(state: DemoState, name: string, kind: 'permission' | 'dialog' | 'question', ago: number): void {
  const s = named(state, name);
  Object.assign(s, {
    status: kind === 'question' ? 'idle' : 'waiting',
    state: 'blocked',
    activity: 'waiting',
    waitingFor: kind === 'permission' ? 'permission prompt' : kind === 'dialog' ? 'dialog open' : null,
    asked: kind === 'question',
    fresh: false,
    waitingOn: null,
    context: { ...(s.context ?? { model: 'claude-sonnet-5-5', effort: null, tokens: 1000 }), at: state.generatedAt - ago },
  });
  const had = state.needsYou.find((n) => n.kind === 'waiting' && n.sessionId === s.sessionId);
  const taskOf = had?.kind === 'waiting' ? had.task : undefined;
  state.needsYou = state.needsYou.filter((n) => n !== had);
  state.needsYou.unshift({ kind: 'waiting', sessionId: s.sessionId, id: s.id, name: s.name!, where: repoOf(state, s), fresh: false, asked: kind === 'question', weight: 'blocking', ...(taskOf ? { task: taskOf } : {}) });
}

/** A start waiting for room, as the start queue lists it. */
export const queued = (name: string): DemoState['fleet']['queue'][number] => ({ key: name, name, cwd: STOREFRONT, kind: 'start', queuedAt: Date.now() - MIN, fromPage: true, editable: true, editing: false, why: 'The Mac is busy.' });

/** One more live worker outside the repos, copied from `from`, in `activity`. */
export function extra(state: DemoState, from: string, name: string, activity: SessionView['activity']): void {
  const s = named(state, from);
  const id = `e${String(state.outsideSessions.length).padStart(7, '0')}`;
  state.outsideSessions.push({ ...s, id, sessionId: `${id}-0000-4000-8000-000000000000`, name, live: true, activity, status: activity, waitingOn: null, waitingFor: null });
}

/** The demo with no call at all: the one waiting session idle, its Calls for you entry gone. */
export function calm(): DemoState {
  const state = demoState(Date.now());
  for (const s of workers(state)) if (s.activity === 'waiting') Object.assign(s, { status: 'idle', state: 'done', activity: 'idle', waitingFor: null });
  state.needsYou = state.needsYou.filter((n) => n.kind !== 'waiting');
  return state;
}

/** Three calls: a permission prompt 10 min old (the oldest), a dialog 5 min old, a question 2 min old. */
export function threeCalls(): DemoState {
  const state = calm();
  // Not in age order, so only sorting puts the oldest first: Calls for you lists the last one called first.
  call(state, 'payments-idempotency', 'permission', 10 * MIN);
  call(state, 'design-tokens', 'question', 2 * MIN);
  call(state, 'storefront-checkout', 'dialog', 5 * MIN);
  const oldest = state.needsYou.find((n) => n.kind === 'waiting' && n.name === 'payments-idempotency')!;
  if (oldest.kind === 'waiting') oldest.task = { id: 't5', title: 'Idempotency keys for refunds' };
  return state;
}

/** A task as the board draws it, in progress by default. */
export const task = (id: string, title: string, extra: Partial<Task> = {}, view: Partial<TaskView> = {}): TaskView => ({
  id, title, note: '', state: 'in-progress', order: 1, worker: `w-${id}`, sessionId: null, repo: null, model: null, effort: null, branch: null, release: null,
  addedAt: Date.now(), startedAt: Date.now(), finishedAt: null, addedBy: null, changes: [], session: 'busy', steps: null, ...extra, ...view,
});

/** The demo with no call and the orchestrator live, working (or in `activity`), on this model and effort: what the rail shows of it. */
export function railOrchestrator(change: Partial<SessionView> = {}, model = 'claude-opus-5-5', effort = 'high'): DemoState {
  const state = calm();
  const orch = state.orchestrator.session!;
  Object.assign(orch, { live: true, activity: 'busy', status: 'busy', context: { ...(orch.context ?? { tokens: 1000 }), model, effort, at: Date.now() }, ...change });
  return state;
}

// ---- Bulbboard's own state, what the exchange lamp says (public/exchange-lamp.js, updates.js) ------------------------

export const RELEASE: Release = {
  version: '9.1.0',
  tag: 'v9.1.0',
  source: 'git',
  commit: 'c'.repeat(40),
  url: null,
  claudeCode: null,
  notes: [{ version: '9.1.0', date: '2026-12-01', groups: [{ name: 'Fixed', items: ['Lamps stay lit after a restart.'] }] }],
  security: 'no',
  lockChanged: false,
  macChanged: false,
  node: { range: '>=23.6', ok: true },
};
export const SECURITY: Release = { ...RELEASE, security: 'yes', notes: [{ version: '9.1.0', date: '2026-12-01', groups: [{ name: 'Security', items: ['Tighter checks.'] }, ...RELEASE.notes[0]!.groups] }] };
export const RUNNING: Build = { version: '0.2.0', commit: 'a'.repeat(40), ahead: 53, label: '0.2.0 + 53 commits' };
export const DISK: Build = { version: '0.2.0', commit: 'b'.repeat(40), ahead: 56, label: '0.2.0 + 56 commits' };
/** When the files on disk became newer than the ones that run: a time of the day, for the panel's "since". */
export const SINCE = new Date().setHours(15, 2, 0, 0);
/** A registry release (a brew or npm install) as the manifest marks it; its release page is GitHub's. */
export const REGISTRY_URL = 'https://github.com/foxpixelhq/bulbboard/releases/tag/v9.1.0';
export const fromRegistry = (over: Partial<Release>): Release => ({ ...RELEASE, source: 'registry', commit: null, notes: [], url: REGISTRY_URL, ...over });

/** The demo machine as a clone that runs what is on disk, with nothing to do. */
export function quietExchange(): DemoState {
  const state = demoState(Date.now());
  state.updates = { ...state.updates!, current: '0.2.0', latest: null, appStale: false, build: { running: RUNNING, disk: RUNNING, staleSince: null, newer: null, changedAt: null, unreleased: null } };
  return state;
}

/** The same with `release` waiting. */
export function withRelease(release: Release): DemoState {
  const state = quietExchange();
  state.updates = { ...state.updates!, latest: release };
  return state;
}

/** Everything Bulbboard can say about itself at once: newer files, an older Mac app, a setting to apply, an update. */
export function trouble(): DemoState {
  const state = withRelease(RELEASE);
  state.updates = { ...state.updates!, appStale: true, build: { running: RUNNING, disk: DISK, staleSince: SINCE, newer: true, changedAt: SINCE, unreleased: null } };
  state.settings = { ...state.settings, restartNeeded: ['keepAwake'] };
  return state;
}

/** What Health shows when the law-research sandbox check did not pass (src/healthTile.ts), as the server sends it. */
export const LAW_OFF = {
  tone: 'bad',
  title: 'Law research is off',
  cause: 'The law-research sandbox check on Claude Code 2.1.400 failed: a fetch off the list went through.',
  fix: 'The legal advisor labels every duty unverified meanwhile.',
  action: { label: 'Check again', name: 'reviews.lawCheck' },
};

/** The demo machine with every worker idle, so no repo lamp lights, and the orchestrator working as `claude agents` reported it: busy, its last turn done. */
export function onlyTheOrchestrator(change: Partial<SessionView> | null = {}, needs: Need[] = []): DemoState {
  const state = demoState(Date.now());
  const idle = (s: SessionView): SessionView => (s.live ? { ...s, status: 'idle', state: 'done', activity: 'idle', waitingOn: null } : s);
  for (const repo of state.repos) repo.sessions = repo.sessions.map(idle);
  state.outsideSessions = state.outsideSessions.map(idle);
  state.needsYou = state.needsYou.filter((n) => n.kind !== 'waiting');
  state.orchestrator.session = change === null ? null : { ...state.orchestrator.session!, status: 'busy', state: 'done', activity: 'busy', ...change };
  state.needsYou.push(...weigh(needs));
  return state;
}

/** The same machine with the orchestrator waiting on a prompt it already answered once, listed in needsYou the way buildState lists it. */
export function onlyTheOrchestratorWaits(): DemoState {
  const state = onlyTheOrchestrator({ status: 'idle', state: 'blocked', activity: 'waiting', fresh: false });
  const orchestrator = state.orchestrator.session!;
  state.needsYou.push({ kind: 'waiting', sessionId: orchestrator.sessionId, id: orchestrator.id, name: 'Orchestrator', where: 'orchestrator', fresh: false, asked: false, weight: 'blocking' });
  return state;
}

/** The demo with the storefront repo holding one session of each kind its table draws: working, stopped (in a worktree of its own), and one started in another terminal, idle so it can be taken over. */
export function storefrontSessions(): DemoState {
  const state = demoState(Date.now());
  const storefront = state.repos.find((r) => r.name === 'storefront')!;
  const [working] = storefront.sessions;
  const context = (model: string, effort: string | null) => ({ tokens: 120_000, model, effort, at: Date.now() });
  storefront.sessions = [
    { ...working!, context: context('claude-opus-5-5', 'xhigh') },
    { ...working!, name: 'checkout-a11y', id: 'c0ffee12', sessionId: 'c0ffee12-4c1e-4d2a-9b7f-c0ffee12c0ff', cwd: `${storefront.path}/.claude/worktrees/checkout-a11y`, live: false, status: 'done', activity: 'stopped', pid: null, waitingOn: null, context: context('claude-sonnet-4-5-20250929', null) },
    { ...working!, name: 'storefront-1', id: null, kind: 'interactive', sessionId: 'ab12cd34-4c1e-4d2a-9b7f-ab12cd34ab12', state: null, status: 'idle', activity: 'idle', waitingOn: null, context: context('claude-haiku-5-5', 'low') },
  ];
  return state;
}

/** The demo with the guide in the state `guide` says: a first start (auto), the tour due, seen, or never offered (null); `change` edits the rest. */
export function withGuide(guide: Partial<DemoState['guide']>, change: (state: DemoState) => void = () => {}): DemoState {
  const state = demoState(Date.now());
  state.guide = { auto: false, status: 'finished', tour: 'seen', ...guide };
  change(state);
  return state;
}

/** The demo with every part the tour points at empty: nothing waits, no repo, no task, no review, no reading. */
export function emptyDemo(): DemoState {
  return withGuide({ tour: 'seen' }, (s) => {
    for (const session of [...s.repos.flatMap((r) => r.sessions), ...s.outsideSessions]) if (session.activity === 'waiting') Object.assign(session, { status: 'idle', state: 'done', activity: 'idle', waitingFor: null });
    s.needsYou = [];
    s.repos = [];
    s.outsideSessions = [];
    s.orchestrator = { ...s.orchestrator, session: null };
    s.tasks = { items: [], unplanned: [] };
    s.ideas = { items: [] };
    s.findings = s.findings && { ...s.findings, items: [] };
    s.guardrails = { ...s.guardrails, items: [] };
    s.reviews = { ...s.reviews, items: [] };
    s.limits = { ...s.limits, readAt: null };
  });
}

/** The demo with a second terminal tab, on a working session. */
export function twoTerminals(): DemoState {
  const state = demoState(Date.now());
  const working = state.repos.flatMap((r) => r.sessions).find((s) => s.live && s.activity === 'busy')!;
  state.terminals.push({ ...state.terminals[0]!, id: 'demo-second', label: working.name ?? 'storefront-checkout', target: working.id ?? null });
  return state;
}

/** How many working sessions a busy day adds to the board: about what a real busy day looks like. */
export const EXTRA_BUSY = 18;

/**
 * A busy day: copies of a working session in the repos that already work, so the board, the repo list and the terminal
 * tab show twenty-odd working lamps, and the other repos keep their idle, waiting and dark lamps; one session stopped at
 * the plan limit, so every state a session lamp has is on the board; the orchestrator working.
 */
export function busyDay(): DemoState {
  const state = demoState(Date.now());
  const working = state.repos.flatMap((r) => r.sessions).find((s) => s.activity === 'busy')!;
  const repos = state.repos.filter((r) => !r.hidden && r.sessions.some((s) => s.activity === 'busy'));
  for (let n = 0; n < EXTRA_BUSY; n++) {
    const repo = repos[n % repos.length]!;
    const id = n.toString(16).padStart(8, '0');
    repo.sessions.push({ ...working, sessionId: `${id}-0000-4000-8000-000000000000`, id, name: `busy-${n}`, cwd: repo.path });
  }
  const limit = { text: "You've hit your 5-hour limit · resets 3:10pm (Europe/Warsaw)", window: 'five_hour' as const, resetsAt: Date.now() + 2 * 3_600_000, at: Date.now() };
  const empty = state.repos.find((r) => !r.hidden && !r.cloud.git && r.sessions.length === 0)!;
  empty.sessions.push({ ...working, sessionId: 'limited0-0000-4000-8000-000000000000', id: 'limited0', name: 'at-the-limit', cwd: empty.path, status: 'idle', state: 'blocked', activity: 'limited', limit, waitingOn: null });
  state.orchestrator.session = { ...state.orchestrator.session!, activity: 'busy', status: 'busy' };
  return state;
}

/** What a session or task spent: `newTokens` new, the signs the server read in it, and the rest as a real transcript has it. */
export const usage = (newTokens: number, signals: TokenSignal[] = [], extra: Partial<UsageView> = {}): UsageView => ({
  newTokens, input: newTokens, cacheCreation: 0, output: 0, cacheRead: newTokens * 20, model: 'opus-5-5', context: 50_000, maxOutput: 900, today: newTokens, signals, ...extra,
});
