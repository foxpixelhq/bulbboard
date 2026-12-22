// A made-up developer's machine for the demo build (npm run demo, the GitHub Pages site and the
// README screenshots). It goes through buildState like the real data, so the demo cannot drift
// from what the page expects. Nothing here is read from this machine, except the reviewer catalog that
// ships with Bulbboard in reviewers/.

import { readFileSync, readdirSync } from 'node:fs';
import { MAX_ACTIVE, MAX_PINNED, RECENT_KEPT, WAITING_KEPT } from './decisions.ts';
import path from 'node:path';
import type { AgentMatrixResult } from './agentMatrix.ts';
import { AGENTS } from './agentChoice.ts';
import { type CheckupReport, ISOLATION_ADVICE } from './checkup.ts';
import { demoAgentMatrix } from './demoAgents.ts';
import { type Finding, type FindingsResult, isLocalFinding } from './findings.ts';
import { keepsAwake } from './keepAwake.ts';
import type { Guardrail } from './guardrails.ts';
import type { Idea } from './ideas.ts';
import type { McpListResult } from './parsers/mcp.ts';
import { type ReviewFile, dayOf } from './review.ts';
import { type CatalogView, type Preset, type Role, catalogView, parsePreset, parseRole } from './reviewers.ts';
import { SETTINGS, type SettingsReport, GROUPS, GROUP_SUMMARIES } from './settings.ts';
import { type PaceValues, PACE_KEYS, paceView } from './workPace.ts';
import type { SetupReport } from './setup.ts';
import type { PackageChecker, PackageStatus } from './sources/packages.ts';
import type { Snapshot } from './sources/poller.ts';
import type { Repo } from './sources/repos.ts';
import { type SpecParts, newSpec } from './taskSpec.ts';
import { type Task } from './tasks.ts';
import type { FolderTrust, TrustView } from './trust.ts';
import { type DashboardState, type SessionView, type SessionsResult, type StateInputs, buildState } from './state.ts';
import { type DayTokens, localDate, startOfDay } from './tokens.ts';
import type { TokensByRepo } from './tokenUse.ts';
import { packageVersion } from './updates.ts';

const HOME = '/Users/ada';
const CODE = `${HOME}/code`;
const WORK = `${HOME}/work`;
const ORCHESTRATOR_DIR = `${HOME}/.config/bulbboard/orchestrator`;
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** The demo's two specs, each about its own task: what the Tasks card shows in four parts. */
export const TERRAFORM_SPEC: SpecParts = {
  problem: 'The infra repo still pins Terraform 1.8, and two modules use arguments 1.9 no longer accepts. Every plan prints deprecation warnings nobody reads.',
  discovery: ['modules/network and modules/dns use the removed arguments.', 'CI runs plan only; apply is by hand after a review.'],
  solution: 'Move the pin to 1.9, update the two modules, and show a clean plan in the review before anyone applies.',
  requirements: ['terraform plan on 1.9 prints no deprecation warning.', 'The plan changes no resource, only the provider lock.', 'Apply waits for an accepted review.'],
};

export const BACKFILL_SPEC: SpecParts = {
  problem: 'October is missing from the events table, so the monthly report is wrong.',
  discovery: ['The raw logs in the data-pipeline bucket still hold all of October.', 'The nightly job skipped October after the schema change.'],
  solution: 'Backfill October from the raw logs once, then compare the counts with the logs.',
  requirements: ['Every day of October has rows in the events table.', 'The row count per day matches the raw logs.', 'Running the backfill twice adds no rows.'],
};

/**
 * Recorded terminal screens by terminal id, screen text that sessions.read returns by session id, and
 * the report reviews.read returns, by review id.
 */
export type DemoState = DashboardState & { demo: DemoExtras };
export interface DemoExtras {
  screens: Record<string, string>;
  reads: Record<string, string>;
  reports: Record<string, string>;
  /** The findings of a local type (security) in whole: the state only counts them, findings.read gives them for one repo. */
  localFindings: Finding[];
  /** What agents.matrix answers (src/demoAgents.ts); a state without it has no agents to show. */
  agents?: AgentMatrixResult;
}

/** The made-up machine: what buildState gets, and what the demo answers besides the state. */
export interface DemoMachine {
  inputs: StateInputs;
  demo: DemoExtras;
}

function repo(root: string, name: string, git: Partial<NonNullable<Repo['git']>> | null, extra: Partial<Repo> = {}): Repo {
  return {
    path: `${root}/${name}`,
    root,
    name,
    cloud: { git: false, npm: false },
    git: git && { branch: 'main', detached: false, upstream: `origin/${git.branch ?? 'main'}`, ahead: 0, behind: 0, changed: 0, untracked: 0, ...git },
    gitError: null,
    origin: `git@github.com:ada-labs/${name}.git`,
    hasPackageJson: true,
    hasNodeModules: true,
    ...extra,
  };
}

/** A made-up session; keepsAwake comes from the server's rule, as sessionView sets it. */
function session(now: number, s: Partial<Omit<SessionView, 'keepsAwake'>> & Pick<SessionView, 'name' | 'cwd'>): SessionView {
  const id = s.id ?? Math.abs(hash(s.name!)).toString(16).padStart(8, '0').slice(0, 8);
  const view: Omit<SessionView, 'keepsAwake'> = {
    sessionId: `${id}-4c1e-4d2a-9b7f-${id}${id.slice(0, 4)}`,
    id,
    kind: 'background',
    status: 'idle',
    state: 'done',
    waitingFor: null,
    activity: 'idle',
    live: true,
    pid: 40_000 + (hash(s.name!) % 9000),
    startedAt: now - 2 * HOUR,
    context: null,
    waitingOn: null,
    fresh: false,
    asked: false,
    limit: null,
    apiError: null,
    ...s,
  };
  return { ...view, keepsAwake: keepsAwake(view) };
}

function hash(text: string): number {
  let h = 7;
  for (const c of text) h = (h * 31 + c.charCodeAt(0)) | 0;
  return Math.abs(h);
}

const context = (tokens: number, model: string, effort: string | null, now: number) => ({ tokens, model: `claude-${model}`, effort, at: now - 2 * MIN });

