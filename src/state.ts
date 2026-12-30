import { homedir } from 'node:os';
import type { Room } from './capacity.ts';
import type { CapacityView } from './control.ts';
import type { MacAppView } from './macApp.ts';
import { type AgentsResult, STARTUP_DIALOG, type Session, dialogOpen } from './parsers/agents.ts';
import type { GitStatus } from './parsers/git.ts';
import type { McpListResult, McpServer } from './parsers/mcp.ts';
import { type FindingView, type FindingsResult, type KeptCount, findingView, isLocalFinding, isOpenFinding, keptCounts } from './findings.ts';
import { type KeepAwakeStatus, keepAwakeMode, keepsAwake } from './keepAwake.ts';
import type { LimitEnd, PauseState, PlanLimits, WindowPercents } from './limits.ts';
import type { SettingsReport } from './settings.ts';
import type { SetupReport } from './setup.ts';
import type { ApiErrorStop, ContextReading, LimitHit, TranscriptReading } from './transcripts.ts';
import { ANCHOR_HOOK, ANCHOR_TIME, type CheckupReport, OUTLIVED_CHECK, OUTWARD_TIME, OWN_FILES } from './checkup.ts';
import { AGENT_VIEW_CHECK, AGENT_VIEW_OFF } from './agentView.ts';
import { CLAUDE_VERSION_CHECK, MIN_CLAUDE_VERSION } from './claudeVersion.ts';
import type { CleanupEntry, CleanupView } from './cleanup.ts';
import type { LeftoversView } from './leftovers.ts';
import type { ContinueAsk } from './limitContinue.ts';
import type { HandoffView } from './handoff.ts';
import type { Decision } from './decisions.ts';
import type { Idea } from './ideas.ts';
import { type Guardrail, isGlobal, isProposed } from './guardrails.ts';
import { type AccessProbe, type AccessView, type JobState, folderKind, folderRisk, startupDialog } from './macAccess.ts';
import { type ReviewFile, type ReviewView, isReviewSessionIn, rejectedReview, reviewView } from './review.ts';
import type { CatalogView } from './reviewers.ts';
import type { ModuleNeed, ModuleStateView } from './hooks.ts';
import type { SessionSteps } from './sessionSteps.ts';
import type { Outlived, OutlivedWhy } from './outlived.ts';
import { MAX_TITLE, type Task, type TaskView, type UnplannedView, hasTask, taskOfSession, taskViews, workerLamp } from './tasks.ts';
import type { QueueOutcome, QueueView } from './startQueue.ts';
import type { TabRecovery } from './tabs.ts';
import type { FolderTrust, TrustView } from './trust.ts';
import type { DayTokens, SessionTokens } from './tokens.ts';
import { type TokensByRepo, type UsageView, attachUsage, taskSessionRows, taskUsages, tokensByRepo } from './tokenUse.ts';
import type { WaitNote } from './waits.ts';
import type { AskedTo } from './workerAsks.ts';
import { fence } from './fence.ts';
import { assignSessions, sameOriginClones } from './model.ts';
import { ORCHESTRATOR_NAME, findOrchestrator, isOrchestratorSession } from './orchestrator.ts';
import type { PackageChecker, PackageStatus } from './sources/packages.ts';
import { claudeProblem } from './sources/claude.ts';
import type { Snapshot } from './sources/poller.ts';
import { type SessionWork, shortCommand, workWords } from './parsers/work.ts';
import type { Repo } from './sources/repos.ts';
import type { TerminalInfo } from './terminals.ts';
import type { UpdatePhase, UpdateView } from './updates.ts';
import type { HealthTile } from './healthTile.ts';
import type { Build, BuildView } from './build.ts';

/**
 * A session as the page sees it: what `claude agents` says, its transcript's latest reply, and its
 * own note if it waits on someone else. `fresh` marks a background session that reports "blocked"
 * with no dialog open (status not "waiting") and has never replied: it waits for its first task, not
 * on a permission prompt. `asked` marks one
 * that reports "blocked" with no dialog open after a reply: its reply asked something in its text, and
 * its input field is free, so it can be answered by sending it a message. `limit` is set
 * while the session stands at the plan limit (activity "limited"), `apiError` while its turn stands
 * ended on another API error (activity "interrupted"). `endedAtLimit` is set on the orchestrator idle
 * after a turn that ended while a plan window was full: Claude Code calls it idle, yet it stands at the
 * limit until that window resets and Bulbboard sends it "continue". `keepsAwake`: Keep awake holds the
 * Mac awake for it (see keepsAwake in keepAwake.ts); the page reads it rather than deciding again.
 */
export type SessionView = Session & {
  context: ContextReading | null;
  waitingOn: WaitNote | null;
  fresh: boolean;
  /** Waits after a reply that asked a question in its text; no dialog is open (activity "waiting"). */
  asked: boolean;
  /**
   * Whom `asked` waits on (src/workerAsks.ts): the orchestrator, which answers its workers from the task and the
   * decisions, or the person. Set by the server for a session that is asked; left out where nothing routes (the
   * demo, tests), which reads as the person.
   */
  askedTo?: AskedTo | null;
  /** The question the orchestrator passed on to the person for this stop (`ask-person`), set with askedTo "person". */
  passedQuestion?: string | null;
  /** The last line of its last reply's text (transcript.lastLine), what the notice to the orchestrator quotes. */
  lastLine?: string | null;
  limit: LimitHit | null;
  apiError: ApiErrorStop | null;
  /**
   * What its job file says it needs from a person while it stands on a startup dialog (STARTUP_DIALOG as its
   * `waitingFor`): "open this session to continue setup". Null otherwise.
   */
  needs?: string | null;
  keepsAwake: boolean;
  /**
   * The orchestrator's turn ended while a plan window was full (LimitContinue.turnAtLimit): it is idle, but counts as
   * stopped at the limit until the window resets and, after that, until Bulbboard's "continue" round
   * for it (src/limitContinue.ts). Activity stays "idle", so send and wait treat it as idle.
   */
  endedAtLimit?: LimitEnd | null;
  /** Set when the session runs in a folder above its repo (the repo's parent), not in the repo. */
  inParentFolder?: boolean;
  /** A tool result in its current turn that macOS refused ("Operation not permitted"); see transcripts.ts. */
  accessDenied?: string | null;
  /**
   * Its turn is over (its job file says done and idle), but tasks it started still run: what, in words
   * (leftRunningWords), such as "a shell command". `claude agents` calls it busy; it counts as idle, so
   * send, wait and fleet commands treat it as done, and Keep awake holds the Mac awake for it.
   */
  inBackground?: string | null;
  /** Where a worker that stopped stands, in one line (whereStopped.ts); set by the server, which reads git for it. */
  where?: string | null;
  /**
   * Its tokens, with its subagents' (src/tokenUse.ts); null when no transcript of it has a counted reply
   * (unknown, not zero). Left out where nothing reads transcripts (the demo, tests).
   */
  usage?: UsageView | null;
  /**
   * The subagents and background shells it runs now (src/sessionWork.ts reads them); set by the server for live
   * sessions that run any, left out otherwise. Text the agent wrote, shown as data.
   */
  work?: SessionWork | null;
  /** The branch its folder is on (src/worktreeBranch.ts), for live sessions; null or left out when it cannot be read. */
  branch?: string | null;
  /** Its own steps while it works (~/.claude/tasks/<session id>, src/sessionSteps.ts); read for live sessions only. */
  steps?: SessionSteps | null;
  /** A title for a task about it: its first prompt, else its latest recap (suggestedTitle). */
  title?: string | null;
  /**
   * A live background session that outlived the login it started in (src/outlived.ts): it runs with the
   * old login's Mach bootstrap, so `pgrep` and copy and paste fail in it. Set by the server from the
   * process table; null or left out when it runs under this login or it cannot be told.
   */
  outlived?: Outlived | null;
};

