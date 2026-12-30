// The states the visual tests (npm run test:visual) show the page in. Each starts from the demo's
// machine (src/demo.ts, demoMachine) and goes through buildState like the server's own state, so a
// fixture cannot drift from what the page gets: empty (nothing anywhere), one (one of everything),
// typical (the demo as it is) and stress (hundreds of everything, long words, huge numbers).

import { DEMO_HOME, type DemoExtras, demoMachine, demoRepo, demoSession } from '../../src/demo.ts';
import type { Build } from '../../src/build.ts';
import { type Decision, MAX_ACTIVE, MAX_PINNED, RECENT_KEPT, WAITING_KEPT } from '../../src/decisions.ts';
import { type Finding, isLocalFinding } from '../../src/findings.ts';
import { appNotificationsTile } from '../../src/healthTile.ts';
import { APP_DENIED, HELP_DECLINED } from '../../src/platform/darwin.ts';
import type { Idea } from '../../src/ideas.ts';
import type { Guardrail } from '../../src/guardrails.ts';
import type { McpServer } from '../../src/parsers/mcp.ts';
import type { ReviewFile } from '../../src/review.ts';
import type { PackageChecker, PackageStatus } from '../../src/sources/packages.ts';
import type { Repo } from '../../src/sources/repos.ts';
import type { Task } from '../../src/tasks.ts';
import { type DashboardState, type SessionView, type StateInputs, buildState } from '../../src/state.ts';
import type { TerminalInfo } from '../../src/terminals.ts';
import { type DayTokens, localDate, startOfDay } from '../../src/tokens.ts';
import { PACE_KEYS, type PaceValues, paceView } from '../../src/workPace.ts';

/** The time every fixture is made at, and the page's frozen clock: Wednesday 14 October 2026, 09:30 UTC. */
export const NOW = Date.UTC(2026, 9, 14, 9, 30);

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export const STATES = ['empty', 'one', 'typical', 'stress'] as const;
export type StateName = (typeof STATES)[number];

/** A state for the page, with what its terminals show and what reading a session or a review answers. */
export interface Fixture {
  name: StateName | 'stale' | 'busy' | 'untrusted' | 'trusted' | 'trust-error' | 'notifications-off' | 'health-crowd';
  state: DashboardState;
  extras: DemoExtras;
}

export function fixture(name: StateName): Fixture {
  switch (name) {
    case 'empty':
      return empty();
    case 'one':
      return one();
    case 'typical':
      return typical();
    case 'stress':
      return stress();
  }
}

/** buildState on `inputs`, with the demo's home folder (so paths show as ~/…). */
function build(name: Fixture['name'], inputs: StateInputs, extras: DemoExtras): Fixture {
  // Folder trust lists the fixture's own repos, as the server lists the scanned ones.
  const repos = new Set((inputs.repos.data ?? []).map((r) => r.path));
  const trust = inputs.trust ? { ...inputs.trust, folders: inputs.trust.folders.filter((f) => f.kind !== 'repo' || repos.has(f.folder)) } : inputs.trust;
  return { name, state: { ...buildState({ ...inputs, trust }), home: DEMO_HOME }, extras };
}

/**
 * The build the page's files and the server say they are (the harness writes it into the page as the
 * server does, and answers /api/version with it): a version that does not change with every release,
 * since the toolbar shows it.
 */
export const PAGE_BUILD: Build = { version: '1.0.0', commit: null, ahead: null, label: '1.0.0' };

/** The demo's inputs at NOW, running PAGE_BUILD. */
function demo(): { inputs: StateInputs; extras: DemoExtras } {
  const { inputs, demo: extras } = demoMachine(NOW);
  const updates = inputs.updates && { ...inputs.updates, current: PAGE_BUILD.version, build: inputs.updates.build && { ...inputs.updates.build, running: PAGE_BUILD, disk: PAGE_BUILD } };
  return { inputs: { ...inputs, updates }, extras };
}

/** The files on disk newer than the server that runs (a pull while it ran): the exchange lamp says so. */
function staleBuild(updates: StateInputs['updates']): StateInputs['updates'] {
  if (!updates?.build) return updates ?? null;
  const disk: Build = { version: '1.1.0', commit: 'c0ffee'.padEnd(40, '0'), ahead: 12, label: '1.1.0 + 12 commits' };
  return {
    ...updates,
    build: { ...updates.build, running: { ...PAGE_BUILD, commit: 'be11'.padEnd(40, '0'), ahead: 3, label: '1.0.0 + 3 commits' }, disk, staleSince: NOW - 2 * HOUR, newer: true, changedAt: NOW - 2 * HOUR },
    // The login item with Restart onto a newer build on (the default), waiting for a terminal that still runs.
    autoRestart: { on: true, armed: true, waiting: ['the terminal "claude auth login" is still running'], failed: null, warn: false },
  };
}

/**
 * Claude Code refused a start in mobile-app, which nobody trusted (src/trust.ts): Calls for you names the
 * folder with Trust, and Folder trust in Health lists it untrusted, as does the reviews folder.
 */
export function untrusted(): Fixture {
  const { inputs, extras } = demo();
  const trust = inputs.trust!;
  const mobile = trust.folders.find((f) => f.name === 'mobile-app')!;
  const folders = trust.folders.map((f) => (f.kind === 'reviews' ? { ...f, trusted: false, by: null, from: null } : f));
  const { folder, real, key, trusted, by, from, refused } = mobile;
  return build(
    'untrusted',
    { ...inputs, trust: { ...trust, folders, refused: [{ folder, names: ['mobile-deps'], at: NOW - 2 * MIN, trust: { folder, real, key, trusted, by, from, refused } }] } },
    extras,
  );
}