/**
 * Claude Code's trust of the demo's folders (src/trust.ts): every repo trusted by its own entry but
 * mobile-app, which nobody opened in Claude Code yet; Bulbboard's own two folders trusted by setup.
 */
function demoTrust(repos: Repo[]): TrustView {
  const own = (folder: string): FolderTrust => ({ folder, real: folder, key: folder, trusted: true, by: 'own', from: folder, refused: null });
  const not = (folder: string): FolderTrust => ({ folder, real: folder, key: folder, trusted: false, by: null, from: null, refused: null });
  return {
    file: `${HOME}/.claude.json`,
    error: null,
    folders: [
      ...repos.map((r) => ({ kind: 'repo' as const, name: r.name, root: r.root, ...(r.name === 'mobile-app' ? not(r.path) : own(r.path)) })),
      { kind: 'orchestrator' as const, name: 'Orchestrator', root: null, ...own(ORCHESTRATOR_DIR) },
      { kind: 'reviews' as const, name: 'Reviews', root: null, ...own(REVIEWS_DIR) },
    ],
    refused: [],
  };
}

export function demoState(now: number): DemoState {
  const { inputs, demo } = demoMachine(now);
  return { ...buildState(inputs), home: HOME, demo };
}

/**
 * The demo's inputs, before buildState: the visual tests (test/visual/fixtures.ts) start from them and
 * add or take away, so every state they show goes through buildState like the real one.
 */
