import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { type ActionResult, type CapacityView, SESSION_NAME, type StartInput, modelProblem, startProblem } from './control.ts';
import type { Session } from './parsers/agents.ts';
import { isRecord } from './parsers/errors.ts';
import { serial } from './serial.ts';
import { type Write, writeAtomically } from './store.ts';

/** More than this waiting is a mistake somewhere; a start beyond it is refused. */
export const MAX_QUEUED = 50;
/** Outcomes kept for Activity, newest first: this many that started and, apart, this many that failed, so later starts do not push a failure out of sight. */
const KEPT_OUTCOMES = 10;
/**
 * How long an entry that was starting when Bulbboard stopped waits to show on the session list before
 * it is started again: `claude --bg` may have started it just before the stop (TIMING.timeout.startMs).
 */
export const UNCERTAIN_MS = 2 * 60_000;
/**
 * How long an entry stays out of the queue's way while its edit is open. An edit whose page was closed
 * never says so: after this long the entry is back as it was saved, in its own place.
 */
export const EDIT_MS = 10 * 60_000;
/** A session listed with the entry's name counts as its start when it started at most this long before the start began. */
const CLOCK_SLACK_MS = 5_000;
const KEY = /^q-[0-9a-f]{8}$/;
const CALLER = /^[\w-]{1,80}$/;
const MAX_TEXT = 40_000;

/** What a queued start keeps; the environment and a review's sandbox flags are added when it runs (prepare). */
export interface QueuedInput {
  cwd: string;
  name: string;
  prompt: string | null;
  model?: string;
  effort?: string;
  brief?: string;
}

export type QueuedWork =
  | { kind: 'start'; input: QueuedInput }
  /** An independent review's coordinator, its folder already prepared under the reviews folder. */
  | { kind: 'review'; input: QueuedInput; review: string }
  /** A stopped background session to resume. */
  | { kind: 'wake'; id: string; sessionId: string }
  /** A stopped background session to resume on another model (`bulbboard model`), which wakes it. */
  | { kind: 'model'; id: string; sessionId: string; model: string; effort?: string };

export interface QueueEntry {
  key: string;
  /** The session's name (a wake: its name, else its id). */
  name: string;
  cwd: string;
  queuedAt: number;
  /** The Claude Code session that asked through the CLI; null from the page or outside a session. */
  by: string | null;
  fromPage: boolean;
  /**
   * Set and saved right before its start runs. One read back from the file with it set was starting
   * when Bulbboard stopped: the session list decides whether it started.
   */
  startingAt: number | null;
  work: QueuedWork;
}

/** A queued entry that started, or failed for good, as Activity lists it. */
export interface QueueOutcome {
  key: string;
  name: string;
  kind: QueuedWork['kind'];
  at: number;
  ok: boolean;
  message: string;
}

/** An entry as the page and the CLI show it: `why` it still waits. */
export interface QueueView {
  key: string;
  name: string;
  cwd: string;
  kind: QueuedWork['kind'];
  queuedAt: number;
  fromPage: boolean;
  /** A start (not a review, a wake or a model switch) can be edited while it waits. */
  editable: boolean;
  /** Its edit is open: the queue passes it over until it is saved, left or EDIT_MS is up. */
  editing: boolean;
  why: string;
}

/** What an edit of a waiting start may change; an empty model or effort is taken out. */
export interface QueueEdit {
  prompt: string;
  model: string;
  effort: string;
}

export interface StartQueueDeps {
  file: string;
  /** Starts and wakes, with the room check that decides whether one may start now. */
  control: {
    start(input: StartInput): Promise<ActionResult>;
    wake(id: string): Promise<ActionResult>;
    switchModel(id: string, model: string, effort?: string): Promise<ActionResult>;
    capacity(): CapacityView;
    /** Why a wake (`model` null) or model switch of this id cannot resume it (no conversation yet), or null. */
    resumeProblem(id: string, model: { model: string; effort?: string | undefined } | null): string | null;
  };
  /** The latest session list; null before the first read, when nothing is started from the queue. */
  sessions: () => Session[] | null;
  /** Why an entry may not start although there is room (new work is paused, for one a session asked for); null when it may. */
  held?: (entry: QueueEntry) => string | null;
  /** The whole start of an entry as it runs now: the environment, a review's sandbox; or why it can no longer run. */
  prepare?: (entry: QueueEntry, input: StartInput) => Promise<StartInput | { refused: string }>;
  /** After an entry started from the queue or failed for good: who started it, a review's record. */
  settled?: (entry: QueueEntry, result: ActionResult) => Promise<void>;
  /** A line for server.log. */
  log?: (line: string) => void;
  write?: Write;
  now?: () => number;
}

