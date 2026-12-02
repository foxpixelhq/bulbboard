// What the actions in src/actions/*.ts work with: the parts src/main.ts (the composition root) puts
// together, and the lookups and checks several groups of actions share.
import path from 'node:path';
import type { AgentMatrixResult } from '../agentMatrix.ts';
import type { AgentRemover } from '../agentRemoval.ts';
import type { AutoMergeDeps } from '../autoMerge.ts';
import type { CheckupReport } from '../checkup.ts';
import type { SessionCleanup } from '../cleanup.ts';
import type { ActionResult, SessionControl } from '../control.ts';
import type { BriefingDeps } from '../briefing.ts';
import type { DecisionStore } from '../decisions.ts';
import type { FindingsResult } from '../findings.ts';
import type { GuideFile } from '../guide.ts';
import type { ForeignFindings } from '../install.ts';
import type { Handoff } from '../handoff.ts';
import type { WorkerAsks } from '../workerAsks.ts';
import { ORCHESTRATOR_NAME } from '../orchestrator.ts';
import type { HiddenRepos } from '../hidden.ts';
import type { HiddenAgentNames } from '../hiddenAgents.ts';
import type { GuardrailStore } from '../guardrails.ts';
import type { LimitContinue } from '../limitContinue.ts';
import type { ModuleStore } from '../modules.ts';
import type { ModuleServer } from '../moduleServer.ts';
import type { PauseState, PlanLimits } from '../limits.ts';
import type { TypedLedger } from '../quoteCheck.ts';
import type { ConfigSeenBy } from '../configWatch.ts';
import type { Redactions } from '../scrub.ts';
import type { AccessWatch } from '../macAccess.ts';
import type { Brief } from '../orchestrator.ts';
import type { Session } from '../parsers/agents.ts';
import type { AppPaths } from '../paths.ts';
import { type ReviewDefaults, type ReviewFile, isReviewSession } from '../review.ts';
import type { Catalog } from '../reviewers.ts';
import type { Runner } from '../run.ts';
import type { ActionResponse, Caller } from '../server.ts';
import type { SettingsStore } from '../settings.ts';
import type { SetupReport } from '../setup.ts';
import type { IdeaStore } from '../ideas.ts';
import type { TaskAuthor, TaskStore } from '../tasks.ts';
import type { PackageChecker } from '../sources/packages.ts';
import type { Poller } from '../sources/poller.ts';
import type { Repo } from '../sources/repos.ts';
import type { StartQueue } from '../startQueue.ts';
import type { Starters } from '../starters.ts';
import { mayResume } from '../starters.ts';
import type { SessionView, SessionsResult } from '../state.ts';
import type { Platform } from '../platform/types.ts';
import type { SandboxGate } from '../lawResearch.ts';
import type { TerminalManager } from '../terminals.ts';
import type { TrustWatch } from '../trust.ts';
import type { Updater } from '../updates.ts';
import { refuse } from './respond.ts';

/** The pollers the actions read or ask to read again (src/main.ts starts them). */
export interface ActionPollers {
  sessions: Poller<SessionsResult>;
  repos: Poller<Repo[]>;
  findings: Poller<FindingsResult>;
  limits: Poller<PlanLimits>;
  setup: Poller<SetupReport>;
  reviews: Poller<{ files: ReviewFile[]; catalog: Catalog }>;
  checkup: Poller<CheckupReport>;
}