/**
 * Every folder trusted, each by a different route (src/trust.ts): its own entry, its repo's (a worktree)
 * and a folder above it (a plain folder under a trusted parent): Folder trust says which, with no button.
 */
export function trusted(): Fixture {
  const { inputs, extras } = demo();
  const trust = inputs.trust!;
  let repos = 0;
  const folders = trust.folders.map((f) => {
    if (f.kind !== 'repo') return f;
    repos++;
    if (repos === 1) return { ...f, trusted: true, by: 'repo' as const, from: '/Users/ada/work/mobile-app-main', refused: null };
    if (repos === 2) return { ...f, trusted: true, by: 'parent' as const, from: '/Users/ada/work', refused: null };
    return { ...f, trusted: true, by: 'own' as const, from: f.folder, refused: null };
  });
  return build('trusted', { ...inputs, trust: { ...trust, folders } }, extras);
}

/**
 * ~/.claude.json could not be read (TrustView.error): Folder trust says why above the list, and every
 * folder shows as not trusted, since nothing is known about it.
 */
export function trustError(): Fixture {
  const { inputs, extras } = demo();
  const trust = inputs.trust!;
  const folders = trust.folders.map((f) => ({ ...f, trusted: false, by: null, from: null, refused: null }));
  const error = '/Users/ada/.claude.json is not valid JSON (Unexpected token } in JSON at position 5120); Bulbboard changes nothing in it.';
  return build('trust-error', { ...inputs, trust: { ...trust, folders, error } }, extras);
}

/** The typical state with the Bulbboard Mac app running and macOS denying its notifications (src/healthTile.ts): Health's tile with Open Notifications. */
export function notificationsOff(): Fixture {
  const { inputs, extras } = demo();
  return build('notifications-off', { ...inputs, appNotifications: appNotificationsTile('denied', { cause: APP_DENIED, fix: HELP_DECLINED.denied }) }, extras);
}

/** The typical state while the files on disk are newer than the server: the exchange lamp counts it and its panel offers Restart to update. */
export function stale(): Fixture {
  const { inputs, extras } = demo();
  return build('stale', { ...inputs, updates: staleBuild(inputs.updates) }, extras);
}

/**
 * The typical state with everything Bulbboard can say about itself at once: files on disk newer than what runs, a
 * setting waiting for a restart, an older Mac app and a release out (`security`: whose changelog lists a security fix),
 * for the exchange lamp's panel with several rows.
 */
export function exchange({ security }: { security: boolean }): Fixture {
  const { inputs, extras } = demo();
  const base = staleBuild(inputs.updates)!;
  const groups = [{ name: 'Fixed', items: ['Lamps stay lit after a restart.'] }, ...(security ? [{ name: 'Security', items: ['Tighter checks of the page token.'] }] : [])];
  const updates = {
    ...base,
    appStale: true,
    latest: {
      version: '1.2.0',
      tag: 'v1.2.0',
      source: 'git' as const,
      commit: 'd'.repeat(40),
      url: null,
      claudeCode: null,
      notes: [{ version: '1.2.0', date: '2026-10-13', groups }],
      security: security ? ('yes' as const) : ('no' as const),
      lockChanged: false,
      macChanged: false,
      node: { range: '>=24.3', ok: true },
    },
  };
  const settings = { ...inputs.settings, restartNeeded: ['port'] as typeof inputs.settings.restartNeeded };
  return build('stale', { ...inputs, updates, settings }, extras);
}

const snapOf = <T>(data: T, ago = 4000) => ({ data, updatedAt: NOW - ago, attemptedAt: NOW - ago, error: null, running: false });

/** The standing orders of the typical state: two the orchestrator wrote down (not confirmed), one confirmed with the person's words, one retired. */
function someDecisions(): NonNullable<StateInputs['decisions']> {
  const decision = (id: string, text: string, extra: Partial<Decision> = {}): Decision => ({
    id,
    text,
    quote: null,
    repo: null,
    by: 'the orchestrator',
    createdAt: NOW - 3 * HOUR,
    editedAt: null,
    retiredAt: null,
    confirmedAt: null,
    confirmedBy: extra.confirmedAt ? 'page' : null,
    quoteAt: null,
    note: null,
    replaces: null,
    replacedBy: null,
    pinned: false,
    retiredReason: null,
    retiredBatch: null,
    restoredAt: null,
    confirmedBatch: null,
    ...extra,
  });
  return {
    file: `${DEMO_HOME}/.config/bulbboard/decisions.json`,
    max: MAX_ACTIVE,
    recentKept: RECENT_KEPT,
    waitingKept: WAITING_KEPT,
    maxPinned: MAX_PINNED,
    items: [
      decision('d1', 'Up to 4 workers at a time', { quote: 'up to 4 tasks at once', repo: 'bulbboard', confirmedAt: NOW - 2 * HOUR }),
      decision('d2', 'Security changes get an independent review before a release'),
      decision('d3', 'Never push from a worker branch', { repo: 'bulbboard' }),
      decision('d4', 'Up to 3 workers at a time', { retiredAt: NOW - 2 * HOUR, replacedBy: 'd1', confirmedAt: NOW - 3 * HOUR }),
    ],
  };
}

/**
 * A full Decisions view: MAX_PINNED pinned, RECENT_KEPT unpinned in force of which 25 wait for a Confirm (more
 * than WAITING_KEPT), some with the person's words or a repo, and a Retired list with an age-out batch, a
 * replaced one and one retired by hand. Made-up texts, of mixed lengths.
 */
