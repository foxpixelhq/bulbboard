import { readFile, rm } from 'node:fs/promises';
import { readStoreObject } from './storeFile.ts';
import path from 'node:path';
import { SESSION_NAME } from './control.ts';
import { type TaskOutcome, type WorkerReport, boundedReport, sameReport, toOutcome } from './outcome.ts';
import { isRecord } from './parsers/errors.ts';
import { type ScrubSink, scrubFor } from './scrub.ts';
import { serial } from './serial.ts';
import type { SessionSteps } from './sessionSteps.ts';
import { type Write, writeAtomically } from './store.ts';
import { type SpecAcceptance, type TaskSpec, newSpec, parseSpec, specAccepted, toSpec } from './taskSpec.ts';
import type { TaskSessionRow, UsageView } from './tokenUse.ts';

/**
 * The task board: one plan for every repo, in order, so it outlives anyone's context. The orchestrator
 * writes it through `bulbboard tasks`, the person adds to it from the page (New task, or Add to plan
 * on a session no task has); the page shows it in Tasks as To do, In progress and Done. The sessions the
 * workers run in decide only whether a task waits on you. A task a worker adds is `proposed`: it waits
 * outside To do until the orchestrator or the person accepts it (src/actions/tasks.ts says who may do what).
 */
export const TASK_STATES = ['proposed', 'next', 'in-progress', 'waiting-for-you', 'done', 'dropped'] as const;
export type TaskState = (typeof TASK_STATES)[number];

/**
 * Who wrote to the board, as the server tells callers apart (src/actions/tasks.ts, authorOf): the page
 * by its Origin, the orchestrator by its session's folder, any other session by the id the CLI sends
 * and the name the session list gives it; `cli`: the CLI from outside any session. Never from text the
 * caller sent.
 */
export type TaskAuthor =
  | { kind: 'page' }
  | { kind: 'orchestrator' }
  | { kind: 'session'; sessionId: string; name: string | null }
  | { kind: 'cli' };

/** A task moved to a state: by whom and when. */
export interface TaskChange {
  to: TaskState;
  by: TaskAuthor;
  at: number;
}

/** The most changes a task keeps, the latest; enough for accepted, started, done, with room to spare. */
export const MAX_CHANGES = 20;

export interface Task {
  /** t1, t2, ...: never given out again, even after the list was cleared. */
  id: string;
  title: string;
  note: string;
  state: TaskState;
  /** Its place in the list, 1 first. Tasks in To do run in this order. */
  order: number;
  /** The worker session's name. */
  worker: string | null;
  /**
   * The session the task was joined to from the page (Add to plan), which may have no name; null for a
   * task joined by its worker's name alone. Tasks written before 0.19 have none.
   */
  sessionId: string | null;
  /**
   * Every session that worked on the task, as it happened: append-only, one entry per session id. What the
   * task's tokens and session list read from, so they outlive the sessions leaving Claude Code's list.
   * Left out when none (a task nobody worked on yet); an older Bulbboard ignores the field.
   */
  sessions?: TaskSession[];
  /** The repo the task is in: given when it was added, else its worker's. Null when nobody said. */
  repo: TaskRepo | null;
  model: string | null;
  effort: string | null;
  branch: string | null;
  /** The release the task shipped in, such as 0.13.0. */
  release: string | null;
  addedAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  /** Who added it; null for a task written before Bulbboard kept that. */
  addedBy: TaskAuthor | null;
  /**
   * Who moved it to which state, oldest first: accepted (to next), started, done, dropped. The turns
   * between in-progress and waiting-for-you that follow the worker's session are not in it.
   */
  changes: TaskChange[];
  /**
   * Fields modules added to the task, by module id, then by field (docs/modules.md). Bulbboard keeps
   * them as they are, also for a module that is not installed, and reads none of them. Left out when none.
   */
  modules?: TaskModules;
  /**
   * What its worker reported when it went idle after a turn (src/outcome.ts), until the orchestrator
   * acknowledges it. Filled by the server from the worker's session, never from a request. Left out when none.
   */
  outcome?: TaskOutcome;
  /**
   * The Roadmap idea this task was made from (Move to plan, src/ideas.ts): its id, such as i3, the link back.
   * Left out for a task that is no idea's; an older Bulbboard ignores the field.
   */
  idea?: string;
  /**
   * The spec the orchestrator's spec skill wrote before the plan (src/taskSpec.ts): Problem, Discovery,
   * Solution and Requirements, and the person's acceptance of this very text. The page shows it when the
   * task's details open. Left out for a task without one (a fix, a finding); an older Bulbboard ignores the field.
   */
  spec?: TaskSpec;
}

/** A session that worked on a task: its id, the name it had then, and when the task first saw it. */
export interface TaskSession {
  sessionId: string;
  worker: string | null;
  at: number;
}

/** What the one-time backfill of session ids did: tasks looked at, ids added, tasks with no id at all. */
export interface SessionBackfill {
  tasks: number;
  joined: number;
  unrecovered: string[];
}

/** The most sessions one task keeps; far more than a task has, and a bound against a runaway loop. */
export const MAX_TASK_SESSIONS = 50;

/** A session started this long before its task did still counts for it (a worker is joined to its task a moment after it starts). */
export const START_SLACK_MS = 30 * 60_000;

/** Every session id of a task: the one it was joined to, then the recorded ones; each once. */
export function sessionIdsOf(task: Pick<Task, 'sessionId' | 'sessions'>): string[] {
  return [...new Set([...(task.sessionId ? [task.sessionId] : []), ...(task.sessions ?? []).map((s) => s.sessionId)])];
}