export function demoMachine(now: number): DemoMachine {
  const version = packageVersion(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) ?? '0.0.0';
  const demoBuild = { version, commit: null, ahead: null, label: version };
  const repos: Repo[] = [
    repo(CODE, 'storefront', { branch: 'checkout-v2', ahead: 2, changed: 4, untracked: 1 }),
    repo(WORK, 'payments-api', { branch: 'fix/idempotency-keys', ahead: 1, changed: 2 }),
    repo(CODE, 'design-system', { branch: 'main' }),
    repo(WORK, 'mobile-app', { branch: 'main', behind: 3 }),
    repo(WORK, 'infra', { branch: 'terraform-1-9', changed: 1 }, { hasPackageJson: false }),
    repo(CODE, 'docs-site', { branch: 'main', untracked: 2 }),
    repo(WORK, 'data-pipeline', { branch: 'backfill-october', changed: 6 }, { hasPackageJson: false }),
    repo(CODE, 'cli-tools', { branch: 'main' }),
    repo(CODE, 'old-experiments', null, { cloud: { git: true, npm: true } }),
    repo(CODE, 'talk-2024', null, { cloud: { git: true, npm: true } }),
  ];
  const at = (name: string) => repos.find((r) => r.name === name)!.path;

  const orchestrator = session(now, {
    name: 'bulbboard-orchestrator',
    id: '5e1f0a77',
    cwd: ORCHESTRATOR_DIR,
    startedAt: now - 3 * HOUR,
    context: context(54_200, 'opus-5-5', 'xhigh', now),
  });
  const sessions: SessionView[] = [
    orchestrator,
    session(now, {
      name: 'storefront-checkout',
      cwd: at('storefront'),
      status: 'busy',
      state: 'running',
      activity: 'busy',
      startedAt: now - 52 * MIN,
      context: context(312_400, 'opus-5-5', 'xhigh', now),
      // Its own steps (~/.claude/tasks): the line under its task card.
      steps: { done: 3, total: 7, current: 'Writing the address form tests' },
    }),
    session(now, {
      name: 'storefront-review',
      cwd: at('storefront'),
      status: 'busy',
      state: 'running',
      activity: 'busy',
      startedAt: now - 95 * MIN,
      context: context(141_800, 'sonnet-5-5', 'high', now),
      title: 'Review the checkout v2 pull request',
      waitingOn: { sessionId: 'x', what: 'review of #142', since: now - 40 * MIN, until: now + 5 * HOUR },
    }),
    session(now, {
      name: 'payments-idempotency',
      cwd: at('payments-api'),
      // A permission prompt to run the migration (askingScreen): a dialog, not a question in a reply.
      status: 'waiting',
      waitingFor: 'permission prompt',
      state: 'blocked',
      activity: 'waiting',
      startedAt: now - 38 * MIN,
      context: context(188_300, 'sonnet-5-5', 'high', now),
    }),
    session(now, {
      name: 'design-tokens',
      cwd: at('design-system'),
      startedAt: now - 4 * HOUR,
      context: context(96_100, 'haiku-5-5', null, now),
    }),
    session(now, {
      name: 'infra-upgrade',
      cwd: at('infra'),
      status: 'done',
      live: false,
      activity: 'stopped',
      pid: null,
      startedAt: now - DAY - 3 * HOUR,
      context: context(402_000, 'opus-5-5', 'high', now),
    }),
    session(now, {
      name: 'data-pipeline-3',
      id: null,
      kind: 'interactive',
      state: null,
      status: 'busy',
      activity: 'busy',
      cwd: at('data-pipeline'),
      startedAt: now - 70 * MIN,
      context: context(233_700, 'opus-5-5', 'high', now),
      // Started by hand in a terminal, on no task: Unplanned in Tasks, with what it was asked as the title.
      title: 'Backfill October for the events table',
      steps: { done: 1, total: 4, current: 'Checking the row counts' },
    }),
  ];
  for (const s of sessions) s.waitingOn &&= { ...s.waitingOn, sessionId: s.sessionId };

  const findings: Finding[] = [
    {
      file: '2026-10-30-webhook-signature.json',
      type: 'security',
      title: 'Webhook signature is compared with ===, not in constant time',
      repo: 'payments-api',
      place: 'src/webhooks/verify.ts:41',
      evidence: "if (header === expected) return true; // string comparison leaks timing\n\nNode's crypto.timingSafeEqual is used elsewhere (src/auth/token.ts:12).",
      foundBy: { session: 'payments-idempotency', task: 'Idempotency keys on POST /charges' },
      status: 'new',
      createdAt: new Date(now - 25 * MIN).toISOString(),
      duplicates: [],
    },
    {
      file: '2026-10-30-cart-badge.json',
      type: 'bug',
      title: 'Cart badge keeps the old count after the last item is removed',
      repo: 'storefront',
      place: 'src/cart/Badge.tsx:18',
      evidence: 'The badge reads items.length from the previous render; removing the last item leaves "1".',
      foundBy: { session: 'storefront-checkout', task: 'Checkout v2 screens' },
      status: 'proposed',
      createdAt: new Date(now - 3 * HOUR).toISOString(),
      duplicates: [],
    },
    {
      file: '2026-10-29-form-reset.json',
      type: 'ux',
      title: 'Settings form clears every field after one validation error',
      repo: 'design-system',
      place: 'src/forms/Form.tsx:77',
      evidence: 'reset() runs in the error branch as well as on success.',
      foundBy: { session: 'design-tokens', task: 'Token names for dark mode' },
      status: 'accepted',
      createdAt: new Date(now - DAY).toISOString(),
      duplicates: [],
    },
  ];
  const findingsResult: FindingsResult = { dir: `${HOME}/.claude/findings`, exists: true, findings, invalid: [] };

  const mcp: McpListResult = {
    servers: [
      { name: 'claude.ai Linear', target: 'https://mcp.linear.app/mcp', transport: 'http', origin: 'claude.ai', health: 'needs-auth', statusText: 'Needs authentication', npmPackage: null },
      { name: 'claude.ai GitHub', target: 'https://api.githubcopilot.com/mcp', transport: 'http', origin: 'claude.ai', health: 'connected', statusText: 'Connected', npmPackage: null },
      { name: 'claude.ai Sentry', target: 'https://mcp.sentry.dev/mcp', transport: 'http', origin: 'claude.ai', health: 'connected', statusText: 'Connected', npmPackage: null },
      { name: 'context7', target: 'npx -y @upstash/context7-mcp', transport: 'stdio', origin: 'local', health: 'connected', statusText: 'Connected', npmPackage: '@upstash/context7-mcp' },
      { name: 'plugin:figma:figma', target: 'https://mcp.figma.com/mcp', transport: 'http', origin: 'plugin', health: 'connected', statusText: 'Connected', npmPackage: null },
    ],
    unparsed: [],
  };

  const packages: Record<string, PackageStatus> = {
    [at('mobile-app')]: {
      pending: false,
      check: {
        state: 'ok',
        checkedAt: now - 2 * HOUR,
        durationMs: 4100,
        packages: [
          { name: 'react-native', current: '0.79.2', wanted: '0.79.6', latest: '0.82.1', dependent: 'mobile-app', bump: 'major' },
          { name: 'expo', current: '53.0.9', wanted: '53.0.22', latest: '54.0.12', dependent: 'mobile-app', bump: 'major' },
          { name: 'zod', current: '4.1.3', wanted: '4.1.12', latest: '4.1.12', dependent: 'mobile-app', bump: 'minor' },
          { name: 'date-fns', current: '4.1.0', wanted: '4.1.0', latest: '4.3.0', dependent: 'mobile-app', bump: 'minor' },
          { name: 'prettier', current: '3.6.0', wanted: '3.6.2', latest: '3.6.2', dependent: 'mobile-app', bump: 'patch' },
        ],
      },
    },
    [at('storefront')]: {
      pending: false,
      check: {
        state: 'ok',
        checkedAt: now - 3 * HOUR,
        durationMs: 3800,
        packages: [{ name: 'next', current: '16.0.1', wanted: '16.0.3', latest: '16.0.3', dependent: 'storefront', bump: 'patch' }],
      },
    },
  };
  const checker = {
    status: (path: string): PackageStatus => packages[path] ?? { pending: false, check: { state: 'ok', checkedAt: now - 4 * HOUR, durationMs: 2900, packages: [] } },
    queue: { running: 0, queued: 0 },
  } as unknown as PackageChecker;

  const guardrails: Guardrail[] = [
    guardrail(now, 'a1b2c3d4', 'Run the tests and read the output before saying they pass', 'Reported green tests that were never run', null, 'Ada', 9 * DAY, true),
    guardrail(now, 'b2c3d4e5', 'Add money with the Money helpers, never as floats', 'Summed prices as floating point numbers', 'payments-api', 'payments-idempotency', 6 * DAY, true),
    guardrail(now, 'c3d4e5f6', 'Push only branches you created, and ask first', 'Pushed to a branch someone else was working on', null, 'Ada', 3 * DAY, true),
    guardrail(now, 'd4e5f6a7', 'Check the feature flag default in every environment', 'Assumed checkout_v2 was off in staging', null, 'storefront-checkout', 20 * MIN, false),
  ];

  // Two finished reviews: a council the orchestrator ran on the payments branch, not read yet, and a
  // copy editor alone on a guide, read yesterday.
  const catalog = demoCatalog();
  const seat = (id: string) => {
    const role = catalog.roles.find((r) => r.id === id)!;
    return { role: role.id, name: role.name, model: 'sonnet' as const };
  };
  const council: ReviewFile = {
    record: {
      id: `${dayOf(now - 26 * MIN)}-fix-idempotency-keys`,
      title: 'branch fix/idempotency-keys of payments-api',
      createdAt: now - 26 * MIN,
      target: {
        kind: 'ref',
        repo: at('payments-api'),
        mode: 'branch',
        label: 'fix/idempotency-keys',
        base: '3e8a1f0c9b2d4e6f8a0b1c2d3e4f5a6b7c8d9e0f',
        head: '9c41d7e2a6b8f0c3d5e7a9b1c3d5e7f9a1b3c5d7',
        baseLabel: 'origin/main',
        files: 6,
      },
      preset: 'security',
      seats: ['security-engineer', 'infra-engineer', 'staff-engineer'].map(seat),
      depth: 'medium',
      context: 'none',
      lang: 'en',
      focus: ['idempotency keys', 'retries'],
      coordinatorModel: 'sonnet',
      backend: 'session',
      session: { name: 'review-fix-idempotency-keys', id: 'a7c3e9f1' },
      status: 'started',
      error: null,
      seenAt: null,
      task: 't5',
      kind: 'review',
      challenge: true,
    },
    result: {
      verdict: 'changes-required',
      findings: [],
      earlier: [],
      challenges: [
        { seat: 'security-engineer', section: 'MUST', title: 'The key is saved after the charge, so two quick retries both charge', outcome: 'upheld', now: 'MUST' },
        { seat: 'infra-engineer', section: 'SHOULD', title: 'The migration cannot be rolled back', outcome: 'dropped', now: '' },
      ],
      recommendation: '',
      options: [],
      dissent: '',
      confidence: '',
      summary: 'Idempotency keys on POST /charges are the right design, but a key is saved only after the charge, so two quick retries can both charge the card.',
      must: 1,
      should: 2,
      consider: 1,
    },
    resultProblem: null,
  };
  const guide: ReviewFile = {
    record: {
      id: `${dayOf(now - DAY - 2 * HOUR)}-getting-started`,
      title: 'getting-started.md',
      createdAt: now - DAY - 2 * HOUR,
      target: { kind: 'path', path: `${at('docs-site')}/guides/getting-started.md`, label: 'getting-started.md', files: 1 },
      preset: 'text',
      seats: [seat('copy-editor')],
      depth: 'medium',
      context: 'none',
      lang: 'en',
      focus: [],
      coordinatorModel: 'sonnet',
      backend: 'session',
      session: { name: 'review-getting-started', id: 'b4d2f8a6' },
      status: 'started',
      error: null,
      seenAt: now - DAY,
    },
    result: {
      verdict: 'accept-with-changes',
      findings: [],
      earlier: [],
      challenges: [],
      recommendation: '',
      options: [],
      dissent: '',
      confidence: '',
      summary: 'Clear and correct for a first run; two steps use words the page never explains.',
      must: 0,
      should: 2,
      consider: 1,
    },
    resultProblem: null,
  };

  const analysis: ReviewFile = {
    record: {
      id: `${dayOf(now - 2 * DAY)}-analysis-webhook-retries`,
      title: 'webhook-retries.md',
      createdAt: now - 2 * DAY,
      target: { kind: 'subject', label: 'webhook-retries.md', files: 214, repo: at('payments-api'), head: '3e8a1f0c9b2d4e6f8a0b1c2d3e4f5a6b7c8d9e0f' },
      preset: 'code',
      seats: ['staff-engineer', 'qa-architect', 'infra-engineer'].map(seat),
      depth: 'medium',
      context: 'none',
      lang: 'en',
      focus: [],
      coordinatorModel: 'sonnet',
      backend: 'session',
      session: { name: 'analysis-webhook-retries', id: 'c8e1a4d7' },
      status: 'started',
      error: null,
      seenAt: now - DAY - 6 * HOUR,
      kind: 'analysis',
      challenge: true,
    },
    result: {
      verdict: 'proceed-with-changes',
      findings: [],
      earlier: [],
      challenges: [{ seat: 'qa-architect', section: 'SHOULD', title: 'No test plan for a retry storm', outcome: 'revised', now: 'CONSIDER' }],
      recommendation: 'Retry failed webhooks from a queue with backoff, behind a flag, after the idempotency fix ships.',
      options: [
        { n: 1, title: 'A queue with exponential backoff, behind a flag', recommended: true },
        { n: 2, title: 'Retry inline in the request, three times' },
      ].map((o) => ({ recommended: false, ...o })),
      dissent: 'The Infra and CI engineer would wait for a week of failure rates before choosing the backoff.',
      confidence: 'medium',
      summary: 'The three seats agree on a queue; the plan must say how a retried webhook stays idempotent.',
      must: 1,
      should: 1,
      consider: 2,
    },
    resultProblem: null,
  };

  const tokens: DayTokens[] = Array.from({ length: 14 }, (_, i) => {
    const ts = startOfDay(now, i - 13);
    const weekend = [0, 6].includes(new Date(ts).getDay());
    const scale = (weekend ? 0.25 : 1) * (0.6 + ((hash(`d${i}`) % 80) / 100)) * (i === 13 ? 0.55 : 1);
    const opus = Math.round(1_150_000 * scale);
    const sonnet = Math.round(420_000 * scale);
    const haiku = Math.round(90_000 * scale);
    const total = opus + sonnet + haiku;
    return {
      day: localDate(ts),
      input: Math.round(total * 0.72),
      output: total - Math.round(total * 0.72),
      cacheRead: Math.round(total * 38),
      replies: Math.round(total / 5200),
      byModel: { 'opus-5-5': opus, 'sonnet-5-5': sonnet, 'haiku-5-5': haiku },
    };
  });

  // The same days split by repo: each repo's share of the chart's total, the rest the orchestrator's and the reviews'.
  const chartTotal = tokens.reduce((n, d) => n + d.input + d.output, 0);
  const shares: [string, number][] = [['storefront', 0.31], ['payments-api', 0.24], ['data-pipeline', 0.15], ['design-system', 0.07], ['mobile-app', 0.02]];
  const tokensByRepo: TokensByRepo = {
    repos: shares.map(([name, share]) => ({ name, path: at(name), newTokens: Math.round(chartTotal * share) })),
    outside: { orchestrator: Math.round(chartTotal * 0.13), reviews: Math.round(chartTotal * 0.06), finished: 0 },
  };
  tokensByRepo.outside.finished = chartTotal - shares.reduce((n, [, share]) => n + Math.round(chartTotal * share), 0) - tokensByRepo.outside.orchestrator - tokensByRepo.outside.reviews;

  const checkup: CheckupReport = {
    agent: 'claude',
    version: '2.1.331',
    checkedAt: now - 40 * MIN,
    isolation: ISOLATION_ADVICE,
    checks: [
      { surface: 'claude --version', ok: true, detail: '2.1.331' },
      { surface: 'Flags: --bg, --resume, --name, --model, --effort', ok: true, detail: 'All listed in claude --help.' },
      { surface: 'Commands: agents, attach, logs, stop, mcp', ok: true, detail: 'All listed in claude --help.' },
      { surface: 'claude agents --json --all', ok: true, detail: '7 sessions read with every field Bulbboard uses.' },
      { surface: 'Status line input (rate_limits)', ok: true, detail: 'Usage readings arrive.' },
      { surface: 'Transcripts (~/.claude/projects/…/<session>.jsonl)', ok: true, detail: 'Model, effort and context size read from the latest reply.' },
    ],
  };
  const setup: SetupReport = {
    agent: 'claude',
    // Codex is on this made-up PATH, to show a planned agent that is found; OpenCode is not.
    agents: AGENTS.map((a) => ({ ...a, onPath: a.id !== 'opencode' })),
    claudeVersion: '2.1.331 (Claude Code)',
    auth: { loggedIn: true, method: 'claude.ai', provider: 'firstParty', plan: 'max', email: 'ada@example.com' },
    git: '2.50.1',
    node: 'v24.11.0',
    statusLine: 'bulbboard',
    skill: true,
    skills: { stale: [], missing: [], off: ['bulbboard-backlog-cleanup'] },
    setupCommand: 'bulbboard setup',
    claudeMd: true,
    guardrails: 'yes',
    cli: `${HOME}/.local/bin`,
  };

  const snap = <T>(data: T, ago = 4000): Snapshot<T> => ({ data, updatedAt: now - ago, attemptedAt: now - ago, error: null, running: false });
  const orchestratorTab = {
    id: 'demo-orchestrator',
    kind: 'attach' as const,
    label: 'Orchestrator',
    target: orchestrator.id,
    cwd: null,
    exited: false,
    exitCode: null,
    createdAt: now - 3 * HOUR,
  };

  const task = (id: string, title: string, state: Task['state'], extra: Partial<Task> = {}): Task => ({
    id,
    title,
    note: '',
    state,
    order: 0,
    worker: null,
    sessionId: null,
    repo: null,
    model: null,
    effort: null,
    branch: null,
    release: null,
    addedAt: now - 2 * DAY,
    startedAt: null,
    finishedAt: null,
    addedBy: null,
    changes: [],
    ...extra,
  });
  const taskRepo = (name: string) => ({ name, path: at(name) });
  // The task board: three at work (one waits on you, one idle), four planned, and what finished.
  const tasks: Task[] = [
    task('t1', 'Rotate the staging API keys', 'done', { addedAt: now - 10 * DAY, finishedAt: now - 9 * DAY, release: '1.7.4' }),
    task('t2', 'Signed webhooks for payments-api', 'done', { repo: taskRepo('payments-api'), addedAt: now - 3 * DAY, startedAt: now - 2 * DAY, finishedAt: now - DAY - 2 * HOUR, release: '1.8.0', worker: 'payments-webhooks', model: 'opus', effort: 'high' }),
    task('t3', 'Fix the cart total rounding', 'done', { repo: taskRepo('storefront'), addedAt: now - DAY, startedAt: now - 5 * HOUR, finishedAt: now - 2 * HOUR, release: '1.8.2', worker: 'storefront-cart', model: 'sonnet', effort: 'medium', branch: 'fix/cart-rounding' }),
    task('t4', 'Rename the internal tokens package', 'dropped', { addedAt: now - DAY, finishedAt: now - HOUR, note: 'Not worth the churn before the release.' }),
    task('t5', 'Idempotency keys for refunds', 'waiting-for-you', {
      repo: taskRepo('payments-api'),
      note: 'Needs the migration approved before it can run.',
      worker: 'payments-idempotency',
      model: 'sonnet',
      effort: 'high',
      branch: 'fix/idempotency-keys',
      startedAt: now - 38 * MIN,
    }),
    task('t6', 'Checkout v2: the address form', 'in-progress', { repo: taskRepo('storefront'), worker: 'storefront-checkout', model: 'opus', effort: 'xhigh', branch: 'checkout-v2', startedAt: now - 52 * MIN }),
    task('t7', 'Contrast pass on the design tokens', 'in-progress', { repo: taskRepo('design-system'), worker: 'design-tokens', model: 'haiku', effort: 'low', startedAt: now - 4 * HOUR }),
    // Two specs (src/taskSpec.ts): one waits for your accept, one you accepted in the chat.
    task('t8', 'Terraform 1.9 upgrade follow-up', 'next', { repo: taskRepo('infra'), note: 'Plan first; apply only after a review.', spec: newSpec(TERRAFORM_SPEC, now - 12 * MIN, 'orchestrator') }),
    task('t9', 'Backfill October for the data pipeline', 'next', {
      repo: taskRepo('data-pipeline'),
      spec: (() => {
        const spec = newSpec(BACKFILL_SPEC, now - 3 * HOUR, 'orchestrator');
        return { ...spec, accepted: { hash: spec.hash, at: now - 2 * HOUR, via: 'chat' as const, quote: 'Tak.', messageAt: now - 2 * HOUR - 30_000 } };
      })(),
    }),
    task('t10', 'Rewrite the getting-started page', 'next', { note: 'Independent review afterwards.' }),
    task('t11', 'Dependency bump for mobile-app', 'next', { repo: taskRepo('mobile-app') }),
  ].map((t, i) => ({ ...t, order: i + 1 }));

  // The Roadmap: two ideas, two later, one next up, and one already in the plan (as task t10), on the demo's repos.
  const idea = (id: string, title: string, column: Idea['column'], extra: Partial<Idea> = {}): Idea => ({
    id, title, note: '', kind: 'feature', column, order: 0, repo: null, addedBy: 'page', addedAt: now - 3 * DAY, movedAt: null, plannedAt: null, taskId: null, ...extra,
  });
  const ideas: Idea[] = [
    idea('i1', 'Team plan with a shared board', 'ideas', { kind: 'business', note: 'Per seat, billed monthly.' }),
    idea('i2', 'Export the plan as markdown', 'ideas', { repo: taskRepo('storefront') }),
    idea('i3', 'Light theme for the Mac app', 'later', { repo: taskRepo('design-system') }),
    idea('i4', 'Partnership with a terminal vendor', 'later', { kind: 'business', addedBy: 'orchestrator' }),
    idea('i5', 'Windows support through WSL', 'next-up', { repo: taskRepo('infra') }),
    idea('i6', 'A getting-started page for new users', 'next-up', { plannedAt: now - DAY, taskId: 't10' }),
  ].map((i, n) => ({ ...i, order: n + 1 }));

  const inputs: StateInputs = {
    roots: [CODE, WORK],
    repos: snap(repos, 20_000),
    sessions: snap<SessionsResult>({ sessions, skipped: 0 }),
    mcp: snap(mcp, 4 * MIN),
    findings: snap(findingsResult),
    tokensSource: snap(null, 3 * MIN),
    packages: checker,
    orchestratorDir: ORCHESTRATOR_DIR,
    terminals: [orchestratorTab],
    fleet: { maxBackground: 6, busy: false },
    keepAwake: { mode: 'while-working', tool: 'caffeinate', running: true, since: now - 3 * HOUR, working: sessions.filter((s) => s.keepsAwake).length, stopsAt: null, problem: null },
    limits: { fiveHour: { usedPercent: 46, resetsAt: now + 2 * HOUR + 10 * MIN }, sevenDay: { usedPercent: 31, resetsAt: now + 3 * DAY + 5 * HOUR }, weeklyOnly: false, readAt: now - 30_000 },
    pause: { paused: false, window: null, usedPercent: null, resetsAt: null, resumed: false },
    settings: demoSettings(),
    setup,
    checkup,
    tokens,
    tokensByRepo,
    guardrails: { file: `${HOME}/.config/bulbboard/guardrails.md`, max: 20, items: guardrails, suggestRetire: null },
    decisions: { file: `${HOME}/.config/bulbboard/decisions.json`, max: MAX_ACTIVE, recentKept: RECENT_KEPT, waitingKept: WAITING_KEPT, maxPinned: MAX_PINNED, items: [] },
    tasks,
    ideas,
    reviews: { dir: REVIEWS_DIR, files: [council, guide, analysis], catalog },
    hiddenRepos: [at('cli-tools')],
    // Confirmed long ago: this morning's run took two old sessions and left a review nobody read yet.
    cleanup: {
      enabled: true,
      afterDays: 3,
      keepPerRepo: 10,
      maxPerRun: 20,
      archiveDir: `${HOME}/.config/bulbboard/archive/sessions`,
      confirmed: true,
      pending: null,
      running: false,
      last: {
        at: now - 40 * MIN,
        removed: [
          { id: 'b7d46edc', name: 'fix-login', why: 'age', archived: null },
          { id: '3e1f0a7c', name: 'ledger-rates', why: 'age', archived: `${HOME}/.config/bulbboard/archive/sessions/ledger-rates-3e1f0a7c` },
        ],
        kept: [],
        failed: [],
        later: 0,
        protected: { orchestrator: 0, review: 1, continued: 0, 'unknown-age': 0, queued: 0 },
        recent: 2,
      },
      kept: [],
      error: null,
      archive: { pending: null, failed: false },
    },
    // A model switch an hour ago left a test server and its Chrome; this morning's check found a wait loop.
    leftovers: {
      everyMs: 5 * MIN,
      graceMs: 5_000,
      lastCheck: { at: now - 3 * MIN, ended: 0 },
      error: null,
      entries: [
        {
          at: now - 62 * MIN,
          reason: 'replaced',
          trigger: null,
          session: { jobId: '9a1c44e0', sessionId: '9a1c44e0-7b2d-4c1e-8f3a-1d2e3f4a5b6c', snapshot: null, name: 'checkout-copy' },
          why: 'they ran under checkout-copy when it was replaced',
          ended: [
            { pid: 48211, command: 'node ~/.claude/jobs/9a1c44e0/tmp/sab/src/main.ts' },
            { pid: 48230, command: 'chrome-headless-shell --headless --remote-debugging-pipe' },
          ],
          killed: [48230],
          survived: [],
        },
        {
          at: now - 4 * HOUR,
          reason: 'ended',
          trigger: 'start',
          session: { jobId: 'b7d46edc', sessionId: null, snapshot: null, name: 'fix-login' },
          why: 'its command line names the job folder of ended session b7d46edc',
          ended: [
            { pid: 31907, command: 'sh ~/.claude/jobs/b7d46edc/tmp/wait-past-prompt.sh fix-login' },
            { pid: 31915, command: 'sleep 3' },
          ],
          killed: [],
          survived: [],
        },
      ],
    },
    operator: 'Ada',
    // The version of this checkout, newest on origin: the toolbar shows it quietly.
    updates: {
      current: version,
      root: `${CODE}/bulbboard`,
      install: { kind: 'clone', prefix: null },
      source: 'origin',
      asks: 'origin',
      refusal: null,
      updated: null,
      restartPending: null,
      restartCuts: [],
      autoRestart: { on: true, armed: false, waiting: [], failed: null, warn: false },
      how: { kind: 'clone', label: null, prefix: null, command: null, canApply: true, blocked: null, sudo: null, rollback: 'npm run rollback' },
      startedAt: now - 3 * HOUR,
      tabsRestored: true,
      checking: false,
      fetchTriedAt: now - 2 * HOUR,
      fetchedAt: now - 2 * HOUR,
      fetchProblem: null,
      problem: null,
      origin: 'https://github.com/foxpixelhq/bulbboard.git',
      latest: null,
      loginItem: true,
      progress: null,
      // Running what is on disk: nothing to restart for.
      build: { running: demoBuild, disk: demoBuild, staleSince: null, newer: null, changedAt: null, unreleased: null },
      appStale: false,
      appBuild: { running: false, result: null },
    },
    startAtLogin: { on: true, file: `${HOME}/Library/LaunchAgents/com.bulbboard.server.plist` },
    trust: demoTrust(repos),
    now,
  };
  const asking = sessions.find((x) => x.name === 'payments-idempotency')!;
  return {
    inputs,
    demo: {
      screens: { [orchestratorTab.id]: orchestratorScreen() },
      reads: { [asking.id!]: askingScreen() },
      reports: { [council.record.id]: councilReport(council.record.title), [guide.record.id]: guideReport(guide.record.title), [analysis.record.id]: analysisReport(analysis.record.title) },
      agents: demoAgentMatrix(repos.filter((r) => !r.cloud.git).map((r) => ({ path: r.path, name: r.name })), now),
      // What findings.read answers for one repo: the findings the state only counts (src/findings.ts, isLocalFinding).
      localFindings: findings.filter(isLocalFinding),
    },
  };
}

