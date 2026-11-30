import { readFile, readdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { writeAtomically } from './store.ts';

/** A terminal tab attached to a background session, as saved across restarts. */
export interface SavedTab {
  target: string;
  label: string;
}

/** tabs.json could not be read at start. */
export interface TabRecovery {
  /** When the copy that stood in was saved; null when no copy could be read, so no tabs came back. */
  savedAt: number | null;
  /** Where the unreadable tabs.json now lies. */
  setAside: string;
}

export interface TabLoad {
  tabs: SavedTab[];
  /** Set when tabs.json could not be read, whether or not a copy stood in for it. */
  recovered: TabRecovery | null;
}

export interface TabStoreOptions {
  /** tabs.json: the list reattached after a restart. */
  file: string;
  /** Older copies of the list, tabs-<time>.json, newest last by name. */
  dir: string;
  /** How many copies stay; the oldest beyond that are removed. */
  keep?: number;
  now?: () => number;
  /** The server log. */
  log?: (line: string) => void;
}

export const KEEP_COPIES = 10;

const COPY = /^tabs-(\d{4}-\d{2}-\d{2}T\d{2})-(\d{2})-(\d{2})-(\d{3})Z\.json$/;

/** 2026-11-11T09-00-00-000Z: an ISO time a file name can hold, sorting as the time does. */
const stamp = (ms: number) => new Date(ms).toISOString().replace(/[:.]/g, '-');

/** When the copy named `name` was saved; null for a name that is not a copy. */
function copyTime(name: string): number | null {
  const m = COPY.exec(name);
  return m ? Date.parse(`${m[1]}:${m[2]}:${m[3]}.${m[4]}Z`) : null;
}

const reason = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** The list in a saved file, or why it is not one: every entry needs a string target and label. */
export function parseTabs(text: string): SavedTab[] | string {
  let saved: unknown;
  try {
    saved = JSON.parse(text);
  } catch (err) {
    return reason(err);
  }
  if (!Array.isArray(saved)) return 'not a list';
  const tabs: SavedTab[] = [];
  for (const tab of saved) {
    const { target, label } = (tab ?? {}) as { target?: unknown; label?: unknown };
    if (typeof target !== 'string' || typeof label !== 'string') return 'an entry without a target or label';
    tabs.push({ target, label });
  }
  return tabs;
}

/**
 * The terminal tabs saved across restarts. Each save replaces tabs.json whole (a temp file and a
 * rename) and, when the list changed, adds a copy beside it, so one bad tabs.json costs the latest
 * change at most instead of every tab.
 */
export class TabStore {
  readonly #o: Required<TabStoreOptions>;
  /** The newest copy's name and text; undefined until read from disk. */
  #newest: { name: string; text: string } | null | undefined;

  constructor(options: TabStoreOptions) {
    this.#o = { keep: KEEP_COPIES, now: Date.now, log: () => {}, ...options };
  }

  async save(tabs: SavedTab[]): Promise<void> {
    const text = `${JSON.stringify(tabs, null, 2)}\n`;
    await writeAtomically(this.#o.file, text);
    if (this.#newest === undefined) this.#newest = await this.#readNewest();
    if (this.#newest?.text === text) return;
    // Names sort as times; a clock set back must not put the new copy before the old ones.
    const last = this.#newest ? (copyTime(this.#newest.name) ?? 0) : 0;
    const name = `tabs-${stamp(Math.max(this.#o.now(), last + 1))}.json`;
    await writeAtomically(path.join(this.#o.dir, name), text);
    this.#newest = { name, text };
    await this.#prune();
  }

  /** The saved tabs. An unreadable tabs.json is set aside, never deleted, and the newest readable copy used. */
  async load(): Promise<TabLoad> {
    let text: string;
    try {
      text = await readFile(this.#o.file, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { tabs: [], recovered: null };
      return this.#recover(reason(err));
    }
    const tabs = parseTabs(text);
    return typeof tabs === 'string' ? this.#recover(tabs) : { tabs, recovered: null };
  }

  async #recover(problem: string): Promise<TabLoad> {
    const { file, dir, log } = this.#o;
    const base = path.basename(file, '.json');
    const setAside = path.join(path.dirname(file), `${base}.corrupt-${stamp(this.#o.now())}.json`);
    let aside = `set aside as ${path.basename(setAside)}`;
    try {
      await rename(file, setAside);
    } catch (err) {
      aside = `could not be set aside (${reason(err)})`;
    }
    for (const name of (await this.#copies()).reverse()) {
      let tabs: SavedTab[] | string;
      try {
        tabs = parseTabs(await readFile(path.join(dir, name), 'utf8'));
      } catch (err) {
        tabs = reason(err);
      }
      if (typeof tabs === 'string') {
        log(`Tab copy ${name} cannot be read either (${tabs}); trying an older one.`);
        continue;
      }
      const savedAt = copyTime(name)!;
      log(
        `${path.basename(file)} could not be read (${problem}); ${aside}. ` +
          `Restored ${tabs.length === 1 ? '1 tab' : `${tabs.length} tabs`} from the copy saved at ${new Date(savedAt).toISOString()} (${name}).`,
      );
      return { tabs, recovered: { savedAt, setAside } };
    }
    log(`${path.basename(file)} could not be read (${problem}); ${aside}. No readable copy in ${dir}, so no tabs are restored.`);
    return { tabs: [], recovered: { savedAt: null, setAside } };
  }

  /** Copy names, oldest first. */
  async #copies(): Promise<string[]> {
    const names = await readdir(this.#o.dir).catch(() => [] as string[]);
    return names.filter((name) => COPY.test(name)).sort();
  }

  async #readNewest(): Promise<{ name: string; text: string } | null> {
    const name = (await this.#copies()).at(-1);
    if (!name) return null;
    const text = await readFile(path.join(this.#o.dir, name), 'utf8').catch(() => '');
    return { name, text };
  }

  async #prune(): Promise<void> {
    const names = await this.#copies();
    for (const name of names.slice(0, Math.max(0, names.length - this.#o.keep))) {
      await rm(path.join(this.#o.dir, name), { force: true });
    }
  }
}

/**
 * Reattaches the saved tabs whose sessions still run. A tab that does not open goes to the log and the
 * others still open: one session's terminal failing to start must not cost the rest their tabs.
 */
export function reattachTabs(
  tabs: SavedTab[],
  running: (target: string) => boolean,
  open: (tab: SavedTab) => { error: string } | object,
  log: (line: string) => void,
): void {
  for (const tab of tabs) {
    if (!running(tab.target)) continue;
    let problem: string | null;
    try {
      const opened = open(tab);
      problem = 'error' in opened ? opened.error : null;
    } catch (err) {
      problem = reason(err);
    }
    if (problem !== null) log(`Tab ${tab.label} (${tab.target}) was not reattached: ${problem}`);
  }
}