/** Whether a listed session carries the task's worker name and started while the task was open (or just before it). */
export function workedOnTask(task: Pick<Task, 'worker' | 'startedAt' | 'finishedAt'>, s: { name: string | null; startedAt: number | null }): boolean {
  if (!task.worker || s.name !== task.worker) return false;
  const early = task.startedAt !== null && s.startedAt !== null && s.startedAt < task.startedAt - START_SLACK_MS;
  const late = task.finishedAt !== null && s.startedAt !== null && s.startedAt > task.finishedAt;
  return !early && !late;
}

/** A task's module fields: module id → field key → text. */
export type TaskModules = Record<string, Record<string, string>>;

/** A repo as a task names it: its folder name and full path. */
export interface TaskRepo {
  name: string;
  path: string;
}

/** What a task's worker session shows, in the lamps' words (shownActivity in public/app.js); `off`: no such session. */
export type WorkerLamp = 'busy' | 'waiting' | 'limited' | 'idle' | 'others' | 'stopped' | 'unknown' | 'off';
/** A task with what its session does now and the session's own steps (null without a live session or a list). */
export type TaskView = Task & {
  session: WorkerLamp | null;
  steps: SessionSteps | null;
  /**
   * Its tokens over the sessions that worked on it (src/tokenUse.ts); null when none of them has a transcript
   * to count (unknown, not zero). Left out where nothing reads transcripts (the demo, tests).
   */
  usage?: UsageView | null;
  /** The sessions that worked on it (name, short id, model, tokens); left out where nothing reads transcripts. */
  sessionRows?: TaskSessionRow[];
};

/**
 * A live session no task is joined to (the orchestrator and reviews left out): it shows in In progress
 * as Unplanned until someone adds it to the plan, and leaves when it ends. `title`: a suggestion for
 * the task, from its first prompt or its recap line.
 */
export interface UnplannedView {
  sessionId: string;
  /** The short id of a background session; null for one in a terminal. */
  id: string | null;
  /** Its name, else the start of its id. */
  name: string;
  repo: TaskRepo | null;
  cwd: string;
  lamp: WorkerLamp;
  title: string | null;
  steps: SessionSteps | null;
}

export type Refusal = { error: string; code: 'invalid' | 'not-found' };
export type TaskResult = { task: Task } | Refusal;

export const MAX_TITLE = 120;
/** What a stored note may be: older notes were allowed this much and keep working (no migration). */
export const MAX_NOTE = 600;
/** What a new or edited note may be: a short line for the person; the rest goes in the hidden details. */
export const MAX_NOTE_SHORT = 240;
/** More than this is a list nobody reads; adding beyond it is refused until finished ones are cleared. */
export const MAX_TASKS = 500;
export const WEEK_MS = 7 * 24 * 60 * 60_000;
const RELEASE = /^\d+\.\d+\.\d+(?:-[\w.]+)?$/;
const TAG = /^[\w.[\]:/-]{1,60}$/;
const ID = /^t\d{1,9}$/;
const IDEA_ID = /^i\d{1,9}$/;
/** A Claude Code session id: a UUID, or what a test or an older Claude Code gives instead. */
export const SESSION_ID = /^[\w-]{1,80}$/;
const isOpen = (t: Task) => t.state === 'proposed' || t.state === 'next' || t.state === 'in-progress' || t.state === 'waiting-for-you';
const isRunning = (t: Task) => t.state === 'in-progress' || t.state === 'waiting-for-you';

/** What the sessions say about a worker: the part of a session view that tasks read. */
export interface WorkerSession {
  sessionId?: string;
  name: string | null;
  live: boolean;
  activity: string;
  fresh: boolean;
  startedAt: number | null;
  waitingOn?: unknown;
  endedAtLimit?: unknown;
  steps?: SessionSteps | null;
  /** It waits after a reply (no dialog) and whom: the orchestrator, or the person (src/workerAsks.ts). */
  asked?: boolean;
  askedTo?: string | null;
}

/** A worker that ended its turn with a question or a wait, and waits on the orchestrator, not on the person. */
const waitsOnOrchestrator = (s: WorkerSession): boolean => s.asked === true && s.askedTo === 'orchestrator';

/**
 * Whether a worker's session waits on you: a live one with a dialog or a question open, not one that never got its task
 * and not one whose question the orchestrator answers first.
 */
export const waitsForYou = (s: WorkerSession): boolean => s.live && s.activity === 'waiting' && !s.fresh && !waitsOnOrchestrator(s);

/** The lamp of a worker's session, as the page decides it (shownActivity in public/app.js). */
export function workerLamp(s: WorkerSession): WorkerLamp {
  if (!s.live) return 'stopped';
  if (s.activity === 'waiting') return s.fresh ? 'idle' : waitsOnOrchestrator(s) ? 'others' : 'waiting';
  if (s.activity === 'limited') return 'limited';
  if (s.activity === 'interrupted') return 'idle';
  if (s.activity === 'idle' && s.endedAtLimit) return 'limited';
  if (s.waitingOn) return 'others';
  return s.activity === 'busy' || s.activity === 'idle' ? s.activity : 'unknown';
}

/** The session a worker name points at: a live one first, then the newest (a stopped session started again keeps its name). */
export function sessionOfWorker<S extends WorkerSession>(sessions: S[], worker: string): S | null {
  return sessions.filter((s) => s.name === worker).sort((a, b) => Number(b.live) - Number(a.live) || (b.startedAt ?? 0) - (a.startedAt ?? 0))[0] ?? null;
}

/** The session a task is joined to: by its session id when it has one, else by its worker's name. */
export function sessionOfTask<S extends WorkerSession>(sessions: S[], task: Pick<Task, 'worker' | 'sessionId'>): S | null {
  if (task.sessionId) {
    const same = sessions.filter((s) => s.sessionId === task.sessionId).sort((a, b) => Number(b.live) - Number(a.live));
    if (same[0]) return same[0];
  }
  return task.worker ? sessionOfWorker(sessions, task.worker) : null;
}

