// A layer outside the session. The worker's hooks refuse its writes to Claude Code's configuration, but they
// read shell commands and do not follow every program (a python or node file writes what it likes): they are not a
// boundary. So the server compares what Claude Code loads with what the person last saw, at every start and resume
// of a worker: the mods it can load (src/mods.ts, the worker's worktree included) and a hash of Claude Code's
// configuration files (settings, CLAUDE.md, installed plugins, the skills and dev-mods folders, and in each tree the
// .claude settings). A change shows on Health, and no worker is started or resumed until the person acknowledges it
// there: a start is held too, before anything of the worker runs, and the refusal goes back to whoever started it.
//
// Each place has its own readings: the main checkout's files under its path, a linked worktree's under the worktree's
// own, since that is what Claude Code loads there, and one key never takes two readings (a gitignored settings.local.json
// is in the main checkout and not in its worktree, and both are no change). A worktree not seen before counts as its main
// checkout holds it, so one that holds a setting or a mod the main checkout does not is a change. A file that cannot be
// read (not one that is not there) is left out of the comparison. The first reading, when nothing was seen yet, is taken
// as seen.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { lstat, readFile, readdir, readlink, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { claudeConfigDir } from './claudeConfig.ts';
import { gitTreeAt } from './gitTree.ts';
import { GIT_COMMAND_KEYS, GIT_UNSURE_KEYS } from './outwardCommand.ts';
import type { HealthTile } from './healthTile.ts';
import { type ModsInputs, readMods } from './mods.ts';
import { type Write, writeAtomically } from './store.ts';

/** What Claude Code would load: each file's hash ('-' when it is not there), and each mod as `name, where`. */
export interface ConfigPrint {
  files: Record<string, string>;
  mods: string[];
  /** The main checkouts it covers. */
  repos: string[];
  /**
   * The mods of `mods` that only a linked worktree holds (written as its main checkout's), each with the worktrees that
   * hold it. A session that does not read one of those worktrees does not see the mod, so its absence there is no change;
   * kept with what the person saw. Absent in a record kept before this.
   */
  worktreeMods?: Record<string, string[]>;
  /** The linked worktrees this reading covers. Only in a reading; not kept. */
  trees?: string[];
  /** What this reading left out, marked or cannot tell (Notes). Only in a reading; not kept. */
  left?: string[];
  marked?: string[];
  held?: string[];
}

/** A change since the person last saw it, as Health lists it. */
export interface ConfigChange {
  /** The worker the check ran for, and whether it was a start or a resume. */
  who: string;
  at: number;
  /** One line per file or mod that changed. */
  lines: string[];
}

const hashOf = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 32);

/** Whether a read failed because there is nothing there (not because it could not be read). */
const nothingThere = (err: unknown) => ['ENOENT', 'ENOTDIR'].includes((err as NodeJS.ErrnoException).code ?? '');

/** The code of an error as it is logged: its `code` (EACCES, EMFILE…), 'timeout' for a program killed at its limit, else its name. */
const codeOf = (err: unknown): string => {
  const e = err as { code?: unknown; killed?: unknown } | null;
  if (e?.killed === true) return 'timeout';
  return typeof e?.code === 'string' || typeof e?.code === 'number' ? String(e.code) : err instanceof Error ? err.name : 'unknown error';
};

/**
 * Errors that say nothing lasting about a file (no free file handles, a busy disk): what they hit is left out of the
 * comparison. Any other (EACCES, ELOOP…) is how the file is, and a folder records it as an entry of its own.
 */
const TRANSIENT = new Set(['EMFILE', 'ENFILE', 'EAGAIN', 'EBUSY', 'EINTR', 'ETIMEDOUT', 'EIO', 'ENOMEM']);

/**
 * What a reading left out or marked, for the log and for Health (not kept with what the person saw): `left` the keys
 * that could not be read and are out of the comparison, `marked` the entries of a folder recorded as unreadable in its
 * hash, `held` the lines of what cannot be told at all (a `git config` that did not answer), which hold the start.
 */
interface Notes {
  left: string[];
  marked: string[];
  held: string[];
}
const newNotes = (): Notes => ({ left: [], marked: [], held: [] });