/** A task title from what a session was asked first, else from its recap: one line, cut at a word to fit. */
export function suggestedTitle(firstPrompt: string | null | undefined, recap: string | null | undefined): string | null {
  const words = (firstPrompt || recap || '').replace(/\s+/g, ' ').trim();
  if (words === '') return null;
  if (words.length <= MAX_TITLE) return words;
  const cut = words.slice(0, MAX_TITLE - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > MAX_TITLE / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** Claude Code's task kinds in words, one and many. A kind not listed is a task. */
const TASK_WORDS: Record<string, readonly [string, string]> = { local_bash: ['a shell command', 'shell commands'] };
const A_TASK = ['a task', 'tasks'] as const;

/**
 * What still runs, in the words the page and the CLI show as they are: "a shell command", "2 shell
 * commands", "a shell command and 2 tasks". One kind of words per kind of task, counted.
 */
export function leftRunningWords(kinds: string[]): string {
  const counted = new Map<readonly [string, string], number>();
  for (const kind of kinds) {
    const words = TASK_WORDS[kind] ?? A_TASK;
    counted.set(words, (counted.get(words) ?? 0) + 1);
  }
  const parts = [...counted].map(([[one, many], n]) => (n === 1 ? one : `${n} ${many}`));
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : (parts[0] ?? A_TASK[0]);
}

/** Job file states of a session that has finished its turn and said so. */
const TURN_OVER = new Set(['done', 'idle']);

/**
 * What still runs of a session whose turn is over: `claude agents --json` lists its state as done (or
 * idle) and its job file says the model is not answering (tempo "idle"), while tasks it started still
 * run, such as a shell loop it left in the background (kind "local_bash"). Those kinds; null when the
 * state says it works, nothing runs, or the job file is missing or lacks tempo or inFlight: the session
 * then stays as `claude agents` reports it. The state comes from --json, which documents it; the job
 * file is "not a stable interface" and is read only for tempo and inFlight, which --json lacks.
 */
export function finishedWithBackground(state: string | null, job: JobState | null): string[] | null {
  return state && TURN_OVER.has(state) ? inFlightKinds(job) : null;
}

/** The kinds of the tasks a session started that still run while its model does not answer (tempo "idle"); null when none do. */
function inFlightKinds(job: JobState | null): string[] | null {
  if (!job || job.tempo !== 'idle' || !job.inFlight || job.inFlight.tasks < 1) return null;
  const { tasks, kinds } = job.inFlight;
  // More tasks than kinds named: the rest are of the one kind named, else tasks of a kind not told.
  const rest = new Set(kinds).size === 1 ? kinds[0]! : 'task';
  return [...kinds, ...Array<string>(Math.max(0, tasks - kinds.length)).fill(rest)];
}

/**
 * Whether sessionView needs the session's job file: a background session with an id that `claude agents`
 * calls busy (it does so while a command the session started still runs, also once its turn is over), or
 * one it lists without a process: a session stuck on a startup dialog is listed so, and only its job file
 * (`needs`) says it waits on a person. Also one waiting at its input field (no dialog open): a reply that
 * asks nothing, with a command it started still running, is not a question (`asked`).
 */
export function jobFileMatters(s: Session): boolean {
  return s.kind === 'background' && s.id !== null && (!s.live || s.activity === 'busy' || (s.activity === 'waiting' && !dialogOpen(s)));
}

/**
 * How long a background session started with a task may take to submit it: until then Claude Code
 * calls it idle and it has no transcript (SessionStart hooks, plugins and MCP servers load first).
 */
export const FIRST_TURN_MS = 10 * 60_000;

/**
 * Joins a session with its transcript, note and job file, and `atLimit`, the full plan window its turn
 * ended in (decided by the caller from the session's own limits reading; kept only on a live background
 * session that is idle now). A background session `claude agents` calls
 * busy whose job file says its turn is over, with only tasks it started left running, is idle
 * (`inBackground`). `claude agents` reports a session stopped at the plan
 * limit or on another API error (the Mac went to sleep mid-response) as "blocked", like one whose reply
 * asks you something; its transcript ending on that error tells them apart. Blocked with a reply and no
 * such error, it asked in its reply (`asked`), unless that reply asks no question and a command it started still
 * runs: then it is idle with that command in the background (`inBackground`). A dialog open on the screen (status "waiting") still
 * counts as waiting for you, never as asked. A live background session Claude Code calls idle that has
 * no transcript yet, started less than FIRST_TURN_MS ago, has not begun its first turn: it is working.
 */
export function sessionView(
  s: Session,
  transcript: TranscriptReading,
  waitingOn: WaitNote | null,
  job: JobState | null = null,
  atLimit: LimitEnd | null = null,
  steps: SessionSteps | null = null,
  now = Date.now(),
): SessionView {
  // Stuck on a startup dialog (a repo's .mcp.json to approve, say): `claude agents` lists it without a
  // process id, so it reads stopped, but it waits on a person: only the terminal answers that screen.
  const needs = s.kind === 'background' && s.id !== null && startupDialog(job) ? job.needs : null;
  if (needs !== null) s = { ...s, live: true, activity: 'waiting', waitingFor: STARTUP_DIALOG };
  // Waiting at its input field: no dialog open. Never fresh or asked with one open: Claude Code (2.1.326)
  // writes a reply that calls a tool only once the tool has run, so a permission prompt in the first
  // reply leaves a transcript with no reply.
  const blocked = s.activity === 'waiting' && !dialogOpen(s);
  const limit = blocked ? transcript.limit : null;
  const apiError = blocked && !limit ? transcript.apiError : null;
  const atField = blocked && s.kind === 'background' && !limit && !apiError;
  const fresh = atField && transcript.context === null;
  // Claude Code calls a session blocked also after a reply that asks nothing ("Waiting for step 2.") while a command it
  // started still runs: nothing waits on anyone then, and the session is idle with that command in the background.
  const leftOver = atField && !fresh && transcript.openQuestion !== true ? inFlightKinds(job) : null;
  const kinds = leftOver ?? (jobFileMatters(s) ? finishedWithBackground(s.state, job) : null);
  const inBackground = kinds ? leftRunningWords(kinds) : null;
  // Started with a task that is not submitted yet: Claude Code calls it idle, and it has no transcript.
  const beforeFirstTurn =
    s.kind === 'background' &&
    s.live &&
    s.activity === 'idle' &&
    transcript.context === null &&
    (transcript.firstPrompt ?? null) === null &&
    s.startedAt !== null &&
    now - s.startedAt < FIRST_TURN_MS;
  const activity = limit ? 'limited' : apiError ? 'interrupted' : inBackground ? 'idle' : beforeFirstTurn ? 'busy' : s.activity;
  const view = {
    ...s,
    activity,
    context: transcript.context,
    waitingOn,
    fresh,
    asked: atField && !fresh && leftOver === null,
    lastLine: transcript.lastLine ?? null,
    limit,
    apiError,
    needs,
    accessDenied: transcript.accessDenied ?? null,
    inBackground,
    endedAtLimit: atLimit && s.kind === 'background' && s.live && s.id !== null && activity === 'idle' ? atLimit : null,
    steps: s.live ? steps : null,
    title: suggestedTitle(transcript.firstPrompt, transcript.recap),
  } satisfies Omit<SessionView, 'keepsAwake'>;
  return { ...view, keepsAwake: keepsAwake(view) };
}

/** A session as GET /api/sessions gives it to the CLI (bin/bulbboard.mjs); `name` and `repo` as the caller shows them. */
export function apiSession(s: SessionView, shown: { name: string | null; repo: string | null }, now = Date.now()) {
  return {
    name: shown.name,
    id: s.id,
    sessionId: s.sessionId,
    kind: s.kind,
    activity: s.activity,
    // The dialog `claude agents` reports open, such as "permission prompt"; wait names it.
    waitingFor: s.waitingFor,
    live: s.live,
    cwd: s.cwd,
    repo: shown.repo,
    model: s.context?.model ?? null,
    contextTokens: s.context?.tokens ?? null,
    startedAt: s.startedAt,
    waitingOn: s.waitingOn?.what ?? null,
    fresh: s.fresh,
    asked: s.asked,
    // Whom it waits on: "orchestrator" (it answers it itself) or "person"; null when it is not asked.
    askedTo: s.asked ? (s.askedTo ?? 'person') : null,
    limit: s.limit ? { text: s.limit.text, resetsAt: s.limit.resetsAt } : null,
    endedAtLimit: s.endedAtLimit ? { window: s.endedAtLimit.window, usedPercent: s.endedAtLimit.usedPercent, resetsAt: s.endedAtLimit.resetsAt } : null,
    apiError: s.apiError?.text ?? null,
    // What a session on a startup dialog needs from you ("open this session to continue setup"); null otherwise.
    needs: s.needs ?? null,
    // Numbers and signs only; unknown (no transcript read) is null.
    usage: s.usage ? { newTokens: s.usage.newTokens, model: s.usage.model, context: s.usage.context, today: s.usage.today, signals: s.usage.signals } : null,
    inBackground: s.inBackground ?? null,
    // What it runs now: counts for the CLI's AGENTS column, the words for them, and each one for the page. Null when none.
    agents: s.work?.agents.length ?? 0,
    shells: s.work?.shells.length ?? 0,
    workWords: s.work ? workWords(s.work) : '',
    work: s.work && (s.work.agents.length > 0 || s.work.shells.length > 0) ? { agents: s.work.agents, shells: s.work.shells.map((x) => ({ taskId: x.taskId, command: shortCommand(x.command), startedAt: x.startedAt })) } : null,
    // Why it outlived the login it started in (src/outlived.ts); null when it runs under this one.
    outlived: s.outlived?.why ?? null,
    where: s.where ?? null,
    // The line holds what the agent wrote (a file name, a command): the CLI prints it in this block, as data.
    whereBlock: s.where
      ? fence(s.where, { label: 'where a worker stopped', writtenBy: 'the worker and its worktree', source: 'its transcript and git status', at: now, budget: WHERE_BLOCK_BUDGET })
      : null,
  };
}

/** A line of at most ~200 characters fits with the fence's header and end marker in this. */
const WHERE_BLOCK_BUDGET = 700;

/**
 * A start waiting in the start queue, as GET /api/sessions gives it to the CLI: a row like a session's,
 * with activity "queued", not live, and `queued` saying since when and why it waits.
 */
export function apiQueued(entry: QueueView, repo: string | null) {
  return {
    name: entry.name,
    id: null,
    sessionId: entry.key,
    kind: 'background' as const,
    activity: 'queued' as const,
    waitingFor: null,
    live: false,
    cwd: entry.cwd,
    repo,
    model: null,
    contextTokens: null,
    startedAt: null,
    waitingOn: null,
    fresh: false,
    asked: false,
    askedTo: null,
    limit: null,
    apiError: null,
    needs: null,
    inBackground: null,
    outlived: null,
    where: null,
    whereBlock: null,
    queued: { since: entry.queuedAt, why: entry.why, kind: entry.kind },
    // A queued start runs nothing yet; the same keys as a session's, so the CLI reads both alike.
    workWords: '',
  };
}

/**
 * A session started or resumed here that the session list does not show running yet (SessionControl.arriving), as
 * GET /api/sessions gives it to the CLI: a row like a queued one's, so `wait` keeps waiting on its name instead of
 * settling on an older stopped session of it, or on nothing.
 */
export function apiArriving(arriving: { id: string; name: string; cwd: string; at: number }, repo: string | null) {
  const why = 'It started; Bulbboard does not list it as running yet.';
  return apiQueued({ key: arriving.id, name: arriving.name, cwd: arriving.cwd, kind: 'start', queuedAt: arriving.at, fromPage: false, editable: false, editing: false, why }, repo);
}

export interface SessionsResult extends AgentsResult {
  sessions: SessionView[];
}

/** A session as GET /api/sessions gives it to the CLI (bin/bulbboard.mjs). */
export type ApiSession = ReturnType<typeof apiSession>;
/** A start waiting in the start queue, as GET /api/sessions gives it. */
export type ApiQueued = ReturnType<typeof apiQueued>;

/** GET /api/sessions: what `bulbboard sessions`, `wait` and `send --wait` read. */
export interface SessionsAnswer {
  sessions: Array<ApiSession | ApiQueued>;
  /** How many background sessions may start now, and why none may (`full`); `mac` is the Mac's load when Adapt to the Mac is on. */
  room: { used: number; max: number; free: number; full: string | null; mac: string | null };
  /** The starts the queue gave up on. */
  queueFailed: QueueOutcome[];
  /** Why the list is empty or old: "Claude Code cannot be started: …" while `claude` is missing; null when sessions are read. */
  problem: string | null;
  /**
   * Whether the session list has been read since Bulbboard started. Until its first read (seconds
   * after a restart) the list is empty, which says nothing about any name; `wait` waits for it.
   */
  listed: boolean;
}

/** The steps of an update that change the files and restart; a restart left to you is not one of them. */
const SWITCHING: UpdatePhase[] = ['saving-tabs', 'switching', 'installing', 'restarting'];

/**
 * The builds while the files on disk differ from what runs (Restart to update), for the Mac app's menu
 * (the page reads the same from the updates view, for the exchange lamp); null otherwise. While an update switches the files and restarts, the disk differs on
 * purpose and the update says so.
 */
export function staleBuild(updates: UpdateView | null | undefined): BuildView | null {
  const build = updates?.build;
  return build?.staleSince != null && !SWITCHING.includes(updates?.progress?.phase as UpdatePhase) ? build : null;
}

/** Things that need the person at the page, most urgent first. */
export type Need =
  /**
   * `asked`: the session asked in its reply (no dialog open), so a message answers it. Only the person's: a worker that
   * waits on the orchestrator is no need (src/workerAsks.ts) until the orchestrator passes its question on, as `question`.
   */
  | { kind: 'waiting'; sessionId: string; id: string | null; name: string; where: string; fresh: boolean; asked: boolean; /** The question the orchestrator passed on (`ask-person`). */ question?: string | null; /** What a session on a startup dialog needs from you (SessionView.needs). */ needs?: string | null; /** The task its worker works on (the task board). */ task?: { id: string; title: string } | null }
  | { kind: 'duplicate'; sessionId: string; name: string; count: number }
  /**
   * The orchestrator outlived the login it started in (src/outlived.ts): `pgrep` and copy and paste fail
   * in it. Restart, on the page only, starts it again under this login, same conversation.
   */
  | { kind: 'outlived'; sessionId: string; id: string; name: string; why: OutlivedWhy }
  | { kind: 'paused'; usedPercent: number; window: string; resetsAt: number }
  /**
   * A session at the plan limit whose reset passed more than 12 hours ago (CATCH_UP_MS in
   * src/limitContinue.ts): Bulbboard did not type "continue" by itself; Continue does.
   */
  | { kind: 'limit-continue'; id: string; sessionId: string; name: string; window: string | null; resetsAt: number }
  /**
   * The orchestrator was asked to hand off to a fresh session (src/handoff.ts) at `askedAt`, with
   * `contextTokens` of context, and has not run `handoff --ready` within ANSWER_WITHIN_MS. Not asked again.
   */
  | { kind: 'handoff-overdue'; askedAt: number; contextTokens: number | null; by: 'limit' | 'hand' }
  /** Starts waiting in the start queue for room; `why` the first of them waits. They start by themselves. */
  | { kind: 'queued'; names: string[]; why: string }
  | { kind: 'findings'; count: number }
  /** Tasks a worker proposed that wait in Proposed for an accept or a drop; `newest` is the last one added (worker text). */
  | { kind: 'task-proposals'; count: number; newest: { id: string; title: string; by: string | null } }
  | { kind: 'mcp'; name: string; health: string }
  /** tabs.json could not be read and was set aside; the tabs came from the copy saved at savedAt, or are lost (null). */
  | { kind: 'tabs-unreadable'; savedAt: number | null; setAside: string }
  /** An item a module (src/hooks.ts) gives: its title, a line more, an https link. */
  | ModuleNeed
  | { kind: 'checkup'; version: string | null; failed: string[] }
  /** The installed claude is older than `minimum`, the oldest Bulbboard is checked against (src/claudeVersion.ts). A warning; nothing stops. */
  | { kind: 'claude-old'; version: string | null; minimum: string }
  /** Claude Code has background sessions turned off (src/agentView.ts): where, and how to turn them on again. */
  | { kind: 'agent-view-off'; detail: string }
  /**
   * Claude Code refused starts because nobody trusted their folders (src/trust.ts): each folder, the
   * sessions that could not start there, and whether Trust is offered for it (`trust.refused` says why not).
   */
  | { kind: 'untrusted'; folders: Array<{ folder: string; names: string[]; at: number; trust: FolderTrust }> }
  | { kind: 'guardrails'; count: number }
  /**
   * Finished reviews, not yet marked as read, that reject something: a verdict of changes-required or blocked, or a
   * MUST (rejectedReview in src/review.ts). A review that passed is no call: it waits in its task and in the archive.
   * `newest`: the latest of them, by its record's creation (review text, so it is quoted as data).
   */
  | { kind: 'review-rejected'; count: number; newest: { id: string; title: string; verdict: string; must: number } }
  /** The first cleanup waits for your OK: how many stopped sessions it would remove, by which rules. */
  | { kind: 'cleanup'; count: number; afterDays: number; keepPerRepo: number; maxPerRun: number }
  /** Stopped sessions the cleanup left because `claude rm` would lose work in them. */
  | { kind: 'cleanup-kept'; sessions: CleanupEntry[] }
  /** The session archive is over its limits: deleting from it waits for its own OK. */
  | { kind: 'archive-prune'; folders: number; bytes: number }
  /**
   * macOS refused Claude Code a folder (Privacy & Security, Files and Folders): background starts that
   * failed with EPERM, sessions whose tools hit "Operation not permitted" in a protected folder, or the
   * check after a Claude Code update. One entry for all of them.
   */
  | { kind: 'folder-access'; folders: string[]; sessions: AccessSession[]; probe: AccessProbe | null; version: string | null };

/**
 * How much a need weighs, derived once here (needWeight) so the Inbox count, its Needs you band, the rail's
 * badge and the orchestrator's briefing all read the same field:
 * - `blocking`: only the person can move it (a session that waits, a folder macOS refused, the plan pause, a
 *   question to answer); it counts and is listed under Needs you.
 * - `informational`: nothing waits on it (a notice, a session that has not got its task yet, what agents keep
 *   in the findings and guardrails lists); it never counts, and the Inbox shows it quieter, if at all.
 */
export type NeedWeight = 'blocking' | 'informational';

/** A need as the state carries it, with its weight. */
export type WeighedNeed = Need & { weight: NeedWeight };

const INFORMATIONAL_NEEDS: ReadonlySet<Need['kind']> = new Set(['queued', 'findings', 'guardrails', 'cleanup-kept', 'claude-old', 'mcp', 'review-rejected']);

export function needWeight(need: Need): NeedWeight {
  // A fresh session waits for a request in its own tab: that is not a hold-up.
  if (need.kind === 'waiting') return need.fresh ? 'informational' : 'blocking';
  return INFORMATIONAL_NEEDS.has(need.kind) ? 'informational' : 'blocking';
}

/** A session in the folder-access entry. */
export interface AccessSession {
  name: string;
  /** Background id; null for a session in another terminal. */
  id: string | null;
  cwd: string;
  /** Its background start failed (Try again wakes it); otherwise its tools hit the error while it ran. */
  refusedStart: boolean;
  /** Its conversation still runs somewhere: a refused take over leaves it in its terminal. */
  running: boolean;
  detail: string;
}

export interface SourceView {
  updatedAt: number | null;
  attemptedAt: number | null;
  error: string | null;
  running: boolean;
}

export interface RepoView {
  path: string;
  name: string;
  root: string;
  cloud: Repo['cloud'];
  git: GitStatus | null;
  gitError: string | null;
  origin: string | null;
  sameOriginAs: string[];
  /** Live sessions, then stopped background ones that can be woken. */
  sessions: SessionView[];
  /** Hidden from the page's board and repo list by the person; its sessions are not. */
  hidden: boolean;
  /** null when the repo has no package.json. */
  packages: PackageStatus | null;
}

export interface DashboardState {
  generatedAt: number;
  /** Lets the page show paths as ~/… */
  home: string;
  roots: string[];
  repos: RepoView[];
  /** Live sessions outside every repo, the orchestrator left out. */
  outsideSessions: SessionView[];
  /** Live sessions of independent reviews (they run in the reviews folder), kept off the repos and the outside list. */
  reviewSessions: SessionView[];
  orchestrator: { name: string; dir: string; session: SessionView | null };
  /** Conversations open in more than one live session. */
  duplicates: string[];
  needsYou: WeighedNeed[];
  /** Claude Code's trust of the folders Bulbboard needs (src/trust.ts); null where nothing reads it (the demo, tests). */
  trust: TrustView | null;
  operator: string;
  limits: PlanLimits & { pauseAt: WindowPercents; pause: PauseState };
  settings: SettingsReport;
  setup: SetupReport | null;
  checkup: CheckupReport | null;
  /** Daily tokens, oldest first; null before the first read. */
  tokens: DayTokens[] | null;
  /** The same days split by repo (src/tokenUse.ts tokensByRepo); null before the first read. */
  tokensByRepo: TokensByRepo | null;
  /**
   * `max`: the cap on global guardrails. `suggestRetire`: at the cap, the global guardrail to retire to make room; nothing retires by itself.
   * `autoPerDay`: how many guardrails the orchestrator may make active in one repo in 24 hours without approval; an item with
   * `autoActive` is one of them, with Undo (`guardrails.undo`) and its provenance (`by`, `autoActivatedAt`).
   */
  guardrails: { file: string; max: number; autoPerDay?: number; items: Guardrail[]; suggestRetire?: string | null };
  /** The person's standing orders and decisions, retired ones too (src/decisions.ts). */
  decisions: { file: string; max: number; /** The unpinned decisions kept in force, confirmed or not. */ recentKept: number; /** Waiting ones that age out by recency alone; older waiting ones go first. */ waitingKept: number; /** The pins the page offers. */ maxPinned: number; items: Decision[] };
  /** Each module's part of the state, by id: what its server part set, and how its pollers stand (docs/modules.md). */
  modules: Record<string, ModuleStateView>;
  /**
   * The task board, in order, each task with what its session does now and its steps (src/tasks.ts);
   * `unplanned`: live sessions no task is joined to, the orchestrator and reviews left out.
   */
  tasks: { items: TaskView[]; unplanned: UnplannedView[] };
  /** The Roadmap: feature and business ideas for later, in order, planned ones too (src/ideas.ts). */
  ideas: { items: Idea[] };
  /** Independent reviews, newest first, and the roles and presets a review can use. */
  reviews: { dir: string; items: ReviewView[]; catalog: CatalogView | null };
  /**
   * The setup guide: whether it should open by itself (a first start), and how it ended. `tour`: the
   * guided tour that follows it on a first start, `due` until it was closed, then `seen`; null when the
   * setup guide ended before the tour existed (the tour then starts only from Settings).
   */
  guide: {
    auto: boolean;
    status: 'finished' | 'skipped' | null;
    tour: 'due' | 'seen' | null;
    /** The default findings folder's files Bulbboard did not create, while the guide asks adopt or own (src/install.ts findingsOffer); else null. */
    findings?: { dir: string; count: number } | null;
  };
  /** Removing stopped sessions by the rules in Settings; null where nothing runs it (the demo). */
  cleanup: CleanupView | null;
  /** The processes of ended sessions Bulbboard ended (src/leftovers.ts); null where nothing runs it (the demo). */
  leftovers: LeftoversView | null;
  /**
   * `free`: new background sessions that may start now; `machine`: what the Mac takes now (null while
   * Adapt to the Mac is off); `queue`: starts waiting for room; `started`: the last ones the queue
   * started or gave up on, newest first.
   */
  fleet: {
    liveBackground: number;
    maxBackground: number;
    busy: boolean;
    free: number | null;
    machine: Room | null;
    queue: QueueView[];
    started: QueueOutcome[];
  };
  /** Whether caffeinate keeps the Mac awake now, and why. */
  keepAwake: KeepAwakeStatus;
  terminals: TerminalInfo[];
  /**
   * Open findings only (new, proposed, accepted), evidence cut short: findings.read gives one whole,
   * findings.closed lists the done and dropped ones, which are only counted here. A finding of a local type
   * (security: src/findings.ts) is in neither: `kept` says how many of them are open in each repo, and
   * findings.read with a repo gives them whole.
   */
  findings: { dir: string; exists: boolean; items: FindingView[]; closed: number; kept: KeptCount[]; invalid: FindingsResult['invalid'] } | null;
  mcp: McpServer[] | null;
  packageQueue: { running: number; queued: number };
  sources: { sessions: SourceView; repos: SourceView; mcp: SourceView; findings: SourceView; tokens: SourceView };
  /** Things the parsers set aside, shown so a CLI format change is noticed. */
  warnings: string[];
  /** The running version, a newer one on origin, and an update in progress (src/updates.ts). */
  updates: UpdateView | null;
  /** The Mac app (src/macApp.ts): installed, and why this Mac cannot build it; the setup guide in a browser says how to get it. Null off macOS. */
  macApp: MacAppView | null;
  /** Health's tile for the law-research step: why it is off, or that its sandbox is checked now (src/healthTile.ts); null when there is nothing to say. */
  lawResearch: HealthTile | null;
  /** Health's tile when a session tried a person-only route as the page (src/personOnly.ts); null when none did lately. */
  personOnly: HealthTile | null;
  /** Health's tile when Claude Code's configuration changed since the person last saw it (src/configWatch.ts); null when not. */
  configChange: HealthTile | null;
  /** Health's quiet tile listing the changes Claude Code made by itself that held no worker (src/configWatch.ts); null when none. */
  configPassed: HealthTile | null;
  /** Health's quiet tile listing the newest changes of Claude Code's configuration that hold no worker now: not held, or acknowledged (src/configWatch.ts); null when none. */
  configSeen: HealthTile | null;
  /** Health's tile when the Bulbboard Mac app runs and macOS denied its notifications (src/healthTile.ts); null when not. */
  appNotifications: HealthTile | null;
  /** Health's tile while Push and open pull requests without asking is on and gh is not ready for it (src/ghReady.ts); null when not. */
  ghReady: HealthTile | null;
  /** Whether the server's LaunchAgent is installed (Start at login in the settings); null where none can be (the demo, tests). */
  startAtLogin: { on: boolean; file: string } | null;
  /** Why startAtLogin is null on this system, in one line (src/platform/); null where it is there, or in the demo. */
  noStartAtLogin: string | null;
}

export interface StateInputs {
  roots: string[];
  repos: Snapshot<Repo[]>;
  sessions: Snapshot<SessionsResult>;
  mcp: Snapshot<McpListResult>;
  findings: Snapshot<FindingsResult>;
  /** Only their read times and errors are shown; the data comes in through tokens. */
  tokensSource: Snapshot<unknown>;
  packages: PackageChecker;
  orchestratorDir: string;
  terminals: TerminalInfo[];
  /** The room and the start queue are left out where nothing runs them (tests). */
  fleet: { maxBackground: number; busy: boolean; capacity?: CapacityView; queue?: QueueView[]; started?: QueueOutcome[] };
  limits: PlanLimits;
  pause: PauseState;
  /** The orchestrator's handoffs (Handoff.view); left out where nothing hands it off (the demo, tests). */
  handoff?: HandoffView | null;
  /** Sessions at the plan limit whose reset passed too long ago to continue by themselves (LimitContinue.waiting). */
  toContinue?: ContinueAsk[];
  settings: SettingsReport;
  setup: SetupReport | null;
  checkup: CheckupReport | null;
  tokens: DayTokens[] | null;
  guardrails: DashboardState['guardrails'];
  /** Left out where there is no register (tests, the demo): an empty one. */
  decisions?: DashboardState['decisions'];
  /** The orchestrator's tasks, in order; none where nothing keeps them. */
  tasks?: Task[];
  /** The Roadmap's ideas, in order; none where nothing keeps them. */
  ideas?: Idea[];
  /**
   * Review folders as read from disk; joined with the sessions here. `roots`: the reviews folder under
   * each of its names (reviewRoots: also the path a link leads to); `dir` alone when left out.
   */
  reviews?: { dir: string; roots?: string[]; files: ReviewFile[]; catalog: CatalogView | null };
  /** Full paths of the repos the person hid from the page. */
  hiddenRepos: string[];
  /** The Needs-you items of modules (Hooks.needs); none when left out. */
  moduleNeeds?: ModuleNeed[];
  /** Each module's part of the state (Hooks.states); none when left out. */
  modules?: Record<string, ModuleStateView>;
  guide?: DashboardState['guide'];
  /** Left out where nothing runs caffeinate (the demo, tests): the setting, not running. */
  keepAwake?: KeepAwakeStatus;
  cleanup?: CleanupView | null;
  leftovers?: LeftoversView | null;
  operator: string;
  updates?: UpdateView | null;
  macApp?: MacAppView | null;
  lawResearch?: HealthTile | null;
  personOnly?: HealthTile | null;
  configChange?: HealthTile | null;
  configPassed?: HealthTile | null;
  configSeen?: HealthTile | null;
  appNotifications?: HealthTile | null;
  ghReady?: HealthTile | null;
  /** Starts macOS refused and the check after an update (src/macAccess.ts); left out where nothing reads them. */
  access?: AccessView | null;
  /** Set after tabs.json could not be read at start (src/tabs.ts), until the page dismisses it. */
  tabRecovery?: TabRecovery | null;
  /** Claude Code's folder trust (src/trust.ts); left out where nothing reads it. */
  trust?: TrustView | null;
  /** The home folder protected folders are found in; homedir() when left out. */
  home?: string;
  startAtLogin?: DashboardState['startAtLogin'];
  noStartAtLogin?: string | null;
  /** Tokens by session id (TokenLedger.sessions): sessions and tasks get `usage` from it. Left out where nothing reads transcripts. */
  sessionTokens?: ReadonlyMap<string, SessionTokens>;
  /** The working folder of each session's transcript (TokenLedger.folders): places a session Claude Code no longer lists in its repo. */
  sessionFolders?: ReadonlyMap<string, string>;
  /** The daily tokens split by repo, for a caller with no per-session sums to split them from (the demo); otherwise made from `sessionTokens`. */
  tokensByRepo?: TokensByRepo | null;
  now?: number;
}

/**
 * Live sessions no task is joined to, in the repos' order and then outside them, for Unplanned in Tasks.
 * `byRepo` and `outside` hold the sessions already without the orchestrator and reviews.
 */
function unplannedSessions(tasks: Task[], repos: Repo[], byRepo: Map<string, SessionView[]>, outside: SessionView[]): UnplannedView[] {
  const view = (s: SessionView, repo: Repo | null): UnplannedView => ({
    sessionId: s.sessionId,
    id: s.kind === 'background' ? s.id : null,
    name: s.name ?? s.sessionId.slice(0, 8),
    repo: repo ? { name: repo.name, path: repo.path } : null,
    cwd: s.cwd,
    lamp: workerLamp(s),
    title: s.title ?? null,
    steps: s.steps ?? null,
  });
  const free = (s: SessionView) => s.live && !hasTask(tasks, s);
  return [
    ...repos.flatMap((repo) => (byRepo.get(repo.path) ?? []).filter(free).map((s) => view(s, repo))),
    ...outside.filter(free).map((s) => view(s, null)),
  ];
}

/** The tasks with their tokens, over the sessions that worked on them; unchanged where nothing reads transcripts. */
function withTaskUsage(items: TaskView[], sessions: SessionView[], tokens: ReadonlyMap<string, SessionTokens> | undefined, now: number): TaskView[] {
  if (!tokens) return items;
  const usage = taskUsages(items, sessions, tokens, now);
  return items.map((t) => ({ ...t, usage: usage.get(t.id) ?? null, sessionRows: taskSessionRows(t, sessions, tokens) }));
}

export function buildState(inputs: StateInputs): DashboardState {
  const repos = inputs.repos.data ?? [];
  const now = inputs.now ?? Date.now();
  const listed = inputs.sessions.data?.sessions ?? [];
  const sessions = inputs.sessionTokens ? attachUsage(listed, inputs.sessionTokens, now) : listed;
  const orchestrator = findOrchestrator(sessions, inputs.orchestratorDir);
  const isOrchestrator = (s: Session) => isOrchestratorSession(s, inputs.orchestratorDir);
  const reviewsDir = inputs.reviews?.dir ?? '';
  const reviewRootsNow = inputs.reviews?.roots ?? [reviewsDir];
  const inReviews = (s: Session) => reviewsDir !== '' && isReviewSessionIn(s, reviewRootsNow, inputs.reviews?.files ?? []);
  const { byRepo, outside, viaParent } = assignSessions(
    repos.map((r) => r.path),
    sessions.filter((s) => !isOrchestrator(s) && !inReviews(s)),
    inputs.roots,
  );
  const clones = sameOriginClones(repos);
  const hidden = new Set(inputs.hiddenRepos);
  const liveFirst = (list: SessionView[]) => [...list].sort((a, b) => Number(b.live) - Number(a.live));

  const warnings: string[] = [];
  const skipped = inputs.sessions.data?.skipped ?? 0;
  if (skipped > 0) warnings.push(`${skipped} session entries had no id or folder and are not shown.`);
  for (const line of inputs.mcp.data?.unparsed ?? []) warnings.push(`claude mcp list printed a line Bulbboard could not read: "${line}"`);
  // iCloud Drive moved Bulbboard's own files out of this Mac: said on Health, not as a Claude Code change.
  const cannotStart = claudeProblem(inputs.sessions.error);
  if (cannotStart) warnings.push(cannotStart);
  const ownFiles = inputs.checkup?.checks.find((c) => c.surface === OWN_FILES);
  if (ownFiles?.ok === false) warnings.push(ownFiles.detail);
  // The orchestrator's anchor hook is missing, or the anchor is too slow for it: Bulbboard's side, so Health says it, not Calls for you.
  for (const c of inputs.checkup?.checks ?? []) if (c.ok === false && (c.surface === ANCHOR_HOOK || c.surface === ANCHOR_TIME || c.surface === OUTWARD_TIME)) warnings.push(c.detail);
  // Under WSL: the idle shutdown (once, here) and files on a Windows drive; neither is a Claude Code change.
  const wsl = inputs.checkup?.wsl;
  if (wsl) warnings.push(wsl.idle, ...(wsl.files ? [wsl.files] : []));

  const findings = inputs.findings.data;
  const live = sessions.filter((s) => s.live);
  const copies = new Map<string, SessionView[]>();
  for (const s of live) copies.set(s.sessionId, [...(copies.get(s.sessionId) ?? []), s]);
  const duplicates = [...copies].filter(([, list]) => list.length > 1).map(([id]) => id);

  const needsYou: Need[] = [];
  // Before anything else: with background sessions off, the list is empty for this reason alone.
  const sessionsError = inputs.sessions.error;
  if (sessionsError?.startsWith(AGENT_VIEW_OFF)) needsYou.push({ kind: 'agent-view-off', detail: sessionsError.slice(AGENT_VIEW_OFF.length) });
  const tasks = inputs.tasks ?? [];
  const repoOf = (s: SessionView) => repos.find((r) => byRepo.get(r.path)?.includes(s))?.name ?? null;
  for (const s of live.filter((x) => x.activity === 'waiting')) {
    // A fresh orchestrator waits for a request in its own tab; that is not a hold-up.
    if (s.fresh && isOrchestrator(s)) continue;
    // A worker that ended its turn with a question or a wait waits on the orchestrator first, not on the person.
    if (s.asked && s.askedTo === 'orchestrator') continue;
    const task = isOrchestrator(s) ? null : taskOfSession(tasks, s);
    needsYou.push({
      kind: 'waiting',
      sessionId: s.sessionId,
      id: s.kind === 'background' ? s.id : null,
      name: isOrchestrator(s) ? 'Orchestrator' : (s.name ?? s.sessionId.slice(0, 8)),
      where: isOrchestrator(s) ? 'orchestrator' : inReviews(s) ? 'review' : (repoOf(s) ?? s.cwd),
      fresh: s.fresh,
      asked: s.asked,
      ...(s.passedQuestion ? { question: s.passedQuestion } : {}),
      ...(s.needs ? { needs: s.needs } : {}),
      ...(task ? { task: { id: task.id, title: task.title } } : {}),
    });
  }
  for (const s of live.filter((x) => x.outlived && x.kind === 'background' && x.id && isOrchestrator(x))) {
    needsYou.push({ kind: 'outlived', sessionId: s.sessionId, id: s.id!, name: 'Orchestrator', why: s.outlived!.why });
  }
  const access = folderAccessNeed(inputs.access ?? null, live, inputs.home ?? homedir(), (s) => (isOrchestrator(s) ? 'Orchestrator' : (s.name ?? s.sessionId.slice(0, 8))));
  if (access) needsYou.push(access);
  const refusedTrust = inputs.trust?.refused ?? [];
  if (refusedTrust.length) needsYou.push({ kind: 'untrusted', folders: refusedTrust.map((r) => ({ folder: r.folder, names: r.names, at: r.at, trust: r.trust })) });
  for (const id of duplicates) {
    const list = copies.get(id)!;
    needsYou.push({ kind: 'duplicate', sessionId: id, name: list.find((s) => s.name)?.name ?? id.slice(0, 8), count: list.length });
  }
  if (inputs.pause.paused && inputs.pause.window && inputs.pause.usedPercent !== null && inputs.pause.resetsAt !== null) {
    needsYou.push({ kind: 'paused', usedPercent: inputs.pause.usedPercent, window: inputs.pause.window, resetsAt: inputs.pause.resetsAt });
  }
  for (const ask of inputs.toContinue ?? []) {
    const name = ask.orchestrator ? 'Orchestrator' : ask.name;
    needsYou.push({ kind: 'limit-continue', id: ask.id, sessionId: ask.sessionId, name, window: ask.window, resetsAt: ask.resetsAt });
  }
  const asked = inputs.handoff?.asked;
  if (asked?.overdue) needsYou.push({ kind: 'handoff-overdue', askedAt: asked.at, contextTokens: asked.contextTokens, by: asked.by });
  const queue = inputs.fleet.queue ?? [];
  if (queue.length) needsYou.push({ kind: 'queued', names: queue.map((e) => e.name), why: queue[0]!.why });
  const fresh = findings?.findings.filter((f) => f.status === 'new').length ?? 0;
  if (fresh > 0) needsYou.push({ kind: 'findings', count: fresh });
  const proposals = tasks.filter((t) => t.state === 'proposed').sort((a, b) => b.addedAt - a.addedAt);
  if (proposals[0]) {
    const by = proposals[0].addedBy;
    const author = by?.kind === 'session' ? (by.name ?? `session ${by.sessionId.slice(0, 8)}`) : null;
    needsYou.push({ kind: 'task-proposals', count: proposals.length, newest: { id: proposals[0].id, title: proposals[0].title, by: author } });
  }
  // A server that failed is a need; one that is not signed in is calm (docs/design-system.md, gold for what works): it is
  // no problem until the person wants it, so it is neither a need nor counted anywhere.
  for (const server of inputs.mcp.data?.servers ?? []) {
    if (server.health === 'failed') needsYou.push({ kind: 'mcp', name: server.name, health: server.health });
  }
  needsYou.push(...(inputs.moduleNeeds ?? []));
  // Only a global proposal (every new session would read it): a repo's own proposal waits in Agent notes, not in the Inbox.
  const proposed = inputs.guardrails.items.filter((l) => isProposed(l) && isGlobal(l)).length;
  if (proposed > 0) needsYou.push({ kind: 'guardrails', count: proposed });
  const reviews = (inputs.reviews?.files ?? []).map((f) => reviewView(f, sessions, inputs.reviews!.dir, inputs.now, reviewRootsNow));
  // A review that passed is no call (it waits in its task and in the archive); one that rejects something is.
  const rejected = reviews.filter(rejectedReview).sort((a, b) => b.createdAt - a.createdAt);
  if (rejected[0]) {
    const { id, title, result } = rejected[0];
    needsYou.push({ kind: 'review-rejected', count: rejected.length, newest: { id, title, verdict: result!.verdict, must: result!.must } });
  }
  const cleanup = inputs.cleanup ?? null;
  if (cleanup?.enabled && !cleanup.confirmed && cleanup.pending) {
    const { afterDays, keepPerRepo, maxPerRun } = cleanup;
    needsYou.push({ kind: 'cleanup', count: cleanup.pending, afterDays, keepPerRepo, maxPerRun });
  }
  if (cleanup?.enabled && cleanup.kept.length) needsYou.push({ kind: 'cleanup-kept', sessions: cleanup.kept });
  if (cleanup?.archive?.pending) needsYou.push({ kind: 'archive-prune', ...cleanup.archive.pending });
  const failed = inputs.checkup?.checks.filter((c) => c.ok === false && c.surface !== OWN_FILES && c.surface !== ANCHOR_HOOK && c.surface !== ANCHOR_TIME && c.surface !== OUTWARD_TIME && c.surface !== CLAUDE_VERSION_CHECK && c.surface !== AGENT_VIEW_CHECK && c.surface !== OUTLIVED_CHECK).map((c) => c.surface) ?? [];
  if (failed.length) needsYou.push({ kind: 'checkup', version: inputs.checkup!.version, failed });
  if (inputs.checkup?.checks.some((c) => c.ok === false && c.surface === CLAUDE_VERSION_CHECK)) {
    needsYou.push({ kind: 'claude-old', version: inputs.checkup.version, minimum: MIN_CLAUDE_VERSION });
  }
  if (inputs.tabRecovery) needsYou.push({ kind: 'tabs-unreadable', savedAt: inputs.tabRecovery.savedAt, setAside: inputs.tabRecovery.setAside });

  return {
    generatedAt: inputs.now ?? Date.now(),
    home: homedir(),
    roots: inputs.roots,
    repos: repos.map((repo) => ({
      path: repo.path,
      name: repo.name,
      root: repo.root,
      cloud: repo.cloud,
      git: repo.git,
      gitError: repo.gitError,
      origin: repo.origin,
      sameOriginAs: clones.get(repo.path) ?? [],
      sessions: liveFirst((byRepo.get(repo.path) ?? []).map((s) => (viaParent.has(s) ? { ...s, inParentFolder: true } : s))),
      hidden: hidden.has(repo.path),
      packages: repo.hasPackageJson ? inputs.packages.status(repo.path) : null,
    })),
    outsideSessions: outside.filter((s) => s.live),
    reviewSessions: sessions.filter((s) => s.live && !isOrchestrator(s) && inReviews(s)),
    orchestrator: { name: ORCHESTRATOR_NAME, dir: inputs.orchestratorDir, session: orchestrator },
    duplicates,
    needsYou: needsYou.map((n) => ({ ...n, weight: needWeight(n) })),
    trust: inputs.trust ?? null,
    operator: inputs.operator,
    limits: {
      ...inputs.limits,
      pauseAt: { fiveHour: inputs.settings.values.pauseAtFiveHour, sevenDay: inputs.settings.values.pauseAtWeek },
      pause: inputs.pause,
    },
    settings: inputs.settings,
    setup: inputs.setup,
    checkup: inputs.checkup,
    tokens: inputs.tokens,
    tokensByRepo: inputs.tokensByRepo !== undefined ? inputs.tokensByRepo : tokensByRepo(inputs.tokens, repos, (path) => byRepo.get(path) ?? [], inputs.sessionTokens, {
          orchestrator: sessions.filter(isOrchestrator),
          reviews: sessions.filter((s) => !isOrchestrator(s) && inReviews(s)),
          orchestratorDir: inputs.orchestratorDir,
          reviewRoots: reviewRootsNow.filter((r) => r !== ''),
          folders: inputs.sessionFolders ?? new Map(),
        }),
    guardrails: inputs.guardrails,
    decisions: inputs.decisions ?? { file: '', max: 0, recentKept: 0, waitingKept: 0, maxPinned: 0, items: [] },
    modules: inputs.modules ?? {},
    tasks: { items: withTaskUsage(taskViews(tasks, sessions), sessions, inputs.sessionTokens, now), unplanned: unplannedSessions(tasks, repos, byRepo, outside) },
    ideas: { items: inputs.ideas ?? [] },
    reviews: { dir: inputs.reviews?.dir ?? '', items: reviews, catalog: inputs.reviews?.catalog ?? null },
    guide: inputs.guide ?? { auto: false, status: 'finished', tour: 'seen' },
    cleanup,
    leftovers: inputs.leftovers ?? null,
    updates: inputs.updates ?? null,
    macApp: inputs.macApp ?? null,
    lawResearch: inputs.lawResearch ?? null,
    personOnly: inputs.personOnly ?? null,
    configChange: inputs.configChange ?? null,
    configPassed: inputs.configPassed ?? null,
    configSeen: inputs.configSeen ?? null,
    appNotifications: inputs.appNotifications ?? null,
    ghReady: inputs.ghReady ?? null,
    startAtLogin: inputs.startAtLogin ?? null,
    noStartAtLogin: inputs.noStartAtLogin ?? null,
    fleet: {
      liveBackground: sessions.filter((s) => s.kind === 'background' && s.live && !isOrchestrator(s)).length,
      maxBackground: inputs.fleet.maxBackground,
      busy: inputs.fleet.busy,
      free: inputs.fleet.capacity?.free ?? null,
      machine: inputs.fleet.capacity?.machine ?? null,
      queue,
      started: inputs.fleet.started ?? [],
    },
    keepAwake: inputs.keepAwake ?? {
      mode: keepAwakeMode(inputs.settings.values.keepAwake),
      tool: 'caffeinate',
      running: false,
      since: null,
      working: 0,
      stopsAt: null,
      problem: null,
    },
    terminals: inputs.terminals,
    findings: findings
      ? {
          dir: findings.dir,
          exists: findings.exists,
          items: findings.findings.filter((f) => isOpenFinding(f) && !isLocalFinding(f)).map(findingView),
          closed: findings.findings.filter((f) => !isOpenFinding(f) && !isLocalFinding(f)).length,
          kept: keptCounts(findings.findings),
          invalid: findings.invalid,
        }
      : null,
    mcp: inputs.mcp.data?.servers ?? null,
    packageQueue: inputs.packages.queue,
    sources: {
      sessions: sessionsView(inputs.sessions),
      repos: view(inputs.repos),
      mcp: view(inputs.mcp),
      findings: view(inputs.findings),
      tokens: view(inputs.tokensSource),
    },
    warnings,
  };
}

/**
 * The one folder-access entry, or null. A session counts when its tools hit "Operation not permitted"
 * in a protected or iCloud folder and it is not working on (it stopped to ask), or when its start
 * failed with EPERM; the check after an update counts when it failed.
 */
export function folderAccessNeed(access: AccessView | null, live: SessionView[], home: string, nameOf: (s: SessionView) => string): Need | null {
  const sessions: AccessSession[] = [];
  for (const s of live) {
    if (!s.accessDenied || s.activity === 'busy' || folderKind(folderRisk(s.cwd, home)) === 'plain') continue;
    sessions.push({ name: nameOf(s), id: s.kind === 'background' ? s.id : null, cwd: s.cwd, refusedStart: false, running: true, detail: s.accessDenied });
  }
  const running = new Set(live.map((s) => s.sessionId));
  for (const r of access?.refused ?? []) {
    // A refused take-over leaves its conversation running in the terminal: that one is not stopped.
    sessions.push({ name: r.name, id: r.id, cwd: r.cwd, refusedStart: true, running: Boolean(r.sessionId && running.has(r.sessionId)), detail: r.detail });
  }
  const probe = access?.probe?.ok === false ? access.probe : null;
  if (!sessions.length && !probe) return null;
  const folders = [...new Set([...sessions.map((s) => s.cwd), ...(probe ? [probe.folder] : [])].filter(Boolean))];
  return { kind: 'folder-access', folders, sessions, probe, version: access?.version ?? null };
}

/**
 * The sessions source. While `claude` cannot be started and no read ever worked, the page would wait on
 * "Reading your sessions…" for good; the attempt counts as an empty read then, and `error` says why.
 */
function sessionsView(snapshot: Snapshot<SessionsResult>): SourceView {
  const shown = view(snapshot);
  if (shown.updatedAt === null && claudeProblem(snapshot.error)) return { ...shown, updatedAt: snapshot.attemptedAt };
  return shown;
}

function view(snapshot: Snapshot<unknown>): SourceView {
  return {
    updatedAt: snapshot.updatedAt,
    attemptedAt: snapshot.attemptedAt,
    error: snapshot.error,
    running: snapshot.running,
  };
}