/** The tasks with what their sessions do now (null for a task with none) and those sessions' own steps. */
export function taskViews(tasks: Task[], sessions: WorkerSession[]): TaskView[] {
  return tasks.map((t) => {
    if (!t.worker && !t.sessionId) return { ...t, session: null, steps: null };
    const s = sessionOfTask(sessions, t);
    return { ...t, session: s ? workerLamp(s) : 'off', steps: s?.live ? (s.steps ?? null) : null };
  });
}

/**
 * The open tasks of the repo at `folder` (the repo itself or a folder inside it) whose spec is not accepted:
 * what holds a council analysis of that repo back (src/actions/reviews.ts).
 */
export function specsWaitingIn(tasks: Task[], folder: string): Task[] {
  return tasks.filter((t) => isOpen(t) && t.spec && !specAccepted(t.spec) && t.repo !== null && (folder === t.repo.path || folder.startsWith(`${t.repo.path}${path.sep}`)));
}

/** The task a session works on, for Calls for you: the first one in progress (or waiting for you) joined to it. */
export function taskOfSession(tasks: Task[], session: { name: string | null; sessionId?: string }): Task | null {
  return tasks.find((t) => isRunning(t) && ((session.sessionId && t.sessionId === session.sessionId) || (session.name && t.worker === session.name))) ?? null;
}

/** Whether any task, open or finished, is joined to the session: by its id, or by its name as a worker. */
export function hasTask(tasks: Task[], session: { name: string | null; sessionId?: string }): boolean {
  return tasks.some((t) => (session.sessionId !== undefined && t.sessionId === session.sessionId) || (session.name !== null && t.worker === session.name));
}

export interface AddInput {
  title: unknown;
  note?: unknown;
  /** `next`: first in To do; `after`: right after that task. Without one, last. */
  position?: { next: true } | { after: string };
  /** The repo it is in, when the caller named one. */
  repo?: TaskRepo | null;
  /** Fields of modules (the New task form's): checked by moduleFields. */
  modules?: unknown;
  /** Who adds it; null when nobody can say (a test). */
  by?: TaskAuthor | null;
  /** A worker's task: it waits in Proposed, last, until it is accepted; `position` is not used. */
  proposal?: boolean;
  /** The Roadmap idea it is made from (Move to plan): kept on the task as the link back. */
  idea?: string;
}

/** A live session becomes a task in progress joined to it (Add to plan on the page). */
export interface AdoptInput {
  title: unknown;
  note?: unknown;
  sessionId: string;
  /** Its name, when it has one a worker may carry; the task is joined by the session id either way. */
  worker: string | null;
  repo: TaskRepo | null;
  modules?: unknown;
  by?: TaskAuthor | null;
}

export const oneLine = (value: unknown): string => String(value ?? '').replace(/[\x00-\x1f\x7f\s]+/g, ' ').trim();
const refuse = (error: string, code: Refusal['code'] = 'invalid'): Refusal => ({ error, code });
const missing = (id: string): Refusal => refuse(`No task ${id}.`, 'not-found');

interface Options {
  write?: Write;
  now?: () => number;
  /** Hears of the secrets taken out of a title or a note (src/scrub.ts). */
  onScrub?: ScrubSink;
}

export class TaskStore {
  #file: string;
  #tasks: Task[] = [];
  #nextId = 1;
  /** The one-time backfill of session ids ran (kept in the file, so it never runs twice). */
  #backfilled = false;
  #backfill: SessionBackfill | null = null;
  #write: Write;
  #now: () => number;
  #onScrub: ScrubSink | undefined;
  /** Saves one at a time, each with the list as it is then, so an older list never lands last. */
  #saves = serial();

  private constructor(file: string, options: Options) {
    this.#file = file;
    this.#write = options.write ?? writeAtomically;
    this.#now = options.now ?? Date.now;
    this.#onScrub = options.onScrub;
  }