/** The demo's building blocks, for test/visual/fixtures.ts. */
export { HOME as DEMO_HOME, ORCHESTRATOR_DIR as DEMO_ORCHESTRATOR_DIR, repo as demoRepo, session as demoSession };

function guardrail(now: number, id: string, rule: string, mistake: string, repo: string | null, by: string, age: number, approved: boolean): Guardrail {
  return { id, rule, mistake, repo, by, createdAt: now - age, approved, retiredAt: null, recurred: 0, promoted: false, proposedGlobal: false };
}

/** The settings dialog as a new install shows it, with Ada's name and folders. */
function demoSettings(): SettingsReport {
  const values = Object.fromEntries(Object.entries(SETTINGS).map(([key, spec]) => [key, spec.default])) as unknown as SettingsReport['values'];
  values.operatorName = 'Ada';
  values.roots = ['~/code', '~/work'];
  values.keepAwake = 'while-working';
  const sources = Object.fromEntries(Object.keys(SETTINGS).map((key) => [key, 'default'])) as SettingsReport['sources'];
  sources.operatorName = 'file';
  sources.roots = 'file';
  sources.keepAwake = 'file';
  return {
    file: '~/.config/bulbboard/settings.json',
    values,
    sources,
    restartNeeded: [],
    specs: Object.entries(SETTINGS).map(([key, spec]) => {
      const { pattern: _pattern, ...rest } = spec as typeof spec & { pattern?: RegExp };
      return { key: key as keyof typeof SETTINGS, ...rest };
    }),
    // A Mac of a fixed size, so the demo's Full speed is the same wherever it is built.
    workPace: paceView(Object.fromEntries(PACE_KEYS.map((key) => [key, values[key]])) as PaceValues, { cores: 10, memoryBytes: 24 * 2 ** 30 }),
    groups: GROUPS,
    summaries: GROUP_SUMMARIES,
    problems: [],
  };
}