/** A file's content as one hash ('-' when it is not there), or the error that kept it from being read. */
async function readHash(file: string): Promise<{ hash: string } | { err: unknown }> {
  try {
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
    return { hash: hash.digest('hex').slice(0, 32) };
  } catch (err) {
    return nothingThere(err) ? { hash: '-' } : { err };
  }
}

/**
 * A file's content as one hash, read as a stream so a large file costs no memory; '-' when it is not there (ENOENT,
 * ENOTDIR); null when it could not be read (EACCES, EMFILE, a timeout): that says nothing about its content, so it is
 * never taken for a file that is gone, and it is noted in `notes`.
 */
async function fileHash(file: string, notes: Notes = newNotes()): Promise<string | null> {
  const read = await readHash(file);
  if ('hash' in read) return read.hash;
  notes.left.push(`${file} (${codeOf(read.err)})`);
  return null;
}

/** The most files of one folder that are compared; a folder with more always counts as changed. */
export const MAX_FILES = 10_000;
/** The hash of a folder with more than MAX_FILES files: never taken as seen, so it always shows (configChanges). */
export const TOO_MANY = 'too-many';

/**
 * A folder as one hash: every file under it by its path and its content. A link counts by its target's path and by
 * what it holds, followed once (a loop counts as a loop). Content, not times: a worktree that holds what its main
 * checkout holds hashes the same. TOO_MANY past MAX_FILES; '-' when the folder is not there.
 *
 * One entry that cannot be read never hides the rest of the folder: a script can chmod or link inside it, and every
 * real change next to that entry must still show. A permanent error (EACCES, a link that loops) is recorded as an entry of
 * its own, `<path> unreadable <code>`, so it hashes the same at every check and shows once when it appears; a link whose
 * target cannot be followed (ELOOP) is the link itself, already recorded by its target. Only the folder itself, when it
 * cannot be read, or a transient error (TRANSIENT) leaves the whole key out (null), noted in `notes`.
 *
 * `claudeSkills`: Claude Code's own skills folder, whose sync keeps books of its own that change without any skill
 * changing (`.last-complete-round`, and `lastUpdated` in each `synced/<id>/manifest.json`): the books are left out, the
 * skills under it count as any other.
 */
async function folderHash(dir: string, notes: Notes = newNotes(), claudeSkills = false): Promise<string | null> {
  const parts: string[] = [];
  const walked = new Set<string>();
  let files = 0;
  let transient = false;
  /** An entry that could not be read: recorded in the hash, or the key left out when the error is a passing one. */
  const mark = (full: string, r: string, err: unknown) => {
    const code = codeOf(err);
    if (TRANSIENT.has(code)) transient = true;
    else parts.push(`${r} unreadable ${code}`);
    (TRANSIENT.has(code) ? notes.left : notes.marked).push(`${full} (${code})`);
  };
  const walk = async (at: string, rel: string): Promise<boolean | 'unreadable'> => {
    const real = await realpath(at).catch(() => at);
    if (walked.has(real)) {
      parts.push(`${rel} loops`);
      return true;
    }
    walked.add(real);
    let names: string[];
    try {
      names = (await readdir(at)).sort();
    } catch (err) {
      if (nothingThere(err)) return true;
      if (rel === '') return 'unreadable';
      mark(at, rel, err);
      return true;
    }
    for (const name of names) {
      const full = path.join(at, name);
      const r = rel ? `${rel}/${name}` : name;
      if (claudeSkills && name === '.last-complete-round') continue;
      const link = await lstat(full).then((s) => s.isSymbolicLink(), () => false);
      if (link) parts.push(`${r} -> ${await readlink(full).catch(() => '?')}`);
      let info;
      try {
        info = await stat(full);
      } catch (err) {
        // Gone, a link to nothing, or a link that loops (the link itself is recorded above): nothing more to say.
        if (nothingThere(err) || (link && codeOf(err) === 'ELOOP')) continue;
        mark(full, r, err);
        continue;
      }
      if (info.isDirectory()) {
        const inner = await walk(full, r);
        if (inner === false) return false;
        if (inner === 'unreadable') return 'unreadable';
      } else if (info.isFile()) {
        files += 1;
        if (files > MAX_FILES) return false;
        const read = claudeSkills && /^synced\/[^/]+\/manifest\.json$/.test(r) ? await manifestHash(full) : await readHash(full);
        if ('hash' in read) parts.push(`${r} ${read.hash}`);
        else mark(full, r, read.err);
      }
    }
    return true;
  };
  let failure: unknown = null;
  const here = await stat(dir).then(
    (s) => (s.isDirectory() ? 'folder' : 'none'),
    (err: unknown) => {
      failure = err;
      return nothingThere(err) ? 'none' : 'unreadable';
    },
  );
  if (here === 'none') return '-';
  const walked1 = here === 'unreadable' ? 'unreadable' : await walk(dir, '');
  if (walked1 === 'unreadable') {
    notes.left.push(`${dir} (${codeOf(failure ?? { code: 'EACCES' })})`);
    return null;
  }
  if (walked1 === false) return TOO_MANY;
  return transient ? null : hashOf(parts.join('\n'));
}