export interface ActionContext {
  home: string;
  /** The operating system's notifications and start at login (src/platform/). */
  platform: Platform;
  /** The clone Bulbboard runs from. */
  projectRoot: string;
  paths: AppPaths;
  run: Runner;
  settings: SettingsStore;
  control: SessionControl<SessionView>;
  startQueue: StartQueue;
  starters: Starters;
  terminals: TerminalManager;
  cleanup: SessionCleanup;
  folderAccess: AccessWatch;
  /** Claude Code's folder trust of the folders Bulbboard needs, and starts it refused as untrusted (src/trust.ts). */
  trust: TrustWatch;
  hiddenRepos: HiddenRepos;
  /** Names from history that the Agents section hides (src/hiddenAgents.ts). */
  hiddenAgentNames: HiddenAgentNames;
  packages: PackageChecker;
  guardrails: GuardrailStore;
  /** The person's standing orders and decisions (src/decisions.ts). */
  decisions: DecisionStore;
  /** What the anchor and the handoff file are made of (src/briefing.ts). */
  briefing: BriefingDeps;
  /** Writes the handoff file; its path, or null when it could not be written. */
  handoffNote: () => Promise<string | null>;
  /** The orchestrator's task board (src/tasks.ts). */
  tasks: TaskStore;
  /** The Roadmap: feature and business ideas for later (src/ideas.ts). */
  ideas: IdeaStore;
  updater: Updater;
  limitContinue: LimitContinue;
  /** Handing the orchestrator off to a fresh session (src/handoff.ts). */
  handoff: Handoff;
  /** The workers that wait on the orchestrator, and the questions it passed on to the person (src/workerAsks.ts). */
  workerAsks: WorkerAsks;
  /** What Bulbboard typed into the orchestrator: never proof of the person's words (src/quoteCheck.ts). */
  typedLedger: TypedLedger;
  /** What was taken out of findings, guardrails and task notes (src/scrub.ts). */
  redactions: Redactions;
  /** The person's modules and the approvals they gave (src/modules.ts). */
  modules: ModuleStore;
  /** The server parts of approved modules (src/moduleServer.ts); an approval loads one. */
  moduleServer: Pick<ModuleServer, 'load'>;
  pollers: ActionPollers;
  /**
   * Checks again whether gh is ready for push-branch (src/ghReady.ts), for Health too: why not and the fix, or null.
   * Left out where nothing checks it (a test's context): Settings then says nothing of gh.
   */
  ghReady?: () => Promise<string | null>;
  /**
   * What `bulbboard auto-merge` and the setting Merge pull requests when CI is green work with (src/autoMerge.ts): gh, the
   * setting, the reviews and the log. Left out where nothing merges (a test's context): the command is refused.
   */
  autoMerge?: AutoMergeDeps;
  /** Latest session list, null before the first read. */
  sessions: () => SessionView[] | null;
  /** The scanned repos, [] before the first scan. */
  repos: () => Repo[];
  isOrchestrator: (s: Session) => boolean;
  orchestrator: () => SessionView | null;
  /** "The orchestrator", or the session's name (its id's start without one). */
  nameOf: (s: SessionView) => string;
  /** The agent and skill matrices (src/agentMatrix.ts); a scan is shared and kept for a few seconds. */
  agentMatrix: () => Promise<AgentMatrixResult>;
  /** Deleting agents and skills of yours from the page, by a move into the archive (src/agentRemoval.ts). */
  agentRemover: AgentRemover;
  /** Whether new work is paused at the plan usage line. */
  pause: () => PauseState;
  /** The orchestrator's instructions as the settings say now. */
  brief: () => Brief;
  reviewDefaults: () => ReviewDefaults;
  reviewCatalog: () => Promise<Catalog>;
  /** Built-in reviewer roles, presets and the seat protocol. */
  builtInReviewers: string;
  /** Tries the first queued start; never throws. */
  drainQueue: () => void;
  /** A review's record once its session started or could not start. */
  reviewStarted: (id: string, name: string, started: ActionResult) => Promise<void>;
  /**
   * What Claude Code loads as the person last saw it (src/configWatch.ts): Health's I have seen it, or the person's words
   * in the chat (typed after the change was found), acknowledge a change; turning the hold off releases one that waits.
   */
  configWatch?: {
    acknowledge(by: ConfigSeenBy): Promise<number>;
    acknowledgeChat(quote: string, found: { at: number; said: string; saidAt: number | null }): Promise<number | { before: number } | { missing: string[] }>;
    release(): Promise<void>;
  };
  /** Whether law research may run on the installed Claude Code (src/lawProof.ts SandboxProof.peek), for a review's notes. */
  lawSandbox?: () => Promise<SandboxGate>;
  /** Check again on Health: the law-research sandbox check now, whatever the day limit says (src/lawProof.ts recheck). */
  lawRecheck?: () => Promise<SandboxGate>;
  /** keep awake as its setting says now. */
  updateAwake: () => void;
  /** Whether the setup guide is still to run on a first start (the state's guide.auto). */
  guideAuto: () => boolean;
  /** The setup guide was finished or skipped, or the tour was closed (the state's guide). */
  setGuide: (guide: GuideFile) => void;
  /** The guide's adopt/own question while it is open (src/install.ts findingsOffer), else null. */
  findingsOffer: () => ForeignFindings | null;
  /** Calls for you no longer says tabs.json could not be read. */
  dismissTabRecovery: () => void;
  /** "Resume anyway": new work goes on until this reset time. */
  setResumedUntil: (at: number | null) => void;
}

/** A value given as text, trimmed; null when it is no text or empty. */
export const text = (value: unknown) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null);