/** The waiting worker's screen: a permission question, as `bulbboard read` shows it. */
function askingScreen(): string {
  return [
    '⏺ The idempotency keys need a new column, so I wrote the migration',
    '  db/migrations/0042_idempotency_keys.sql and the tests for it.',
    '',
    '⏺ Bash(npm run db:migrate -- --env local)',
    '',
    '────────────',
    ' Bash command',
    '',
    '   npm run db:migrate -- --env local',
    '   Apply pending migrations to the local database',
    '',
    ' Do you want to proceed?',
    ' ❯ 1. Yes',
    "   2. Yes, and don't ask again for npm run db:migrate commands",
    '   3. No, and tell Claude what to do differently (esc)',
  ].join('\n');
}

/** What the orchestrator's terminal shows in the demo: a request, two workers, one waiting on Ada. */
function orchestratorScreen(): string {
  const dim = (t: string) => `\x1b[2m${t}\x1b[22m`;
  const dot = (t: string) => `\x1b[38;2;242;166;123m⏺\x1b[39m ${t}`;
  const you = (t: string) => `\x1b[48;2;42;21;48m> ${t} \x1b[49m`;
  return [
    dim('Claude Code · ~/.config/bulbboard/orchestrator'),
    '',
    you('Ship checkout v2: payments first, then the storefront.'),
    '',
    dot('Two workers, one per repo:'),
    '  · payments-idempotency: idempotency keys on POST /charges',
    '  · storefront-checkout: the new checkout steps behind a flag',
    '',
    dot('Bash(bulbboard start payments-api --name payments-idem…)'),
    dim('  ⎿  Started payments-idempotency in the background.'),
    dot('Bash(bulbboard start storefront --name storefront-chec…)'),
    dim('  ⎿  Started storefront-checkout in the background.'),
    dot('Bash(bulbboard wait payments-idempotency storefront-che…)'),
    dim('  ⎿  Waiting on the user: payments-idempotency'),
    '',
    dot('payments-idempotency is waiting for you: it asks to run'),
    '  the database migration locally. Answer it from Calls for you.',
    '  storefront-checkout is still working. I will not merge',
    '  anything myself.',
    '',
    dim('─'.repeat(60)),
    '\x1b[1m❯\x1b[22m ',
    dim('─'.repeat(60)),
    dim('  Opus 5.5 · context 5% · 5h 46% · week 31%'),
  ].join('\r\n');
}