/**
 * The hash of a skills-sync manifest without its `lastUpdated`, which Claude Code rewrites at every sync round: the
 * skills it lists (their ids, names, descriptions, update times) count. A file that is not a JSON object counts whole.
 */
async function manifestHash(file: string): Promise<{ hash: string } | { err: unknown }> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (err) {
    return nothingThere(err) ? { hash: '-' } : { err };
  }
  try {
    const manifest: unknown = JSON.parse(text);
    if (typeof manifest === 'object' && manifest !== null && !Array.isArray(manifest)) {
      const { lastUpdated: _dropped, ...rest } = manifest as Record<string, unknown>;
      return { hash: hashOf(JSON.stringify(rest)) };
    }
  } catch {
    // Not JSON: counts whole, below.
  }
  return { hash: hashOf(text) };
}

const runFile = promisify(execFile);

/**
 * A repo's git config as one hash of only the keys git runs as a command or that bring in more config, hooks or
 * transports (the shell hook's own lists, src/outwardCommand.ts), and aliases (one that starts with `!` runs a shell
 * command when it is used), as git reads them: a branch's tracking keys or a remote's address change nothing. A file
 * git cannot read or run (an error of its own: a broken file, an output over the limit, git not found) counts whole; '-'
 * when it is not there; null when the file could not be read. When git does not answer in time (a busy Mac) it is asked
 * once more with a longer limit; when it still does not, the start is held (`notes.held`, which Health shows with its
 * cause) instead of going on with no reading of the file: a `core.hooksPath` or an alias written meanwhile would not show.
 */
async function gitConfigHash(file: string, limits: GitLimits, notes: Notes): Promise<string | null> {
  const whole = await fileHash(file, notes);
  if (whole === '-' || whole === null) return whole;
  const list = (timeout: number) => runFile('git', ['config', '--file', file, '--null', '--list'], { timeout, maxBuffer: 4 * 1024 * 1024 });
  const timedOut = (err: unknown) => (err as { killed?: unknown }).killed === true;
  let stdout: string;
  try {
    stdout = (await list(limits.first)).stdout;
  } catch (err) {
    if (!timedOut(err)) return `whole-${whole}`;
    try {
      stdout = (await list(limits.retry)).stdout;
    } catch (again) {
      if (!timedOut(again)) return `whole-${whole}`;
      const repo = path.basename(path.dirname(file)) === '.git' ? path.dirname(path.dirname(file)) : path.dirname(file);
      notes.held.push(`git config of ${repo} did not answer in time`);
      notes.left.push(`${file} (timeout)`);
      return null;
    }
  }
  const kept = stdout.split('\0').filter((entry) => {
    const key = entry.split('\n', 1)[0]!;
    return GIT_COMMAND_KEYS.test(key) || GIT_UNSURE_KEYS.test(key) || key.startsWith('alias.');
  });
  return hashOf(`keys\n${kept.join('\0')}`);
}

/** How long `git config` may take, and how long on the one retry after it did not answer. */
interface GitLimits {
  first: number;
  retry: number;
}