export function crowdedDecisions(): NonNullable<StateInputs['decisions']> {
  const subjects = ['workers', 'reviews', 'merges', 'releases', 'tests', 'branches', 'screenshots', 'the changelog', 'secrets', 'heavy runs'];
  const at = (n: number) => NOW - (200 - n) * HOUR;
  const decision = (n: number, extra: Partial<Decision> = {}): Decision => ({
    id: `d${n}`,
    text: n % 7 === 0 ? `Rule ${n} about ${subjects[n % subjects.length]}: keep it short, ask before anything leaves this machine, and say what changed in one line` : `Rule ${n} about ${subjects[n % subjects.length]}`,
    quote: n % 5 === 0 ? `rule ${n}, as I said it` : null,
    repo: n % 4 === 0 ? 'example-app' : null,
    by: 'the orchestrator',
    createdAt: at(n),
    editedAt: null,
    retiredAt: null,
    confirmedAt: null,
    confirmedBy: null,
    quoteAt: null,
    note: null,
    replaces: null,
    replacedBy: null,
    pinned: false,
    retiredReason: null,
    retiredBatch: null,
    restoredAt: null,
    confirmedBatch: null,
    ...extra,
  });
  const confirmed = (n: number, extra: Partial<Decision> = {}) => decision(n, { confirmedAt: at(n) + HOUR, confirmedBy: 'page', ...extra });
  const items: Decision[] = [];
  for (let n = 1; n <= 5; n++) items.push(confirmed(n, { retiredAt: at(60), retiredReason: 'aged', retiredBatch: 'b1' }));
  items.push(confirmed(6, { retiredAt: at(40), retiredReason: 'replaced', replacedBy: 'd7' }));
  items.push(confirmed(7, { replaces: 'd6', retiredAt: at(50), retiredReason: 'manual' }));
  for (let n = 8; n < 8 + MAX_PINNED; n++) items.push(confirmed(n, { pinned: true }));
  for (let n = 8 + MAX_PINNED; n < 8 + MAX_PINNED + RECENT_KEPT; n++) items.push(n % 8 < 5 ? decision(n) : confirmed(n));
  return { file: `${DEMO_HOME}/.config/bulbboard/decisions.json`, max: MAX_ACTIVE, recentKept: RECENT_KEPT, waitingKept: WAITING_KEPT, maxPinned: MAX_PINNED, items };
}

/** The typical state with a full Decisions view (crowdedDecisions). */
export function crowded(): Fixture {
  const { inputs, extras } = demo();
  return build('typical', { ...inputs, decisions: crowdedDecisions(), ideas: someIdeas() }, extras);
}

/** The Roadmap of the typical state: something in every column, both kinds, a repo, a note, a long title, an idea the orchestrator wrote and one already planned. */
export function someIdeas(): Idea[] {
  const idea = (id: string, title: string, column: Idea['column'], extra: Partial<Idea> = {}): Idea => ({
    id,
    title,
    note: '',
    kind: 'feature',
    column,
    order: 0,
    repo: null,
    addedBy: 'page',
    addedAt: NOW - 2 * DAY,
    movedAt: null,
    plannedAt: null,
    taskId: null,
    ...extra,
  });
  return [
    idea('i1', 'Team plan with a shared board', 'ideas', { kind: 'business', note: 'Per seat, billed monthly, with a free tier for one person.', addedBy: 'orchestrator' }),
    idea('i2', 'Export the plan as a markdown file', 'ideas', { repo: { name: 'storefront', path: '/Users/ada/code/storefront' } }),
    idea('i3', 'Light theme for the Mac app', 'later'),
    idea('i4', 'A partnership with a terminal vendor, announced together with the Team plan', 'later', { kind: 'business', note: 'Ask about a bundle.' }),
    idea('i5', 'Windows support through WSL', 'next-up', { note: 'Start with the CLI, the page works already.' }),
    idea('i6', 'Pricing page', 'next-up', { kind: 'business' }),
    idea('i7', 'Sound for a session that waits', 'later', { plannedAt: NOW - DAY, taskId: 't4' }),
  ].map((i, n) => ({ ...i, order: n + 1 }));
}

export function typical(): Fixture {
  const { inputs, extras } = demo();
  return build('typical', { ...inputs, decisions: someDecisions(), ideas: someIdeas() }, extras);
}

/**
 * The typical state with Work pace at Balanced (the defaults) or Custom (Trunks 9, Busy at CPU 70%), on a Mac
 * of a fixed size so Full speed's numbers on the page are the same wherever the baselines are taken.
 */
export function workPace(level: 'balanced' | 'custom'): Fixture {
  const { inputs, extras } = demo();
  const values = { ...inputs.settings.values, ...(level === 'custom' ? { maxBackground: 9, busyLoadPercent: 70 } : {}) };
  const pace = paceView(Object.fromEntries(PACE_KEYS.map((key) => [key, values[key]])) as PaceValues, { cores: 10, memoryBytes: 24 * 2 ** 30 });
  return build('typical', { ...inputs, decisions: someDecisions(), ideas: someIdeas(), settings: { ...inputs.settings, values, workPace: pace } }, extras);
}

/** How a Homebrew or npm install shows in the Update dialog (src/updates.ts view: install, source, how, latest). */
export type PackageUpdate = 'brew-offer' | 'npm-not-writable' | 'npx-blocked';

