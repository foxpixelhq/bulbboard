import { readFile } from 'node:fs/promises';
import type { Room } from './capacity.ts';
import { ACCESS_DENIED, ACCESS_HINT, type StartCheck } from './macAccess.ts';
import { type Session, dialogOpen, waitingForText } from './parsers/agents.ts';
import { UntrustedWorkspaceError, parseBackgroundStart } from './parsers/background.ts';
import { onDefaultBranch } from './keptCommits.ts';
import { type RemoveOutcome, parseRemove } from './parsers/remove.ts';
import type { PtyFactory } from './pty.ts';
import { type Runner, describeFailure } from './run.ts';
import { type PromptState, promptState, renderScreen } from './screen.ts';
import { serialPer } from './serial.ts';
import type { HostSeen, Outlived } from './outlived.ts';
import type { Recorded, StopReason } from './leftovers.ts';
import type { StartRepo } from './workerKinds.ts';
import type { BackgroundService } from './sources/claude.ts';
import { CLI } from './brand.ts';

export type ActionResult =
  /**
   * `queued`: the start waits in the start queue (src/startQueue.ts) and runs by itself when there is room.
   * `updating`: an update or restart began (src/updates.ts); the page follows it. `data`: what else the
   * answer carries, put next to `ok` and `message` in the body (src/actions/respond.ts).
   */
  | { ok: true; message: string; id?: string; name?: string; details?: string[]; text?: string; queued?: boolean; updating?: boolean; data?: Record<string, unknown> }
  | { ok: false; code: 'invalid' | 'not-found' | 'limit' | 'untrusted' | 'busy' | 'blocked' | 'paused' | 'forbidden' | 'failed'; message: string }
  /**
   * `claude rm` kept the session: `reason` is the message without "Kept <name>: ", for the cleanup report.
   * `onBranch`: the local default branch that holds every commit it was kept for, so nothing would be lost.
   */
  | { ok: false; code: 'kept'; message: string; reason: string; onBranch?: string };

/** Session names go on the command line and into the agent list, so keep them plain. */
export const SESSION_NAME = /^[A-Za-z0-9][\w.-]{0,47}$/;
export const MAX_PROMPT = 20_000;
/** Why text is not sent to a session whose screen shows a question: typed text would answer it. */
const QUESTION_SHOWN = 'shows a question or a permission prompt. Answer it in its terminal';
/** Why text is not sent to a session whose input field holds unsent text: the message would join it. */
const DRAFT_SHOWN = 'has unsent text in its input field. Send or clear it in its terminal';
/** Aliases such as opus or sonnet[1m], or full ids such as claude-opus-5-5. */
const MODEL = /^[a-z][a-z0-9.-]{1,60}(\[1m\])?$/;
const EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);

/**
 * `-n <name>` for a resume: without it Claude Code names the resumed session itself (a wake of
 * bulbboard-menubar came up as bulbboard-menubar-quit), and the old name leads to the
 * stopped id. Left out for a name that may not go on the command line.
 */
function keepName(session: Session): string[] {
  return session.name && SESSION_NAME.test(session.name) ? ['-n', session.name] : [];
}

/**
 * `--settings {"env":…}` for a background session, with the settings Bulbboard adds for a folder (`more`: the
 * orchestrator's SessionStart hook, src/anchorHook.ts). `claude --bg` hands the job to a spare process that
 * keeps the daemon's environment, so a variable set on the command never arrives; a settings env block does.
 * A session with its own --settings (a review's sandbox) keeps that file as it is.
 */
export function envArgs(env: Record<string, string> | undefined, own: readonly string[] = [], more?: Record<string, unknown>): string[] {
  if (own.includes('--settings')) return [];
  const settings: Record<string, unknown> = { ...more, ...(env && Object.keys(env).length ? { env } : {}) };
  return Object.keys(settings).length ? ['--settings', JSON.stringify(settings)] : [];
}

/**
 * A --settings value (a file, or JSON) with `env` added to its settings, as JSON; what the settings
 * already say about the same variable stays. null when the value is neither readable nor an object.
 */
export async function mergedSettings(value: string, env: Record<string, string>, read: (file: string) => Promise<string>): Promise<string | null> {
  try {
    const settings: unknown = JSON.parse(value.trimStart().startsWith('{') ? value : await read(value));
    if (typeof settings !== 'object' || settings === null || Array.isArray(settings)) return null;
    const own = (settings as { env?: unknown }).env;
    const ownEnv = typeof own === 'object' && own !== null && !Array.isArray(own) ? own : {};
    return JSON.stringify({ ...settings, env: { ...env, ...ownEnv } });
  } catch {
    return null;
  }
}

/** Why a model or effort may not go on the command line, or null. */
export function modelProblem(model: string | undefined, effort: string | undefined): string | null {
  if (model && !MODEL.test(model)) return `"${model}" is not a model name.`;
  if (effort && !EFFORTS.has(effort)) return `Effort is one of ${[...EFFORTS].join(', ')}.`;
  return null;
}

/** Why a start can never run as asked (the name, the task's length, the model or effort), or null. */
export function startProblem(input: Pick<StartInput, 'name' | 'prompt' | 'model' | 'effort'>): string | null {
  if (!SESSION_NAME.test(input.name)) return 'Use 1 to 48 letters, digits, dots, dashes or underscores for the name.';
  if (input.prompt !== null && input.prompt.length > MAX_PROMPT) return `Keep the first task under ${MAX_PROMPT} characters.`;
  return modelProblem(input.model, input.effort);
}

/** What sessionSettings answers: the --settings beyond env, and a note for the answer of a resume. */
export interface SessionSettings {
  settings?: Record<string, unknown>;
  note?: string;
}

export interface StartInput {
  cwd: string;
  name: string;
  prompt: string | null;
  model?: string;
  effort?: string;
  /** Extra environment for the session, such as CLAUDE_CODE_AUTO_COMPACT_WINDOW. */
  env?: Record<string, string>;
  /** Not counted toward the cap (the orchestrator). */
  reserved?: boolean;
  /** More flags for claude, set by Bulbboard itself (a review session's sandbox); never from a request. */
  extraArgs?: string[];
  /** The worker brief (src/workerBrief.ts), appended to the task. Not counted toward the task's length; no task, no brief. */
  brief?: string;
}

/**
 * Slash commands Bulbboard may type into sessions, with the text that shows each one finished.
 * Anything else is refused: typing into a session is how a person drives it.
 */
export const FLEET_COMMANDS: Record<string, RegExp> = {
  '/reload-plugins': /Reloaded:/,
};