const REVIEWS_DIR = `${HOME}/.config/bulbboard/reviews`;

/**
 * The reviewer catalog that ships in reviewers/, parsed as loadCatalog parses it, its files listed
 * under Ada's install. The roles and presets are Bulbboard's own, so the demo's form offers the real ones.
 */
function demoCatalog(): CatalogView {
  const shipped = path.join(import.meta.dirname, '..', 'reviewers');
  const files = (kind: 'roles' | 'presets') =>
    readdirSync(path.join(shipped, kind))
      .filter((name) => name.endsWith('.md'))
      .sort()
      .map((name) => ({ file: `${CODE}/bulbboard/reviewers/${kind}/${name}`, text: readFileSync(path.join(shipped, kind, name), 'utf8') }));
  const roles = files('roles').map((f) => parseRole(f.file, f.text, 'built-in')).filter((r): r is Role => typeof r !== 'string');
  const presets = files('presets').map((f) => parsePreset(f.file, f.text, 'built-in')).filter((p): p is Preset => typeof p !== 'string');
  return catalogView({ roles, presets, problems: [] }, `${HOME}/.config/bulbboard/reviewers`);
}

/** The council's merged report, in the shape MERGE.md gives the coordinator. */
function councilReport(title: string): string {
  return `# Independent review: ${title}

**Verdict: CHANGES REQUIRED**

The branch adds idempotency keys to POST /charges: a key per request, the stored response replayed for
a retry, and a sweeper for old keys. The design is right and the tests cover a replay. The one blocking
weakness: the key is saved after the payment provider is called, so two retries that arrive together
both charge the card.

## Must fix

1. **The key is saved after the charge, not before.** Two requests with the same key that arrive
   together both miss the lookup and both reach the provider.
   Evidence: \`target/src/charges/create.ts:58\`, \`await provider.charge(input)\` runs before
   \`await keys.save(key, response)\` at line 64.
   Verified: \`target/src/charges/create.ts:58\` reads "const response = await provider.charge(input);"
   and line 64 "await keys.save(key, response);", with no lock or insert before them.
   Fix: insert the key first (\`INSERT … ON CONFLICT DO NOTHING\` on the unique key), charge only when
   the insert won, and answer the request that lost with 409 until the stored response is there.
   Raised by: Security engineer, Staff engineer.

## Converged

- The race above: Security engineer and Staff engineer, independently.

## Contested

- **How long a key lives.** Infra and CI engineer: 24 hours, the provider's retry window, so the table
  stays small. Staff engineer: 7 days, so a client that retries the next morning still gets its answer.
  Ruling: 24 hours, the window \`target/src/provider/client.ts:12\` names. Trade-off accepted: a very
  late retry is refused instead of replayed, for a table a seventh the size.

## Solo-critical

None.

## Should

1. **The stored response keeps the provider's whole reply**, billing address included, for a day.
   Store what a replay returns: status, charge id and amount. Evidence:
   \`target/src/idempotency/store.ts:31\`. Verified: it reads "body: JSON.stringify(providerReply),".
   (Security engineer)
2. **The sweeper scans the whole table every minute.** The migration adds no index on
   \`created_at\`. Evidence: \`target/db/migrations/0042_idempotency_keys.sql\`,
   \`target/src/idempotency/sweep.ts:9\`. Verified: the migration creates one index, on \`key\`, and
   line 9 reads "DELETE FROM idempotency_keys WHERE created_at < $1". (Infra and CI engineer)

## Consider

- \`IdemKey\` reads as a typo next to \`IdempotencyKey\` in the handler; one name across
  \`src/idempotency/\`. (Staff engineer)

## Questions for you

- A retry with the same key but a different amount: the Security engineer assumed it is refused (422),
  the Staff engineer that the first response is replayed. The code replays it. Which is meant?

## Challenge round

| Seat | Finding | Challenge | Reply | Outcome |
| --- | --- | --- | --- | --- |
| Security engineer | MUST 1: the key is saved after the charge | Is the save really after the charge, or in one transaction with it? | UPHOLD: \`target/src/charges/create.ts:58\` charges, \`:61\` saves, no transaction around them | upheld |
| Infra and CI engineer | SHOULD 2: the migration cannot be rolled back | \`target/db/migrations/0042_idempotency_keys.sql:14\` has a \`-- down\` section | UPHOLD, citing the same file without a line | dropped |

## Dropped

- The Infra and CI engineer's SHOULD that the migration cannot be rolled back: not verified:
  \`target/db/migrations/0042_idempotency_keys.sql\` has a \`-- down\` section at line 14 that drops the
  table, and the seat's reply to the challenge cited nothing else.
- The Security engineer's cross-lane note on the webhook signature compared with \`===\`
  (\`target/src/webhooks/verify.ts:41\`): real, but outside this change. Worth a finding of its own.

## Seats

| Seat | Model | Its verdict | Confidence | Verified | Rejected | Report |
| --- | --- | --- | --- | --- | --- | --- |
| Security engineer | sonnet | Changes required: the save-after-charge race | high | 2 | 0 | reports/security-engineer.md |
| Infra and CI engineer | sonnet | Accept with changes: index the sweeper | medium | 1 | 1 | reports/infra-engineer.md |
| Staff engineer | sonnet | Changes required: the same race, and one name | high | 1 | 0 | reports/staff-engineer.md |
`;
}