/** The files of Claude Code's own folder that every session reads. */
const CONFIG_FILES = ['settings.json', 'settings.local.json', 'CLAUDE.md', path.join('plugins', 'installed_plugins.json')];
/** The folders whose content counts: a skill, an agent, a command or a mod written there loads in later sessions. */
const CONFIG_FOLDERS = ['skills', 'dev-mods', 'agents', 'commands'];
/** A tree's own Claude Code files, and the folders whose content counts. */
const TREE_FILES = [path.join('.claude', 'settings.json'), path.join('.claude', 'settings.local.json'), '.mcp.json'];
const TREE_FOLDERS = ['skills', 'plugins', 'agents', 'commands'].map((d) => path.join('.claude', d));

/** The main checkout of `top` when it is a linked worktree; null for any other folder. */
function mainOfWorktree(top: string): string | null {
  const tree = gitTreeAt(top);
  return tree?.linked && path.basename(tree.common) === '.git' ? path.dirname(tree.common) : null;
}

/** The main checkout of a linked worktree `top`, or `top` itself. */
function mainOf(top: string): string {
  return mainOfWorktree(top) ?? gitTreeAt(top)?.top ?? top;
}

export interface WatchInputs extends Omit<ModsInputs, 'repos'> {
  /** The repos Bulbboard knows, whose mods load in every session there. */
  repos: () => readonly string[];
  /** How long `git config` may take for a repo's git config, and on its one retry; left out: 2 s and 10 s. Tests set them. */
  gitConfigMs?: GitLimits;
  /**
   * A line for server.log, one per check that left anything out of the comparison: each key that could not be read (not
   * one that is not there) with its error code, and each entry of a folder recorded as unreadable.
   */
  problem?: (line: string) => void;
}

/**
 * What Claude Code would load for a session in each of `trees` (worktrees or checkouts) and in the repos Bulbboard
 * knows. A linked worktree is read as itself, its files under its own path, and its main checkout is read as itself
 * too, so a key is only ever read from one place (a gitignored settings.local.json that the main checkout has and its
 * worktree has not must not read as both). A mod only a worktree holds is written as its main checkout's.
 */
export async function configPrint(inputs: WatchInputs, trees: readonly string[] = []): Promise<ConfigPrint> {
  const config = claudeConfigDir(inputs.env, inputs.home);
  const files: Record<string, string> = {};
  /** A file that could not be read is left out: it is neither a change nor taken as seen (fileHash). */
  const keep = (key: string, hash: string | null) => {
    if (hash !== null) files[key] = hash;
  };
  const notes = newNotes();
  for (const f of CONFIG_FILES) keep(path.join(config, f), await fileHash(path.join(config, f), notes));
  for (const d of CONFIG_FOLDERS) keep(`${path.join(config, d)}/`, await folderHash(path.join(config, d), notes, d === 'skills'));
  // Each folder read as itself, with its main checkout when it is a linked worktree (null for any other).
  const places = new Map<string, string | null>();
  for (const t of new Set([...inputs.repos(), ...trees])) {
    const top = path.resolve(t);
    const main = mainOfWorktree(top);
    places.set(top, main);
    if (main !== null && !places.has(main)) places.set(main, null);
  }
  for (const [top, main] of places) {
    const at = main === null ? mainOf(top) : top;
    for (const f of TREE_FILES) keep(path.join(at, f), await fileHash(path.join(top, f), notes));
    for (const d of TREE_FOLDERS) keep(`${path.join(at, d)}/`, await folderHash(path.join(top, d), notes));
    // The repo's git hooks and config, which run in every later git command there, the person's included.
    const common = gitTreeAt(top)?.common;
    if (common) {
      keep(`${path.join(common, 'hooks')}/`, await folderHash(path.join(common, 'hooks'), notes));
      keep(path.join(common, 'config'), await gitConfigHash(path.join(common, 'config'), inputs.gitConfigMs ?? { first: 2_000, retry: 10_000 }, notes));
    }
  }
  const note = await readMods({ ...inputs, repos: [...places.keys()] });
  // A mod's place is shown with ~ (src/mods.ts): the worktree's is put back as its main checkout's under either spelling.
  const tilde = tildeIn(inputs.home);
  const worktrees = [...places].filter((p): p is [string, string] => p[1] !== null);
  const asMain = (text: string) => worktrees.reduce((t, [top, main]) => t.split(top).join(main).split(tilde(top)).join(tilde(main)), text);
  const found = (note?.mods ?? []).map((m) => `${m.name}, ${m.where}`);
  const mods = [...new Set(found.map(asMain))].sort();
  const elsewhere = new Set(found.filter((m) => asMain(m) === m));
  const repos = [...new Set([...places].map(([top, main]) => main ?? mainOf(top)))].sort();
  // Each mod only a worktree holds, with the worktrees that hold it.
  const worktreeMods: Record<string, string[]> = {};
  for (const raw of found) {
    const mod = asMain(raw);
    if (mod === raw || elsewhere.has(mod)) continue;
    const holders = worktrees.filter(([top]) => raw.includes(top) || raw.includes(tilde(top))).map(([top]) => top);
    worktreeMods[mod] = [...new Set([...(worktreeMods[mod] ?? []), ...holders])].sort();
  }
  const dedupe = (list: string[]) => [...new Set(list)];
  return { files, mods, repos, worktreeMods, trees: worktrees.map(([top]) => top).sort(), left: dedupe(notes.left), marked: dedupe(notes.marked), held: dedupe(notes.held) };
}