/** `S`: the sessions the list holds; the server's carry what its readers saw (SessionView in src/state.ts). */
export interface ControlOptions<S extends Session = Session> {
  run: Runner;
  spawnPty: PtyFactory;
  home: string;
  timeoutMs: number;
  /** Cap on live background sessions started from anywhere, reserved ones excluded. Read on every start. */
  maxBackground: () => number;
  /**
   * How many new background sessions the Mac takes now (assess in src/capacity.ts); null while Adapt to
   * the Mac is off. Read on every start, wake and wake by model switch; the ceiling above still holds.
   */
  machineRoom?: () => Room | null;
  /** Latest session list, null before the first read. */
  sessions: () => S[] | null;
  /** Sessions that do not count toward the cap and survive "stop all", such as the orchestrator. */
  isReserved: (session: S) => boolean;
  /**
   * Environment every resumed conversation (wake, model switch, take-over) gets as a start does, such as
   * CLAUDE_CODE_AUTO_COMPACT_WINDOW from Compact at; asked on each resume.
   */
  sessionEnv?: () => Record<string, string> | undefined;
  /**
   * Settings beyond env that a session starts and resumes with, as the --settings JSON: the orchestrator's
   * hook in its folder, a worker's (src/workerSettings.ts) for a start with a brief or the resume of a
   * worker. Asked on every start (with its brief), wake, model switch, restart and take-over (with the
   * session). `note`: a sentence the resume's answer ends with, such as that Bulbboard does not know how
   * the session was started.
   */
  sessionSettings?: (cwd: string, about: { brief: string | null } | { id: string | null; sessionId: string; cwd: string }) => SessionSettings | Promise<SessionSettings>;
  /**
   * Asked before every start but a review's (a session with its own --settings), before anything is typed or run:
   * `refused` holds the start with a reason and starts nothing; `repo` is what the start found in its repo, handed to
   * `started`. A worker's start waits on Claude Code's configuration and keeps the branches its repo has (src/main.ts).
   */
  beforeStart?: (input: StartInput) => Promise<{ refused: string } | { repo: StartRepo } | null>;
  /** Told the id of every session a start (not a resume) began, with what it was started with: the worker kind is kept from it. */
  started?: (id: string, input: StartInput, repo?: StartRepo) => void | Promise<void>;
  /**
   * Told the new id of every resume that started a session (wake, queued wake, model switch, restart, take-over) and
   * the session it continues: Claude Code gives the resumed session a new id and conversation, so what Bulbboard kept
   * for the old one (src/workerKinds.ts) has to follow. A failure of it never fails the resume.
   */
  resumed?: (id: string, from: { id: string | null; sessionId: string }) => void | Promise<void>;
  /** Called after anything that changes sessions, so the list is read again. */
  afterChange: () => void;
  /**
   * Told every text this control is about to type into a session (send, a fleet command, a start's first
   * prompt), with the session's folder, before it is typed: the orchestrator's go into a ledger, since
   * Claude Code writes them into the transcript as if the person typed them (src/quoteCheck.ts).
   */
  typing?: (cwd: string, text: string) => Promise<void> | void;
  /** Waits used when typing into sessions; tests shorten them. */
  typingTiming?: TypingTiming;
  /** Signals processes; tests replace it. */
  processes?: Processes;
  /** How long a stop waits for a process to end before it counts as still running; tests shorten it. */
  stopWaitMs?: number;
  /**
   * Whether a live background session outlived the login it started in (src/outlived.ts), and why; null
   * when it runs under this login. Only such a session may be restarted. Left out, none is.
   */
  outlived?: (session: S) => Outlived | null;
  /**
   * The pids a restart may end when the session's daemon did not stop it, each checked as this session's
   * own claude process or pty host right before (ownProcesses in src/outlived.ts), with its pty host as
   * seen then; or why none may be. Left out, a restart signals nothing.
   */
  ownProcesses?: (session: S) => Promise<{ pids: number[]; host?: HostSeen | null } | { refused: string }>;
  /**
   * The pty host `claude stop` left running after it ended the session's claude process, when it is still
   * the process seen before the stop (leftBehind in src/outlived.ts). Left out, none is ended.
   */
  leftBehind?: (host: HostSeen) => Promise<number[]>;
  /**
   * Ends what a session left running once Bulbboard stopped or replaced it (src/leftovers.ts): `record`
   * reads the tree under its claude process right before the stop, `afterStop` ends what of that tree
   * still runs once the process ended ("stopped": stop, stop all, remove; "replaced": model switch,
   * restart, take over). `beforeWake` ends what a stopped session left running when it is woken (wake,
   * model switch of a stopped one): the woken session runs under new ids. Neither is awaited. Left out,
   * nothing is ended.
   */
  leftovers?: {
    record: (session: S) => Promise<Recorded | null>;
    afterStop: (recorded: Recorded | null, session: S, reason: StopReason) => Promise<unknown>;
    beforeWake: (session: S) => Promise<unknown>;
  };
  /**
   * A session that reports "blocked" but never replied (just started without a task, or just
   * resumed) sits at its input prompt. Such a session may be sent text once its screen confirms it.
   */
  atFirstPrompt?: (session: S) => boolean;
  /**
   * A session whose reply asked a question in its text: it reports "blocked" with no dialog open and
   * waits at its input field. A message answers it, once its screen confirms the field is free.
   */
  asked?: (session: S) => boolean;
  /**
   * Whether the session has a conversation on disk to resume: it replied at least once. Claude Code
   * writes the conversation with the first message, so one stopped before its first reply (or one that
   * never got a task, or a start macOS refused) has none, and wake and switchModel refuse it
   * (resumeProblem). Without this option every session counts as having one.
   */
  hasConversation?: (session: S) => boolean;
  /**
   * What the session started that still runs while its turn is over, in words ("2 shell commands"),
   * read again right before a model switch stops it (that would cut it off); null when nothing runs or
   * it cannot be told. Best effort: Claude Code's job file is not a stable interface, and a file that
   * cannot be read does not block a model switch.
   */
  leftRunning?: (session: S) => Promise<string | null>;
  /** When the plan limit a "limited" session stopped on resets, if known. */
  limitResetsAt?: (session: S) => number | null;
  /**
   * The flags a session must be resumed with, since `claude --resume` keeps none of its first start:
   * a review session's sandbox (resumeInSandbox in src/review.ts). `refused` when it may not be resumed
   * at all; null when it resumes as it is. Asked before every wake, model switch and take-over.
   */
  resumeArgs?: (session: S) => Promise<{ args: string[] } | { refused: string } | null>;
  /** Reads a --settings file a resume brings, to add sessionEnv to it; the file itself when left out. */
  readSettings?: (file: string) => Promise<string>;
  /**
   * Waits until a background session that was just started is up (src/macAccess.ts waitForStart: its
   * state from `claude agents --json`, why it failed from its job file). Take over ends the session in
   * its terminal only after this says ok; left out, a start that printed an id counts as up.
   */
  confirmStart?: (id: string) => Promise<StartCheck>;
  /**
   * Told when Claude Code refused a start or wake because nobody trusted its folder ("Workspace not
   * trusted"), with the session's name when it had one: Calls for you then offers Trust (src/trust.ts).
   */
  untrusted?: (cwd: string, name: string | null) => void;
  /**
   * Whether Claude Code's background service answered yet (src/sources/claude.ts): until it has, a
   * `claude --bg` gets the long limit for a first service start instead of timeoutMs.
   */
  service?: BackgroundService;
}

export interface Processes {
  alive(pid: number): boolean;
  terminate(pid: number): void;
}

const realProcesses: Processes = {
  alive: (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (err) {
      return (err as NodeJS.ErrnoException).code === 'EPERM';
    }
  },
  terminate: (pid) => process.kill(pid, 'SIGTERM'),
};

export interface TypingTiming {
  settleMs: number;
  attachLimitMs: number;
  finishLimitMs: number;
}

/**
 * How long a session started here counts toward the cap without being on the session list. The list
 * is read every few seconds; one that never shows a session stops holding its slot after this.
 */
const UNLISTED_MS = 60_000;
/**
 * How long a session started or woken here takes from the room the Mac has: the 1-minute load average
 * and the memory readings show a new session only once it is under way.
 */
export const RECENT_MS = 3 * 60_000;

/** Room for background sessions now: the ceiling (Trunks) and, with Adapt to the Mac, the Mac. */
export interface CapacityView {
  /** Background sessions that count toward the ceiling: running, starting, or started and not listed yet. */
  used: number;
  max: number;
  /** New background sessions that may start now. */
  free: number;
  /** Why none may: the ceiling first, then the Mac; null while one may. */
  full: { cause: 'limit' | 'machine'; message: string } | null;
  /** What the Mac takes now; null while Adapt to the Mac is off. */
  machine: Room | null;
}

/** A background session started or resumed here that the session list did not show yet. */
interface Unlisted {
  at: number;
  /** Counts toward the cap (not reserved). */
  counted: boolean;
  /** The conversation it continues, for a wake; null for a new one. */
  sessionId: string | null;
}

/** What `arriving` tells of a session started or resumed here. */
interface Arrives {
  name: string;
  cwd: string;
}

/**
 * Why a session with no conversation yet (it never replied) cannot be woken (`model` null) or moved to
 * another model: `claude --resume` of it starts an empty session on the default model, without its task,
 * and a model switch of one ends at once.
 */