/** A council analysis: a plan weighed before it is built, with the options and the dissent. */
function analysisReport(title: string): string {
  return `# Council analysis: ${title}

**Verdict: PROCEED WITH CHANGES**

The plan retries failed webhooks. All three seats would build it, from a queue rather than inline, once
the idempotency fix has shipped. The biggest risk: the plan never says how a retried webhook stays
idempotent at the receiver.

## Recommendation

1. Ship the idempotency fix first.
2. Add a retry queue with exponential backoff, off by default behind \`WEBHOOK_RETRIES\`.
3. Out of scope: retries for webhooks older than 24 hours.

## Options

- **A queue with exponential backoff, behind a flag** (recommended; Staff engineer, QA architect): failures
  stay out of the request path. Against: one more moving part.
- **Retry inline, three times** (no seat): simplest. Against: a slow receiver holds a worker.

## Dissent

The Infra and CI engineer: "Measure a week of failure rates before choosing the backoff; the plan's
numbers are guesses." (\`subject/file-webhook-retries.md\`, "retry after 1, 5 and 25 minutes")

## Must address

1. The plan sends a retried webhook with a new id, so a receiver cannot tell it from a new event.
   Verified: \`subject/file-webhook-retries.md\` reads "each attempt gets a fresh event id". Send the same
   id on every attempt. (Staff engineer, QA architect)

## Challenge round

| Seat | Finding | Challenge | Reply | Outcome |
| --- | --- | --- | --- | --- |
| QA architect | SHOULD 2: no test plan for a retry storm | The plan caps retries at three per event; a storm needs many events failing at once | REVISE: SHOULD to CONSIDER | revised |

## Seats

| Seat | Model | Its recommendation | Confidence | Verified | Rejected | Report |
| --- | --- | --- | --- | --- | --- | --- |
| Staff engineer | sonnet | A queue, behind a flag | high | 1 | 0 | reports/staff-engineer.md |
| QA architect | sonnet | A queue; same event id on every attempt | medium | 1 | 0 | reports/qa-architect.md |
| Infra and CI engineer | sonnet | Measure first, then a queue | medium | 0 | 0 | reports/infra-engineer.md |
`;
}