const tildeIn = (home: string) => (p: string) => (p.startsWith(`${home}${path.sep}`) ? `~/${path.relative(home, p).split(path.sep).join('/')}` : p);

/**
 * What changed from `seen` to `now`: a line per file whose hash differs and per mod added or gone. A folder too big to
 * compare always shows when `always(folder)` holds (Claude Code's own folder and the worker's repos); in another repo it
 * counts as any other hash.
 */
export function configChanges(seen: ConfigPrint, now: ConfigPrint, always: (file: string) => boolean = () => true, trees: readonly string[] = []): string[] {
  const lines: string[] = [];
  for (const [file, hash] of Object.entries(now.files)) {
    const before = seen.files[file];
    if (hash === TOO_MANY && always(file)) {
      lines.push(`${file} holds more than ${MAX_FILES} files, too many to compare`);
      continue;
    }
    if (before === undefined || before === hash) continue;
    lines.push(`${file} ${before === '-' ? 'was added' : hash === '-' ? 'was removed' : 'changed'}`);
  }
  for (const mod of now.mods) if (!seen.mods.includes(mod)) lines.push(`mod ${mod} is new`);
  // A mod only a worktree held is in the reading of a session that reads that worktree alone (`trees`): a session
  // elsewhere does not see it, so it is not gone there, but gone for one that reads the worktree.
  for (const mod of seen.mods) {
    if (now.mods.includes(mod)) continue;
    const holders = seen.worktreeMods?.[mod];
    if (holders !== undefined && !holders.some((top) => trees.includes(top))) continue;
    lines.push(`mod ${mod} is gone`);
  }
  return lines;
}

/** The person's last seen reading, kept in Bulbboard's data folder, and the change Health shows. */
export class ConfigWatch {
  #file: string;
  #inputs: WatchInputs;
  #write: Write;
  #now: () => number;
  #seen: ConfigPrint | null = null;
  #pending: ConfigChange | null = null;
  /** What Health shows: the readings that found the changes waiting, which become what the person saw on acknowledge. */
  #shown: ConfigPrint | null = null;
  /** Why the record of what the person saw is not to be trusted (missing after earlier runs, or not in its shape); null when it is. */
  #lost: string | null = null;
  #earlierRuns: () => boolean;

  /** `earlierRuns`: whether Bulbboard ran workers before, so a missing record was lost, not never made. */
  constructor(file: string, inputs: WatchInputs, o: { write?: Write; now?: () => number; earlierRuns?: () => boolean } = {}) {
    this.#file = file;
    this.#inputs = inputs;
    this.#write = o.write ?? writeAtomically;
    this.#now = o.now ?? Date.now;
    this.#earlierRuns = o.earlierRuns ?? (() => false);
  }