const str = (v: unknown, max = MAX_TEXT): v is string => typeof v === 'string' && v.length <= max;
const optional = (v: unknown, max = 100) => v === undefined || str(v, max);
const absolute = (v: unknown): v is string => str(v, 4096) && path.isAbsolute(v);

function toInput(v: unknown): QueuedInput | null {
  if (!isRecord(v) || !absolute(v.cwd) || !str(v.name) || !SESSION_NAME.test(v.name)) return null;
  if (!(v.prompt === null || str(v.prompt)) || !optional(v.model) || !optional(v.effort) || !optional(v.brief, MAX_TEXT)) return null;
  const input: QueuedInput = { cwd: v.cwd, name: v.name, prompt: v.prompt as string | null };
  for (const key of ['model', 'effort', 'brief'] as const) if (typeof v[key] === 'string') input[key] = v[key] as string;
  return startProblem(input) ? null : input;
}

function toWork(v: unknown): QueuedWork | null {
  if (!isRecord(v)) return null;
  const resumes = str(v.id, 80) && CALLER.test(v.id) && str(v.sessionId, 80) && CALLER.test(v.sessionId);
  if (v.kind === 'wake') return resumes ? { kind: 'wake', id: v.id as string, sessionId: v.sessionId as string } : null;
  if (v.kind === 'model') {
    if (!resumes || !str(v.model, 80) || !optional(v.effort) || !v.model || modelProblem(v.model, v.effort as string | undefined)) return null;
    const work: QueuedWork = { kind: 'model', id: v.id as string, sessionId: v.sessionId as string, model: v.model };
    if (typeof v.effort === 'string') work.effort = v.effort;
    return work;
  }
  const input = toInput(v.input);
  if (!input) return null;
  if (v.kind === 'start') return { kind: 'start', input };
  if (v.kind === 'review' && str(v.review, 100) && /^[\w.-]+$/.test(v.review)) return { kind: 'review', input, review: v.review };
  return null;
}

function toEntry(v: unknown): QueueEntry | null {
  if (!isRecord(v) || !str(v.key, 20) || !KEY.test(v.key) || !str(v.name, 100) || !SESSION_NAME.test(v.name) || !absolute(v.cwd)) return null;
  if (typeof v.queuedAt !== 'number' || typeof v.fromPage !== 'boolean') return null;
  if (!(v.by === null || (str(v.by, 80) && CALLER.test(v.by))) || !(v.startingAt === null || typeof v.startingAt === 'number')) return null;
  const work = toWork(v.work);
  if (!work) return null;
  return { key: v.key, name: v.name, cwd: v.cwd, queuedAt: v.queuedAt, by: v.by as string | null, fromPage: v.fromPage, startingAt: v.startingAt as number | null, work };
}

function asInput(start: StartInput): QueuedInput {
  const input: QueuedInput = { cwd: start.cwd, name: start.name, prompt: start.prompt };
  if (start.model) input.model = start.model;
  if (start.effort) input.effort = start.effort;
  if (start.brief) input.brief = start.brief;
  return input;
}

/** A session as a queue entry names it: its name, else its id. */
const nameOf = (session: Session) => (session.name && SESSION_NAME.test(session.name) ? session.name : session.id!);

/**
 * Background starts that waited for room: a start, a review, a wake or a wake on another model asked for while the ceiling
 * (Trunks) was reached or the Mac had no room (Adapt to the Mac). The answer then says
 * the start is queued and why, and the session starts by itself once there is room, in the order they
 * came, one per drain (each read of the session list calls drain). Kept in start-queue.json, so a
 * restart of Bulbboard keeps the queue; an entry that was starting when Bulbboard stopped starts
 * again only if the session list does not show it within UNCERTAIN_MS.
 *
 * Never started twice: drains run one at a time (a serial queue, as SessionControl runs resumes), an
 * entry is marked as starting in the same step it is taken, and SessionControl counts the start under
 * way toward the room in the same step it checks it.
 */