  static async load(file: string, options: Options = {}): Promise<TaskStore> {
    const store = new TaskStore(file, options);
    // No file yet starts empty; one that cannot be used throws a StoreFileError (src/storeFile.ts).
    const raw = await readStoreObject(file, 'tasks', 'tasks');
    if (raw) {
      store.#tasks = (raw.tasks as unknown[]).map(toTask).filter((t): t is Task => t !== null);
      const highest = Math.max(0, ...store.#tasks.map((t) => Number(t.id.slice(1))));
      store.#nextId = Math.max(typeof raw.nextId === 'number' && Number.isInteger(raw.nextId) ? raw.nextId : 1, highest + 1);
      store.#renumber();
      store.#backfilled = raw.sessionsBackfilled === true;
    }
    // A secret saved before titles and notes were scrubbed goes once, at load.
    let found = false;
    for (const t of store.#tasks) {
      const title = scrubFor(t.title, 'a task title', (where, hits) => (found ||= Object.keys(hits).length > 0, options.onScrub?.(where, hits)));
      const note = scrubFor(t.note, 'a task note', (where, hits) => (found ||= Object.keys(hits).length > 0, options.onScrub?.(where, hits)));
      t.title = title;
      t.note = note;
    }
    if (found) await store.#save();
    return store;
  }

  list(): Task[] {
    return this.#tasks.map((t) => ({ ...t }));
  }

  get(id: string): Task | null {
    const task = this.#tasks.find((t) => t.id === id);
    return task ? { ...task } : null;
  }

  async add(input: AddInput): Promise<TaskResult> {
    const words = this.#words(input);
    if ('error' in words) return words;
    const { title, note } = words;
    const modules = moduleFields(input.modules);
    if ('error' in modules) return modules;
    let index = this.#tasks.length;
    const position = input.proposal ? undefined : input.position;
    if (position && 'after' in position) {
      const after = this.#tasks.findIndex((t) => t.id === position.after);
      if (after === -1) return missing(position.after);
      index = after + 1;
    } else if (position) {
      const first = this.#tasks.findIndex((t) => t.state === 'next');
      if (first !== -1) index = first;
    }
    const task: Task = {
      id: `t${this.#nextId++}`,
      title,
      note,
      state: input.proposal ? 'proposed' : 'next',
      order: 0,
      worker: null,
      sessionId: null,
      repo: input.repo ?? null,
      model: null,
      effort: null,
      branch: null,
      release: null,
      addedAt: this.#now(),
      startedAt: null,
      finishedAt: null,
      addedBy: input.by ?? null,
      changes: [],
      ...withModules(modules.fields),
      ...(input.idea && IDEA_ID.test(input.idea) ? { idea: input.idea } : {}),
    };
    this.#tasks.splice(index, 0, task);
    this.#renumber();
    await this.#save();
    return { task: { ...task } };
  }

  /**
   * A session that runs without a task becomes one, in progress and joined to it: by its id, and by its
   * name when that is a worker name. Refused when a task is joined to it already.
   */
  async adopt(input: AdoptInput): Promise<TaskResult> {
    const words = this.#words(input);
    if ('error' in words) return words;
    if (!SESSION_ID.test(input.sessionId)) return refuse('That is not a session id.');
    const modules = moduleFields(input.modules);
    if ('error' in modules) return modules;
    const worker = input.worker && SESSION_NAME.test(input.worker) ? input.worker : null;
    const joined = this.#tasks.find((t) => t.sessionId === input.sessionId || (worker !== null && t.worker === worker && isRunning(t)));
    if (joined) return refuse(`That session is already on the plan as ${joined.id}.`);
    const now = this.#now();
    const task: Task = {
      id: `t${this.#nextId++}`,
      title: words.title,
      note: words.note,
      state: 'in-progress',
      order: 0,
      worker,
      sessionId: input.sessionId,
      repo: input.repo,
      model: null,
      effort: null,
      branch: null,
      release: null,
      addedAt: now,
      startedAt: now,
      finishedAt: null,
      addedBy: input.by ?? null,
      changes: [],
      sessions: [{ sessionId: input.sessionId, worker, at: now }],
      ...withModules(modules.fields),
    };
    // With what runs, before To do: the list's order is the plan's.
    const first = this.#tasks.findIndex((t) => t.state === 'next');
    this.#tasks.splice(first === -1 ? this.#tasks.length : first, 0, task);
    this.#renumber();
    await this.#save();
    return { task: { ...task } };
  }

  #words(input: { title: unknown; note?: unknown }): { title: string; note: string } | Refusal {
    const title = this.#title(input.title);
    if (typeof title !== 'string') return title;
    const note = this.#note(input.note);
    if (typeof note !== 'string') return note;
    if (this.#tasks.length >= MAX_TASKS) return refuse(`There are already ${MAX_TASKS} tasks. Clear the finished ones first.`);
    return { title, note };
  }

  // A secret goes before the length checks, so they apply to what is stored, and before the list is saved.
  #title(value: unknown): string | Refusal {
    const title = scrubFor(oneLine(value), 'a task title', this.#onScrub);
    if (title === '') return refuse('Give the task a title.');
    if (title.length > MAX_TITLE) return refuse(`A title is at most ${MAX_TITLE} characters; put the rest in --note.`);
    return title;
  }

  #note(value: unknown): string | Refusal {
    const note = scrubFor(oneLine(value), 'a task note', this.#onScrub);
    if (note.length > MAX_NOTE_SHORT) return refuse(`A note is at most ${MAX_NOTE_SHORT} characters (${note.length} given): two short sentences. Put the rest in --details, which only the orchestrator reads.`);
    return note;
  }

  /** Changes a task's title and/or note after it was added; any state, and nothing else about it. */
  async edit(id: string, input: { title?: unknown; note?: unknown }): Promise<TaskResult> {
    const task = this.#tasks.find((t) => t.id === id);
    if (!task) return missing(id);
    const title = input.title === undefined ? task.title : this.#title(input.title);
    if (typeof title !== 'string') return title;
    const note = input.note === undefined ? task.note : this.#note(input.note);
    if (typeof note !== 'string') return note;
    if (title === task.title && note === task.note) return { task: { ...task } };
    task.title = title;
    task.note = note;
    await this.#save();
    return { task: { ...task } };
  }

  /**
   * Writes the spec of an open task (src/taskSpec.ts), secrets taken out and the limits checked. The same
   * words again change nothing; other words are a new version, which is not accepted, whatever was before.
   */
  async setSpec(id: string, text: unknown, by: TaskSpec['by']): Promise<TaskResult & { changed?: boolean }> {
    const task = this.#tasks.find((t) => t.id === id);
    if (!task) return missing(id);
    if (!isOpen(task)) return refuse(`${id} is ${task.state}: a spec is written before the work, not after.`);
    const parsed = parseSpec(text, (where, hits) => this.#onScrub?.(where, hits));
    if ('error' in parsed) return refuse(parsed.error);
    const spec = newSpec(parsed.parts, this.#now(), by);
    if (task.spec && task.spec.hash === spec.hash) return { task: { ...task }, changed: false };
    task.spec = spec;
    await this.#save();
    return { task: { ...task }, changed: true };
  }

  /**
   * The person accepts the spec of `id` as `hash` names it: the version they saw. Refused when the spec
   * changed since. Who may call this is the actions' to say (src/actions/tasks.ts): the page, or the chat
   * path once Bulbboard found the person's reply in the orchestrator's transcript.
   */
  async acceptSpec(id: string, hash: unknown, how: Omit<SpecAcceptance, 'hash' | 'at'>): Promise<TaskResult> {
    const task = this.#tasks.find((t) => t.id === id);
    if (!task) return missing(id);
    if (!task.spec) return refuse(`${id} has no spec to accept.`);
    if (hash !== task.spec.hash) return refuse(`The spec of ${id} changed since it was shown (it is ${task.spec.hash} now). Read it again before accepting it.`);
    if (specAccepted(task.spec)) return { task: { ...task } };
    // One reply accepts one spec: a "tak" typed after two specs were written is not a yes to both.
    const reused = how.via === 'chat' ? this.#tasks.find((t) => t !== task && t.spec?.accepted?.via === 'chat' && t.spec.accepted.messageAt === how.messageAt) : undefined;
    if (reused) return refuse(`That reply already accepted the spec of ${reused.id}; one reply accepts one spec. Ask again for ${id}.`);
    task.spec = { ...task.spec, accepted: { hash: task.spec.hash, at: this.#now(), ...how } };
    await this.#save();
    return { task: { ...task } };
  }

  /** Why `worker` cannot start task `id` now, or null: asked before a session is started for it. */
  problemStarting(id: string, worker: unknown): Refusal | null {
    const task = this.#tasks.find((t) => t.id === id);
    if (!task) return missing(id);
    if (!isOpen(task)) return refuse(`${id} is already ${task.state}.`);
    if (task.state === 'proposed') return refuse(`${id} is a proposal; accept it first: tasks accept ${id}.`);
    if (task.spec && !specAccepted(task.spec)) return refuse(`${id} has a spec that is not accepted yet. Only the person accepts it: Accept on the page, or their reply in the chat (tasks spec-accept ${id} --quote "<their reply>"). Nothing starts before.`);
    const name = oneLine(worker);
    if (name === '') return refuse('Name the worker session: tasks start <id> --worker <name>.');
    if (!SESSION_NAME.test(name)) return refuse('A worker name is 1 to 48 letters, digits, dots, dashes or underscores.');
    const busy = this.#tasks.find((t) => t.id !== id && t.worker === name && isRunning(t));
    return busy ? refuse(`${name} already works on ${busy.id}. One task is one worker.`) : null;
  }

  /**
   * A task begins: its worker's name, and the model, effort and branch it runs on when known. `repo`: the
   * worker's repo, when its session or its start says which; it is where the work happens, so it wins.
   */
  async start(id: string, input: { worker: unknown; model?: unknown; effort?: unknown; branch?: unknown; repo?: TaskRepo | null; sessionId?: string | null }, by: TaskAuthor | null = null): Promise<TaskResult> {
    const problem = this.problemStarting(id, input.worker);
    if (problem) return problem;
    const task = this.#tasks.find((t) => t.id === id)!;
    const worker = oneLine(input.worker);
    const fields = this.#fields(input);
    if ('error' in fields) return fields;
    task.worker = worker;
    if (input.repo) task.repo = input.repo;
    Object.assign(task, fields);
    // The session id of the start, when it is known: a session removed before the next sessions poll is still recorded.
    if (input.sessionId) this.#join(task, input.sessionId, worker);
    if (task.state === 'next') {
      task.startedAt = this.#now();
      this.#change(task, 'in-progress', by);
    }
    await this.#save();
    return { task: { ...task } };
  }

  /**
   * A worker says again what its running task runs on: the model, effort and branch, nothing else. Its
   * worker, repo, state and start stay as they are (a worker may not move its task elsewhere).
   */
  async restate(id: string, input: { model?: unknown; effort?: unknown; branch?: unknown }): Promise<TaskResult> {
    const task = this.#tasks.find((t) => t.id === id);
    if (!task) return missing(id);
    if (!isRunning(task)) return refuse(`${id} is ${task.state}, not running.`);
    const fields = this.#fields({ model: input.model, effort: input.effort, branch: input.branch });
    if ('error' in fields) return fields;
    Object.assign(task, fields);
    await this.#save();
    return { task: { ...task } };
  }

  async finish(id: string, input: { release?: unknown; branch?: unknown }, by: TaskAuthor | null = null): Promise<TaskResult> {
    const task = this.#tasks.find((t) => t.id === id);
    if (!task) return missing(id);
    if (!isOpen(task)) return refuse(`${id} is already ${task.state}.`);
    if (task.state === 'proposed') return refuse(`${id} is a proposal: accept it (tasks accept ${id}) or drop it.`);
    const fields = this.#fields({ release: input.release, branch: input.branch });
    if ('error' in fields) return fields;
    Object.assign(task, fields);
    task.finishedAt = this.#now();
    this.#change(task, 'done', by);
    await this.#save();
    return { task: { ...task } };
  }

  async drop(id: string, by: TaskAuthor | null = null): Promise<TaskResult> {
    const task = this.#tasks.find((t) => t.id === id);
    if (!task) return missing(id);
    if (!isOpen(task)) return refuse(`${id} is already ${task.state}.`);
    task.finishedAt = this.#now();
    this.#change(task, 'dropped', by);
    await this.#save();
    return { task: { ...task } };
  }

  /** A proposal goes into To do: last, first with `next`, or right after another task with `after`. */
  async accept(id: string, by: TaskAuthor | null, position?: { next: true } | { after: string }): Promise<TaskResult> {
    const task = this.#tasks.find((t) => t.id === id);
    if (!task) return missing(id);
    if (task.state !== 'proposed') return refuse(`${id} is not a proposal; it is ${task.state}.`);
    const after = position && 'after' in position ? this.#tasks.find((t) => t.id === position.after) : undefined;
    if (position && 'after' in position && !after) return missing(position.after);
    if (after === task) return refuse('A task cannot go after itself.');
    this.#tasks.splice(this.#tasks.indexOf(task), 1);
    const first = this.#tasks.findIndex((t) => t.state === 'next');
    const index = after ? this.#tasks.indexOf(after) + 1 : position && first !== -1 ? first : this.#tasks.length;
    this.#tasks.splice(index, 0, task);
    this.#change(task, 'next', by);
    this.#renumber();
    await this.#save();
    return { task: { ...task } };
  }

  /** The task is in `to` now; who did it is kept when someone can be named. */
  #change(task: Task, to: TaskState, by: TaskAuthor | null): void {
    task.state = to;
    if (by) task.changes = [...task.changes, { to, by, at: this.#now() }].slice(-MAX_CHANGES);
  }

  /** Reorders To do: `id` goes right before or after another task in Next. */
  async move(id: string, to: { before: string } | { after: string }): Promise<TaskResult> {
    const task = this.#tasks.find((t) => t.id === id);
    if (!task) return missing(id);
    const targetId = 'before' in to ? to.before : to.after;
    const target = this.#tasks.find((t) => t.id === targetId);
    if (!target) return missing(targetId);
    if (target === task) return refuse('A task cannot move before or after itself.');
    if (task.state !== 'next' || target.state !== 'next') return refuse('Only tasks in To do can be moved, and only among each other.');
    this.#tasks.splice(this.#tasks.indexOf(task), 1);
    const at = this.#tasks.indexOf(target);
    this.#tasks.splice('before' in to ? at : at + 1, 0, task);
    this.#renumber();
    await this.#save();
    return { task: { ...task } };
  }

  /** Removes done and dropped tasks that finished more than a week ago; how many. */
  async clearFinished(olderThanMs = WEEK_MS): Promise<number> {
    const limit = this.#now() - olderThanMs;
    const before = this.#tasks.length;
    this.#tasks = this.#tasks.filter((t) => isOpen(t) || (t.finishedAt ?? t.addedAt) >= limit);
    const removed = before - this.#tasks.length;
    if (removed > 0) {
      this.#renumber();
      await this.#save();
    }
    return removed;
  }

  /**
   * A task whose worker's session waits on you becomes waiting-for-you, and goes back to in-progress
   * when it does not. A worker with no session leaves its task as it is: the orchestrator closes it.
   * Saves only when something changed; true when it did.
   */
  async sync(sessions: WorkerSession[]): Promise<boolean> {
    let changed = this.#backfillSessions(sessions);
    for (const task of this.#tasks) {
      if ((!task.worker && !task.sessionId) || !isRunning(task)) continue;
      // Every session that carries the worker's name while the task runs: the start, a wake, a model switch (a new id, same name).
      for (const s of sessions) if (s.sessionId && workedOnTask(task, s) && this.#join(task, s.sessionId, task.worker)) changed = true;
      const session = sessionOfTask(sessions, task);
      if (!session) continue;
      const state = waitsForYou(session) ? 'waiting-for-you' : 'in-progress';
      if (state !== task.state) {
        task.state = state;
        changed = true;
      }
    }
    if (changed) await this.#save();
    return changed;
  }

  /** Adds a session id to a task, once; false when it was there or the task keeps the most already. */
  #join(task: Task, sessionId: string, worker: string | null): boolean {
    if (!SESSION_ID.test(sessionId)) return false;
    const have = task.sessions ?? [];
    if (have.some((x) => x.sessionId === sessionId) || have.length >= MAX_TASK_SESSIONS) return false;
    task.sessions = [...have, { sessionId, worker, at: this.#now() }];
    return true;
  }

  /**
   * Once, the first time Claude Code lists sessions: every task gets the ids still known for it, its own
   * session id and the listed sessions that carry its worker name from when it ran. What left the list
   * before this is not recoverable from the board (a task-start file holds the brief, not an id); the
   * tasks left with nothing are in `backfillResult()`. Skipped while the list is empty.
   */
  #backfillSessions(sessions: WorkerSession[]): boolean {
    if (this.#backfilled || sessions.length === 0) return false;
    this.#backfilled = true;
    const result: SessionBackfill = { tasks: 0, joined: 0, unrecovered: [] };
    for (const task of this.#tasks) {
      if (!task.worker && !task.sessionId) continue;
      result.tasks++;
      let joined = 0;
      if (task.sessionId && this.#join(task, task.sessionId, task.worker)) joined++;
      for (const s of sessions) if (s.sessionId && workedOnTask(task, s) && this.#join(task, s.sessionId, task.worker)) joined++;
      result.joined += joined;
      if (sessionIdsOf(task).length === 0) result.unrecovered.push(task.id);
    }
    this.#backfill = result;
    return true;
  }

  /** What the backfill found, once, after it ran; null before it ran or after it was read. */
  backfillResult(): SessionBackfill | null {
    const result = this.#backfill;
    this.#backfill = null;
    return result;
  }

  /**
   * A worker's session is idle after a turn and ended it with a report: it becomes the outcome of the
   * running task joined to that session, secrets scrubbed and cut to a few KB. A report that says what the
   * outcome says is no news; a different one replaces the outcome, also an acknowledged one, and waits to be
   * acknowledged again. A report written before the task started is the session's earlier task's. Saves
   * only when something changed; true when it did.
   */
  async recordReports(sessions: WorkerSession[], reports: ReadonlyMap<string, WorkerReport>): Promise<boolean> {
    let changed = false;
    for (const task of this.#tasks) {
      if (!isRunning(task) || (!task.worker && !task.sessionId)) continue;
      const session = sessionOfTask(sessions, task);
      const report = session?.sessionId ? reports.get(session.sessionId) : undefined;
      if (!session?.sessionId || !report || !session.live || session.activity !== 'idle') continue;
      if (report.at === null || (task.startedAt !== null && report.at < task.startedAt)) continue;
      const scrubbed = (text: string) => scrubFor(text, 'a worker report', this.#onScrub);
      const parts = boundedReport({
        ...(report.status ? { status: report.status } : {}),
        changed: scrubbed(report.changed),
        tests: scrubbed(report.tests),
        notDone: scrubbed(report.notDone),
        decide: scrubbed(report.decide),
      });
      if (task.outcome && task.outcome.sessionId === session.sessionId && sameReport(task.outcome, parts)) continue;
      task.outcome = { ...parts, state: 'reported', at: report.at, sessionId: session.sessionId, acknowledgedAt: null };
      changed = true;
    }
    if (changed) await this.#save();
    return changed;
  }

  /**
   * The orchestrator (or the page) read the report: `reported` becomes `acknowledged`, once. `at`: the
   * report the caller read (tasks show prints it); a report that was replaced since is not the one it read.
   */
  async acknowledge(id: string, at: number): Promise<TaskResult> {
    const task = this.#tasks.find((t) => t.id === id);
    if (!task) return missing(id);
    if (!task.outcome) return refuse(`${id} has no report.`);
    if (task.outcome.state !== 'reported') return refuse(`The report of ${id} is acknowledged already.`);
    if (at !== task.outcome.at) return refuse(`The report of ${id} changed since you read it. Read it again (tasks show ${id}).`);
    task.outcome = { ...task.outcome, state: 'acknowledged', acknowledgedAt: this.#now() };
    await this.#save();
    return { task: { ...task } };
  }

  #fields(input: { model?: unknown; effort?: unknown; branch?: unknown; release?: unknown }): Partial<Pick<Task, 'model' | 'effort' | 'branch' | 'release'>> | Refusal {
    const out: Partial<Pick<Task, 'model' | 'effort' | 'branch' | 'release'>> = {};
    for (const key of ['model', 'effort', 'branch'] as const) {
      const value = oneLine(input[key]);
      if (value === '') continue;
      if (!TAG.test(value)) return refuse(`A ${key} is up to 60 letters, digits and . _ - / [ ] :.`);
      out[key] = value;
    }
    const release = oneLine(input.release);
    if (release !== '') {
      if (!RELEASE.test(release)) return refuse('A release looks like X.Y.Z, for example 0.13.0.');
      out.release = release;
    }
    return out;
  }

  #renumber(): void {
    this.#tasks.forEach((t, i) => (t.order = i + 1));
  }

  #save(): Promise<void> {
    const text = `${JSON.stringify({ nextId: this.#nextId, sessionsBackfilled: this.#backfilled, tasks: this.#tasks }, null, 2)}\n`;
    return this.#saves(() => this.#write(this.#file, text));
  }
}

/** The most of a start text that is kept: enough for a long brief, bounded so a huge paste cannot fill the disk. */
export const MAX_START_TEXT = 20_000;

/**
 * What a task was started with (sessions.start with --task) is kept in a file of its own per task, not in
 * the board: the board goes to the page on every refresh, and a start text can be long. Task ids are never
 * given out again, so a file always belongs to one task. A later start of the same task replaces it.
 */
export async function saveTaskStart(dir: string, id: string, startText: string, onScrub?: ScrubSink): Promise<void> {
  if (!ID.test(id)) return;
  // The brief is where a pasted key most often lands: scrubbed before it is kept.
  await writeAtomically(path.join(dir, `${id}.txt`), scrubFor(startText, 'a task start', onScrub).slice(0, MAX_START_TEXT));
}

/** The text task `id` was started with; null when it was started before Bulbboard kept it, or never. */
export async function readTaskStart(dir: string, id: string): Promise<string | null> {
  if (!ID.test(id)) return null;
  return readFile(path.join(dir, `${id}.txt`), 'utf8').catch(() => null);
}

/** The most of a task's hidden details that is kept. */
export const MAX_DETAILS = 20_000;

/**
 * What the orchestrator keeps about a task for itself (tasks add/edit --details): a file of its own per
 * task, next to the start texts, scrubbed and capped. It is never part of the board, so the page and
 * /api/state never carry it; tasks show reads it back. An empty text removes it.
 */
export async function saveTaskDetails(dir: string, id: string, details: string, onScrub?: ScrubSink): Promise<void> {
  if (!ID.test(id)) return;
  const kept = scrubFor(details, 'task details', onScrub).slice(0, MAX_DETAILS);
  if (kept.trim() === '') return void (await rm(path.join(dir, `${id}.txt`), { force: true }));
  await writeAtomically(path.join(dir, `${id}.txt`), kept);
}

/** The hidden details of task `id`; null when it has none. */
export async function readTaskDetails(dir: string, id: string): Promise<string | null> {
  if (!ID.test(id)) return null;
  return readFile(path.join(dir, `${id}.txt`), 'utf8').catch(() => null);
}

const text = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const time = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** A repo as the list keeps it; anything else (an older list has none) is no repo. */
export function toRepo(raw: unknown): TaskRepo | null {
  if (!isRecord(raw) || typeof raw.name !== 'string' || typeof raw.path !== 'string') return null;
  if (raw.name === '' || raw.name.length > 200 || !path.isAbsolute(raw.path) || raw.path.length > 1024) return null;
  return { name: raw.name, path: raw.path };
}

function toTask(raw: unknown): Task | null {
  if (!isRecord(raw) || typeof raw.id !== 'string' || !ID.test(raw.id) || typeof raw.title !== 'string' || raw.title === '') return null;
  if (!(TASK_STATES as readonly unknown[]).includes(raw.state)) return null;
  const addedAt = time(raw.addedAt);
  if (addedAt === null) return null;
  return {
    id: raw.id,
    title: raw.title.slice(0, MAX_TITLE),
    note: (text(raw.note) ?? '').slice(0, MAX_NOTE),
    state: raw.state as TaskState,
    order: 0,
    worker: text(raw.worker),
    sessionId: typeof raw.sessionId === 'string' && SESSION_ID.test(raw.sessionId) ? raw.sessionId : null,
    ...withSessions(toSessions(raw.sessions)),
    repo: toRepo(raw.repo),
    model: text(raw.model),
    effort: text(raw.effort),
    branch: text(raw.branch),
    release: text(raw.release),
    addedAt,
    startedAt: time(raw.startedAt),
    finishedAt: time(raw.finishedAt),
    addedBy: toAuthor(raw.addedBy),
    changes: toChanges(raw.changes),
    ...withModules(keptModules(raw.modules)),
    ...withOutcome(toOutcome(raw.outcome, (id) => SESSION_ID.test(id))),
    ...(typeof raw.idea === 'string' && IDEA_ID.test(raw.idea) ? { idea: raw.idea } : {}),
    ...withSpec(toSpec(raw.spec)),
  };
}

/** `spec` on a task only when it has one. */
const withSpec = (spec: TaskSpec | null): { spec?: TaskSpec } => (spec ? { spec } : {});

/** `sessions` on a task only when it has any. */
const withSessions = (sessions: TaskSession[]): { sessions?: TaskSession[] } => (sessions.length > 0 ? { sessions } : {});

/** The session ids a task kept, each once; what does not fit (an older or edited file) is left out. */
function toSessions(raw: unknown): TaskSession[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: TaskSession[] = [];
  for (const entry of raw) {
    if (!isRecord(entry) || typeof entry.sessionId !== 'string' || !SESSION_ID.test(entry.sessionId) || seen.has(entry.sessionId)) continue;
    const at = time(entry.at);
    if (at === null) continue;
    seen.add(entry.sessionId);
    out.push({ sessionId: entry.sessionId, worker: typeof entry.worker === 'string' && SESSION_NAME.test(entry.worker) ? entry.worker : null, at });
  }
  return out.slice(0, MAX_TASK_SESSIONS);
}

/** An author as the list keeps it; anything else (an older list has none) is nobody. */
function toAuthor(raw: unknown): TaskAuthor | null {
  if (!isRecord(raw)) return null;
  if (raw.kind === 'page' || raw.kind === 'orchestrator' || raw.kind === 'cli') return { kind: raw.kind };
  if (raw.kind !== 'session' || typeof raw.sessionId !== 'string' || !SESSION_ID.test(raw.sessionId)) return null;
  const name = typeof raw.name === 'string' && SESSION_NAME.test(raw.name) ? raw.name : null;
  return { kind: 'session', sessionId: raw.sessionId, name };
}

function toChanges(raw: unknown): TaskChange[] {
  if (!Array.isArray(raw)) return [];
  const changes: TaskChange[] = [];
  for (const entry of raw) {
    if (!isRecord(entry) || !(TASK_STATES as readonly unknown[]).includes(entry.to)) continue;
    const by = toAuthor(entry.by);
    const at = time(entry.at);
    if (by && at !== null) changes.push({ to: entry.to as TaskState, by, at });
  }
  return changes.slice(-MAX_CHANGES);
}

/** At most this many modules on one task, this many fields of one module, each this long. */
export const MAX_TASK_MODULES = 8;
export const MAX_MODULE_FIELDS = 8;
export const MAX_MODULE_VALUE = 200;
const TASK_MODULE_ID = /^[a-z][a-z0-9-]{0,39}$/;
const FIELD_KEY = /^[a-z][a-zA-Z0-9_-]{0,39}$/;

/** `outcome` on a task only when it has one. */
const withOutcome = (outcome: TaskOutcome | null): { outcome?: TaskOutcome } => (outcome ? { outcome } : {});

/** `modules` on a task only when it has any, so a task without them is as it always was. */
const withModules = (fields: TaskModules): { modules?: TaskModules } => (Object.keys(fields).length > 0 ? { modules: fields } : {});

/**
 * Module fields sent with a new task, checked: module id → field key → text on one line. Empty texts
 * are left out. Anything else is refused with what is wrong, so a module learns its mistake.
 */
export function moduleFields(raw: unknown): { fields: TaskModules } | Refusal {
  if (raw === undefined || raw === null) return { fields: {} };
  if (!isRecord(raw)) return refuse('Module fields are an object: module id → field → text.');
  const ids = Object.keys(raw);
  if (ids.length > MAX_TASK_MODULES) return refuse(`A task keeps the fields of at most ${MAX_TASK_MODULES} modules.`);
  const fields: TaskModules = {};
  for (const id of ids) {
    if (!TASK_MODULE_ID.test(id)) return refuse(`${JSON.stringify(id.slice(0, 40))} is not a module id.`);
    const values = raw[id];
    if (!isRecord(values)) return refuse(`The fields of module ${id} are an object: field → text.`);
    const keys = Object.keys(values);
    if (keys.length > MAX_MODULE_FIELDS) return refuse(`Module ${id} may keep at most ${MAX_MODULE_FIELDS} fields on a task.`);
    const kept: Record<string, string> = {};
    for (const key of keys) {
      if (!FIELD_KEY.test(key)) return refuse(`${JSON.stringify(key.slice(0, 40))} is not a field name of module ${id}.`);
      const value = values[key];
      if (typeof value !== 'string') return refuse(`The field ${key} of module ${id} is text.`);
      const line = oneLine(value);
      if (line.length > MAX_MODULE_VALUE) return refuse(`The field ${key} of module ${id} is at most ${MAX_MODULE_VALUE} characters.`);
      if (line !== '') kept[key] = line;
    }
    if (Object.keys(kept).length > 0) fields[id] = kept;
  }
  return { fields };
}

/** Module fields as the list keeps them: what fits is kept, whichever module wrote it; the rest is left out. */
function keptModules(raw: unknown): TaskModules {
  if (!isRecord(raw)) return {};
  const fields: TaskModules = {};
  for (const id of Object.keys(raw).filter((k) => TASK_MODULE_ID.test(k)).slice(0, MAX_TASK_MODULES)) {
    const values = raw[id];
    if (!isRecord(values)) continue;
    const kept: Record<string, string> = {};
    for (const key of Object.keys(values).filter((k) => FIELD_KEY.test(k)).slice(0, MAX_MODULE_FIELDS)) {
      const value = values[key];
      if (typeof value === 'string' && value !== '') kept[key] = oneLine(value).slice(0, MAX_MODULE_VALUE);
    }
    if (Object.keys(kept).length > 0) fields[id] = kept;
  }
  return fields;
}