/** The typical state running 1.0.0 as a Homebrew, npm or npx install, with 1.1.0 offered from the registry. */
export function packageUpdate(variant: PackageUpdate): Fixture {
  const { inputs, extras } = demo();
  const base = inputs.updates!;
  const how = { kind: 'npm' as const, label: null, prefix: null, command: null, canApply: false, blocked: null, sudo: null, rollback: null };
  const shown =
    variant === 'brew-offer'
      ? { install: { kind: 'homebrew' as const, prefix: '/opt/homebrew' }, how: { ...how, kind: 'homebrew' as const, label: 'Installed by Homebrew', prefix: '/opt/homebrew', command: 'brew update && brew upgrade foxpixelhq/tap/bulbboard', canApply: true, rollback: 'Homebrew keeps no older versions, so an update cannot be undone with brew. Wait for a fix, or install the previous version with npm: npm i -g bulbboard@1.0.0' } }
      : variant === 'npm-not-writable'
        ? {
            install: { kind: 'npm' as const, prefix: '/usr/local' },
            how: { ...how, label: 'Installed by npm', prefix: '/usr/local', command: 'npm install -g bulbboard@1.1.0 --no-fund --no-audit', blocked: 'Installing needs administrator rights here: /usr/local is not writable for you. In your own terminal: sudo npm i -g bulbboard@1.1.0', sudo: 'sudo npm i -g bulbboard@1.1.0', rollback: 'npm i -g bulbboard@1.0.0' },
          }
        : { install: { kind: 'npx' as const, prefix: null }, how: { ...how, kind: 'npx' as const, label: 'Started with npx', blocked: 'This copy was started with npx, so Bulbboard does not update itself. Run npx bulbboard@latest again, or install it with Homebrew or npm.' } };
  const updates = {
    ...base,
    ...shown,
    source: 'registry' as const,
    asks: variant === 'brew-offer' ? "Homebrew's tap (raw.githubusercontent.com) and registry.npmjs.org" : 'registry.npmjs.org',
    origin: null,
    problem: null,
    latest: {
      version: '1.1.0',
      tag: 'v1.1.0',
      source: 'registry' as const,
      commit: null,
      url: 'https://github.com/foxpixelhq/bulbboard/releases/tag/v1.1.0',
      claudeCode: { needs: '2.1.330', installed: '2.1.300', older: true },
      notes: [],
      security: 'unknown' as const,
      lockChanged: false,
      macChanged: false,
      node: { range: '>=24.3', ok: true },
    },
  };
  return build('typical', { ...inputs, updates, decisions: someDecisions() }, extras);
}

/** The typical state right after a Homebrew update from 1.0.0 to 1.1.0: the "Updated to" window has what to show once. */
export function updatedNotice(): Fixture {
  const { inputs, extras } = demo();
  const base = inputs.updates!;
  const updated = {
    from: '0.9.0',
    version: PAGE_BUILD.version,
    url: 'https://github.com/foxpixelhq/bulbboard/releases/tag/v1.0.0',
    notes: [
      { version: '1.0.0', date: '2026-11-10', groups: [{ name: 'Added', items: ['Homebrew and npm installs update from the page.', 'The Update window shows `what changed` as plain text.'] }, { name: 'Fixed', items: ['A restart waits while a terminal still runs something.'] }] },
      { version: '0.9.0', date: '2026-10-20', groups: [{ name: 'Changed', items: ['Check for updates is a setting.'] }] },
    ],
  };
  return build('typical', { ...inputs, updates: { ...base, updated }, decisions: someDecisions() }, extras);
}

/** A set-up Mac with nothing on it yet: no repos, sessions, terminals, findings, guardrails or reviews. */
export function empty(): Fixture {
  const { inputs } = demo();
  return build(
    'empty',
    {
      ...inputs,
      repos: snapOf<Repo[]>([]),
      sessions: snapOf({ sessions: [], skipped: 0 }),
      mcp: snapOf({ servers: [], unparsed: [] }),
      findings: snapOf({ dir: `${DEMO_HOME}/.claude/findings`, exists: true, findings: [], invalid: [] }),
      terminals: [],
      // The server sends every day of its window, with nothing in them (TokenTotals, src/tokens.ts).
      tokens: inputs.tokens!.map((d) => ({ ...d, input: 0, output: 0, cacheRead: 0, replies: 0, byModel: {} })),
      // Nothing counted, so no repo has a token either.
      tokensByRepo: { repos: [], outside: { orchestrator: 0, reviews: 0, finished: 0 } },
      guardrails: { ...inputs.guardrails, items: [] },
      tasks: [],
      ideas: [],
      reviews: { ...inputs.reviews!, files: [] },
      hiddenRepos: [],
      keepAwake: { mode: 'while-working', tool: 'caffeinate', running: false, since: null, working: 0, stopsAt: null, problem: null },
      limits: { fiveHour: { usedPercent: 0, resetsAt: NOW + 5 * HOUR }, sevenDay: { usedPercent: 0, resetsAt: NOW + 7 * DAY }, readAt: NOW - 30_000 },
      cleanup: { ...inputs.cleanup!, last: null },
    },
    { screens: {}, reads: {}, reports: {}, localFindings: [] },
  );
}

/** One of everything: a repo, a session (waiting for you), a terminal, a finding, a guardrail, a review. */
export function one(): Fixture {
  const { inputs, extras } = demo();
  const repo = inputs.repos.data!.find((r) => r.name === 'payments-api')!;
  const session = inputs.sessions.data!.sessions.find((s) => s.name === 'payments-idempotency')!;
  const finding = inputs.findings.data!.findings[0]!;
  const review = inputs.reviews!.files[1]!;
  const terminal: TerminalInfo = { id: 'one-session', kind: 'attach', label: session.name!, target: session.id, cwd: null, exited: false, exitCode: null, createdAt: NOW - 30 * MIN };
  return build(
    'one',
    {
      ...inputs,
      repos: snapOf([repo]),
      sessions: snapOf({ sessions: [session], skipped: 0 }),
      mcp: snapOf({ servers: [inputs.mcp.data!.servers[1]!], unparsed: [] }),
      findings: snapOf({ ...inputs.findings.data!, findings: [finding] }),
      terminals: [terminal],
      tokens: inputs.tokens!.slice(-1),
      guardrails: { ...inputs.guardrails, items: [inputs.guardrails.items[0]!] },
      // One task, the one the waiting session works on.
      tasks: inputs.tasks!.filter((t) => t.worker === session.name),
      // One idea, the first column; Later and Next up are empty.
      ideas: someIdeas().slice(0, 1),
      reviews: { ...inputs.reviews!, files: [review] },
      hiddenRepos: [],
      keepAwake: { mode: 'while-working', tool: 'caffeinate', running: true, since: NOW - 30 * MIN, working: 1, stopsAt: null, problem: null },
    },
    { screens: { [terminal.id]: extras.reads[session.id!] ?? '' }, reads: extras.reads, reports: extras.reports, localFindings: [finding].filter(isLocalFinding) },
  );
}