export function noConversation(label: string, live: boolean, model: { model: string; effort?: string | undefined } | null): string {
  if (!model) return `${label} stopped before its first reply, so it has no conversation to continue: a wake would start an empty session, without its task, model and effort. Start it again with ${CLI} start.`;
  const flags = `--model ${model.model}${model.effort ? ` --effort ${model.effort}` : ''}`;
  return live
    ? `${label} has not replied yet, so it has no conversation to continue on ${model.model}. Stop it and start it again with ${CLI} start ${flags}.`
    : `${label} stopped before its first reply, so it has no conversation to continue on ${model.model}. Start it again with ${CLI} start ${flags}.`;
}

export class SessionControl<S extends Session = Session> {
  #options: ControlOptions<S>;
  #fleetBusy = false;
  /**
   * Starts that count toward the cap and have not answered yet. Raised in the same step as the check,
   * so a second start in the same moment counts the first.
   */
  #starting = 0;
  #unlisted = new Map<string, Unlisted>();
  /** Like #unlisted, until the list shows the session running (arriving). */
  #arriving = new Map<string, Arrives & { at: number }>();
  /** When each counted start or wake of the last RECENT_MS answered with a session, oldest first. */
  #recent: number[] = [];
  /**
   * One resume of a conversation at a time, whether a wake, a model switch or a take-over: a second
   * one waits for the first, then finds the conversation running under its new id.
   */
  #resumes = serialPer<string>();
  /** The note sessionSettings gave the resume of each conversation under way, for its answer. */
  #resumeNotes = new Map<string, string>();