export class StartQueue {
  #deps: StartQueueDeps;
  #entries: QueueEntry[] = [];
  #outcomes: QueueOutcome[] = [];
  /** Entries being edited, by key, with when the edit was opened. Never saved: a restart ends every edit. */
  #editing = new Map<string, number>();
  #drains = serial();
  #saves = serial();

  private constructor(deps: StartQueueDeps) {
    this.#deps = deps;
  }

  static async load(deps: StartQueueDeps): Promise<StartQueue> {
    const queue = new StartQueue(deps);
    let raw: unknown;
    try {
      raw = JSON.parse(await readFile(deps.file, 'utf8'));
    } catch {
      return queue; // Nothing queued yet.
    }
    const listed = isRecord(raw) && Array.isArray(raw.entries) ? raw.entries : [];
    queue.#entries = listed.map(toEntry).filter((e): e is QueueEntry => e !== null).slice(0, MAX_QUEUED);
    const dropped = listed.length - queue.#entries.length;
    if (dropped > 0) queue.#log(`[queue] ${deps.file}: ${dropped} ${dropped === 1 ? 'entry was' : 'entries were'} not readable and dropped`);
    return queue;
  }

  #now(): number {
    return (this.#deps.now ?? Date.now)();
  }

  #log(line: string): void {
    (this.#deps.log ?? console.log)(`${new Date(this.#now()).toISOString()} ${line}`);
  }

  entries(): QueueEntry[] {
    return structuredClone(this.#entries);
  }

  outcomes(): QueueOutcome[] {
    return [...this.#outcomes];
  }

  /** Short ids and conversation ids of stopped sessions queued to be woken, which the cleanup leaves alone. */
  waitingToWake(): Set<string> {
    return new Set(this.#entries.flatMap((e) => (e.work.kind === 'wake' || e.work.kind === 'model' ? [e.work.id, e.work.sessionId] : [])));
  }

  /** Names of the queued entries being started right now. */
  startingNames(): string[] {
    return this.#entries.filter((e) => e.startingAt !== null).map((e) => e.name);
  }

  /** Names of queued starts, which a new session may not take. */
  names(): Set<string> {
    return new Set(this.#entries.map((e) => e.name));
  }

  /** Each entry with why it still waits. */
  view(): QueueView[] {
    const { full } = this.#deps.control.capacity();
    return this.#entries.map((e) => ({
      key: e.key,
      name: e.name,
      cwd: e.cwd,
      kind: e.work.kind,
      queuedAt: e.queuedAt,
      fromPage: e.fromPage,
      editable: e.work.kind === 'start',
      editing: this.#isEditing(e),
      why: this.#heldBy(e) ?? full?.message ?? 'There is room: it starts within seconds.',
    }));
  }

  #heldBy(entry: QueueEntry): string | null {
    if (entry.startingAt !== null) return 'It was starting when Bulbboard stopped; Bulbboard checks whether it started.';
    if (this.#isEditing(entry)) return 'It is being edited. It keeps its place and goes on when the edit is saved or left.';
    return this.#deps.held?.(entry) ?? null;
  }

  /** Whether the entry's edit is open; one open longer than EDIT_MS is closed here, nothing changed. */
  #isEditing(entry: QueueEntry): boolean {
    const since = this.#editing.get(entry.key);
    if (since === undefined) return false;
    if (this.#now() - since < EDIT_MS) return true;
    this.#editing.delete(entry.key);
    this.#log(`[queue] the edit of ${entry.name} was left open for ${EDIT_MS / 60_000} minutes; it is back in the queue as it was`);
    return false;
  }

  #find(match: string): QueueEntry | undefined {
    return match ? this.#entries.find((e) => e.key === match || e.name === match) : undefined;
  }

