import { homedir } from 'node:os';
import path from 'node:path';
import { appDirChoice, expandHomeIn } from './brand.ts';

/** Bulbboard's own files. Nothing here lives in the project folder, so an install can be read-only. */
export interface AppPaths {
  dir: string;
  /** The key every API call and terminal socket needs. */
  token: string;
  settings: string;
  /** The node and the clone setup last ran from; the Mac app reads it to start the server (src/install.ts). */
  runtime: string;
  /** Plan usage readings written by bin/statusline.mjs, one file per session. */
  limits: string;
  /** The orchestrator session's folder; its CLAUDE.md is written there on every start. */
  orchestrator: string;
  cache: string;
  /** "Waiting on others" notes, one file per session. */
  waits: string;
  /** Terminal tabs to reattach after a restart. */
  tabs: string;
  /** The last ten tab lists, tabs-<time>.json, for when tabs.json cannot be read (src/tabs.ts). */
  tabSnapshots: string;
  /** Until when "Resume anyway" holds, so a restart keeps it. */
  resume: string;
  guardrails: string;
  /** Active guardrails as Markdown, imported by ~/.claude/CLAUDE.md. */
  guardrailsMarkdown: string;
  /** Repos hidden from the page. */
  hidden: string;
  hiddenAgents: string;
  /** Whether the setup guide was finished or skipped. */
  guide: string;
  /** Every change the setup guide made outside this folder, one line each. */
  changes: string;
  /**
   * Independent reviews: the one folder every review session runs in (trusted once) and their archive,
   * one subfolder per review.
   */
  reviews: string;
  /** Your own reviewer roles and presets, beside the built-in ones. */
  reviewers: string;
  /** Whether you confirmed the session cleanup, and what its last run did. */
  cleanup: string;
  /** The processes Bulbboard ended because their session had ended (src/leftovers.ts). */
  leftovers: string;
  /** The stops at the plan limit Bulbboard already sent "continue" for (src/limitContinue.ts). */
  limitContinue: string;
  /** The orchestrator handoffs: which sessions were asked, and the latest handoffs (src/handoff.ts). */
  handoff: string;
  /** The workers that wait on the orchestrator: notices sent and questions passed on to the person (src/workerAsks.ts). */
  workerAsks: string;
  /** The orchestrator's handoff files, <time>.md: what Bulbboard knows when one session takes over from another (src/anchor.ts). */
  handoffNotes: string;
  /** The person's standing orders and decisions, with the history (src/decisions.ts). */
  decisions: string;
  /** Hashes of what Bulbboard typed into the orchestrator, never proof of the person's words (src/quoteCheck.ts). */
  typedIntoOrchestrator: string;
  /** How many secrets were taken out of findings, guardrails and task notes, and where (src/scrub.ts). */
  redactions: string;
  /** Which session started each background session through the CLI (src/starters.ts). */
  starters: string;
  /** tmp/ files of sessions the cleanup removed, one folder per session. */
  sessionArchive: string;
  /** Starts, reviews and wakes waiting for room (src/startQueue.ts). */
  startQueue: string;
  /** The orchestrator's task board: the work it planned, in order (src/tasks.ts). */
  worklist: string;
  /** The Roadmap: feature and business ideas for later, apart from the task board (src/ideas.ts). */
  ideas: string;
  /** How many person-only requests from inside a session were refused, and the last one (src/personOnly.ts). */
  personOnly: string;
  /** What each task was started with, one file per task (src/tasks.ts); a review against a task reads it. */
  taskStarts: string;
  /** What the orchestrator keeps about each task for itself, one file per task; never sent to the page (src/tasks.ts). */
  taskDetails: string;
  /** What the transcripts say about agent and skill use, per transcript (src/usage.ts); can be deleted any time. */
  usageCache: string;
  /** The person's modules, one folder each (src/modules.ts, docs/modules.md). */
  modules: string;
  /** The SHA-256 of each module's manifest and code you approved; outside the modules folder (src/modules.ts). */
  moduleApprovals: string;
  /** Each module's own JSON store (src/moduleServer.ts, storage), outside the modules folder. */
  moduleData: string;
  /** One line per call a module made through the relay, without its content (src/moduleProxy.ts). */
  moduleCalls: string;
  /** The Claude Code version `bulbboard law-check` last proved the law-research sandbox on (src/lawProof.ts). */
  lawProof: string;
  /** Every pull request Bulbboard turned GitHub's auto-merge on or off for, one JSON line each (src/autoMerge.ts). */
  autoMerge: string;
}