  /**
   * Reads what the person saw last. On a first run ever, a missing file is a first reading, taken as seen. After earlier
   * runs, a missing or unreadable one fails closed: everything counts as changed until the person acknowledges it.
   */
  async load(): Promise<void> {
    let text: string | null = null;
    try {
      text = await readFile(this.#file, 'utf8');
    } catch {
      if (this.#earlierRuns()) this.#lost = `the record of what you last saw (${path.basename(this.#file)}) is missing, so all of it counts as new`;
      return;
    }
    try {
      const raw = JSON.parse(text) as Partial<ConfigPrint>;
      const strings = (v: unknown) => (Array.isArray(v) && v.every((x) => typeof x === 'string') ? (v as string[]) : null);
      const files = raw && typeof raw.files === 'object' && raw.files !== null && !Array.isArray(raw.files) && Object.values(raw.files).every((h) => typeof h === 'string') ? (raw.files as Record<string, string>) : null;
      const mods = strings(raw?.mods);
      const repos = strings(raw?.repos ?? []);
      // The mods only a worktree holds, with their worktrees; any other shape (one that never shipped) counts as none.
      const wm = raw?.worktreeMods as unknown;
      const worktreeMods: Record<string, string[]> = {};
      if (typeof wm === 'object' && wm !== null && !Array.isArray(wm)) for (const [mod, tops] of Object.entries(wm)) if (strings(tops)) worktreeMods[mod] = tops as string[];
      if (!files || !mods || !repos) throw new Error('not in its shape');
      this.#seen = { files, mods, repos, worktreeMods };
    } catch {
      this.#lost = `the record of what you last saw (${path.basename(this.#file)}) cannot be read, so all of it counts as new`;
    }
  }

  /** The change waiting for the person on Health; null when none. */
  pending(): ConfigChange | null {
    return this.#pending;
  }

  /**
   * Compares what a worker in `trees` would load with what the person saw. New files and repos are taken as seen
   * as their main checkout holds them. The changes, also kept for Health; empty when nothing changed.
   */
  async check(who: string, trees: readonly string[]): Promise<string[]> {
    const now = await configPrint(this.#inputs, trees);
    // One line per check for all that was left out or recorded as unreadable, so the cause is on record (server.log).
    if (this.#inputs.problem && (now.left?.length || now.marked?.length)) {
      const parts = [
        ...(now.left?.length ? [`left out of the comparison, not readable (what you last saw of it stays): ${now.left.join(', ')}`] : []),
        ...(now.marked?.length ? [`entries of a folder recorded as unreadable in its hash: ${now.marked.join(', ')}`] : []),
      ];
      this.#inputs.problem(`${who}: ${parts.join('; ')}`);
    }
    const mains = trees.map((t) => mainOf(path.resolve(t)));
    // A file or repo not seen before counts as its main checkout holds it now, never as the worktree does; the first
    // reading of all takes Claude Code's own folder as it is. Read again only when there is such a file or repo, and
    // only when a tree is a worktree: else the reading above is the main checkouts' already.
    const before = this.#seen;
    const unseen = before === null || now.repos.some((r) => !before.repos.includes(r)) || Object.keys(now.files).some((f) => before.files[f] === undefined);
    const base = !unseen ? null : mains.every((m, i) => m === path.resolve(trees[i]!)) ? now : await configPrint(this.#inputs, mains);
    const first = this.#seen === null;
    const seen = (this.#seen ??= { files: {}, mods: [...(base?.mods ?? [])], repos: [], worktreeMods: {} });
    const fresh = (base?.repos ?? []).filter((r) => !seen.repos.includes(r));
    let added = first || fresh.length > 0;
    for (const [file, hash] of Object.entries(base?.files ?? {})) {
      if (seen.files[file] === undefined) {
        seen.files[file] = hash;
        added = true;
      }
    }
    // A linked worktree's own files are kept under its own path, and one not seen before counts as its main checkout holds
    // it now (a worktree that holds more than its main checkout is a change); a file it lacks counts as absent, since a
    // worktree has no gitignored file of its main checkout and loads none (what it gains later shows as added). When the
    // main checkout's reading of it is missing (it could not be read), it counts as absent too, never as the worktree's own.
    for (const top of trees.map((t) => path.resolve(t))) {
      const main = mainOfWorktree(top);
      if (main === null) continue;
      for (const [file, hash] of Object.entries(now.files)) {
        if (!file.startsWith(`${top}${path.sep}`) || seen.files[file] !== undefined) continue;
        seen.files[file] = hash === '-' ? '-' : (base?.files[`${main}${file.slice(top.length)}`] ?? '-');
        added = true;
      }
    }
    const tilde = tildeIn(this.#inputs.home);
    for (const mod of base?.mods ?? []) if (!seen.mods.includes(mod) && fresh.some((r) => mod.includes(r) || mod.includes(tilde(r)))) seen.mods.push(mod);
    seen.repos.push(...fresh);
    // Not saved while the record is lost: what is there now must not become what the person saw without them.
    if (added && !this.#lost) await this.#save();
    // A folder too big to compare holds only the workers it is theirs: in Claude Code's own folder, or in their repos.
    const theirs = [claudeConfigDir(this.#inputs.env, this.#inputs.home), ...mains, ...trees.map((t) => path.resolve(t)), ...trees.map((t) => gitTreeAt(path.resolve(t))?.common).filter((c): c is string => typeof c === 'string')];
    const always = (file: string) => theirs.some((t) => file === t || file.startsWith(`${t}${path.sep}`));
    // What cannot be told at all (a `git config` that did not answer) holds the start with its cause, like a folder too big.
    const lines = [...(this.#lost ? [this.#lost] : []), ...configChanges(seen, now, always, trees.map((t) => path.resolve(t))), ...(now.held ?? [])];
    if (lines.length > 0) {
      this.#pending = { who, at: this.#now(), lines: [...new Set([...(this.#pending?.lines ?? []), ...lines])] };
      const shown = this.#shown;
      this.#shown = shown
        ? {
            files: { ...shown.files, ...now.files },
            mods: [...new Set([...shown.mods, ...now.mods])].sort(),
            repos: [...new Set([...shown.repos, ...now.repos])].sort(),
            worktreeMods: { ...shown.worktreeMods, ...now.worktreeMods },
            trees: [...new Set([...(shown.trees ?? []), ...(now.trees ?? [])])].sort(),
          }
        : now;
    }
    return lines;
  }

  /**
   * The person saw it: the readings Health showed become what they saw, never a reading made after (a change made
   * between the two shows at the next check). The lines acknowledged.
   */
  async acknowledge(): Promise<number> {
    const shown = this.#pending?.lines.length ?? 0;
    const seen = this.#seen;
    if (this.#shown) {
      // The mods only a worktree holds that the person has seen stay seen, with the worktrees that hold them: one a reading
      // of that worktree no longer finds is gone from it, and one a reading finds outside a worktree too is no worktree's.
      const shown = this.#shown;
      const worktreeMods: Record<string, string[]> = {};
      for (const mod of new Set([...Object.keys(seen?.worktreeMods ?? {}), ...Object.keys(shown.worktreeMods ?? {})])) {
        if (shown.mods.includes(mod) && !(mod in (shown.worktreeMods ?? {}))) continue;
        const holders = [...new Set([...(seen?.worktreeMods?.[mod] ?? []), ...(shown.worktreeMods?.[mod] ?? [])])];
        const left = shown.mods.includes(mod) ? holders : holders.filter((top) => !(shown.trees ?? []).includes(top));
        if (left.length > 0) worktreeMods[mod] = left.sort();
      }
      const mods = [...new Set([...shown.mods, ...Object.keys(worktreeMods)])].sort();
      this.#seen = { files: { ...seen?.files, ...shown.files }, mods, repos: [...new Set([...(seen?.repos ?? []), ...shown.repos])].sort(), worktreeMods };
    }
    this.#pending = null;
    this.#shown = null;
    this.#lost = null;
    if (this.#seen) await this.#save();
    return shown;
  }

  /**
   * Drops what was kept for a worktree that is gone, so the record does not grow with every worktree for good and a path
   * that a later worktree takes is not compared with an old one: the keys of its own files, and the mods only it held (a
   * removed worktree's mod is not a change anyone could see). A worktree is gone when its folder is not a git tree any
   * more; a main checkout a record names (`repos`) is never dropped.
   */
  #prune(): void {
    const seen = this.#seen;
    if (!seen) return;
    const mains = new Set(seen.repos);
    const alive = new Map<string, boolean>();
    const exists = (root: string) => mains.has(root) || (alive.get(root) ?? alive.set(root, existsSync(root) && gitTreeAt(root) !== null).get(root)!);
    const suffixes = [...TREE_FILES.map((f) => `${path.sep}${f}`), ...TREE_FOLDERS.map((d) => `${path.sep}${d}/`)];
    const config = claudeConfigDir(this.#inputs.env, this.#inputs.home);
    for (const key of Object.keys(seen.files)) {
      // Claude Code's own folder (`~/.claude/settings.json` ends like a tree's) is never a worktree's.
      if (key.startsWith(`${config}${path.sep}`)) continue;
      const suffix = suffixes.find((s) => key.endsWith(s));
      if (suffix !== undefined && !exists(key.slice(0, key.length - suffix.length))) delete seen.files[key];
    }
    for (const [mod, tops] of Object.entries(seen.worktreeMods ?? {})) {
      const left = tops.filter(exists);
      if (left.length === tops.length) continue;
      if (left.length > 0) seen.worktreeMods![mod] = left;
      else {
        delete seen.worktreeMods![mod];
        seen.mods = seen.mods.filter((m) => m !== mod);
      }
    }
  }

  async #save(): Promise<void> {
    this.#prune();
    await this.#write(this.#file, `${JSON.stringify(this.#seen, null, 1)}\n`);
  }
}

/** Health's tile for a change waiting for the person, with the button that acknowledges it; null when none waits. */
export function configTile(change: ConfigChange | null): HealthTile | null {
  if (!change) return null;
  return {
    tone: 'bad',
    title: "Claude Code's configuration changed",
    word: 'needs you',
    cause: 'Workers are not started or resumed until you look at it.',
    fix: `${change.lines.join('; ')} (found when ${change.who} started or resumed). A worker's hooks refuse its own writes there, but a program they do not follow can still make one: check that you or a tool you trust made each change, then acknowledge it.`,
    action: { label: 'I have seen it', name: 'config.acknowledge' },
  };
}

/**
 * A resume's answer for SessionControl (resumeArgs): a worker Bulbboard started (worker or read-only) is held while
 * Claude Code's configuration differs from what the person last saw; any other session, or no change, null. A check
 * that cannot run holds it too.
 */
export async function resumeHold(
  watch: Pick<ConfigWatch, 'check'>,
  kindNow: (s: { id: string | null; sessionId: string }) => string | null,
  s: { id: string | null; sessionId: string; name?: string | null; cwd: string },
): Promise<{ refused: string } | null> {
  const kind = kindNow({ id: s.id, sessionId: s.sessionId });
  if (kind !== 'worker' && kind !== 'read-only') return null;
  const name = s.name ?? s.id ?? s.sessionId;
  const lines = await watch.check(name, [s.cwd]).catch((err: unknown) => [`the check could not run (${err instanceof Error ? err.message : String(err)})`]);
  return lines.length > 0 ? { refused: held(name, lines, 'resumed', 'resume') } : null;
}

/**
 * Whether a worker's start (named `name`, in `cwd`) waits: the same comparison as a resume, awaited before anything of
 * the worker runs, so a change made outside every hook reaches no new worker either until the person saw it.
 */
export async function startHold(watch: Pick<ConfigWatch, 'check'>, name: string, cwd: string): Promise<{ refused: string } | null> {
  const lines = await watch.check(name, [cwd]).catch((err: unknown) => [`the check could not run (${err instanceof Error ? err.message : String(err)})`]);
  return lines.length > 0 ? { refused: held(name, lines, 'started', 'start') } : null;
}

/** Why a worker is not started or resumed while a change waits on Health. */
function held(name: string, lines: readonly string[], done: string, again: string): string {
  const shown = lines.slice(0, 3).join('; ');
  const more = lines.length > 3 ? `, and ${lines.length - 3} more` : '';
  return `${name} was not ${done}: Claude Code's configuration changed since you last saw it (${shown}${more}). Look at it on Health and acknowledge it there; then ${again} ${name} again.`;
}