  /**
   * Opens the edit of a waiting start: the queue passes it over, and it keeps its place. Returns the text
   * to edit. Opening it again (the page was reopened) starts the time limit over.
   */
  beginEdit(match: string): ActionResult {
    const entry = this.#find(match);
    if (!entry) return { ok: false, code: 'not-found', message: 'Nothing is queued under that name.' };
    if (entry.startingAt !== null) return { ok: false, code: 'busy', message: `${entry.name} is starting now, so it cannot be edited.` };
    if (entry.work.kind !== 'start') return { ok: false, code: 'invalid', message: `Only a start can be edited. ${entry.name} is a ${entry.work.kind}; take it off the queue and ask again.` };
    this.#editing.set(entry.key, this.#now());
    const { input } = entry.work;
    return { ok: true, message: `Editing ${entry.name}. It keeps its place in the queue.`, data: { edit: { name: entry.name, prompt: input.prompt ?? '', model: input.model ?? '', effort: input.effort ?? '' } } };
  }

  /** Closes the edit without a change; the entry goes on from its own place. */
  cancelEdit(match: string): ActionResult {
    const entry = this.#find(match);
    if (!entry) return { ok: false, code: 'not-found', message: 'Nothing is queued under that name.' };
    this.#editing.delete(entry.key);
    return { ok: true, message: `Left ${entry.name} as it was.` };
  }

  /**
   * Saves an edit in the entry's own place. Runs between drains, never inside one: an entry the queue let
   * in meanwhile is refused with that said, and the session that runs is not touched.
   */
  saveEdit(match: string, change: QueueEdit): Promise<ActionResult> {
    return this.#drains(() => this.#saveEdit(match, change));
  }