/**
 * ~/.config/bulbboard, or <prefix>HOME (tests point it at a scratch folder); chooseAppDir in
 * src/brand.ts has the order, which already knows the folder of the new name.
 */
export function appPaths(env: NodeJS.ProcessEnv = process.env): AppPaths {
  return appPathsIn(appDirChoice(env).dir);
}

/** Every file in the data folder `dir`. The server chooses the folder once, at start (src/main.ts). */
export function appPathsIn(dir: string): AppPaths {
  return {
    dir,
    token: path.join(dir, 'token'),
    settings: path.join(dir, 'settings.json'),
    runtime: path.join(dir, 'runtime.json'),
    limits: path.join(dir, 'limits'),
    orchestrator: path.join(dir, 'orchestrator'),
    cache: path.join(dir, 'cache'),
    waits: path.join(dir, 'waits'),
    tabs: path.join(dir, 'tabs.json'),
    tabSnapshots: path.join(dir, 'tab-snapshots'),
    resume: path.join(dir, 'resume.json'),
    guardrails: path.join(dir, 'guardrails.json'),
    guardrailsMarkdown: path.join(dir, 'guardrails.md'),
    hidden: path.join(dir, 'hidden.json'),
    hiddenAgents: path.join(dir, 'hidden-agents.json'),
    guide: path.join(dir, 'guide.json'),
    changes: path.join(dir, 'changes.log'),
    reviews: path.join(dir, 'reviews'),
    reviewers: path.join(dir, 'reviewers'),
    cleanup: path.join(dir, 'cleanup.json'),
    leftovers: path.join(dir, 'leftovers.json'),
    limitContinue: path.join(dir, 'limit-continue.json'),
    handoff: path.join(dir, 'handoff.json'),
    workerAsks: path.join(dir, 'worker-asks.json'),
    handoffNotes: path.join(dir, 'handoff'),
    decisions: path.join(dir, 'decisions.json'),
    typedIntoOrchestrator: path.join(dir, 'typed-into-orchestrator.json'),
    redactions: path.join(dir, 'redactions.json'),
    starters: path.join(dir, 'starters.json'),
    sessionArchive: path.join(dir, 'archive', 'sessions'),
    startQueue: path.join(dir, 'start-queue.json'),
    worklist: path.join(dir, 'worklist.json'),
    ideas: path.join(dir, 'ideas.json'),
    personOnly: path.join(dir, 'person-only.json'),
    taskStarts: path.join(dir, 'task-starts'),
    taskDetails: path.join(dir, 'task-details'),
    usageCache: path.join(dir, 'usage-cache.json'),
    modules: path.join(dir, 'modules'),
    moduleApprovals: path.join(dir, 'module-approvals.json'),
    moduleData: path.join(dir, 'module-data'),
    moduleCalls: path.join(dir, 'module-calls.jsonl'),
    lawProof: path.join(dir, 'law-sandbox-proof.json'),
    autoMerge: path.join(dir, 'auto-merge.jsonl'),
  };
}

export const expandHome = (p: string): string => expandHomeIn(homedir(), p);

/** Where the bulbboard-park-finding skill writes findings unless the Findings folder setting says otherwise (src/settings.ts). */
export const DEFAULT_FINDINGS_DIR = '~/.claude/findings';
