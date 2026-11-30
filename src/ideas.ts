import { readStoreObject } from './storeFile.ts';
import { isRecord } from './parsers/errors.ts';
import { type ScrubSink, scrubFor } from './scrub.ts';
import { serial } from './serial.ts';
import { type Write, writeAtomically } from './store.ts';
import { MAX_NOTE_SHORT, MAX_TITLE, type TaskRepo, oneLine, toRepo } from './tasks.ts';

/**
 * The Roadmap: feature and business ideas for later, apart from the task board so the board stays a short
 * plan of action. An idea is a product feature or a business idea (pricing, Team, marketing, partnerships,
 * platforms). A bug, tech debt, a missing test or anything a session notices while it works is not one:
 * that goes to the findings inbox and to Tasks. Only the page and the orchestrator add ideas.
 *
 * Stored beside the task board in the same way: one JSON file, written atomically, text on one line with
 * secrets taken out. An idea sits in a column (Ideas, Later, Next up), in the order of the list; Move to
 * plan turns it into a task in To do (the task keeps the idea's id, the idea keeps the task's) and marks
 * it planned: it leaves the columns and stays in the Planned fold.
 */
export const IDEA_COLUMNS = ['ideas', 'later', 'next-up'] as const;
export type IdeaColumn = (typeof IDEA_COLUMNS)[number];
export const IDEA_KINDS = ['feature', 'business'] as const;
export type IdeaKind = (typeof IDEA_KINDS)[number];

/** The column names as the page and the CLI say them. */
export const COLUMN_WORDS: Record<IdeaColumn, string> = { ideas: 'Ideas', later: 'Later', 'next-up': 'Next up' };

/** Who added an idea: the person on the page, or the orchestrator. Nobody else may. */
export type IdeaAuthor = 'page' | 'orchestrator';

export interface Idea {
  /** i1, i2, ...: never given out again, even after an idea was dropped. */
  id: string;
  /** One line, up to 120 characters. */
  title: string;
  note: string;
  kind: IdeaKind;
  column: IdeaColumn;
  /** Its place in the list, 1 first. Ideas of a column run in this order. */
  order: number;
  /** The repo it is about; null when it is about the product as a whole. */
  repo: TaskRepo | null;
  addedBy: IdeaAuthor;
  addedAt: number;
  /** When it last changed column or place; null while it never moved. */
  movedAt: number | null;
  /** When it was moved to the plan; null while it is an idea. */
  plannedAt: number | null;
  /** The task it became; set together with `plannedAt`. */
  taskId: string | null;
}

/** More ideas than this is a list nobody reads; adding beyond it is refused until some are dropped. */
export const MAX_IDEAS = 300;
export { MAX_TITLE, MAX_NOTE_SHORT as MAX_IDEA_NOTE };
const ID = /^i\d{1,9}$/;
const TASK = /^t\d{1,9}$/;

export type IdeaRefusal = { error: string; code: 'invalid' | 'not-found' };
export type IdeaResult = { idea: Idea } | IdeaRefusal;

const refuse = (error: string, code: IdeaRefusal['code'] = 'invalid'): IdeaRefusal => ({ error, code });
const missing = (id: string): IdeaRefusal => refuse(`No idea ${id}.`, 'not-found');

export interface IdeaInput {
  title: unknown;
  note?: unknown;
  kind?: unknown;
  /** Where it lands, last in the column; Ideas when left out. */
  column?: unknown;
  repo?: TaskRepo | null;
  by: IdeaAuthor;
}

/** Where a moved idea goes: last in a column, or right before or after another idea (its column). */
export type IdeaPlace = { to: IdeaColumn } | { before: string } | { after: string };

interface Options {
  write?: Write;
  now?: () => number;
  /** Hears of the secrets taken out of a title or a note (src/scrub.ts). */
  onScrub?: ScrubSink;
}

export const isColumn = (value: unknown): value is IdeaColumn => (IDEA_COLUMNS as readonly unknown[]).includes(value);
export const isKind = (value: unknown): value is IdeaKind => (IDEA_KINDS as readonly unknown[]).includes(value);

export class IdeaStore {
  #file: string;
  #ideas: Idea[] = [];
  #nextId = 1;
  #write: Write;
  #now: () => number;
  #onScrub: ScrubSink | undefined;
  /** Ideas being turned into tasks right now: a second Move to plan of the same idea waits out. */
  #planning = new Set<string>();
  /** Saves one at a time, each with the list as it is then, so an older list never lands last. */
  #saves = serial();