/**
 * What the performance budget measures (performance.spec.ts): ten working sessions, the orchestrator
 * working, a terminal open, and every kind of "Calls for you" the Inbox shows.
 */
export function busy(): Fixture {
  const { inputs, extras } = demo();
  const repos = inputs.repos.data!.filter((r) => !r.cloud.git);
  const sessions = inputs.sessions.data!.sessions.map((s) => (s.cwd === inputs.orchestratorDir ? { ...s, status: 'busy', state: 'running', activity: 'busy' as const } : s));
  const working = sessions.find((s) => s.activity === 'busy' && s.cwd !== inputs.orchestratorDir)!;
  for (let i = 0; sessions.filter((s) => s.activity === 'busy' && s.cwd !== inputs.orchestratorDir).length < 10; i++) {
    const id = (0xb0000000 + i).toString(16);
    sessions.push({ ...working, sessionId: `${id}-0000-4000-8000-000000000000`, id, name: `busy-${i}`, cwd: repos[i % repos.length]!.path, pid: 50_000 + i });
  }
  // The same conversation in two live sessions: a duplicate.
  sessions.push({ ...working, id: 'd0d0d0d0', pid: 59_999 });
  return build(
    'busy',
    {
      ...inputs,
      sessions: snapOf({ sessions, skipped: 0 }),
      pause: { paused: true, window: 'fiveHour', usedPercent: 92, resetsAt: NOW + 2 * HOUR, resumed: false },
      limits: { ...inputs.limits, fiveHour: { usedPercent: 92, resetsAt: NOW + 2 * HOUR } },
      cleanup: { ...inputs.cleanup!, confirmed: false, pending: 4, kept: [{ id: 'c0c0c0c0', name: 'old-spike', reason: 'Uncommitted changes' }], archive: { pending: { folders: 3, bytes: 1.5 * 1024 ** 3 }, failed: false } },
      access: {
        refused: [{ id: 'e0e0e0e0', name: 'notes-sync', cwd: `${DEMO_HOME}/Documents/notes`, sessionId: null, detail: 'EPERM: operation not permitted', at: NOW - MIN }],
        probe: null,
        version: '2.1.314',
        updatedAt: NOW - HOUR,
      },
      tabRecovery: { savedAt: NOW - DAY, setAside: `${DEMO_HOME}/.config/bulbboard/tabs.unreadable.json` },
      updates: staleBuild(inputs.updates),
    },
    extras,
  );
}

/**
 * Health as the accepted mockups drew it (a crowded Mac, every name made up): 36 MCP servers, 22 connected, 13 not
 * signed in and 1 that failed with a raw error the page must not show; at the top plan usage fed by a status line of
 * the person's own, findings not set up, the reviews folder not trusted and a repo folder macOS may get in the way of.
 * No name of a real Mac's servers: a long plugin name with its colons stands in for the ones that break a line.
 */
export function healthCrowd(): Fixture {
  const { inputs, extras } = demo();
  const server = (name: string, health: 'connected' | 'needs-auth' | 'failed', statusText: string) => ({ name, target: 'https://mcp.example.com/mcp', transport: 'http' as const, origin: 'claude.ai' as const, health, statusText, npmPackage: null });
  const connected = ['Notes', 'Calendar', 'Tickets', 'Design files', 'Docs search', 'Browser', 'CRM', 'Chat', 'Billing', 'Wiki', 'Mail', 'Drive', 'Sheets', 'Slides', 'Metrics', 'Logs', 'Meetings', 'Forms', 'Maps', 'Translate', 'plugin:browser-tools-example:browser-tools', 'plugin:test-runner:test-runner'];
  const signIn = ['Tasks', 'Boards', 'Storage', 'Whiteboard', 'Support desk', 'Inbox', 'Roadmap', 'Projects', 'Handbook', 'Photos', 'Expenses', 'plugin:library-docs:library-docs', 'plugin:design-kit:design-kit'];
  const servers = [
    ...connected.map((n) => server(`claude.ai ${n}`, 'connected', '✓ Connected')),
    ...signIn.map((n) => server(`claude.ai ${n}`, 'needs-auth', '! Needs authentication')),
    server('plugin:code-host:code-host', 'failed', '✗ Failed to connect — HTTP 400: the example server turned the made-up token away'),
  ];
  const trust = inputs.trust!;
  return build(
    'health-crowd',
    {
      ...inputs,
      mcp: snapOf({ servers, unparsed: [] }),
      setup: { ...inputs.setup!, statusLine: 'other', skill: false, claudeMd: false },
      limits: { ...inputs.limits, readAt: null },
      trust: { ...trust, folders: trust.folders.map((f) => (f.kind === 'reviews' ? { ...f, trusted: false, by: null, from: null } : f)) },
      checkup: { ...inputs.checkup!, folders: [{ path: `${DEMO_HOME}/Documents/GitHub`, protectedBy: 'Documents', icloud: true }] },
    },
    extras,
  );
}

// ---------- stress ----------

/** Words that do not break: the page has to cut them or wrap them anywhere. */
const UNBROKEN = 'Pneumonoultramicroscopicsilicovolcanoconiosis';
const LONG_REPO = 'a-repository-name-so-long-that-no-layout-could-ever-have-been-planned-around-it-and-still-going';
const LONG_BRANCH = 'feature/JIRA-123456-rewrite-the-entire-checkout-flow-for-the-new-payment-provider-and-also-the-tests';
/** A root deep inside iCloud Drive, as macOS names it. */
const DEEP_ROOT = `${DEMO_HOME}/Library/Mobile Documents/com~apple~CloudDocs/Projects/clients/${'nested-folder/'.repeat(4)}code`;

