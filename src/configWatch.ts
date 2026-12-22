// A layer outside the session. The worker's hooks refuse its writes to Claude Code's configuration, but they
// read shell commands and do not follow every program (a python or node file writes what it likes): they are not a
// boundary. So the server compares what Claude Code loads with what the person last saw, at every start and resume
// of a worker: the mods it can load (src/mods.ts, the worker's worktree included) and a hash of Claude Code's
// configuration files (settings, CLAUDE.md, installed plugins, the skills and dev-mods folders, and in each tree the
// .claude settings). A change shows on Health, with what changed in each file. By default it holds nothing: what is
// there now becomes what the person saw, server.log says what it was, and Health lists the newest such changes, only
// to inform. With the setting "Hold worker starts after a change to Claude Code's configuration" on (`hold`), no worker
// is started or resumed until the person acknowledges it on Health, or the orchestrator does with the person's own
// words from the chat: a start is held too, before anything of the worker runs, and the refusal goes back to whoever
// started it.
//
// Each place has its own readings: the main checkout's files under its path, a linked worktree's under the worktree's
// own, since that is what Claude Code loads there, and one key never takes two readings (a gitignored settings.local.json
// is in the main checkout and not in its worktree, and both are no change). A worktree not seen before counts as its main
// checkout holds it, so one that holds a setting or a mod the main checkout does not is a change. A file that cannot be
// read (not one that is not there) is left out of the comparison. The first reading, when nothing was seen yet, is taken
// as seen.
//
// Besides each hash it keeps a copy of the file (src/configCopy.ts: secrets hidden) or the list of a folder's entries,
// read from the same bytes as the hash, so Health shows what changed; and a change Claude Code makes by itself (a model
// switch, a sync of the account's skills, an update of an official plugin) passes without the person, logged in
// server.log. A change with no copy to compare (one kept before copies were) holds as any other.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { type Dirent, createReadStream, existsSync } from 'node:fs';
import { readFile, readdir, readlink, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { CLI } from './brand.ts';
import { claudeConfigDir } from './claudeConfig.ts';
import { scrub } from './scrub.ts';
import { type Copy, type Entries, MAX_COPY, capped, copyDiff, copyOf, entriesDiff, gitCopy, ownFileChange, ownFolderChange } from './configCopy.ts';
import { gitTreeAt } from './gitTree.ts';
import { GIT_COMMAND_KEYS, GIT_UNSURE_KEYS } from './outwardCommand.ts';
import type { HealthTile } from './healthTile.ts';
import { type ModsInputs, readMods } from './mods.ts';
import { mapLimit } from './run.ts';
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
  /** A copy of each file of `files` that has one (src/configCopy.ts), from the bytes its hash is of. Absent in a record kept before this. */
  copies?: Record<string, Copy>;
  /** The entries of each folder of `files` (keys ending in /), from the reading its hash is of. Absent in a record kept before this. */
  entries?: Record<string, Entries>;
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
  /** What changed in each file or folder of `lines` that says more than that it changed (configDetails). */
  details?: Record<string, string[]>;
}

/** A change Claude Code made by itself that passed without a hold, as Health lists it. */
export interface ConfigPass {
  /** The worker whose start or resume found it. */
  who: string;
  at: number;
  file: string;
  /** What changed in it (configDetails' lines). */
  lines: string[];
}

/** How many passes Health lists, newest first; server.log keeps all of them. */
export const MAX_PASSES = 10;

/**
 * How a change became what the person saw: it held nothing (the hold is off), the person acknowledged it on Health, or
 * the orchestrator did with the person's own words from the chat (`quote`, typed at `quoteAt`).
 */
export type ConfigSeenBy = { how: 'not-held' } | { how: 'page' } | { how: 'chat'; quote: string; quoteAt: number };

/** A change that is seen now, as Health lists it, with how it became seen and when. */
export interface ConfigSeen extends ConfigChange {
  seen: ConfigSeenBy;
  seenAt: number;
}

/** How many seen changes Health lists, newest first; server.log keeps all of them. */
export const MAX_SEEN = 10;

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

/** What a reading keeps of a file: its hash and, when it has one, its copy made from the same bytes. */
interface Reading {
  hash: string;
  copy?: Copy;
}

/**
 * A file's hash as fileHash gives it, with its copy (src/configCopy.ts) when it is at most MAX_COPY: one read gives both,
 * so a write between two reads can never pair the hash of one content with the copy of another.
 */