  private constructor(file: string, options: Options) {
    this.#file = file;
    this.#write = options.write ?? writeAtomically;
    this.#now = options.now ?? Date.now;
    this.#onScrub = options.onScrub;
  }

  /** A missing file starts an empty list. One that is there and cannot be read throws a StoreFileError (src/storeFile.ts) and nothing is written over it. */
  static async load(file: string, options: Options = {}): Promise<IdeaStore> {
    const store = new IdeaStore(file, options);
    // No file yet starts empty; one that cannot be used throws a StoreFileError (src/storeFile.ts).
    const raw = await readStoreObject(file, 'ideas', 'ideas');
    if (raw) {
      store.#ideas = (raw.ideas as unknown[]).map(toIdea).filter((i): i is Idea => i !== null);
      const highest = Math.max(0, ...store.#ideas.map((i) => Number(i.id.slice(1))));
      store.#nextId = Math.max(typeof raw.nextId === 'number' && Number.isInteger(raw.nextId) ? raw.nextId : 1, highest + 1);
      store.#renumber();
    }
    // A secret saved before it was scrubbed goes once, at load.
    let found = false;
    const seen = (where: string, hits: Record<string, number>) => {
      found ||= Object.keys(hits).length > 0;
      options.onScrub?.(where, hits);
    };
    for (const i of store.#ideas) {
      i.title = scrubFor(i.title, 'an idea title', seen);
      i.note = scrubFor(i.note, 'an idea note', seen);
    }
    if (found) await store.#save();
    return store;
  }

  list(): Idea[] {
    return this.#ideas.map((i) => ({ ...i }));
  }

  get(id: string): Idea | null {
    const idea = this.#ideas.find((i) => i.id === id);
    return idea ? { ...idea } : null;
  }

  async add(input: IdeaInput): Promise<IdeaResult> {
    const title = this.#title(input.title);
    if (typeof title !== 'string') return title;
    const note = this.#note(input.note);
    if (typeof note !== 'string') return note;
    const kind = input.kind ?? 'feature';
    if (!isKind(kind)) return refuse(`An idea is a feature or a business idea (--kind ${IDEA_KINDS.join('|')}).`);
    const column = input.column ?? 'ideas';
    if (!isColumn(column)) return refuse(`A column is ${IDEA_COLUMNS.join(', ')}.`);
    if (this.#ideas.length >= MAX_IDEAS) return refuse(`There are already ${MAX_IDEAS} ideas. Drop the ones that are done with first.`);
    const idea: Idea = {
      id: `i${this.#nextId++}`,
      title,
      note,
      kind,
      column,
      order: 0,
      repo: input.repo ?? null,
      addedBy: input.by,
      addedAt: this.#now(),
      movedAt: null,
      plannedAt: null,
      taskId: null,
    };
    this.#ideas.push(idea);
    this.#renumber();
    await this.#save();
    return { idea: { ...idea } };
  }

  /**
   * An idea goes to the end of a column (`to`), or right before or after another idea, in that idea's
   * column. An idea that is planned already stays where it is: it left the columns.
   */
  async move(id: string, place: IdeaPlace): Promise<IdeaResult> {
    const idea = this.#ideas.find((i) => i.id === id);
    if (!idea) return missing(id);
    if (idea.plannedAt !== null) return refuse(`${id} is already on the plan as ${idea.taskId}.`);
    if (this.#planning.has(id)) return refuse(`${id} is being moved to the plan right now.`);
    let column: IdeaColumn;
    let target: Idea | undefined;
    if ('to' in place) {
      if (!isColumn(place.to)) return refuse(`A column is ${IDEA_COLUMNS.join(', ')}.`);
      column = place.to;
    } else {
      const targetId = 'before' in place ? place.before : place.after;
      target = this.#ideas.find((i) => i.id === targetId);
      if (!target) return missing(targetId);
      if (target === idea) return refuse('An idea cannot move before or after itself.');
      if (target.plannedAt !== null) return refuse(`${targetId} is on the plan already, not in a column.`);
      column = target.column;
    }
    this.#ideas.splice(this.#ideas.indexOf(idea), 1);
    if (target) {
      const at = this.#ideas.indexOf(target);
      this.#ideas.splice('before' in place ? at : at + 1, 0, idea);
    } else {
      this.#ideas.push(idea);
    }
    idea.column = column;
    idea.movedAt = this.#now();
    this.#renumber();
    await this.#save();
    return { idea: { ...idea } };
  }

  /**
   * Move to plan: `makeTask` turns the idea into a task and says its id; the idea is then marked planned
   * with that id. Refused when the idea is planned already or is being planned right now, so one idea
   * never becomes two tasks. When `makeTask` refuses, nothing changes; when the save fails the idea is not
   * planned (the caller finds the task it made by the idea's id, so a retry makes no second one). Move and
   * drop wait their turn the same way: an idea being planned is neither moved nor dropped.
   */
  async plan(id: string, makeTask: (idea: Idea) => Promise<{ taskId: string } | IdeaRefusal>): Promise<IdeaResult> {
    const idea = this.#ideas.find((i) => i.id === id);
    if (!idea) return missing(id);
    if (idea.plannedAt !== null) return refuse(`${id} is already on the plan as ${idea.taskId}.`);
    if (this.#planning.has(id)) return refuse(`${id} is being moved to the plan already.`);
    this.#planning.add(id);
    try {
      const made = await makeTask({ ...idea });
      if ('error' in made) return made;
      if (!TASK.test(made.taskId)) return refuse('The task made from the idea has no id.');
      idea.plannedAt = this.#now();
      idea.taskId = made.taskId;
      try {
        await this.#save();
      } catch (err) {
        // Not saved, so not planned: the idea is as the file has it, and a retry finds the task it made
        // (the task keeps the idea's id) instead of making another.
        idea.plannedAt = null;
        idea.taskId = null;
        throw err;
      }
      return { idea: { ...idea } };
    } finally {
      this.#planning.delete(id);
    }
  }

  /** An idea is removed; its id is not given out again. */
  async drop(id: string): Promise<IdeaResult> {
    const idea = this.#ideas.find((i) => i.id === id);
    if (!idea) return missing(id);
    if (this.#planning.has(id)) return refuse(`${id} is being moved to the plan right now.`);
    this.#ideas.splice(this.#ideas.indexOf(idea), 1);
    this.#renumber();
    await this.#save();
    return { idea: { ...idea } };
  }

  // A secret goes before the length checks, so they apply to what is stored, and before the list is saved.
  #title(value: unknown): string | IdeaRefusal {
    const title = scrubFor(oneLine(value), 'an idea title', this.#onScrub);
    if (title === '') return refuse('Give the idea a title.');
    if (title.length > MAX_TITLE) return refuse(`A title is at most ${MAX_TITLE} characters; put the rest in --note.`);
    return title;
  }

  #note(value: unknown): string | IdeaRefusal {
    const note = scrubFor(oneLine(value), 'an idea note', this.#onScrub);
    if (note.length > MAX_NOTE_SHORT) return refuse(`A note is at most ${MAX_NOTE_SHORT} characters (${note.length} given): two short sentences.`);
    return note;
  }

  #renumber(): void {
    this.#ideas.forEach((i, n) => (i.order = n + 1));
  }

  #save(): Promise<void> {
    const text = `${JSON.stringify({ nextId: this.#nextId, ideas: this.#ideas }, null, 2)}\n`;
    return this.#saves(() => this.#write(this.#file, text));
  }
}

const time = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function toIdea(raw: unknown): Idea | null {
  if (!isRecord(raw) || typeof raw.id !== 'string' || !ID.test(raw.id) || typeof raw.title !== 'string' || raw.title === '') return null;
  if (!isColumn(raw.column) || !isKind(raw.kind)) return null;
  const addedAt = time(raw.addedAt);
  if (addedAt === null) return null;
  const plannedAt = time(raw.plannedAt);
  const taskId = typeof raw.taskId === 'string' && TASK.test(raw.taskId) ? raw.taskId : null;
  return {
    id: raw.id,
    title: raw.title.slice(0, MAX_TITLE),
    note: (typeof raw.note === 'string' ? raw.note : '').slice(0, MAX_NOTE_SHORT),
    kind: raw.kind,
    column: raw.column,
    order: 0,
    repo: toRepo(raw.repo),
    addedBy: raw.addedBy === 'orchestrator' ? 'orchestrator' : 'page',
    addedAt,
    movedAt: time(raw.movedAt),
    // Planned means both: a plan time and the task it made.
    plannedAt: plannedAt !== null && taskId !== null ? plannedAt : null,
    taskId: plannedAt !== null && taskId !== null ? taskId : null,
  };
}