const ACTIVITIES = ['busy', 'idle', 'waiting', 'others', 'limited', 'interrupted', 'stopped', 'fresh'] as const;

/** Hundreds of everything, the longest names and the largest numbers the page may meet, and every kind of "Calls for you". */
export function stress(): Fixture {
  const { inputs, extras } = demo();
  const roots = [...inputs.roots, DEEP_ROOT];
  const repos: Repo[] = Array.from({ length: 60 }, (_, i) => {
    const root = roots[i % roots.length]!;
    const name = i % 5 === 0 ? `${LONG_REPO}-${i}` : i % 7 === 0 ? `${UNBROKEN}${UNBROKEN}${i}` : `service-${String(i).padStart(2, '0')}`;
    const branch = i % 3 === 0 ? `${LONG_BRANCH}-${i}` : i % 4 === 0 ? `${UNBROKEN}-${i}` : 'main';
    return demoRepo(
      root,
      name,
      i % 11 === 10 ? null : { branch, ahead: (i * 7919) % 100_000, behind: (i * 104_729) % 1_000_000, changed: 12_345 + i, untracked: 9_999 },
      i % 11 === 10 ? { cloud: { git: true, npm: true } } : i % 13 === 12 ? { gitError: `fatal: ${UNBROKEN.repeat(3)}: not a git repository (or any of the parent directories)` } : {},
    );
  });

  const sessions: SessionView[] = [];
  for (let i = 0; i < 300; i++) {
    const repo = repos[i % repos.length]!;
    const kind = ACTIVITIES[i % ACTIVITIES.length]!;
    const name = i % 9 === 0 ? `session-${i}-${'refactor-the-whole-payment-pipeline-'.repeat(3)}${UNBROKEN}` : `worker-${i}`;
    sessions.push(
      demoSession(NOW, {
        name,
        id: (0x10000000 + i).toString(16),
        cwd: repo.path,
        kind: i % 10 === 9 ? 'interactive' : 'background',
        status: kind === 'busy' || kind === 'others' ? 'busy' : kind === 'waiting' ? 'waiting' : kind === 'stopped' ? 'done' : 'idle',
        state: kind === 'waiting' || kind === 'limited' || kind === 'interrupted' || kind === 'fresh' ? 'blocked' : 'running',
        waitingFor: kind === 'waiting' ? 'permission prompt' : null,
        activity: kind === 'fresh' ? 'waiting' : kind === 'others' ? 'busy' : kind,
        live: kind !== 'stopped',
        fresh: kind === 'fresh',
        startedAt: NOW - ((i * 37) % 2000) * MIN,
        context: kind === 'fresh' ? null : { tokens: i % 4 === 0 ? 987_654_321 : 123_456 + i * 1000, model: i % 2 ? 'claude-opus-5-5' : 'claude-sonnet-5-5', effort: 'xhigh', at: NOW - MIN },
        waitingOn: kind === 'others' ? { sessionId: 'x', what: `the review of ${LONG_BRANCH} by ${UNBROKEN}`, since: NOW - HOUR, until: NOW + HOUR } : null,
        limit: kind === 'limited' ? { text: "You've hit your 5-hour limit", window: 'five_hour', resetsAt: NOW + 2 * HOUR, at: NOW - MIN } : null,
        apiError: kind === 'interrupted' ? { text: 'API Error: 529 Overloaded', error: 'overloaded_error', at: NOW - MIN } : null,
      }),
    );
  }
  // The same conversation open in two live sessions: a duplicate. And the orchestrator, working.
  sessions.push({ ...sessions[0]!, id: 'f0f0f0f0', pid: 99_999 });
  const orchestrator = inputs.sessions.data!.sessions.find((s) => s.cwd === inputs.orchestratorDir)!;
  sessions.push({ ...orchestrator, status: 'busy', state: 'running', activity: 'busy' });
  for (const s of sessions) s.waitingOn &&= { ...s.waitingOn, sessionId: s.sessionId };

  const types = ['bug', 'ux', 'security', 'test-gap', 'tech-debt'] as const;
  const statuses = ['new', 'proposed', 'accepted'] as const;
  const findings: Finding[] = Array.from({ length: 1000 }, (_, i) => ({
    file: `2026-10-${String((i % 28) + 1).padStart(2, '0')}-finding-${i}.json`,
    type: types[i % types.length]!,
    title: i % 6 === 0 ? `${UNBROKEN}${UNBROKEN}${UNBROKEN} ${i}` : `Finding ${i}: the ${LONG_REPO} breaks when ${LONG_BRANCH} merges after a long weekend`,
    repo: repos[i % repos.length]!.name,
    place: `src/${'deeply/nested/'.repeat(6)}${UNBROKEN}.tsx:${1000 + i}`,
    evidence: `${UNBROKEN.repeat(8)}\n\n${'A long line of evidence that goes on. '.repeat(30)}`,
    foundBy: { session: sessions[i % sessions.length]!.name, task: `Task ${i}: ${LONG_BRANCH}` },
    status: statuses[i % statuses.length]!,
    createdAt: new Date(NOW - i * 7 * MIN).toISOString(),
    duplicates: i % 50 === 0 ? [`2026-10-01-finding-${i + 1}.json`] : [],
  }));

  const healths = ['connected', 'failed', 'needs-auth', 'unknown'] as const;
  const servers: McpServer[] = Array.from({ length: 40 }, (_, i) => ({
    name: i % 4 === 0 ? `plugin:${UNBROKEN.toLowerCase()}:${LONG_REPO}-${i}` : `server-${i}`,
    target: `npx -y @some-scope/${UNBROKEN.toLowerCase()}-mcp-server-with-a-long-name@${i}.0.0 --flag ${'value'.repeat(10)}`,
    transport: i % 2 ? 'http' : 'stdio',
    origin: i % 3 === 0 ? 'plugin' : 'local',
    health: healths[i % healths.length]!,
    statusText: i % 4 === 1 ? `Failed to connect: ${UNBROKEN}` : 'Connected',
    npmPackage: null,
  }));

  const outdated: PackageStatus = {
    pending: false,
    check: {
      state: 'ok',
      checkedAt: NOW - HOUR,
      durationMs: 98_765,
      packages: Array.from({ length: 50 }, (_, i) => ({
        name: `@a-very-long-scope-name/${UNBROKEN.toLowerCase()}-${i}`,
        current: `${i}.123.4567`,
        wanted: `${i}.999.9999`,
        latest: `${i + 100}.0.0-beta.${UNBROKEN.length}`,
        dependent: LONG_REPO,
        bump: (['major', 'minor', 'patch'] as const)[i % 3]!,
      })),
    },
  };
  const packages = { status: (): PackageStatus => outdated, queue: { running: 3, queued: 57 } } as unknown as PackageChecker;

  const guardrails: Guardrail[] = Array.from({ length: 40 }, (_, i) => ({
    id: (0xa0000000 + i).toString(16),
    rule: i % 5 === 0 ? `${UNBROKEN}${UNBROKEN}${UNBROKEN}` : `Rule ${i}: ${'always read the whole output of every command before you say anything about it, '.repeat(2)}`,
    mistake: `Mistake ${i}: ${LONG_BRANCH}`,
    repo: i % 2 ? repos[i]!.name : null,
    by: i % 3 ? sessions[i]!.name! : 'Ada',
    createdAt: NOW - i * HOUR,
    approved: i % 4 !== 0,
    retiredAt: i % 10 === 9 ? NOW - MIN : null,
    recurred: i % 6 === 0 ? 2 : 0,
    promoted: i % 4 === 3,
    proposedGlobal: i % 8 === 5,
  }));

  // The board with far more than it has room for: long titles and notes, words that do not break, a worker
  // in every state (and one with no session), and finished tasks from today and from months ago.
  const workerNames = sessions.filter((s) => s.kind === 'background' && s.name?.startsWith('worker-')).map((s) => s.name!);
  const tasks: Task[] = Array.from({ length: 150 }, (_, i): Task => {
    const group = i < 24 ? 'running' : i < 84 ? 'next' : i < 114 ? 'today' : 'earlier';
    const title = i % 7 === 0 ? `${UNBROKEN}${UNBROKEN}${UNBROKEN} ${i}` : i % 3 === 0 ? `Task ${i}: rewrite ${LONG_REPO} for ${LONG_BRANCH}` : `Task ${i}: a plain piece of work`;
    const worker = group === 'running' ? (i % 8 === 7 ? 'a-worker-whose-session-is-gone' : workerNames[i % workerNames.length]!) : null;
    return {
      id: `t${i + 1}`,
      title: title.slice(0, 120),
      note: i % 4 === 0 ? `${'A note that goes on and on about the task. '.repeat(14)}${UNBROKEN}`.slice(0, 600) : '',
      state: group === 'running' ? (i % 5 === 0 ? 'waiting-for-you' : 'in-progress') : group === 'next' ? 'next' : i % 9 === 0 ? 'dropped' : 'done',
      order: i + 1,
      worker,
      sessionId: null,
      // Three repos, one with a name far too long for its label.
      repo: i % 3 === 0 ? { name: LONG_REPO, path: `/Users/ada/code/${LONG_REPO}` } : i % 3 === 1 ? { name: 'storefront', path: '/Users/ada/code/storefront' } : null,
      model: worker ? 'opus' : null,
      effort: worker ? 'xhigh' : null,
      branch: worker ? LONG_BRANCH.slice(0, 60) : null,
      release: group === 'today' && i % 2 ? `${i}.123.4567` : null,
      addedAt: NOW - 400 * DAY,
      startedAt: group === 'next' ? null : NOW - 30 * HOUR,
      finishedAt: group === 'today' ? NOW - (i - 83) * 15 * MIN : group === 'earlier' ? NOW - (i - 100) * 3 * DAY : null,
      addedBy: null,
      changes: [],
    };
  });

  const reviewFiles: ReviewFile[] = Array.from({ length: 30 }, (_, i) => {
    const base = inputs.reviews!.files[i % 2]!;
    return {
      ...base,
      record: {
        ...base.record,
        id: `2026-10-${String((i % 28) + 1).padStart(2, '0')}-review-${i}`,
        title: i % 3 === 0 ? `branch ${LONG_BRANCH} of ${LONG_REPO}` : `${UNBROKEN}.md`,
        createdAt: NOW - i * 3 * HOUR,
        status: i % 7 === 6 ? 'failed' : base.record.status,
        error: i % 7 === 6 ? `The review session ended: ${UNBROKEN}` : null,
        seenAt: i % 2 ? NOW - HOUR : null,
      },
      result: i % 7 === 6 ? null : base.result && { ...base.result, summary: `${base.result.summary} ${UNBROKEN}`, must: 99, should: 999, consider: 9999 },
    };
  });

  const terminals: TerminalInfo[] = Array.from({ length: 14 }, (_, i) => ({
    id: `stress-${i}`,
    kind: 'attach',
    label: i % 2 ? `${LONG_REPO}-${i}` : sessions[i]!.name!,
    target: sessions[i]!.id,
    cwd: null,
    exited: i % 5 === 4,
    exitCode: i % 5 === 4 ? 1 : null,
    createdAt: NOW - i * MIN,
  }));

  // As many days as the server reads (TokenTotals, src/tokens.ts), each far beyond a busy one.
  const tokens: DayTokens[] = Array.from({ length: 14 }, (_, i) => {
    const total = 2_400_000_000 + i * 12_345_678;
    return {
      day: localDate(startOfDay(NOW, i - 13)),
      input: Math.round(total * 0.7),
      output: total - Math.round(total * 0.7),
      cacheRead: total * 40,
      replies: 987_654,
      byModel: { 'opus-5-5': total * 0.5, 'sonnet-5-5': total * 0.3, 'haiku-5-5': total * 0.1, [`some-future-model-${UNBROKEN}`]: total * 0.1 },
    };
  });

  // The Roadmap with far more than it has room for: all three columns long, titles and notes at their longest,
  // words that do not break, a repo with a long name, both kinds, and ideas already on the plan.
  const ideas: Idea[] = Array.from({ length: 120 }, (_, i): Idea => {
    const title = i % 7 === 0 ? `${UNBROKEN}${UNBROKEN}${UNBROKEN}`.slice(0, 120) : i % 3 === 0 ? `Idea ${i}: rework ${LONG_REPO} for ${LONG_BRANCH}`.slice(0, 120) : `Idea ${i}: a plain thing for later`;
    const planned = i % 10 === 9;
    return {
      id: `i${i + 1}`,
      title,
      note: i % 4 === 0 ? `${'A note that goes on about the idea. '.repeat(7)}${UNBROKEN}`.slice(0, 240) : '',
      kind: i % 2 ? 'business' : 'feature',
      column: (['ideas', 'later', 'next-up'] as const)[i % 3]!,
      order: i + 1,
      repo: i % 5 === 0 ? { name: LONG_REPO, path: `${DEMO_HOME}/code/${LONG_REPO}` } : null,
      addedBy: i % 6 === 0 ? 'orchestrator' : 'page',
      addedAt: NOW - i * HOUR,
      movedAt: null,
      plannedAt: planned ? NOW - i * MIN : null,
      taskId: planned ? `t${i + 1}` : null,
    };
  });

  const checkup = inputs.checkup!;
  const kept = Array.from({ length: 25 }, (_, i) => ({ id: (0xc0000000 + i).toString(16), name: `${LONG_REPO}-${i}`, reason: `Uncommitted changes in ${LONG_BRANCH}` }));
  const settings = { ...inputs.settings, restartNeeded: ['port', 'roots', 'scanDepth', 'findingsDir'] as typeof inputs.settings.restartNeeded };

  return build(
    'stress',
    {
      ...inputs,
      roots,
      repos: snapOf(repos),
      sessions: snapOf({ sessions, skipped: 12 }),
      mcp: { ...snapOf({ servers, unparsed: [`${UNBROKEN} ${UNBROKEN} ${UNBROKEN}`] }), error: `claude mcp list failed: ${UNBROKEN}` },
      findings: snapOf({ dir: `${DEEP_ROOT}/findings`, exists: true, findings, invalid: Array.from({ length: 5 }, (_, i) => ({ file: `${UNBROKEN}-${i}.json`, reason: 'Unexpected token } in JSON' })) }),
      packages,
      terminals,
      tokens,
      guardrails: { ...inputs.guardrails, items: guardrails },
      tasks,
      ideas,
      reviews: { ...inputs.reviews!, files: reviewFiles },
      hiddenRepos: repos.filter((_, i) => i % 8 === 7).map((r) => r.path),
      fleet: { maxBackground: 6, busy: true },
      keepAwake: { mode: 'always', tool: 'caffeinate', running: true, since: NOW - 30 * DAY, working: 240, stopsAt: null, problem: `caffeinate exited: ${UNBROKEN}` },
      limits: { fiveHour: { usedPercent: 100, resetsAt: NOW + 4 * HOUR + 59 * MIN }, sevenDay: { usedPercent: 99, resetsAt: NOW + 6 * DAY }, readAt: NOW - 30_000 },
      pause: { paused: true, window: 'fiveHour', usedPercent: 100, resetsAt: NOW + 4 * HOUR + 59 * MIN, resumed: false },
      settings,
      checkup: { ...checkup, checks: checkup.checks.map((c, i) => (i % 2 ? { ...c, ok: false, detail: `Changed: ${UNBROKEN} ${c.detail}` } : c)) },
      cleanup: { ...inputs.cleanup!, confirmed: false, pending: 12_345, kept, error: `claude rm failed: ${UNBROKEN}`, archive: { pending: { folders: 12_345, bytes: 12_345 * 1024 ** 3 }, failed: true } },
      access: {
        refused: Array.from({ length: 6 }, (_, i) => ({ id: (0xd0000000 + i).toString(16), name: `${LONG_REPO}-${i}`, cwd: `${DEMO_HOME}/Documents/${LONG_REPO}-${i}`, sessionId: null, detail: `EPERM: operation not permitted, ${UNBROKEN}`, at: NOW - MIN })),
        probe: { version: '2.1.315', folder: `${DEMO_HOME}/Documents`, at: NOW - MIN, ok: false, detail: `Operation not permitted: ${UNBROKEN}` },
        version: '2.1.315',
        updatedAt: NOW - HOUR,
      },
      tabRecovery: { savedAt: NOW - DAY, setAside: `${DEEP_ROOT}/tabs.unreadable-${UNBROKEN}.json` },
      updates: staleBuild(inputs.updates),
    },
    {
      screens: Object.fromEntries(terminals.map((t) => [t.id, `${UNBROKEN.repeat(10)}\r\n${'$ npm test\r\n'.repeat(30)}`])),
      reads: {},
      reports: extras.reports,
      localFindings: findings.filter(isLocalFinding),
    },
  );
}
