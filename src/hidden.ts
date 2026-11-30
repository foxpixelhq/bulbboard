import { readFile } from 'node:fs/promises';
import { isRecord } from './parsers/errors.ts';
import { serial } from './serial.ts';
import { type Write, writeAtomically } from './store.ts';

const MAX_HIDDEN = 500;

const isRepoPath = (value: unknown): value is string =>
  typeof value === 'string' && value.startsWith('/') && value.length <= 400 && !/[\x00-\x1f\x7f]/.test(value);

/**
 * Repos hidden from the page, by full path. The page's board and repo list leave them out, and their
 * packages are not checked. They are still scanned, their sessions still count and still need you, and
 * the CLI lists them as before.
 */
export class HiddenRepos {
  #file: string;
  #paths: string[] = [];
  #write: Write;
  /** Saves one at a time, each with the list as it is then, so an older list never lands last. */
  #saves = serial();

  private constructor(file: string, write: Write) {
    this.#file = file;
    this.#write = write;
  }

  static async load(file: string, write: Write = writeAtomically): Promise<HiddenRepos> {
    const store = new HiddenRepos(file, write);
    try {
      const raw: unknown = JSON.parse(await readFile(file, 'utf8'));
      // An entry that is not a full path is dropped; it could not name a scanned repo.
      if (isRecord(raw) && Array.isArray(raw.repos)) store.#paths = [...new Set(raw.repos.filter(isRepoPath))].slice(0, MAX_HIDDEN);
    } catch {
      // Nothing hidden yet.
    }
    return store;
  }

  list(): string[] {
    return [...this.#paths];
  }

  has(repoPath: string): boolean {
    return this.#paths.includes(repoPath);
  }

  async hide(repoPath: unknown): Promise<{ ok: true } | { error: string }> {
    if (!isRepoPath(repoPath)) return { error: 'Name a repo by its full path.' };
    if (this.#paths.includes(repoPath)) return { ok: true };
    if (this.#paths.length >= MAX_HIDDEN) return { error: `${MAX_HIDDEN} repos are hidden already. Show some again first.` };
    this.#paths = [...this.#paths, repoPath].sort();
    await this.#save();
    return { ok: true };
  }

  /** False when the repo was not hidden. */
  async show(repoPath: string): Promise<boolean> {
    if (!this.#paths.includes(repoPath)) return false;
    this.#paths = this.#paths.filter((p) => p !== repoPath);
    await this.#save();
    return true;
  }

  #save(): Promise<void> {
    return this.#saves(() => this.#write(this.#file, `${JSON.stringify({ repos: this.#paths }, null, 2)}\n`));
  }
}
