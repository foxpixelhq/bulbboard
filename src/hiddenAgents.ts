import { readFile } from 'node:fs/promises';
import { isRecord } from './parsers/errors.ts';
import { serial } from './serial.ts';
import { type Write, writeAtomically } from './store.ts';

const MAX_HIDDEN = 500;
const MAX_NAME = 100;

export type HideKind = 'agents' | 'skills';
export interface HiddenNames {
  agents: string[];
  skills: string[];
}

const KINDS: readonly HideKind[] = ['agents', 'skills'];
const isKind = (value: unknown): value is HideKind => value === 'agents' || value === 'skills';
/** A name as a transcript gives it: short, one word, no path separators or control characters. */
const isName = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= MAX_NAME && !/[\s/\\\x00-\x1f\x7f]/.test(value);

/**
 * Names hidden from the Agents section: the ones transcripts used that no file on this Mac defines, so
 * there is nothing to delete and nothing to tell the page apart by but the name. Only the page's view
 * changes: the CLI lists them as before, and a name that gets a definition shows again (the page only
 * leaves out rows without one). Kept in its own file beside hidden.json, which holds repos.
 */
export class HiddenAgentNames {
  #file: string;
  #names: HiddenNames = { agents: [], skills: [] };
  #write: Write;
  /** Saves one at a time, each with the lists as they are then, so an older list never lands last. */
  #saves = serial();

  private constructor(file: string, write: Write) {
    this.#file = file;
    this.#write = write;
  }

  static async load(file: string, write: Write = writeAtomically): Promise<HiddenAgentNames> {
    const store = new HiddenAgentNames(file, write);
    try {
      const raw: unknown = JSON.parse(await readFile(file, 'utf8'));
      if (isRecord(raw)) {
        for (const kind of KINDS) {
          const list = raw[kind];
          // An entry that is no usable name is dropped; it could not name a row.
          if (Array.isArray(list)) store.#names[kind] = [...new Set(list.filter(isName))].slice(0, MAX_HIDDEN);
        }
      }
    } catch {
      // Nothing hidden yet.
    }
    return store;
  }

  list(): HiddenNames {
    return { agents: [...this.#names.agents], skills: [...this.#names.skills] };
  }

  has(kind: HideKind, name: string): boolean {
    return this.#names[kind].includes(name);
  }

  /** Hides all the names or none: one that is unusable, or too many of them, refuses the whole call. */
  async hide(kind: unknown, names: unknown): Promise<{ ok: true; added: number } | { error: string }> {
    if (!isKind(kind)) return { error: 'Name agents or skills.' };
    if (!Array.isArray(names) || !names.every(isName)) return { error: 'Name each one by its name: one word of at most 100 characters.' };
    const fresh = [...new Set(names)].filter((n) => !this.#names[kind].includes(n));
    if (fresh.length === 0) return { ok: true, added: 0 };
    if (this.#names[kind].length + fresh.length > MAX_HIDDEN) return { error: `${MAX_HIDDEN} ${kind} are hidden already. Show some again first.` };
    this.#names[kind] = [...this.#names[kind], ...fresh].sort();
    try {
      await this.#save();
    } catch (err) {
      // Not on disk: not hidden here either, and only this call's names go, never another's.
      this.#names[kind] = this.#names[kind].filter((n) => !fresh.includes(n));
      throw err;
    }
    return { ok: true, added: fresh.length };
  }

  /** How many were shown again; with no names, every name of the kind. */
  async show(kind: HideKind, names?: string[]): Promise<number> {
    const gone = names ? this.#names[kind].filter((n) => names.includes(n)) : this.#names[kind];
    if (gone.length === 0) return 0;
    this.#names[kind] = this.#names[kind].filter((n) => !gone.includes(n));
    try {
      await this.#save();
    } catch (err) {
      this.#names[kind] = [...new Set([...this.#names[kind], ...gone])].sort();
      throw err;
    }
    return gone.length;
  }

  #save(): Promise<void> {
    return this.#saves(() => this.#write(this.#file, `${JSON.stringify(this.#names, null, 2)}\n`));
  }
}