  /** A resume of `sessionId`, one at a time (#resumes), whose answer ends with the note of its settings. */
  #resume(sessionId: string, work: () => Promise<ActionResult>): Promise<ActionResult> {
    return this.#resumes(sessionId, async () => {
      this.#resumeNotes.delete(sessionId);
      try {
        const result = await work();
        const note = this.#resumeNotes.get(sessionId);
        return result.ok && note ? { ...result, message: `${result.message} ${note}` } : result;
      } finally {
        this.#resumeNotes.delete(sessionId);
      }
    });
  }

  constructor(options: ControlOptions<S>) {
    this.#options = options;
  }

  get fleetBusy(): boolean {
    return this.#fleetBusy;
  }

  liveBackground(): S[] {
    return (this.#options.sessions() ?? []).filter((s) => s.kind === 'background' && s.live && s.id);
  }

  /**
   * Why one more background session may not start now, or null when it may. The ceiling first: live
   * sessions count, reserved ones excluded, and so do starts under way and sessions started here that
   * the list does not show yet. Then the Mac (Adapt to the Mac): the sessions it takes now, less the
   * starts under way and those of the last RECENT_MS, which its readings do not show yet.
   */
  atCapacity(): string | null {
    return this.capacity().full?.message ?? null;
  }

  /** Starts that have not answered yet: a restart now would cut them off. */
  startsInFlight(): number {
    return this.#starting;
  }

  capacity(): CapacityView {
    const max = this.#options.maxBackground();
    const listed = this.liveBackground().filter((s) => !this.#options.isReserved(s));
    // A model switch's new session continues a conversation the list may still show under the old id.
    const conversations = new Set(listed.map((s) => s.sessionId));
    const unlisted = [...this.#unlistedNow().values()].filter((u) => u.counted && !(u.sessionId !== null && conversations.has(u.sessionId)));
    const live = listed.length;
    const starting = this.#starting + unlisted.length;
    const used = live + starting;
    const machine = this.#options.machineRoom?.() ?? null;
    const fresh = this.#starting + this.#recentNow();
    const free = Math.max(0, Math.min(max - used, machine ? machine.allowed - fresh : Number.POSITIVE_INFINITY));
    let full: CapacityView['full'] = null;
    if (used >= max) {
      full = { cause: 'limit', message: `${used === 1 ? "1 background session is" : `${used} background sessions are`} ${starting > 0 ? 'running or starting' : 'already running'}, the limit is ${max}.` };
    } else if (machine && free === 0) {
      const why = machine.allowed > 0 || !machine.limitedBy ? `${machine.summary}, and ${fresh === 1 ? '1 session' : `${fresh} sessions`} started in the last 3 minutes` : machine.limitedBy;
      full = { cause: 'machine', message: `The Mac is busy: ${why}.` };
    }
    return { used, max, free, full, machine };
  }

  /** Counted starts of the last RECENT_MS; older ones are dropped. */
  #recentNow(): number {
    const since = Date.now() - RECENT_MS;
    while (this.#recent.length && this.#recent[0]! <= since) this.#recent.shift();
    return this.#recent.length;
  }

  /** #unlisted without what the list shows now or what is older than UNLISTED_MS. */
  #unlistedNow(): Map<string, Unlisted> {
    const listed = new Set((this.#options.sessions() ?? []).map((s) => s.id));
    const now = Date.now();
    for (const [id, unlisted] of this.#unlisted) if (listed.has(id) || now - unlisted.at > UNLISTED_MS) this.#unlisted.delete(id);
    return this.#unlisted;
  }

  #remember(result: ActionResult, counted: boolean, sessionId: string | null, arrives: Arrives | undefined): void {
    if (!result.ok || !result.id) return;
    this.#unlisted.set(result.id, { at: Date.now(), counted, sessionId });
    if (arrives) this.#arriving.set(result.id, { at: Date.now(), ...arrives });
  }

  /**
   * Sessions started or resumed here that the list does not show running yet, newest last. `wait` must
   * not settle on a name in it: the session is on its way, and what else the list holds under that name
   * is an older, stopped session of it, or nothing. One leaves when the list shows it running, or after
   * UNLISTED_MS (a session that ended within a minute of its start is then listed as stopped, and that is true).
   */
  arriving(): Array<{ id: string; name: string; cwd: string; at: number }> {
    const running = new Set(this.liveBackground().map((s) => s.id));
    const now = Date.now();
    for (const [id, a] of this.#arriving) if (running.has(id) || now - a.at > UNLISTED_MS) this.#arriving.delete(id);
    return [...this.#arriving].map(([id, a]) => ({ id, ...a }));
  }

  /**
   * The id a conversation runs under in the background now, other than `except`: resumed here and not
   * listed yet, else on the list. Resumed here comes first, since the list may still show the session
   * a model switch just stopped as running.
   */
  #runningAs(sessionId: string, except: string | null = null): string | null {
    for (const [id, unlisted] of this.#unlistedNow()) if (unlisted.sessionId === sessionId && id !== except) return id;
    return this.liveBackground().find((s) => s.sessionId === sessionId && s.id !== except)?.id ?? null;
  }

  /**
   * Runs work that starts a background session, a start or a resume, and keeps count of it. `capped`:
   * refused at the cap, and counted as a start under way from that check (in the same step) until it
   * answers. `counted`: the session it started counts toward the cap until the list shows it. A model
   * switch of a running session and a take-over are not capped: the session they start replaces one.
   */
  async #adding(options: { capped: boolean; counted: boolean; sessionId: string | null; from?: { id: string | null; sessionId: string }; arrives?: Arrives }, work: () => Promise<ActionResult>): Promise<ActionResult> {
    const { capped, counted, sessionId, from, arrives } = options;
    if (capped) {
      const { full } = this.capacity();
      if (full) return { ok: false, code: 'limit', message: `${full.message} ${full.cause === 'limit' ? 'Stop one first.' : 'Try again in a few minutes.'}` };
      this.#starting++;
    }
    let result: ActionResult;
    try {
      result = await work();
    } finally {
      if (capped) this.#starting--;
    }
    // In the same step: the slot passes from "starting" to "started, not listed yet" with no gap.
    this.#remember(result, counted, sessionId, arrives);
    // A resume's new session continues the old one: what was kept for the old one follows it (the `resumed` option).
    if (from && result.ok && result.id) {
      const newId = result.id;
      await Promise.resolve(this.#options.resumed?.(newId, from)).catch((err: unknown) => console.error(`Could not carry what was kept for ${from.id ?? from.sessionId} to ${newId}: ${err instanceof Error ? err.message : String(err)}`));
    }
    // A session added, not one that replaces another: the Mac's readings do not show it yet.
    if (capped && result.ok && result.id) this.#recent.push(Date.now());
    return result;
  }

  /** The background session with this id, a running one before a stopped one. */
  #backgroundById(id: string): S | undefined {
    return (this.#options.sessions() ?? []).filter((s) => s.kind === 'background' && s.id === id).sort((a, b) => Number(b.live) - Number(a.live))[0];
  }

  /**
   * `claude --bg -n <name> [--model M] [--effort E] -- <prompt>` in the folder. `--` keeps a prompt
   * that starts with "-" from being read as a flag.
   */
  async start(input: StartInput): Promise<ActionResult> {
    const problem = startProblem(input);
    if (problem) return { ok: false, code: 'invalid', message: problem };
    const counted = !input.reserved;
    const args = ['--bg', '-n', input.name];
    if (input.model) args.push('--model', input.model);
    if (input.effort) args.push('--effort', input.effort);
    if (input.extraArgs) args.push(...input.extraArgs);
    // `claude --bg` hands the job to a spare process that keeps the daemon's environment, so a variable
    // set on the command only never reaches the worker. A settings env block does; a session with its
    // own --settings (a review's sandbox) keeps that file as it is.
    const own = input.extraArgs?.includes('--settings') ?? false;
    const before = own ? null : ((await this.#options.beforeStart?.(input)) ?? null);
    if (before && 'refused' in before) return { ok: false, code: 'forbidden', message: before.refused };
    const more = own ? undefined : (await this.#options.sessionSettings?.(input.cwd, { brief: input.prompt && input.brief ? input.brief : null }))?.settings;
    args.push(...envArgs(input.env, input.extraArgs, more));
    if (input.prompt) {
      const prompt = input.brief ? `${input.prompt}\n\n${input.brief}` : input.prompt;
      await this.#options.typing?.(input.cwd, prompt);
      args.push('--', prompt);
    }
    const result = await this.#adding({ capped: counted, counted, sessionId: null, arrives: { name: input.name, cwd: input.cwd } }, () => this.#background(args, input.cwd, 'claude --bg', input.env));
    // A review (its own --settings) is never a worker: nothing to keep.
    if (result.ok && result.id && !own) await this.#options.started?.(result.id, input, before?.repo);
    return result.ok ? { ...result, name: input.name } : result;
  }

  /**
   * Pastes text into an idle background session and presses Enter, through `claude attach`. A session
   * that is working or has a dialog open is refused: text typed into a permission prompt would answer
   * it. One stopped at the plan limit sits at its input prompt and is sent to under the rules of
   * #heldAtLimit, one whose turn ended on another API error under those of #heldAfterError, one whose
   * reply asked a question in its text under those of #heldAfterAsking. `atPrompt` lets a waiting
   * session with no dialog reported open (dialogOpen) through when its screen shows the empty input
   * prompt, as for one that never replied; only
   * the page's Try again after macOS blocked a folder passes it. `onlyAtInput` sends to a session at the
   * plan limit only while its screen shows the free input field, not on the reset time alone, and reads
   * the screen of an idle one too (someone may have typed into its field): for Bulbboard's own
   * "continue" after the reset (src/limitContinue.ts), which nobody watches go out.
   */
  async send(id: string, text: string, options: { atPrompt?: boolean; onlyAtInput?: boolean } = {}): Promise<ActionResult> {
    const session = this.liveBackground().find((s) => s.id === id);
    if (!session) return { ok: false, code: 'not-found', message: 'No running background session has that id.' };
    const label = session.name ?? id;
    const asked = session.activity === 'waiting' && (this.#options.asked?.(session) ?? false);
    const held =
      session.activity === 'limited'
        ? await this.#heldAtLimit(session, id, options.onlyAtInput === true)
        : session.activity === 'interrupted'
          ? await this.#heldAfterError(id)
          : asked
            ? await this.#heldAfterAsking(id)
            : session.activity === 'idle' && options.onlyAtInput === true
              ? await this.#heldWhileIdle(id)
              : null;
    if (held) return { ok: false, code: 'busy', message: `${label} ${held}.` };
    // With a dialog reported open, not even atPrompt reads the screen: a misread screen must not let text into a permission prompt.
    const firstPrompt =
      session.activity === 'waiting' &&
      !asked &&
      !dialogOpen(session) &&
      (options.atPrompt === true || (this.#options.atFirstPrompt?.(session) ?? false)) &&
      (await this.#showsInputPrompt(id));
    if (session.activity !== 'idle' && session.activity !== 'limited' && session.activity !== 'interrupted' && !asked && !firstPrompt) {
      const message =
        session.activity !== 'waiting'
          ? `${label} is ${session.activity === 'busy' ? 'working' : session.activity}. Send it when it is idle.`
          : dialogOpen(session)
            ? `${label} is waiting for an answer from you: ${waitingForText(session.waitingFor)} on its screen. Answer it in its terminal.`
            : `${label} is waiting for an answer from you. Send it when it is idle.`;
      return { ok: false, code: 'busy', message };
    }
    if (text.length > MAX_PROMPT) return { ok: false, code: 'invalid', message: `Keep messages under ${MAX_PROMPT} characters.` };
    await this.#options.typing?.(session.cwd, text);
    const outcome = await typeInto(this.#options.spawnPty, this.#options.home, id, { paste: text }, null, this.#options.typingTiming);
    this.#options.afterChange();
    if (outcome === 'failed') return { ok: false, code: 'failed', message: `Could not attach to ${label}.` };
    if (outcome === 'unsent') return { ok: false, code: 'failed', message: `Not sent: the text is still in the input field of ${label} after Enter was pressed ${SUBMIT_RETRIES + 1} times. Send or clear it in its terminal.` };
    return { ok: true, message: `Sent to ${label}.`, id };
  }

  async stop(id: string): Promise<ActionResult> {
    return this.#stop(id, 'stopped');
  }

  /** `claude stop`, then what the session left running is ended once its process ended (leftovers). */
  async #stop(id: string, reason: StopReason): Promise<ActionResult> {
    const session = this.liveBackground().find((s) => s.id === id);
    if (!session) return { ok: false, code: 'not-found', message: 'No running background session has that id.' };
    const { timeoutMs } = this.#options;
    const recorded = await this.#record(session);
    const result = await this.#options.run('claude', ['stop', id], { cwd: this.#options.home, timeoutMs });
    this.#options.afterChange();
    if (result.code !== 0) return { ok: false, code: 'failed', message: describeFailure('claude stop', result, timeoutMs) };
    this.#reap(recorded, session, reason);
    return { ok: true, message: `Stopped ${session.name ?? id}. Its conversation is kept.`, id };
  }

  /** The tree under the session's claude process, read right before it is stopped; null without leftovers. */
  async #record(session: S): Promise<Recorded | null> {
    return (await this.#options.leftovers?.record(session).catch(() => null)) ?? null;
  }

  /** Ends what the stopped session left running, in the background: a stop does not wait for it. */
  #reap(recorded: Recorded | null, session: S, reason: StopReason): void {
    if (!recorded) return;
    // The clean-up logs its own failures; this only keeps one from becoming an unhandled rejection.
    void this.#options.leftovers?.afterStop(recorded, session, reason).catch(() => null);
  }

  /** Ends what a stopped session left running, in the background, as it is woken: a wake does not wait for it. */
  #reapBeforeWake(session: S): void {
    void this.#options.leftovers?.beforeWake(session).catch(() => null);
  }

  /**
   * `claude rm <id>`: stops the session if it runs and deletes it from the list, in one step. Claude
   * Code deletes its folder in ~/.claude/jobs, tmp/ included, and keeps the conversation file, which
   * Bulbboard can then no longer wake. It deletes a worktree the session made (with its branch) only when
   * nothing in it would be lost. When something would be, it keeps the session and the worktree, and
   * so does Bulbboard: the CLI's ways to discard the work are not offered.
   */
  async remove(id: string): Promise<ActionResult> {
    const session = (this.#options.sessions() ?? []).filter((s) => s.kind === 'background' && s.id === id).sort((a, b) => Number(b.live) - Number(a.live))[0];
    if (!session) return { ok: false, code: 'not-found', message: 'No background session has that id.' };
    const label = session.name ?? id;
    if (this.#options.isReserved(session)) return { ok: false, code: 'forbidden', message: `${label} is not removed from here. Stop it instead.` };
    const { timeoutMs } = this.#options;
    // `claude rm` stops a running session, also when it keeps it.
    const recorded = session.live ? await this.#record(session) : null;
    const result = await this.#options.run('claude', ['rm', id], { cwd: this.#options.home, timeoutMs });
    this.#options.afterChange();
    this.#reap(recorded, session, 'stopped');
    let outcome: RemoveOutcome | null = null;
    try {
      outcome = parseRemove(`${result.stdout}\n${result.stderr}`);
    } catch {
      // Unreadable: the exit code decides.
    }
    if (outcome?.removed || (!outcome && result.code === 0)) {
      const worktree = outcome?.worktree ? ` Its worktree ${outcome.worktree} had nothing unsaved and was deleted.` : '';
      return {
        ok: true,
        message:
          `${session.live ? 'Stopped and removed' : 'Removed'} ${label}. Its folder ~/.claude/jobs/${id} was deleted, with any files it left in tmp/.${worktree}` +
          ` The conversation stays on disk as session ${session.sessionId}, but Bulbboard can no longer wake it.`,
        id,
      };
    }
    if (outcome) {
      const why = outcome.reason ?? 'Removing it would lose work.';
      const safe = outcome.worktree ? await onDefaultBranch(why, outcome.worktree, this.#options.run, timeoutMs) : null;
      if (safe) {
        const reason =
          `${safe.commits} Every one of these commits is also on the local branch ${safe.branch}, so deleting the worktree would not lose them. ` +
          `Nothing was deleted${session.live ? ', and it is stopped now' : ''}. Claude Code keeps it while they are on no remote: push ${safe.branch}, then remove it again.`;
        return { ok: false, code: 'kept', message: `Kept ${label}: ${reason}`, reason, onBranch: safe.branch };
      }
      // Committing helps only with work; a lock or another session's claim says what to do itself.
      const next = /uncommitted|unpushed/i.test(why)
        ? `Commit and push the work${outcome.worktree ? ` in ${outcome.worktree}` : ''}, then remove it again.`
        : 'Remove it again once that is resolved.';
      const reason = `${why} Nothing was deleted${session.live ? ', and it is stopped now' : ''}. ${next}`;
      return { ok: false, code: 'kept', message: `Kept ${label}: ${reason}`, reason };
    }
    return { ok: false, code: 'failed', message: describeFailure('claude rm', result, timeoutMs) };
  }

  /** Whether the bottom of the session's screen is the empty input prompt and no question is open. */
  async #showsInputPrompt(id: string): Promise<boolean> {
    return (await this.#screenShows(id)) === 'input';
  }

  /**
   * What the bottom of the session's screen shows (promptState in screen.ts): the free input field, a
   * draft in it, a question (a permission prompt or numbered choices; typed text could answer either),
   * else nothing Bulbboard knows, which includes a screen it could not read.
   */
  async #screenShows(id: string): Promise<PromptState> {
    const { timeoutMs } = this.#options;
    const result = await this.#options.run('claude', ['logs', id], { cwd: this.#options.home, timeoutMs });
    return result.code === 0 && result.stdout ? promptState(result.stdout) : 'unknown';
  }

  /**
   * Why a session stopped at the plan limit may not be sent text yet, or null when it may. Its screen
   * must not show a question; then either the empty input prompt shows or the limit has reset (unless
   * `onlyAtInput`).
   */
  async #heldAtLimit(session: S, id: string, onlyAtInput: boolean): Promise<string | null> {
    const screen = await this.#screenShows(id);
    if (screen === 'question') return QUESTION_SHOWN;
    if (screen === 'draft') return DRAFT_SHOWN;
    if (screen === 'input') return null;
    if (onlyAtInput) return 'is stopped at the plan limit, and its input field is not on the screen. Open it to see what it shows';
    const resetsAt = this.#options.limitResetsAt?.(session) ?? null;
    if (resetsAt !== null && resetsAt <= Date.now()) return null;
    const until = resetsAt === null ? '' : ` until ${clock(resetsAt)}`;
    return `is stopped at the plan limit${until}. Send it after the reset`;
  }

  /**
   * Why a session whose turn ended on an API error (the Mac went to sleep mid-response) may not be sent
   * text, or null when it may: only while its screen shows the empty input prompt and no question.
   */
  async #heldAfterError(id: string): Promise<string | null> {
    const screen = await this.#screenShows(id);
    if (screen === 'question') return QUESTION_SHOWN;
    if (screen === 'draft') return DRAFT_SHOWN;
    if (screen === 'input') return null;
    return 'stopped on an API error, and its input prompt is not on the screen. Open it to see what it shows';
  }

  /**
   * Why a session whose reply asked a question in its text may not be sent text, or null when it may:
   * only while its screen shows the free input field (a grey suggestion in it counts as free) and no
   * dialog. `claude agents` says no dialog is open; the screen is read in case one opened since.
   */
  async #heldAfterAsking(id: string): Promise<string | null> {
    const screen = await this.#screenShows(id);
    if (screen === 'question') return QUESTION_SHOWN;
    if (screen === 'draft') return DRAFT_SHOWN;
    if (screen === 'input') return null;
    return 'asked a question in its reply, but its input field is not on the screen. Open it to see what it shows';
  }

  /**
   * Why an idle session may not be sent text that nobody watches go out (onlyAtInput), or null when it
   * may: only while its screen shows the free input field, not text someone typed into it.
   */
  async #heldWhileIdle(id: string): Promise<string | null> {
    const screen = await this.#screenShows(id);
    if (screen === 'question') return QUESTION_SHOWN;
    if (screen === 'draft') return DRAFT_SHOWN;
    if (screen === 'input') return null;
    return 'is idle, but its input field is not on the screen. Open it to see what it shows';
  }

  /**
   * Why the background session with this id cannot be resumed by a wake (`model` null) or a model
   * switch, or null when it can: it has no conversation yet (hasConversation, noConversation). One that
   * works on its first turn is left to the refusals for running and working sessions. The one gate for
   * a wake and a model switch, whoever asks: the actions, the start queue before it takes an entry and
   * when it runs one (also one read back from its file), and Try again after macOS access.
   */
  resumeProblem(id: string, model: { model: string; effort?: string | undefined } | null): string | null {
    const session = this.#backgroundById(id);
    if (!session || session.activity === 'busy' || (this.#options.hasConversation?.(session) ?? true)) return null;
    return noConversation(session.name ?? id, session.live, model);
  }

  /**
   * Continues a stopped background session in its own folder. Claude Code gives the resumed session
   * a new id; the conversation is the same, and the old id stays listed as stopped. It passes the
   * session's name (keepName), so the name leads to the new id. It adds a running session, so it
   * counts toward the cap as a start does.
   */
  async wake(id: string): Promise<ActionResult> {
    const session = (this.#options.sessions() ?? []).find((s) => s.kind === 'background' && s.id === id);
    if (!session) return { ok: false, code: 'not-found', message: 'No background session has that id.' };
    return this.#resume(session.sessionId, () => this.#wake(id));
  }

  /** wake, with no other resume of the same conversation under way. */
  async #wake(id: string): Promise<ActionResult> {
    const session = (this.#options.sessions() ?? []).find((s) => s.kind === 'background' && s.id === id);
    if (!session) return { ok: false, code: 'not-found', message: 'No background session has that id.' };
    const label = session.name ?? id;
    if (session.live) return { ok: false, code: 'invalid', message: `${label} is already running.` };
    // Resumed under a new id (here a moment ago, or before): resuming again would run the conversation twice.
    const running = this.#runningAs(session.sessionId);
    if (running) return { ok: false, code: 'invalid', message: `${label} is already running as ${running}.` };
    const empty = this.resumeProblem(id, null);
    if (empty) return { ok: false, code: 'invalid', message: empty };
    const counted = !this.#options.isReserved(session);
    return this.#adding({ capped: counted, counted, sessionId: session.sessionId, from: { id: session.id, sessionId: session.sessionId }, arrives: { name: label, cwd: session.cwd } }, async () => {
      const extra = await this.#resumeArgs(session);
      if (!Array.isArray(extra)) return extra;
      this.#reapBeforeWake(session);
      return this.#background(['--bg', '--resume', session.sessionId, ...keepName(session), ...(await this.#resumeTail(extra, session))], session.cwd, 'claude --bg --resume');
    });
  }

  /**
   * The flags a resume ends with: `extra` (a review's sandbox) and the --settings env a start gets
   * (sessionEnv). A session with its own --settings keeps all of it: the env is merged into that file's
   * settings and goes in as the one --settings, since a review is resumed with Compact at too.
   * When the file cannot be read as settings, it is passed as it is.
   */
  async #resumeTail(extra: string[], session: S): Promise<string[]> {
    const { cwd } = session;
    const env = this.#options.sessionEnv?.();
    const asked = extra.includes('--settings') ? undefined : await this.#options.sessionSettings?.(cwd, { id: session.id, sessionId: session.sessionId, cwd });
    if (asked?.note) this.#resumeNotes.set(session.sessionId, asked.note);
    const more = asked?.settings;
    const at = extra.indexOf('--settings');
    if (!env || Object.keys(env).length === 0 || at === -1 || at + 1 >= extra.length) return [...extra, ...envArgs(env, extra, more)];
    const merged = await mergedSettings(extra[at + 1]!, env, this.#options.readSettings ?? ((file) => readFile(file, 'utf8')));
    return merged === null ? extra : [...extra.slice(0, at + 1), merged, ...extra.slice(at + 2)];
  }

  /** The flags to add after `--resume <id>`, or the refusal. */
  async #resumeArgs(session: S): Promise<string[] | ActionResult> {
    const decided = (await this.#options.resumeArgs?.(session)) ?? null;
    if (decided && 'refused' in decided) return { ok: false, code: 'forbidden', message: decided.refused };
    return decided?.args ?? [];
  }

  /** The text a background session's screen shows now, from `claude logs` played into a headless terminal. */
  async read(id: string): Promise<ActionResult> {
    const session = this.liveBackground().find((s) => s.id === id);
    if (!session) return { ok: false, code: 'not-found', message: 'No running background session has that id. A stopped session has no screen.' };
    const { timeoutMs } = this.#options;
    const result = await this.#options.run('claude', ['logs', id], { cwd: this.#options.home, timeoutMs });
    if (result.code !== 0) return { ok: false, code: 'failed', message: describeFailure('claude logs', result, timeoutMs) };
    return { ok: true, message: `${session.name ?? id}, ${session.activity === 'busy' ? 'working' : session.activity}.`, id, text: await renderScreen(result.stdout) };
  }

  /**
   * Continues the same conversation on another model: stop, wait for the process to end, resume with
   * --model and the session's name, so the name leads to the new id. Only an idle or stopped session;
   * a working one would lose its turn. A running session is replaced, so the cap does not apply; a
   * stopped one is woken, and counts toward the cap as a wake does.
   */
  async switchModel(id: string, model: string, effort?: string): Promise<ActionResult> {
    const problem = modelProblem(model, effort) ?? (model ? null : 'Name a model, for example opus or sonnet.');
    if (problem) return { ok: false, code: 'invalid', message: problem };
    const session = this.#backgroundById(id);
    if (!session) return { ok: false, code: 'not-found', message: 'No background session has that id.' };
    return this.#resume(session.sessionId, () => this.#switchModel(id, model, effort));
  }

  /** switchModel, with no other resume of the same conversation under way. */
  async #switchModel(id: string, model: string, effort: string | undefined): Promise<ActionResult> {
    const session = this.#backgroundById(id);
    if (!session) return { ok: false, code: 'not-found', message: 'No background session has that id.' };
    const label = session.name ?? id;
    // Resumed under a new id a moment ago (the list may still show this one running): not twice.
    const running = this.#runningAs(session.sessionId, id);
    if (running) return { ok: false, code: 'invalid', message: `${label} is already running as ${running}.` };
    const empty = this.resumeProblem(id, { model, effort });
    if (empty) return { ok: false, code: 'invalid', message: empty };
    const counted = !this.#options.isReserved(session);
    const result = await this.#adding({ capped: counted && !session.live, counted, sessionId: session.sessionId, from: { id: session.id, sessionId: session.sessionId }, arrives: { name: label, cwd: session.cwd } }, async () => {
      // Decided before anything is stopped: a session that may not resume is left running.
      const extra = await this.#resumeArgs(session);
      if (!Array.isArray(extra)) return extra;
      if (session.live) {
        const held = await this.#heldFromSwitch(session, id, label);
        if (held) return held;
        // Read again right before the stop, not taken from the last session list: what it started and
        // still runs would be cut off, and the resumed run reports it lost instead of waiting at its field.
        const left = (await this.#options.leftRunning?.(session)) ?? null;
        if (left) {
          return {
            ok: false,
            code: 'busy',
            message: `${label} still runs ${left} in the background: a model switch stops it and cuts that work off. Switch its model once the work has ended (${CLI} sessions shows it), or stop ${label} first if it may be cut off.`,
          };
        }
        const stopped = await this.#stop(id, 'replaced');
        if (!stopped.ok) return stopped;
        if (!(await this.#ended(session.pid))) return { ok: false, code: 'failed', message: `${label} was asked to stop but is still running. Try again in a moment.` };
      } else this.#reapBeforeWake(session);
      const args = ['--bg', '--resume', session.sessionId, ...keepName(session), '--model', model];
      if (effort) args.push('--effort', effort);
      args.push(...(await this.#resumeTail(extra, session)));
      return this.#background(args, session.cwd, 'claude --bg --resume');
    });
    return result.ok
      ? { ...result, message: `${label} continues on ${model}${effort ? ` at ${effort} effort` : ''}, same conversation${result.id ? `, now as ${result.id}` : ''}.` }
      : result;
  }

  /**
   * Why a running session's model may not be switched now, or null when it may: it is idle, or it sits
   * at its free input field after a reply that asked a question (as send allows, #heldAfterAsking),
   * after an API error, or before its first reply (one with no conversation yet is refused before this,
   * resumeProblem). A working one would lose its turn.
   */
  async #heldFromSwitch(session: S, id: string, label: string): Promise<ActionResult | null> {
    if (session.activity === 'idle') return null;
    if (session.activity === 'waiting' && (this.#options.asked?.(session) ?? false)) {
      const held = await this.#heldAfterAsking(id);
      return held ? { ok: false, code: 'busy', message: `${label} ${held}.` } : null;
    }
    const atPrompt =
      (session.activity === 'interrupted' || (session.activity === 'waiting' && (this.#options.atFirstPrompt?.(session) ?? false))) &&
      (await this.#showsInputPrompt(id));
    if (atPrompt) return null;
    const why =
      session.activity === 'waiting'
        ? 'waiting for you'
        : session.activity === 'limited'
          ? 'stopped at the plan limit'
          : session.activity === 'interrupted'
            ? 'stopped on an API error and its input prompt is not on the screen'
            : 'working';
    return { ok: false, code: 'busy', message: `${label} is ${why}. Switch its model when it is idle.` };
  }

  /**
   * Moves a session running in someone's own terminal into a background session with the same
   * conversation. Only while it is idle. The background session starts first, while the original
   * still runs; only once it is up is the original ended (SIGTERM). If the start fails, the original
   * is left as it was and the reason is returned (macOS refusing the folder among them). The session
   * moves rather than being added, so the cap does not apply.
   */
  async takeOver(sessionId: string, name: string): Promise<ActionResult> {
    if (!SESSION_NAME.test(name)) return { ok: false, code: 'invalid', message: 'Use 1 to 48 letters, digits, dots, dashes or underscores for the name.' };
    return this.#resume(sessionId, () => {
      // The orchestrator resumed by hand in a terminal stays uncounted once it runs in the background.
      const session = (this.#options.sessions() ?? []).find((s) => s.sessionId === sessionId);
      const counted = !(session && this.#options.isReserved({ ...session, kind: 'background' }));
      return this.#adding({ capped: false, counted, sessionId, from: { id: null, sessionId } }, () => this.#takeOver(sessionId, name));
    });
  }

  /** takeOver, with no other resume of the same conversation under way. */
  async #takeOver(sessionId: string, name: string): Promise<ActionResult> {
    const session = (this.#options.sessions() ?? []).find((s) => s.kind === 'interactive' && s.live && s.sessionId === sessionId);
    if (!session?.pid) return { ok: false, code: 'not-found', message: 'No session in another terminal has that id.' };
    const label = session.name ?? sessionId.slice(0, 8);
    // Taken over a moment ago (the list may still show it in its terminal): not twice.
    const running = this.#runningAs(sessionId);
    if (running) return { ok: false, code: 'invalid', message: `${label} already runs in the background as ${running}.` };
    if (session.activity !== 'idle') {
      return { ok: false, code: 'busy', message: `${label} is ${session.activity === 'waiting' ? 'waiting for an answer' : 'working'}. Take it over when it is idle.` };
    }
    const extra = await this.#resumeArgs(session);
    if (!Array.isArray(extra)) return extra;
    const { timeoutMs } = this.#options;
    const command = await this.#options.run('ps', ['-p', String(session.pid), '-o', 'comm='], { timeoutMs });
    if (!/claude/i.test(command.stdout)) {
      return { ok: false, code: 'failed', message: `Process ${session.pid} is not claude (${command.stdout.trim() || 'gone'}); nothing was ended.` };
    }
    const kept = `${label} keeps running in its terminal; nothing was ended.`;
    const started = await this.#background(['--bg', '--resume', session.sessionId, '-n', name, ...(await this.#resumeTail(extra, session))], session.cwd, 'claude --bg --resume');
    if (!started.ok) return { ...started, message: `${started.message} ${kept}` };
    if (!started.id) return { ok: false, code: 'failed', message: `claude --bg --resume printed no id. ${kept}` };
    const up = (await this.#options.confirmStart?.(started.id)) ?? { ok: true };
    if (!up.ok) {
      // One that may still come up is stopped, so the conversation does not run twice.
      if (up.unconfirmed) await this.#options.run('claude', ['stop', started.id], { cwd: this.#options.home, timeoutMs });
      this.#options.afterChange();
      return { ok: false, code: 'failed', message: `${name} could not start in the background. ${up.message} ${kept}` };
    }
    // Typed into while the background session came up: that turn is not cut off.
    const now = (this.#options.sessions() ?? []).find((s) => s.kind === 'interactive' && s.live && s.pid === session.pid);
    if (now && now.activity !== 'idle') {
      await this.#options.run('claude', ['stop', started.id], { cwd: this.#options.home, timeoutMs });
      this.#options.afterChange();
      return { ok: false, code: 'busy', message: `${label} started working while it was being taken over, so the background copy was stopped. Take it over when it is idle.` };
    }
    const processes = this.#options.processes ?? realProcesses;
    const recorded = await this.#record(session);
    try {
      processes.terminate(session.pid);
    } catch (err) {
      return { ok: true, id: started.id, name, message: `${name} runs in the background, but ${label} could not be ended (${(err as Error).message}): close it in its terminal, or the conversation runs twice.` };
    }
    if (!(await this.#ended(session.pid))) {
      return { ok: true, id: started.id, name, message: `${name} runs in the background, but ${label} did not end within 10 seconds: close it in its terminal, or the conversation runs twice.` };
    }
    this.#reap(recorded, session, 'replaced');
    this.#options.afterChange();
    return { ok: true, id: started.id, name, message: `${label} now runs in the background as ${name}, same conversation.` };
  }

  async #ended(pid: number | null, limitMs = this.#options.stopWaitMs ?? 10_000): Promise<boolean> {
    if (pid === null) return true;
    const processes = this.#options.processes ?? realProcesses;
    const end = Date.now() + limitMs;
    while (Date.now() < end) {
      if (!processes.alive(pid)) return true;
      await new Promise((r) => setTimeout(r, 200));
    }
    return !processes.alive(pid);
  }

  /**
   * Restarts a background session that outlived a logout (src/outlived.ts) under the current login, same
   * conversation: it runs on with the old login's Mach bootstrap, so `pgrep` and copy and paste fail in
   * it. Stops it with `claude stop` first; when its daemon does not stop it (an error, or the process does
   * not end), ends its own processes with SIGTERM, only the ones ownProcesses confirms, and resumes it only
   * once all of them ended. A session that runs under this login is refused, and so is one whose daemon
   * itself predates the login: restarted under that daemon, it would be no better. It replaces itself, so
   * the cap does not apply. The page alone asks for it (sessions.restart).
   */
  async restart(id: string): Promise<ActionResult> {
    const session = this.liveBackground().find((s) => s.id === id);
    if (!session) return { ok: false, code: 'not-found', message: 'No running background session has that id.' };
    return this.#resume(session.sessionId, () => this.#restart(id));
  }

  /** restart, with no other resume of the same conversation under way. */
  async #restart(id: string): Promise<ActionResult> {
    const session = this.liveBackground().find((s) => s.id === id);
    if (!session) return { ok: false, code: 'not-found', message: 'No running background session has that id.' };
    const label = session.name ?? id;
    const outlived = this.#options.outlived?.(session) ?? null;
    if (!outlived) {
      return { ok: false, code: 'invalid', message: `${label} runs under this login. Restart is for a session that started before you logged in again; stop and wake ${label} instead.` };
    }
    if (outlived.why === 'daemon-before-login') {
      return {
        ok: false,
        code: 'failed',
        message: `${label} runs under Claude Code's background service, which also started before you logged in again: restarted under it, ${label} would be no better. Health says how to restart the service; nothing was stopped.`,
      };
    }
    if (!(this.#options.hasConversation?.(session) ?? true)) {
      return { ok: false, code: 'invalid', message: `${label} has not replied yet, so it has no conversation to continue: a restart would start it empty. Stop it and start it again; nothing was stopped.` };
    }
    // Decided before anything is stopped: a session that may not resume is left running.
    const extra = await this.#resumeArgs(session);
    if (!Array.isArray(extra)) return extra;
    const counted = !this.#options.isReserved(session);
    const result = await this.#adding({ capped: false, counted, sessionId: session.sessionId, from: { id: session.id, sessionId: session.sessionId } }, async () => {
      const stopped = await this.#stopOutlived(session, label);
      if (stopped) return stopped;
      return this.#background(['--bg', '--resume', session.sessionId, ...keepName(session), ...(await this.#resumeTail(extra, session))], session.cwd, 'claude --bg --resume');
    });
    return result.ok ? { ...result, message: `Restarted ${label} under this login, same conversation${result.id ? `, now as ${result.id}` : ''}.` } : result;
  }

  /**
   * Stops a session for a restart: `claude stop`, then, when its claude process ended, the pty host the
   * stop left running, if it is still the one seen before the stop. When the stop fails or the process
   * does not end, SIGTERM to the pids ownProcesses confirms as its own right then, the claude process
   * before its pty host. Null once every one ended; the refusal otherwise, and then nothing is resumed
   * (the conversation would run twice).
   */
  async #stopOutlived(session: S, label: string): Promise<ActionResult | null> {
    const { timeoutMs } = this.#options;
    // Seen while the claude process still runs: its pty host can be found only through it.
    const before = (await this.#options.ownProcesses?.(session)) ?? null;
    const host = before && 'pids' in before ? (before.host ?? null) : null;
    const recorded = await this.#record(session);
    const asked = await this.#options.run('claude', ['stop', session.id!], { cwd: this.#options.home, timeoutMs });
    this.#options.afterChange();
    let refused: ActionResult | null;
    if (asked.code === 0 && (await this.#ended(session.pid))) {
      const left = host ? ((await this.#options.leftBehind?.(host)) ?? []) : [];
      refused = await this.#terminate(left, label);
    } else {
      const why = asked.code === 0 ? 'claude stop did not end it' : describeFailure('claude stop', asked, timeoutMs);
      const found = (await this.#options.ownProcesses?.(session)) ?? { refused: 'Bulbboard cannot end its processes here.' };
      if ('refused' in found) return { ok: false, code: 'failed', message: `${label} could not be stopped (${why}). ${found.refused} Nothing was signalled.` };
      refused = await this.#terminate(found.pids, label);
    }
    if (!refused) this.#reap(recorded, session, 'replaced');
    return refused;
  }

  /** SIGTERM to each pid still alive, in order, then waits for all of them: null once they ended, the refusal otherwise. */
  async #terminate(pids: number[], label: string): Promise<ActionResult | null> {
    const processes = this.#options.processes ?? realProcesses;
    for (const pid of pids) {
      if (!processes.alive(pid)) continue;
      try {
        processes.terminate(pid);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ESRCH') return { ok: false, code: 'failed', message: `${label} could not be ended: process ${pid}, ${(err as Error).message}. Nothing was restarted.` };
      }
    }
    for (const pid of pids) {
      if (!(await this.#ended(pid))) return { ok: false, code: 'failed', message: `${label} is still running (process ${pid} did not end after SIGTERM). Nothing was restarted.` };
    }
    if (pids.length) this.#options.afterChange();
    return null;
  }

  async stopAll(): Promise<ActionResult> {
    const targets = this.liveBackground().filter((s) => !this.#options.isReserved(s));
    if (targets.length === 0) return { ok: true, message: 'No background sessions to stop.', details: [] };
    const details: string[] = [];
    let failed = 0;
    for (const session of targets) {
      const result = await this.stop(session.id!);
      if (!result.ok) failed++;
      details.push(`${session.name ?? session.id}: ${result.message}`);
    }
    return failed === 0
      ? { ok: true, message: `Stopped ${targets.length} background sessions.`, details }
      : { ok: false, code: 'failed', message: `${failed} of ${targets.length} could not be stopped. ${details.join(' ')}` };
  }

  /**
   * Types an allowed slash command into every idle background session through `claude attach`.
   * Sessions that are working or waiting are skipped: typed text could answer a permission prompt.
   */
  async fleet(command: string): Promise<ActionResult> {
    const done = FLEET_COMMANDS[command];
    if (!done) return { ok: false, code: 'invalid', message: `${command} is not a fleet command.` };
    if (this.#fleetBusy) return { ok: false, code: 'busy', message: 'A fleet command is already running.' };
    this.#fleetBusy = true;
    try {
      const details: string[] = [];
      let sent = 0;
      for (const session of this.liveBackground()) {
        const label = session.name ?? session.id!;
        if (session.activity !== 'idle') {
          details.push(`${label}: skipped, ${session.activity === 'waiting' ? 'waiting for input or a permission answer' : session.activity}`);
          continue;
        }
        await this.#options.typing?.(session.cwd, command);
        const outcome = await typeInto(
          this.#options.spawnPty,
          this.#options.home,
          session.id!,
          { keys: command },
          done,
          this.#options.typingTiming,
        );
        if (outcome !== 'failed' && outcome !== 'unsent') sent++;
        details.push(`${label}: ${outcome === 'done' ? 'done' : outcome === 'sent' ? 'sent, no confirmation seen' : 'could not attach'}`);
      }
      return {
        ok: true,
        message: details.length === 0 ? 'No background sessions are running.' : `${command} sent to ${sent} of ${details.length} sessions.`,
        details,
      };
    } finally {
      this.#fleetBusy = false;
    }
  }

  async #background(args: string[], cwd: string, label: string, env?: Record<string, string>): Promise<ActionResult> {
    const { service } = this.#options;
    const timeoutMs = service?.limit(this.#options.timeoutMs) ?? this.#options.timeoutMs;
    const result = await this.#options.run('claude', args, { cwd, timeoutMs, env });
    this.#options.afterChange();
    try {
      const started = parseBackgroundStart(`${result.stdout}\n${result.stderr}`);
      service?.seen(true);
      return { ok: true, message: `Started ${started.name ?? started.id} in the background.`, id: started.id };
    } catch (err) {
      service?.seen(false);
      if (err instanceof UntrustedWorkspaceError) {
        const named = args.indexOf('-n');
        this.#options.untrusted?.(cwd, named >= 0 ? (args[named + 1] ?? null) : null);
        return { ok: false, code: 'untrusted', message: err.message };
      }
      const message = result.code !== 0 ? describeFailure(label, result, timeoutMs) : (err as Error).message;
      const denied = ACCESS_DENIED.test(`${result.stdout}\n${result.stderr}`);
      return { ok: false, code: 'failed', message: denied ? `${message} ${ACCESS_HINT}` : message };
    }
  }
}

const SETTLE_MS = 700;
const ATTACH_LIMIT_MS = 8000;
const FINISH_LIMIT_MS = 15000;
/** How many more times Enter is pressed when the text is still in the input field after it (typeInto). */
const SUBMIT_RETRIES = 3;

/**
 * Attach in a throwaway terminal, wait for the screen to settle, type keys (a slash command) or paste
 * text, press Enter, wait for `done` if given, detach. Pasting uses bracketed paste, so a message with
 * several lines arrives as one message instead of one per line.
 */
export async function typeInto(
  spawn: PtyFactory,
  home: string,
  id: string,
  input: { keys: string } | { paste: string },
  done: RegExp | null,
  timing: TypingTiming = { settleMs: SETTLE_MS, attachLimitMs: ATTACH_LIMIT_MS, finishLimitMs: FINISH_LIMIT_MS },
): Promise<'done' | 'sent' | 'failed' | 'unsent'> {
  let pty;
  try {
    pty = spawn('claude', ['attach', id], { cwd: home, cols: 120, rows: 40 });
  } catch {
    return 'failed';
  }
  let output = '';
  let exited = false;
  let lastData = 0;
  pty.onData((data) => {
    output += data;
    lastData = Date.now();
  });
  pty.onExit(() => {
    exited = true;
  });

  const until = async (check: () => boolean, limitMs: number) => {
    const end = Date.now() + limitMs;
    while (Date.now() < end && !exited) {
      if (check()) return true;
      await new Promise((r) => setTimeout(r, 100));
    }
    return check();
  };

  try {
    const attached = await until(() => lastData > 0 && Date.now() - lastData > timing.settleMs, timing.attachLimitMs);
    if (!attached || exited) return 'failed';
    const before = output.length;
    pty.write('keys' in input ? input.keys : `\x1b[200~${input.paste}\x1b[201~`);
    await new Promise((r) => setTimeout(r, Math.min(400, timing.settleMs)));
    pty.write('\r');
    if (!done) {
      // Give the session a moment to take the message before detaching.
      await new Promise((r) => setTimeout(r, Math.min(600, timing.settleMs)));
      // Claude Code folds a long paste into "[Pasted text #1 +13 lines]" and may let the Enter right behind it
      // pass: the text then sits in the input field, unsent. The field must be empty (not "draft") before this
      // says sent; another Enter submits the folded text.
      const submitted = async () => {
        const end = Date.now() + timing.settleMs * 3;
        for (;;) {
          if (exited || (await promptState(output, 120, 40)) !== 'draft') return true;
          if (Date.now() >= end) return false;
          await new Promise((r) => setTimeout(r, Math.min(100, timing.settleMs)));
        }
      };
      for (let again = 0; !(await submitted()); again++) {
        if (again === SUBMIT_RETRIES) return 'unsent';
        pty.write('\r');
      }
      return 'sent';
    }
    const finished = await until(() => done.test(stripAnsi(output.slice(before))), timing.finishLimitMs);
    return finished ? 'done' : 'sent';
  } finally {
    if (!exited) pty.kill();
  }
}

/** A reset time for a message: the clock time, with the day when it is not today or tomorrow morning. */
function clock(at: number): string {
  const options: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit' };
  if (at - Date.now() > 20 * 3_600_000) Object.assign(options, { weekday: 'short', day: 'numeric', month: 'short' });
  return new Date(at).toLocaleString([], options);
}

export function stripAnsi(text: string): string {
  return text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\x1b\][^\x07]*(\x07|\x1b\\)/g, '');
}