async function fileReading(file: string, notes: Notes): Promise<Reading | null> {
  const size = await stat(file).then(
    (s) => s.size,
    () => null,
  );
  if (size === null || size > MAX_COPY) {
    const hash = await fileHash(file, notes);
    return hash === null ? null : { hash };
  }
  let bytes: Buffer;
  try {
    bytes = await readFile(file);
  } catch (err) {
    if (nothingThere(err)) return { hash: '-' };
    notes.left.push(`${file} (${codeOf(err)})`);
    return null;
  }
  const copy = copyOf(file, bytes);
  return { hash: createHash('sha256').update(bytes).digest('hex').slice(0, 32), ...(copy ? { copy } : {}) };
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
 *
 * With the hash come the folder's entries, each path below it with what its hash took of it, for Health and to tell the
 * account's skill sync from any other change (src/configCopy.ts); none when the hash is '-' or TOO_MANY.
 */
async function folderHash(dir: string, notes: Notes = newNotes(), claudeSkills = false): Promise<{ hash: string; entries?: Entries } | null> {
  /** The parts in the order the walk met them; a file's place is kept (null) until it is read, and stays null if a passing error left it out. */
  const parts: Array<string | null> = [];
  const entries: Entries = {};
  /** One part of the hash, kept by its path too: at the end, or in the place `slot` the walk kept for a file. */
  const part = (r: string, what: string, slot?: number) => {
    if (slot === undefined) parts.push(`${r} ${what}`);
    else parts[slot] = `${r} ${what}`;
    (entries[r] ??= []).push(what);
  };
  const walked = new Set<string>();
  let files = 0;
  let transient = false;
  /** An entry that could not be read: recorded in the hash, or the key left out when the error is a passing one. */
  const mark = (full: string, r: string, err: unknown, slot?: number) => {
    const code = codeOf(err);
    if (TRANSIENT.has(code)) transient = true;
    else part(r, `unreadable ${code}`, slot);
    (TRANSIENT.has(code) ? notes.left : notes.marked).push(`${full} (${code})`);
  };
  const walk = async (at: string, rel: string): Promise<boolean | 'unreadable'> => {
    const real = await realpath(at).catch(() => at);
    if (walked.has(real)) {
      part(rel, 'loops');
      return true;
    }
    walked.add(real);
    let names: Dirent[];
    try {
      // In the order of the names, as the hash has always taken them.
      names = (await readdir(at, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    } catch (err) {
      if (nothingThere(err)) return true;
      if (rel === '') return 'unreadable';
      mark(at, rel, err);
      return true;
    }
    for (const entry of names) {
      const { name } = entry;
      const full = path.join(at, name);
      const r = rel ? `${rel}/${name}` : name;
      if (claudeSkills && name === '.last-complete-round') continue;
      const link = entry.isSymbolicLink();
      if (link) part(r, `-> ${await readlink(full).catch(() => '?')}`);
      // What readdir says of a plain file or folder is enough; a link is followed, and an entry of another kind is looked at.
      let kind: 'folder' | 'file' | null = !link && entry.isDirectory() ? 'folder' : !link && entry.isFile() ? 'file' : null;
      if (link || kind === null) {
        try {
          const info = await stat(full);
          kind = info.isDirectory() ? 'folder' : info.isFile() ? 'file' : null;
        } catch (err) {
          // Gone, a link to nothing, or a link that loops (the link itself is recorded above): nothing more to say.
          if (nothingThere(err) || (link && codeOf(err) === 'ELOOP')) continue;
          mark(full, r, err);
          continue;
        }
      }
      if (kind === 'folder') {
        const inner = await walk(full, r);
        if (inner === false) return false;
        if (inner === 'unreadable') return 'unreadable';
      } else if (kind === 'file') {
        files += 1;
        if (files > MAX_FILES) return false;
        // Read once the whole folder is known to be small enough: a folder too big to compare reads no file at all.
        parts.push(null);
        toRead.push({ full, r, slot: parts.length - 1 });
      }
    }
    return true;
  };
  /** The files of the folder, each with its place among the parts of the hash. */
  const toRead: Array<{ full: string; r: string; slot: number }> = [];
  const readFiles = async () => {
    const reads = await mapLimit(toRead, 8, ({ full, r }) => (claudeSkills && /^synced\/[^/]+\/manifest\.json$/.test(r) ? manifestHash(full) : readHash(full)));
    // A file gone since the folder was listed reads as '-' (readHash), as one gone between a look and a read always did.
    toRead.forEach(({ full, r, slot }, i) => {
      const read = reads[i]!;
      if ('hash' in read) part(r, read.hash, slot);
      else mark(full, r, read.err, slot);
    });
  };
  let failure: unknown = null;
  const here = await stat(dir).then(
    (s) => (s.isDirectory() ? 'folder' : 'none'),
    (err: unknown) => {
      failure = err;
      return nothingThere(err) ? 'none' : 'unreadable';
    },
  );
  if (here === 'none') return { hash: '-' };
  const walked1 = here === 'unreadable' ? 'unreadable' : await walk(dir, '');
  if (walked1 === 'unreadable') {
    notes.left.push(`${dir} (${codeOf(failure ?? { code: 'EACCES' })})`);
    return null;
  }
  if (walked1 === false) return { hash: TOO_MANY };
  await readFiles();
  return transient ? null : { hash: hashOf(parts.filter((p) => p !== null).join('\n')), entries };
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
 * A file whose bytes are as at its last answered reading in `known` is not given to git again: `git config --file` reads
 * that one file and no include, so the same bytes give the same keys, and a check runs one git per changed file only.
 */
async function gitConfigHash(file: string, limits: GitLimits, notes: Notes, known: GitReadings = new Map()): Promise<Reading | null> {
  const whole = await fileHash(file, notes);
  if (whole === '-' || whole === null) return whole === null ? null : { hash: whole };
  const before = known.get(file);
  if (before?.whole === whole) return before.reading;
  const read = await gitConfigReading(file, whole, limits, notes);
  // Kept only what git answered (an error of git's own, such as git not found, may not last), and only when the file
  // still has the bytes it was hashed with: git read it in a process of its own, and a write between the two reads
  // would pair this hash with the keys of other bytes for as long as the file kept them.
  if (read.answered && (await fileHash(file, newNotes())) === whole) {
    known.delete(file);
    known.set(file, { whole, reading: read.reading });
    // The repos of the last checks: one entry each, the oldest dropped past the cap.
    if (known.size > MAX_GIT_READINGS) known.delete(known.keys().next().value!);
  }
  return read.reading;
}

/** The readings of git configs a ConfigWatch keeps, by file: the file's whole hash and what git answered for it. */
type GitReadings = Map<string, { whole: string; reading: Reading }>;
const MAX_GIT_READINGS = 500;

/**
 * What `git config` gave for a file. Only an answer of git's has `answered`, and it always has a reading; a git that
 * failed gives the whole file's (it counts), and one that never answered gives null.
 */
type GitConfigRead = { answered: true; reading: Reading } | { answered: false; reading: Reading | null };

async function gitConfigReading(file: string, whole: string, limits: GitLimits, notes: Notes): Promise<GitConfigRead> {
  const list = (timeout: number) => runFile('git', ['config', '--file', file, '--null', '--list'], { timeout, maxBuffer: 4 * 1024 * 1024 });
  const timedOut = (err: unknown) => (err as { killed?: unknown }).killed === true;
  const counted: GitConfigRead = { reading: { hash: `whole-${whole}` }, answered: false };
  let stdout: string;
  try {
    stdout = (await list(limits.first)).stdout;
  } catch (err) {
    if (!timedOut(err)) return counted;
    try {
      stdout = (await list(limits.retry)).stdout;
    } catch (again) {
      if (!timedOut(again)) return counted;
      const repo = path.basename(path.dirname(file)) === '.git' ? path.dirname(path.dirname(file)) : path.dirname(file);
      notes.held.push(`git config of ${repo} did not answer in time`);
      notes.left.push(`${file} (timeout)`);
      return { reading: null, answered: false };
    }
  }
  const kept = stdout.split('\0').filter((entry) => {
    const key = entry.split('\n', 1)[0]!;
    return GIT_COMMAND_KEYS.test(key) || GIT_UNSURE_KEYS.test(key) || key.startsWith('alias.');
  });
  // The copy is of the same keys the hash is of, and nothing else of the file (a remote's address may hold a token).
  return { reading: { hash: hashOf(`keys\n${kept.join('\0')}`), copy: gitCopy(kept) }, answered: true };
}

/** How long `git config` may take, and how long on the one retry after it did not answer. */
interface GitLimits {
  first: number;
  retry: number;
}

/**
 * The files of Claude Code's own folder that every session reads. known_marketplaces.json says where each marketplace's
 * plugins come from, so an update from the official one passes by itself only while its source stays as seen.
 */
const CONFIG_FILES = ['settings.json', 'settings.local.json', 'CLAUDE.md', path.join('plugins', 'installed_plugins.json'), path.join('plugins', 'known_marketplaces.json')];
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
   * one that is not there) with its error code, and each entry of a folder recorded as unreadable; and one per change
   * that passed without a hold as Claude Code's own, with what it was.
   */
  problem?: (line: string) => void;
}

/**
 * What Claude Code would load for a session in each of `trees` (worktrees or checkouts) and in the repos Bulbboard
 * knows. A linked worktree is read as itself, its files under its own path, and its main checkout is read as itself
 * too, so a key is only ever read from one place (a gitignored settings.local.json that the main checkout has and its
 * worktree has not must not read as both). A mod only a worktree holds is written as its main checkout's.
 */
export async function configPrint(inputs: WatchInputs, trees: readonly string[] = [], gitReadings?: GitReadings): Promise<ConfigPrint> {
  const config = claudeConfigDir(inputs.env, inputs.home);
  const files: Record<string, string> = {};
  const copies: Record<string, Copy> = {};
  const entries: Record<string, Entries> = {};
  /** A file that could not be read is left out: it is neither a change nor taken as seen (fileHash). Its copy or entries come with it. */
  const keep = (key: string, read: (Reading & { entries?: Entries }) | null) => {
    if (read === null) return;
    files[key] = read.hash;
    if (read.copy) copies[key] = read.copy;
    if (read.entries) entries[key] = read.entries;
  };
  const notes = newNotes();
  for (const f of CONFIG_FILES) keep(path.join(config, f), await fileReading(path.join(config, f), notes));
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
    for (const f of TREE_FILES) keep(path.join(at, f), await fileReading(path.join(top, f), notes));
    for (const d of TREE_FOLDERS) keep(`${path.join(at, d)}/`, await folderHash(path.join(top, d), notes));
    // The repo's git hooks and config, which run in every later git command there, the person's included.
    const common = gitTreeAt(top)?.common;
    if (common) {
      keep(`${path.join(common, 'hooks')}/`, await folderHash(path.join(common, 'hooks'), notes));
      keep(path.join(common, 'config'), await gitConfigHash(path.join(common, 'config'), inputs.gitConfigMs ?? { first: 2_000, retry: 10_000 }, notes, gitReadings));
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
  return { files, mods, repos, worktreeMods, copies, entries, trees: worktrees.map(([top]) => top).sort(), left: dedupe(notes.left), marked: dedupe(notes.marked), held: dedupe(notes.held) };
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

/**
 * What changed in each file or folder that configChanges names as changed, added or removed: the lines of its copy gone
 * and new, or the paths below a folder added, removed and changed (src/configCopy.ts); a line saying why there is no more
 * to show when either side has no copy. A folder too big to compare says it already.
 */
export function configDetails(seen: ConfigPrint, now: ConfigPrint): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [key, hash] of Object.entries(now.files)) {
    const before = seen.files[key];
    if (before === undefined || before === hash || hash === TOO_MANY || before === TOO_MANY) continue;
    const folder = key.endsWith('/');
    const [was, is] = folder ? [seen.entries?.[key], now.entries?.[key]] : [seen.copies?.[key], now.copies?.[key]];
    const empty = folder ? {} : { lines: [] };
    const a = before === '-' ? empty : was;
    const b = hash === '-' ? empty : is;
    if (a !== undefined && b !== undefined) {
      out[key] = capped(folder ? entriesDiff(a as Entries, b as Entries) : copyDiff(a as Copy, b as Copy));
    } else if (a === undefined) {
      out[key] = ['Bulbboard kept no copy of how it was before (it keeps one from now on), so only that it changed is known.'];
    } else {
      out[key] = [folder ? 'Its files could not be listed.' : `No copy is kept of it (larger than ${MAX_COPY / 1024} KB, or a .json file that is not JSON), so only that it changed is known.`];
    }
  }
  return out;
}

/**
 * `into` takes the reading of `fromKey` in `from` as its `key`: the hash with the copy and the entries made with it, and
 * none of what an earlier reading kept beside it, so a hash is never paired with another content's copy.
 */
function take(into: ConfigPrint, from: ConfigPrint, key: string, fromKey = key): void {
  into.files[key] = from.files[fromKey]!;
  const copy = from.copies?.[fromKey];
  const entries = from.entries?.[fromKey];
  into.copies ??= {};
  into.entries ??= {};
  if (copy) into.copies[key] = copy;
  else delete into.copies[key];
  if (entries) into.entries[key] = entries;
  else delete into.entries[key];
}

/** The person's last seen reading, kept in Bulbboard's data folder, and the change Health shows. */
export class ConfigWatch {
  #file: string;
  #inputs: WatchInputs;
  /** What git answered for each repo's config, by the file's bytes (gitConfigHash): an unchanged one is not asked again. */
  #gitReadings: GitReadings = new Map();
  #write: Write;
  #now: () => number;
  #seen: ConfigPrint | null = null;
  #pending: ConfigChange | null = null;
  /** What passed as Claude Code's own, newest first; kept in memory only (server.log has every one). */
  #passes: ConfigPass[] = [];
  /** What Health shows: the readings that found the changes waiting, which become what the person saw on acknowledge. */
  #shown: ConfigPrint | null = null;
  /** Why the record of what the person saw is not to be trusted (missing after earlier runs, or not in its shape); null when it is. */
  #lost: string | null = null;
  #earlierRuns: () => boolean;
  #hold: () => boolean;
  /** The changes that became what the person saw, newest first; kept in memory only (acknowledge logs every one to server.log). */
  #seenChanges: ConfigSeen[] = [];

  /**
   * `earlierRuns`: whether Bulbboard ran workers before, so a missing record was lost, not never made. `hold`: whether a
   * change holds workers until it is acknowledged (the setting configHold, off by default, which the server passes);
   * left out, it holds, so a watch nothing tells otherwise fails closed.
   */
  constructor(file: string, inputs: WatchInputs, o: { write?: Write; now?: () => number; earlierRuns?: () => boolean; hold?: () => boolean } = {}) {
    this.#file = file;
    this.#inputs = inputs;
    this.#write = o.write ?? writeAtomically;
    this.#now = o.now ?? Date.now;
    this.#earlierRuns = o.earlierRuns ?? (() => false);
    this.#hold = o.hold ?? (() => true);
  }

  /** Whether a change holds workers until it is acknowledged, as the setting says now. */
  holds(): boolean {
    return this.#hold();
  }

  /** The last MAX_SEEN changes that became what the person saw, held or not, newest first. */
  seenChanges(): readonly ConfigSeen[] {
    return this.#seenChanges;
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
      // A copy or a folder's entries in any other shape is left out: its file's next change then holds, as one with no copy.
      const copies: Record<string, Copy> = {};
      const entries: Record<string, Entries> = {};
      const objectOf = (v: unknown) => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
      for (const [key, copy] of Object.entries(objectOf(raw?.copies))) {
        const c = objectOf(copy);
        if ('json' in c) copies[key] = { json: c.json };
        else if (strings(c.lines)) copies[key] = { lines: c.lines as string[] };
      }
      for (const [key, list] of Object.entries(objectOf(raw?.entries))) {
        const kept = Object.entries(objectOf(list));
        if (kept.every(([, what]) => strings(what))) entries[key] = Object.fromEntries(kept) as Entries;
      }
      this.#seen = { files, mods, repos, worktreeMods, copies, entries };
    } catch {
      this.#lost = `the record of what you last saw (${path.basename(this.#file)}) cannot be read, so all of it counts as new`;
    }
  }

  /** The change waiting for the person on Health; null when none. */
  pending(): ConfigChange | null {
    return this.#pending;
  }

  /** The last MAX_PASSES changes that passed as Claude Code's own since the server started, newest first. */
  passes(): readonly ConfigPass[] {
    return this.#passes;
  }

  /**
   * Compares what a worker in `trees` would load with what the person saw. New files and repos are taken as seen
   * as their main checkout holds them. The changes, also kept for Health; empty when nothing changed. While the hold
   * is off they become what the person saw at once (one line in server.log, and Health lists them): they hold nothing.
   */
  async check(who: string, trees: readonly string[]): Promise<string[]> {
    const now = await configPrint(this.#inputs, trees, this.#gitReadings);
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
    const base = !unseen ? null : mains.every((m, i) => m === path.resolve(trees[i]!)) ? now : await configPrint(this.#inputs, mains, this.#gitReadings);
    const first = this.#seen === null;
    const seen = (this.#seen ??= { files: {}, mods: [...(base?.mods ?? [])], repos: [], worktreeMods: {}, copies: {}, entries: {} });
    const fresh = (base?.repos ?? []).filter((r) => !seen.repos.includes(r));
    let added = first || fresh.length > 0;
    for (const file of Object.keys(base?.files ?? {})) {
      if (seen.files[file] === undefined) {
        take(seen, base!, file);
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
        const mainKey = `${main}${file.slice(top.length)}`;
        if (hash === '-' || base?.files[mainKey] === undefined) take(seen, { files: { [file]: '-' }, mods: [], repos: [] }, file);
        else take(seen, base, file, mainKey);
        added = true;
      }
    }
    const tilde = tildeIn(this.#inputs.home);
    for (const mod of base?.mods ?? []) if (!seen.mods.includes(mod) && fresh.some((r) => mod.includes(r) || mod.includes(tilde(r)))) seen.mods.push(mod);
    seen.repos.push(...fresh);
    // A file as it was seen gets its copy from this reading when it has none yet, or one made by an earlier version of
    // Bulbboard (same bytes, same hash). A change Claude Code makes by itself (src/configCopy.ts) becomes what the person
    // saw, and server.log says what it was; any other change stays for the comparison below.
    const config = claudeConfigDir(this.#inputs.env, this.#inputs.home);
    for (const [file, hash] of Object.entries(now.files)) {
      const was = seen.files[file];
      if (was === hash) {
        const same = JSON.stringify([seen.copies?.[file], seen.entries?.[file]]) === JSON.stringify([now.copies?.[file], now.entries?.[file]]);
        if (!same) {
          take(seen, now, file);
          added = true;
        }
        continue;
      }
      if (was === undefined || was === TOO_MANY || hash === TOO_MANY || was === '-' || hash === '-') continue;
      const [copyWas, copyIs, listWas, listIs] = [seen.copies?.[file], now.copies?.[file], seen.entries?.[file], now.entries?.[file]];
      const own = file.endsWith('/') ? listWas !== undefined && listIs !== undefined && ownFolderChange(file, config, listWas, listIs) : copyWas !== undefined && copyIs !== undefined && ownFileChange(file, config, copyWas, copyIs);
      if (!own) continue;
      const what = capped(file.endsWith('/') ? entriesDiff(listWas!, listIs!) : copyDiff(copyWas!, copyIs!));
      this.#inputs.problem?.(`${who}: passed without a hold, a change Claude Code makes by itself: ${file} (${what.join('; ')})`);
      this.#passes = [{ who, at: this.#now(), file, lines: what }, ...this.#passes].slice(0, MAX_PASSES);
      take(seen, now, file);
      added = true;
    }
    // Not saved while the record is lost: what is there now must not become what the person saw without them.
    if (added && !this.#lost) await this.#save();
    // A folder too big to compare holds only the workers it is theirs: in Claude Code's own folder, or in their repos.
    const theirs = [claudeConfigDir(this.#inputs.env, this.#inputs.home), ...mains, ...trees.map((t) => path.resolve(t)), ...trees.map((t) => gitTreeAt(path.resolve(t))?.common).filter((c): c is string => typeof c === 'string')];
    const always = (file: string) => theirs.some((t) => file === t || file.startsWith(`${t}${path.sep}`));
    // What cannot be told at all (a `git config` that did not answer) holds the start with its cause, like a folder too big.
    const lines = [...(this.#lost ? [this.#lost] : []), ...configChanges(seen, now, always, trees.map((t) => path.resolve(t))), ...(now.held ?? [])];
    if (lines.length > 0) {
      const details = { ...this.#pending?.details, ...configDetails(seen, now) };
      const shown = this.#shown;
      // `at` is when what waits last changed: a check that finds the same again (a held start tried once more) keeps
      // it, so a yes to a message that showed the change still counts; a new line, or a file read differently from
      // what Health shows, moves it, so a yes to a message from before that is about something else.
      const before = this.#pending;
      const moved = !before || !shown || lines.some((l) => !before.lines.includes(l)) || Object.entries(now.files).some(([f, h]) => shown.files[f] !== h);
      this.#pending = { who, at: moved ? this.#now() : before.at, lines: [...new Set([...(before?.lines ?? []), ...lines])], details };
      if (shown) {
        const merged: ConfigPrint = {
          files: { ...shown.files },
          mods: [...new Set([...shown.mods, ...now.mods])].sort(),
          repos: [...new Set([...shown.repos, ...now.repos])].sort(),
          worktreeMods: { ...shown.worktreeMods, ...now.worktreeMods },
          copies: { ...shown.copies },
          entries: { ...shown.entries },
          trees: [...new Set([...(shown.trees ?? []), ...(now.trees ?? [])])].sort(),
        };
        for (const file of Object.keys(now.files)) take(merged, now, file);
        this.#shown = merged;
      } else this.#shown = now;
      if (!this.#hold()) await this.acknowledge({ how: 'not-held' });
    }
    return lines;
  }

  /**
   * A check that could not run (`line` says why), for the worker `who`: a `[config]` line in server.log, and while the
   * hold is off, where the start goes on regardless, one on Health's list too, so the failure is never silent. With the
   * hold on the start or resume is refused with it instead.
   */
  checkFailed(who: string, line: string): void {
    this.#inputs.problem?.(`${who}: ${line}`);
    if (this.#hold()) return;
    const at = this.#now();
    this.#seenChanges = [{ who, at, lines: [line], seen: { how: 'not-held' } as const, seenAt: at }, ...this.#seenChanges].slice(0, MAX_SEEN);
  }

  /**
   * The person's yes from the chat, relayed by the orchestrator: `found` is where Bulbboard found it (replyProof), when
   * they typed it (`at`) and the orchestrator's message it answered, as written (`said`) and when (`saidAt`). It
   * acknowledges the change that waits only when that message was written after the change last changed (`at` of
   * what waits): a message from before, or one whose time the transcript does not say, may show an earlier reading
   * of the same file under the same line, so it is refused with the time (`before`) and the change still waits. So does a yes to a message that did not name every line
   * of the change word for word (`missing`), as written or with its bold and code marks out, as the person read it:
   * it may be about something else. The lines are looked for in that message, never in the caller's own copy of it,
   * which replyProof matched on letters alone. Else as acknowledge, with the words scrubbed of anything like a secret
   * before they are kept or shown.
   */
  async acknowledgeChat(quote: string, found: { at: number; said: string; saidAt: number | null }): Promise<number | { before: number } | { missing: string[] }> {
    // The reply comes after the message it answers, so the message's time binds both.
    if (this.#pending && (found.saidAt === null || found.saidAt < this.#pending.at)) return { before: this.#pending.at };
    const read = found.said.replace(/[*`]+/g, '');
    const missing = (this.#pending?.lines ?? []).filter((l) => !found.said.includes(l) && !read.includes(l));
    if (missing.length > 0) return { missing };
    return this.acknowledge({ how: 'chat', quote: scrub(quote).text, quoteAt: found.at });
  }

  /**
   * The setting was turned off: a change that waits holds nothing any more, so it becomes what the person saw, listed
   * as one that was not held. Nothing when none waits.
   */
  async release(): Promise<void> {
    if (this.#pending) await this.acknowledge({ how: 'not-held' });
  }

  /**
   * The person saw it (on Health, `page`; or in the chat, their words relayed by the orchestrator, `chat`), or it held
   * nothing (`not-held`): the readings Health showed become what they saw, never a reading made after (a change made
   * between the two shows at the next check), the change goes first on Health's list of seen ones, and server.log gets
   * one `[config]` line: how it became seen (for the chat, the person's words and when they typed them) and what changed.
   * The lines acknowledged.
   */
  async acknowledge(by: ConfigSeenBy = { how: 'page' }): Promise<number> {
    const shown = this.#pending?.lines.length ?? 0;
    if (this.#pending) {
      this.#seenChanges = [{ ...this.#pending, seen: by, seenAt: this.#now() }, ...this.#seenChanges].slice(0, MAX_SEEN);
      const how =
        by.how === 'not-held' ? 'not held (the hold is off)' : by.how === 'page' ? 'acknowledged on Health' : `acknowledged in the chat on the person's words "${by.quote}" typed ${new Date(by.quoteAt).toISOString()}`;
      this.#inputs.problem?.(`${this.#pending.who}: ${how}, Claude Code's configuration changed: ${this.#pending.lines.join('; ')}`);
    }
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
      const next: ConfigPrint = { files: { ...seen?.files }, mods, repos: [...new Set([...(seen?.repos ?? []), ...shown.repos])].sort(), worktreeMods, copies: { ...seen?.copies }, entries: { ...seen?.entries } };
      for (const file of Object.keys(shown.files)) take(next, shown, file);
      this.#seen = next;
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
    // A copy or a folder's entries go with their key.
    for (const kept of [seen.copies ?? {}, seen.entries ?? {}]) for (const key of Object.keys(kept)) if (seen.files[key] === undefined) delete kept[key];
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

/** A moment as Health's folded lines name it: local date and time to the minute. */
function stamp(at: number): string {
  const d = new Date(at);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

/**
 * Health's quiet tile for the changes Claude Code made by itself that passed without a hold: only informs (no count, no
 * lamp, no button), with the last ones, newest first, each with its time, its file and what changed in it, folded. Null
 * when none passed since the server started.
 */
export function configPassedTile(passes: readonly ConfigPass[]): HealthTile | null {
  if (passes.length === 0) return null;
  return {
    tone: 'warn',
    informational: true,
    title: 'Claude Code changed its own configuration',
    word: 'passed',
    cause: `${passes.length === 1 ? 'One change' : `The last ${passes.length} changes`} Claude Code makes by itself did not hold workers.`,
    fix: 'A model switch, the sync of your account\'s skills, or an update of a plugin from the official marketplace. If you did not expect one, look at What changed.',
    details: passes.flatMap((p) => [`${stamp(p.at)}  ${p.file} (found when ${p.who} started or resumed)`, ...p.lines.map((l) => `  ${l}`)]),
  };
}

/** How a seen change became seen, as Health's folded lines say it. */
function seenWords(s: ConfigSeen): string {
  if (s.seen.how === 'not-held') return 'not held: the hold is off';
  if (s.seen.how === 'page') return `acknowledged on Health ${stamp(s.seenAt)}`;
  return `acknowledged ${stamp(s.seenAt)} by the orchestrator on your words in the chat, typed ${stamp(s.seen.quoteAt)}: "${s.seen.quote}"`;
}

/**
 * Health's quiet tile for the changes that became what the person saw (held nothing, or acknowledged on Health or in
 * the chat): only informs (no count, no lamp, no button), with the last ones, newest first, each with its time, who
 * found it, how it became seen, and what changed in each file, folded. Null when there is none since the server started.
 */
export function configSeenTile(changes: readonly ConfigSeen[]): HealthTile | null {
  if (changes.length === 0) return null;
  return {
    tone: 'warn',
    informational: true,
    title: "Changes to Claude Code's configuration",
    word: 'changed',
    cause: `${changes.length === 1 ? 'One change' : `The last ${changes.length} changes`} to what sessions load, which hold no worker now.`,
    fix: "A worker's hooks refuse its own writes there, but a program they do not follow can still make one: if you did not expect one, look at What changed. Settings, Sessions Bulbboard starts: Hold worker starts after a change makes workers wait until you look.",
    details: changes.flatMap((c) => [
      `${stamp(c.at)}  found when ${c.who} started or resumed; ${seenWords(c)}`,
      ...c.lines.filter((l) => !Object.keys(c.details ?? {}).some((file) => l.startsWith(`${file} `))).map((l) => `  ${l}`),
      ...Object.entries(c.details ?? {}).flatMap(([file, lines]) => [`  ${file}`, ...lines.map((l) => `    ${l}`)]),
    ]),
  };
}

/**
 * Health's tile for a change waiting for the person while the hold is on, with the button that acknowledges it and what
 * changed in each file (`details`: the file, then its lines indented); null when none waits.
 */
export function configTile(change: ConfigChange | null): HealthTile | null {
  if (!change) return null;
  const details = Object.entries(change.details ?? {}).flatMap(([file, lines]) => [file, ...lines.map((l) => `  ${l}`)]);
  return {
    ...(details.length > 0 ? { details } : {}),
    tone: 'bad',
    title: "Claude Code's configuration changed",
    word: 'needs you',
    cause: 'Workers are not started or resumed until you look at it.',
    fix: `${change.lines.join('; ')} (found when ${change.who} started or resumed). A worker's hooks refuse its own writes there, but a program they do not follow can still make one: check that you or a tool you trust made each change, then acknowledge it.`,
    action: { label: 'I have seen it', name: 'config.acknowledge' },
  };
}

/**
 * A resume's answer for SessionControl (resumeArgs): while the hold is on, a worker Bulbboard started (worker or
 * read-only) is held while Claude Code's configuration differs from what the person last saw; any other session, no
 * change, or the hold off, null. A check that cannot run holds it too while the hold is on.
 */
export async function resumeHold(
  watch: Pick<ConfigWatch, 'check' | 'holds' | 'checkFailed'>,
  kindNow: (s: { id: string | null; sessionId: string }) => string | null,
  s: { id: string | null; sessionId: string; name?: string | null; cwd: string },
): Promise<{ refused: string } | null> {
  const kind = kindNow({ id: s.id, sessionId: s.sessionId });
  if (kind !== 'worker' && kind !== 'read-only') return null;
  const name = s.name ?? s.id ?? s.sessionId;
  const lines = await checked(watch, name, s.cwd);
  return lines.length > 0 && watch.holds() ? { refused: held(name, lines, 'resumed', 'resume') } : null;
}

/**
 * Whether a worker's start (named `name`, in `cwd`) waits: the same comparison as a resume, awaited before anything of
 * the worker runs, so while the hold is on a change made outside every hook reaches no new worker either until the
 * person saw it. With the hold off the comparison still runs, for Health, and the start goes on.
 */
export async function startHold(watch: Pick<ConfigWatch, 'check' | 'holds' | 'checkFailed'>, name: string, cwd: string): Promise<{ refused: string } | null> {
  const lines = await checked(watch, name, cwd);
  return lines.length > 0 && watch.holds() ? { refused: held(name, lines, 'started', 'start') } : null;
}

/** The changes a check finds, or why it could not run, which is logged and, with the hold off, listed on Health (checkFailed). */
function checked(watch: Pick<ConfigWatch, 'check' | 'checkFailed'>, name: string, cwd: string): Promise<string[]> {
  return watch.check(name, [cwd]).catch((err: unknown) => {
    const line = `the check could not run (${err instanceof Error ? err.message : String(err)})`;
    watch.checkFailed(name, line);
    return [line];
  });
}

/** Why a worker is not started or resumed while a change waits on Health. */
function held(name: string, lines: readonly string[], done: string, again: string): string {
  const shown = lines.slice(0, 3).join('; ');
  const more = lines.length > 3 ? `, and ${lines.length - 3} more` : '';
  return `${name} was not ${done}: Claude Code's configuration changed since you last saw it (${shown}${more}). Look at it on Health and acknowledge it there; then ${again} ${name} again. The orchestrator: show the person each line of the change, and after their yes run ${CLI} config ack --reply "<their yes>" --shown "<your message>".`;
}