/** Who a queued start was asked for by: a session through the CLI, or the page. */
export function queuedBy(caller: Caller): { by: string | null; fromPage: boolean } {
  return { by: caller.fromPage ? null : caller.sessionId, fromPage: caller.fromPage };
}

/** The lookups and checks that need the context, for the actions of every group. */
export function helpers(ctx: ActionContext) {
  const { settings, sessions, repos, isOrchestrator, nameOf, startQueue, starters, terminals } = ctx;

  /** A scanned repo by full path, or by folder name when only one repo has it. */
  function findRepo(value: unknown): { repo: Repo } | { error: ActionResponse } {
    if (typeof value !== 'string' || value === '') return { error: refuse('invalid', 'Name a repo.') };
    const byPath = repos().find((r) => r.path === value);
    if (byPath) return { repo: byPath };
    const byName = repos().filter((r) => r.name === value || path.basename(r.path) === value);
    if (byName.length === 1) return { repo: byName[0]! };
    if (byName.length > 1) {
      return { error: refuse('invalid', `More than one repo is called ${value}: ${byName.map((r) => r.path).join(', ')}. Use the full path.`) };
    }
    return { error: refuse('not-found', `No scanned repo called ${value}.`) };
  }

  /** A background session by id or name; a name that was stopped and started again resolves to its newest run. */
  function findBackground(body: Record<string, unknown>): SessionView | null {
    const wanted = typeof body.session === 'string' ? body.session : typeof body.id === 'string' ? body.id : null;
    if (!wanted) return null;
    // The orchestrator by the name the session list gives it, too.
    const matches = (sessions() ?? []).filter(
      (s) => s.kind === 'background' && s.id && (s.id === wanted || s.name === wanted || (wanted === ORCHESTRATOR_NAME && isOrchestrator(s))),
    );
    return matches.sort((a, b) => Number(b.live) - Number(a.live) || (b.startedAt ?? 0) - (a.startedAt ?? 0))[0] ?? null;
  }

  /** "the user" opens a sentence as "The user". */
  const Operator = () => settings.operator().replace(/^\p{Ll}/u, (c) => c.toUpperCase());

  /**
   * How a caller is named in messages and in what it writes (`by`). "the orchestrator" only for the proved orchestrator:
   * a session's own name is its to choose, so one that reads so is named as a session. Never a check of who may do
   * what: that is taskAuthor's kind.
   */
  function callerName(caller: Caller): string {
    const session = caller.sessionId ? (sessions() ?? []).find((s) => s.sessionId === caller.sessionId) : null;
    if (session && isOrchestrator(session)) return 'the orchestrator';
    if (session?.name && /^\s*the\s+orchestrator\s*$/i.test(session.name)) return `a session named ${session.name.trim()}`;
    return session?.name ?? 'a session';
  }

  /** Sessions may not steer the orchestrator, and nothing a session sends goes out while work is paused. */
  function sessionLimits(caller: Caller, target: SessionView | null, verb: string): ActionResponse | null {
    if (caller.fromPage) return null;
    if (target && isOrchestrator(target)) return refuse('forbidden', `Only ${settings.operator()} can ${verb} the orchestrator.`);
    const now = ctx.pause();
    if (now.paused && (verb === 'start' || verb === 'message')) {
      return refuse('paused', `New work is paused at ${Math.round(now.usedPercent ?? 0)}% plan usage. ${Operator()} can resume on the Bulbboard page.`);
    }
    return null;
  }

  /** From the CLI, only the orchestrator and the session that started a worker may wake it or move it to another model. */
  function resumeLimits(caller: Caller, target: SessionView, verb: string): ActionResponse | null {
    const who = { fromPage: caller.fromPage, sessionId: caller.sessionId, orchestrator: taskAuthor(caller)?.kind === 'orchestrator' };
    if (mayResume(who, starters.startedBy(target, sessions() ?? []))) return null;
    return refuse('forbidden', `Only ${settings.operator()}, the orchestrator and the session that started ${nameOf(target)} can ${verb} it.`);
  }

  /**
   * A review session is written to only from the page: a session (often the author of the work under
   * review) could otherwise ask an idle reviewer for another verdict, which Bulbboard would read again.
   * The orchestrator may still wait for it, read its screen, stop it and wake it (resumeLimits: a wake
   * resumes it in its sandbox and sends no text). A review session is told as
   * resumeInSandbox tells it: by the reviews folder under either name (a link may lead to it) or by
   * its review's record.
   */
  async function reviewLimits(caller: Caller, target: SessionView, verb: string): Promise<ActionResponse | null> {
    if (caller.fromPage || !(await isReviewSession(target, ctx.paths.reviews))) return null;
    return refuse('forbidden', `${nameOf(target)} is a review; only ${settings.operator()} can ${verb} it, on the Bulbboard page.`);
  }

  function defaultName(base: string): string {
    const clean = base.replace(/[^\w.-]+/g, '-').replace(/^[^A-Za-z0-9]+/, '').slice(0, 40) || 'session';
    const taken = new Set([...(sessions() ?? []).map((s) => s.name), ...startQueue.names()]);
    for (let n = 1; ; n++) if (!taken.has(`${clean}-${n}`)) return `${clean}-${n}`;
  }

  function openTerminal(spec: Parameters<TerminalManager['open']>[0]): ActionResponse {
    const terminal = terminals.open(spec);
    if ('error' in terminal) return refuse(terminal.code, terminal.error);
    return { status: 200, body: { ok: true, message: `Opened ${terminal.label}.`, terminal } };
  }

  /** Takes a start off the queue by name or key; a review's record says so. null when nothing is queued under it. */
  function cancelQueued(match: string): ActionResult | null {
    const entry = startQueue.entries().find((e) => e.key === match || e.name === match);
    const cancelled = match ? startQueue.cancel(match) : null;
    if (cancelled?.ok && entry?.work.kind === 'review') {
      void ctx.reviewStarted(entry.work.review, entry.name, { ok: false, code: 'failed', message: 'Taken off the start queue before it started.' });
    }
    return cancelled;
  }

  /** The live session the CLI runs in, if it runs in one. */
  function callerSession(caller: Caller): SessionView | null {
    return caller.sessionId ? ((sessions() ?? []).find((s) => s.sessionId === caller.sessionId && s.live) ?? null) : null;
  }

  /**
   * Who writes to the task board, as the server can tell: the page by its Origin, the orchestrator by
   * its session's folder, any other session by the id the CLI sent, proved by its process
   * (src/sessionProof.ts), and the name the session list has for it, `cli` outside any session and for a
   * request whose session was not proved: it gets no session's rights. Nothing the caller wrote in the body
   * counts. null while the session list does not name the session yet (it has not been read, or the
   * session just started) or the check of its process did not finish: the orchestrator cannot be told from
   * a worker yet, and the caller is told to ask again.
   */
  function taskAuthor(caller: Caller): TaskAuthor | null {
    if (caller.fromPage) return { kind: 'page' };
    if (caller.claim?.proof === 'unlisted' || caller.claim?.proof === 'unsure') return null;
    if (caller.sessionId === null) return { kind: 'cli' };
    const list = sessions();
    if (list === null) return null;
    const session = list.find((s) => s.sessionId === caller.sessionId);
    if (session && isOrchestrator(session)) return { kind: 'orchestrator' };
    return { kind: 'session', sessionId: caller.sessionId, name: session?.name ?? null };
  }

  /**
   * The answer for a caller taskAuthor cannot tell yet (null), with the reason: the check of the sending
   * process did not finish (its cause), the session list does not name the session yet, or it has not been
   * read. Each is a "try again in a moment"; the anchor hook asks again on the words of each (bin/bulbboard.mjs).
   */
  function notYet(caller: Caller): ActionResponse {
    if (caller.claim?.proof === 'unsure') {
      return refuse('busy', `Bulbboard did not finish checking that this call comes from the session it names (${caller.claim.why ?? 'no reason given'}). Try again in a moment.`);
    }
    if (caller.claim?.proof === 'unlisted' && sessions() !== null) return refuse('busy', 'Bulbboard does not know this session yet. Try again in a moment.');
    return refuse('busy', 'Bulbboard has not read the sessions yet, so it cannot tell who asks. Try again in a moment.');
  }

  /** The scanned repo a folder is in (the innermost), as a task names it; null outside every repo. */
  function repoOfFolder(cwd: string): { name: string; path: string } | null {
    const repo = repos()
      .filter((r) => cwd === r.path || cwd.startsWith(`${r.path}/`))
      .sort((a, b) => b.path.length - a.path.length)[0];
    return repo ? { name: repo.name, path: repo.path } : null;
  }

  return { findRepo, findBackground, Operator, callerName, sessionLimits, resumeLimits, reviewLimits, defaultName, openTerminal, cancelQueued, callerSession, repoOfFolder, taskAuthor, notYet };
}