/** A single seat's report: no council, nothing merged. */
function guideReport(title: string): string {
  return `# Independent review: ${title}

**Verdict: ACCEPT WITH CHANGES**

## VERDICT

A clear guide that takes a new user from install to a first deploy in the order they need it. Two steps
use words the page never explains, and one command is shown with a prompt character that breaks a paste.

## MUST

None.

## SHOULD

1. "Provision a workspace" (line 34) and "the edge profile" (line 52) are used before they are
   explained, and never linked. Say what each is in one clause where it first appears.
   Verified: line 34 reads "Next, provision a workspace for your team.", line 52 "Deploy with the
   edge profile."; neither term appears earlier on the page.
2. The install command is shown as \`$ npm install -g ada-cli\` (line 12); pasted as shown, the \`$\`
   fails. Drop the prompt character, as the other code blocks do.
   Verified: line 12 reads "$ npm install -g ada-cli"; the blocks at lines 20 and 45 have no \`$\`.

## CONSIDER

- "Simply" (lines 8 and 41) tells a reader who is stuck that it should have been easy. Cut it.

## ASSUMED

- That the reader has Node installed: the page says so only in a footnote.

## CROSS-LANE

None.

## OPEN QUESTION

None.

## CONFIDENCE

High: the page is short and self-contained.
`;
}