  async #saveEdit(match: string, change: QueueEdit): Promise<ActionResult> {
    const entry = this.#find(match);
    if (!entry) {
      const gone = this.#outcomes.find((o) => o.key === match || o.name === match);
      if (gone) return { ok: false, code: 'busy', message: `${gone.name} has already started${gone.ok ? '' : ' (and failed)'}, so the edit was not saved. The session that runs was not changed.` };
      return { ok: false, code: 'not-found', message: 'Nothing is queued under that name.' };
    }
    if (entry.startingAt !== null) return { ok: false, code: 'busy', message: `${entry.name} is starting now, so the edit was not saved.` };
    if (entry.work.kind !== 'start') return { ok: false, code: 'invalid', message: `Only a start can be edited. ${entry.name} is a ${entry.work.kind}.` };
    if (change.prompt.trim() === '') return { ok: false, code: 'invalid', message: 'Write the task; an empty one would start a session with nothing to do.' };
    const next: QueuedInput = { ...entry.work.input, prompt: change.prompt };
    delete next.model;
    delete next.effort;
    if (change.model) next.model = change.model;
    if (change.effort) next.effort = change.effort;
    const problem = startProblem(next);
    if (problem) return { ok: false, code: 'invalid', message: problem };
    entry.work = { kind: 'start', input: next };
    this.#editing.delete(entry.key);
    await this.#save();
    this.#log(`[queue] edited ${entry.name} in place`);
    return { ok: true, name: entry.name, message: `Saved ${entry.name}. It waits in the same place.` };
  }

  /** A start of a new session, or of a review's (`review`, its id): now while there is room and nothing waits, else queued. */
  async start(input: StartInput, who: { by: string | null; fromPage: boolean }, review?: string): Promise<ActionResult> {
    const problem = startProblem(input);
    if (problem) return { ok: false, code: 'invalid', message: problem };
    if (this.names().has(input.name)) return { ok: false, code: 'invalid', message: `${input.name} is already queued.` };
    const work: QueuedWork = review ? { kind: 'review', input: asInput(input), review } : { kind: 'start', input: asInput(input) };
    return this.#nowOrQueued(input.name, input.cwd, who, work, () => this.#deps.control.start(input));
  }

  /** A wake of a stopped background session: now while there is room and nothing waits, else queued. */
  async wake(session: Session, who: { by: string | null; fromPage: boolean }): Promise<ActionResult> {
    const name = nameOf(session);
    if (session.live) return { ok: false, code: 'invalid', message: `${name} is already running.` };
    if (this.#resumeQueued(session)) return { ok: false, code: 'invalid', message: `${name} is already queued.` };
    // Refused now rather than queued and refused when it runs (control.wake checks again then).
    const empty = this.#deps.control.resumeProblem(session.id!, null);
    if (empty) return { ok: false, code: 'invalid', message: empty };
    const work: QueuedWork = { kind: 'wake', id: session.id!, sessionId: session.sessionId };
    return this.#nowOrQueued(name, session.cwd, who, work, () => this.#deps.control.wake(session.id!));
  }

  /**
   * `bulbboard model`: a running session is switched at once, since its new session replaces it. A
   * stopped one is woken on the model, so it waits for room as a wake does.
   */
  async model(session: Session, model: string, effort: string | undefined, who: { by: string | null; fromPage: boolean }): Promise<ActionResult> {
    const problem = modelProblem(model, effort) ?? (model ? null : 'Name a model, for example opus or sonnet.');
    if (problem) return { ok: false, code: 'invalid', message: problem };
    if (session.live) return this.#deps.control.switchModel(session.id!, model, effort);
    if (this.#resumeQueued(session)) return { ok: false, code: 'invalid', message: `${nameOf(session)} is already queued.` };
    const empty = this.#deps.control.resumeProblem(session.id!, { model, effort });
    if (empty) return { ok: false, code: 'invalid', message: empty };
    const work: QueuedWork = { kind: 'model', id: session.id!, sessionId: session.sessionId, model };
    if (effort) work.effort = effort;
    return this.#nowOrQueued(nameOf(session), session.cwd, who, work, () => this.#deps.control.switchModel(session.id!, model, effort));
  }

  /** Whether a wake or a model switch of this conversation waits already. */
  #resumeQueued(session: Session): boolean {
    return this.#entries.some((e) => (e.work.kind === 'wake' || e.work.kind === 'model') && e.work.sessionId === session.sessionId);
  }

  async #nowOrQueued(name: string, cwd: string, who: { by: string | null; fromPage: boolean }, work: QueuedWork, now: () => Promise<ActionResult>): Promise<ActionResult> {
    // First come, first started: with entries waiting, a new one goes behind them.
    const ahead = this.#entries.length;
    if (ahead === 0) {
      const result = await now();
      if (result.ok || result.code !== 'limit') return result;
    }
    if (this.#entries.length >= MAX_QUEUED) {
      return { ok: false, code: 'limit', message: `${MAX_QUEUED} starts are queued already. Wait until some of them have started.` };
    }
    const entry: QueueEntry = { key: `q-${randomBytes(4).toString('hex')}`, name, cwd, queuedAt: this.#now(), by: who.by, fromPage: who.fromPage, startingAt: null, work };
    this.#entries.push(entry);
    await this.#save();
    const { full } = this.#deps.control.capacity();
    const when =
      ahead > 0
        ? `Queued ${name} behind ${ahead === 1 ? '1 other' : `${ahead} others`}: it starts by itself when there is room.`
        : `Queued ${name}: it starts by itself when ${full?.cause === 'machine' ? 'the Mac has room' : 'a background session stops'}.${full ? ` ${full.message}` : ''}`;
    this.#log(`[queue] queued ${name} (${work.kind}${who.fromPage ? ', from the page' : ''}): ${full?.message ?? `behind ${ahead}`}`);
    return { ok: true, queued: true, name, message: when };
  }

  /** Takes an entry off the queue by its key or name; null when none is queued under it. */
  cancel(match: string): ActionResult | null {
    const entry = this.#entries.find((e) => e.key === match || e.name === match);
    if (!entry) return null;
    if (entry.startingAt !== null) return { ok: false, code: 'busy', message: `${entry.name} is starting now.` };
    this.#entries = this.#entries.filter((e) => e !== entry);
    this.#editing.delete(entry.key);
    void this.#save();
    this.#log(`[queue] cancelled ${entry.name}`);
    return { ok: true, message: `Took ${entry.name} off the queue. It never started.` };
  }

  /**
   * Starts the first entry that may start, if there is room: one per call, one call at a time. Returns
   * what happened to it, or null when nothing started or failed.
   */
  drain(): Promise<QueueOutcome | null> {
    return this.#drains(() => this.#drain());
  }

  async #drain(): Promise<QueueOutcome | null> {
    const sessions = this.#deps.sessions();
    // Before the first list nothing running is counted: nothing starts then.
    if (sessions === null || this.#entries.length === 0) return null;
    const settled = await this.#settleInterrupted(sessions);
    if (settled) return settled;
    const entry = this.#entries.find((e) => this.#heldBy(e) === null);
    if (!entry || this.#deps.control.capacity().full) return null;
    // Marked in the same step it is taken, and saved before the start runs (see #settleInterrupted).
    entry.startingAt = this.#now();
    await this.#save();
    let result: ActionResult;
    try {
      result = await this.#run(entry);
    } catch (err) {
      result = { ok: false, code: 'failed', message: err instanceof Error ? err.message : String(err) };
    }
    if (!result.ok && result.code === 'limit') {
      // Someone else took the room in the meantime: it waits on.
      entry.startingAt = null;
      await this.#save();
      return null;
    }
    return this.#finish(entry, result);
  }

  async #run(entry: QueueEntry): Promise<ActionResult> {
    const { work } = entry;
    if (work.kind === 'wake') return this.#deps.control.wake(work.id);
    if (work.kind === 'model') return this.#deps.control.switchModel(work.id, work.model, work.effort);
    const prepared = this.#deps.prepare ? await this.#deps.prepare(entry, { ...work.input }) : { ...work.input };
    if ('refused' in prepared) return { ok: false, code: 'failed', message: prepared.refused };
    return this.#deps.control.start(prepared);
  }

  async #finish(entry: QueueEntry, result: ActionResult): Promise<QueueOutcome> {
    this.#editing.delete(entry.key);
    // The entry leaves and its outcome is kept in the same step, before the save is awaited: a read of the
    // list in between (`wait` polling) must find the name queued, or its failure, never neither.
    this.#entries = this.#entries.filter((e) => e !== entry);
    const outcome: QueueOutcome = { key: entry.key, name: entry.name, kind: entry.work.kind, at: this.#now(), ok: result.ok, message: result.message };
    const counts = { started: 0, failed: 0 };
    this.#outcomes = [outcome, ...this.#outcomes].filter((o) => counts[o.ok ? 'started' : 'failed']++ < KEPT_OUTCOMES);
    await this.#save();
    this.#log(result.ok ? `[queue] started ${entry.name}${result.id ? ` (${result.id})` : ''}` : `[queue] could not start ${entry.name}: ${result.message}`);
    try {
      await this.#deps.settled?.(entry, result);
    } catch (err) {
      this.#log(`[queue] after ${entry.name}: ${err instanceof Error ? err.message : String(err)}`);
    }
    return outcome;
  }

  /**
   * Entries read back as starting (Bulbboard stopped during their start): one the session list
   * shows started is done; one it does not show starts again after UNCERTAIN_MS. Returns the first
   * one settled as started, or null.
   */
  async #settleInterrupted(sessions: Session[]): Promise<QueueOutcome | null> {
    for (const entry of this.#entries.filter((e) => e.startingAt !== null)) {
      const since = entry.startingAt!;
      const { work } = entry;
      const found =
        work.kind === 'wake' || work.kind === 'model'
          ? sessions.find((s) => s.kind === 'background' && s.live && s.sessionId === work.sessionId && s.id !== work.id)
          : sessions.find((s) => s.kind === 'background' && s.name === entry.name && (s.startedAt ?? 0) >= since - CLOCK_SLACK_MS);
      if (found?.id) return this.#finish(entry, { ok: true, id: found.id, name: entry.name, message: `${entry.name} had started before Bulbboard restarted.` });
      if (this.#now() - since >= UNCERTAIN_MS) {
        entry.startingAt = null;
        await this.#save();
        this.#log(`[queue] ${entry.name} was starting when Bulbboard stopped and never showed; it starts again`);
      }
    }
    return null;
  }

  /** Never throws: the queue stays in memory, and a restart until the next good save loses the change. */
  #save(): Promise<void> {
    return this.#saves(async () => {
      try {
        await (this.#deps.write ?? writeAtomically)(this.#deps.file, `${JSON.stringify({ entries: this.#entries }, null, 2)}\n`);
      } catch (err) {
        this.#log(`[queue] could not save ${this.#deps.file}: ${err instanceof Error ? err.message : String(err)}`);
      }
    });
  }
}
