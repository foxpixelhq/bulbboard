import { randomBytes } from 'node:crypto';
import { type Stats, renameSync, statSync } from 'node:fs';
import { chmod, lstat, mkdir, open, readFile, readdir, realpath, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { claudeConfigFile as configFileOf } from './claudeConfig.ts';

/**
 * Claude Code's folder trust, read and granted the way Claude Code 2.1.325 keeps it (the evidence
 * is in docs/security-model.md, "Folder trust"). Claude Code refuses `claude --bg` in a folder nobody has
 * trusted ("Workspace not trusted"), and trust lives in one place: projects[<path>].hasTrustDialogAccepted
 * in ~/.claude.json ($CLAUDE_CONFIG_DIR/.claude.json when that is set). What counts, as observed:
 *
 * - The folder's real path (links resolved, NFC). Inside a git repo, the entry of the repo's main checkout
 *   first: a worktree, inside the checkout or elsewhere, is trusted by its main checkout's entry.
 * - Else an entry on the folder or a folder above it, but never above the git repo it is in: a trusted
 *   ~/Developer covers ~/Developer/notes (no git) and not ~/Developer/app (a git repo). A trusted repo
 *   covers its subfolders.
 * - The home folder is no exception for `claude --bg`: an entry there counts like any other, which is why
 *   Bulbboard never writes one (it would cover every folder under home that is not a git repo).
 *
 * Only the page may grant trust (src/actions/trust.ts), and `bulbboard setup` for
 * Bulbboard's own two folders. Nothing here takes a path from a session as the key it writes: the key is
 * worked out from the folder on disk.
 */

/** Where Claude Code keeps its global config, trust included. */
export function claudeConfigFile(home: string, env: NodeJS.ProcessEnv = process.env): string {
  return configFileOf(env, home);
}

/** How a folder's trust stands. */
export interface FolderTrust {
  /** The folder as Bulbboard knows it. */
  folder: string;
  /** Its real path (links resolved); null when it is not there. */
  real: string | null;
  /** The entry Trust writes: the repo's main checkout inside git, else the real path; null when none can be. */
  key: string | null;
  trusted: boolean;
  /**
   * `own`: the folder's own entry. `repo`: the entry of the repo (main checkout) it is in, such as a
   * worktree's. `parent`: a folder above it, inside the same repo or outside any. null when untrusted.
   */
  by: 'own' | 'repo' | 'parent' | null;
  /** The entry that trusts it. */
  from: string | null;
  /** Why Trust is not offered for it; null when it is. */
  refused: string | null;
}

/** The part of ~/.claude.json trust is read from: entries set to true. */
export type TrustedKeys = ReadonlySet<string>;

const nfc = (p: string) => p.normalize('NFC');

/** The entries with hasTrustDialogAccepted true. */
export function trustedKeys(config: unknown): Set<string> {
  const keys = new Set<string>();
  const projects = isObject(config) ? config.projects : undefined;
  if (!isObject(projects)) return keys;
  for (const [key, entry] of Object.entries(projects)) if (isObject(entry) && entry.hasTrustDialogAccepted === true) keys.add(key);
  return keys;
}

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The git repo a folder is in: `top`, the folder holding .git; `main`, the main checkout of a worktree (else top). */
export async function gitRepoOf(real: string): Promise<{ top: string; main: string } | null> {
  for (let dir = real; ; ) {
    const dotGit = path.join(dir, '.git');
    let info;
    try {
      info = await lstat(dotGit);
    } catch {
      info = null;
    }
    if (info?.isDirectory()) return { top: dir, main: dir };
    if (info?.isFile()) return { top: dir, main: (await mainCheckout(dir, dotGit)) ?? dir };
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

/** A worktree's .git file names its git dir; that dir's commondir names the main repo's .git. */
async function mainCheckout(top: string, dotGit: string): Promise<string | null> {
  try {
    const line = /^gitdir:\s*(.+?)\s*$/m.exec(await readFile(dotGit, 'utf8'))?.[1];
    if (!line) return null;
    const gitDir = path.resolve(top, line);
    const common = path.resolve(gitDir, (await readFile(path.join(gitDir, 'commondir'), 'utf8').catch(() => '.')).trim());
    const real = await realpath(common);
    return path.basename(real) === '.git' ? nfc(path.dirname(real)) : null;
  } catch {
    return null;
  }
}

/**
 * Why Bulbboard will not write a trust entry for this path; null when it may. Never the file system's
 * root, the home folder or a folder above it: such an entry trusts every folder under it that is no git repo.
 */
export function grantProblem(key: string, home: string): string | null {
  if (!path.isAbsolute(key)) return `${key} is not a full path.`;
  const h = nfc(path.resolve(home));
  const k = nfc(path.resolve(key));
  if (k === path.parse(k).root) return 'The root folder is never trusted from Bulbboard: that would trust every folder that is no git repo.';
  if (k === h) return 'Your home folder is never trusted from Bulbboard: that would trust every folder under it that is no git repo. Claude Code itself never saves trust for it.';
  if (h.startsWith(`${k}${path.sep}`)) return `${k} holds your home folder; it is never trusted from Bulbboard.`;
  return null;
}

/** How one folder's trust stands, by the rules at the top of this file. */
export async function trustOf(folder: string, keys: TrustedKeys, home: string): Promise<FolderTrust> {
  let real: string;
  try {
    real = nfc(await realpath(folder));
  } catch {
    return { folder, real: null, key: null, trusted: false, by: null, from: null, refused: `${folder} is not there.` };
  }
  const repo = await gitRepoOf(real);
  const key = repo ? repo.main : real;
  const base = { folder, real, key, refused: grantProblem(key, home) };
  if (keys.has(key)) return { ...base, trusted: true, by: key === real ? 'own' : 'repo', from: key, refused: null };
  for (let dir = real; ; ) {
    if (keys.has(dir)) return { ...base, trusted: true, by: dir === real ? 'own' : 'parent', from: dir, refused: null };
    if (repo && dir === repo.top) break;
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return { ...base, trusted: false, by: null, from: null };
}

/** The config's trusted keys; an empty set when there is no file yet, null with the reason when it cannot be read. */
export async function readTrusted(file: string): Promise<{ keys: Set<string> } | { error: string }> {
  try {
    return { keys: trustedKeys(JSON.parse(await readFile(file, 'utf8'))) };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { keys: new Set() };
    return { error: `Could not read ${file}: ${(err as Error).message}` };
  }
}

// ---------- writing ~/.claude.json ----------

export interface GrantOptions {
  /** ~/.claude.json (claudeConfigFile). */
  file: string;
  /** Where the file as it was before each write is kept: a folder under ~/.config/bulbboard. */
  backupDir: string;
  /** How many backups stay; the oldest go. */
  keepBackups?: number;
  /** How many read, write and check rounds before giving up. */
  attempts?: number;
  /** How long after a write the file is read again, to see that no other writer put an older copy over it. */
  verifyAfterMs?: number;
  /** How long to wait for Claude Code's own config lock (<file>.lock) before writing without it. */
  lockWaitMs?: number;
  now?: () => Date;
  /** Tests: runs between the read and the rename, where another writer would race. */
  beforeRename?: () => Promise<void>;
  /** Tests: runs right after a rename that replaced the file, before the check that the entry stayed. */
  afterRename?: () => void;
  /** Tests: runs each time the config lock is found held, before waiting for it. */
  onLockWait?: () => void;
}

export type GrantResult =
  /** `writes`: how many times the file was replaced (more than one when another writer put an entry away). */
  | { ok: true; written: string[]; already: string[]; backup: string | null; writes: number }
  | { ok: false; message: string };

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Sets projects[key].hasTrustDialogAccepted to true for each key, and changes nothing else. Live Claude
 * Code sessions rewrite the file all the time (read it, change it, write a temp file, rename it over), so:
 *
 * - The file is read right before the write, and only the one field per key changes; everything else is
 *   written back as it was parsed, in Claude Code's own format (two spaces, the same final newline).
 * - Claude Code's lock (<file>.lock, a folder, as proper-lockfile makes it) is taken when it is free: a
 *   Claude Code that uses it waits for this write. Not every version does.
 * - Right before the rename the file is looked at again (inode, size, modification time): changed since
 *   the read, the round starts over, so a session's write in between is never lost.
 * - The rename is atomic, the temp file has the old file's mode, and a link at the path is written through.
 * - A copy of the file as it was goes to backupDir first (mode 600: the file holds account details).
 * - After the write, the file is read again a moment later: a session that read before this write and
 *   wrote after it puts the entry away, and the round runs again.
 */
export async function grantTrust(keys: string[], options: GrantOptions): Promise<GrantResult> {
  const attempts = options.attempts ?? 6;
  const verifyAfterMs = options.verifyAfterMs ?? 400;
  let backup: string | null = null;
  const written = new Set<string>();
  const already: string[] = [];
  let writes = 0;
  for (let round = 0; round < attempts; round++) {
    let target: string;
    try {
      target = await realpath(options.file);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return { ok: false, message: `${options.file} is not there yet: run claude once in a terminal, then try again.` };
      }
      return { ok: false, message: `Could not reach ${options.file}: ${(err as Error).message}` };
    }
    const release = await takeLock(`${options.file}.lock`, options.lockWaitMs ?? 2000, options.onLockWait);
    let outcome: 'changed' | 'same' | 'raced';
    try {
      const before = await stat(target);
      const text = await readFile(target, 'utf8');
      let config: unknown;
      try {
        config = JSON.parse(text);
      } catch (err) {
        return { ok: false, message: `${options.file} is not valid JSON (${(err as Error).message}); nothing was written.` };
      }
      if (!isObject(config)) return { ok: false, message: `${options.file} does not hold a JSON object; nothing was written.` };
      if (JSON.stringify(config) !== withoutSpace(text)) {
        return {
          ok: false,
          message: `${options.file} would not come back the same from reading and writing it as JSON (a number above 2^53 or one spelled like 1.0, say), so nothing was written. Trust the folder in Claude Code's own prompt instead.`,
        };
      }
      const missing = keys.filter((k) => !trustedKeys(config).has(k));
      if (round === 0) already.push(...keys.filter((k) => !missing.includes(k)));
      if (missing.length === 0) {
        outcome = 'same';
      } else {
        const next = withTrust(config, missing);
        const out = `${JSON.stringify(next, null, 2)}${text.endsWith('\n') ? '\n' : ''}`;
        backup ??= await keepBackup(text, options);
        await options.beforeRename?.();
        outcome = (await replaceIfUnchanged(target, out, before)) ? 'changed' : 'raced';
        if (outcome === 'changed') {
          options.afterRename?.();
          writes++;
          for (const k of missing) written.add(k);
        }
      }
    } finally {
      await release();
    }
    if (outcome === 'raced') continue;
    if (outcome === 'same') return { ok: true, written: [...written], already, backup, writes };
    await sleep(verifyAfterMs);
    const check = await readTrusted(options.file);
    if ('keys' in check && keys.every((k) => check.keys.has(k))) return { ok: true, written: [...written], already, backup, writes };
  }
  return {
    ok: false,
    message: `Claude Code kept rewriting ${options.file} while trust was written (${attempts} tries); nothing of yours was lost. Try again in a moment.`,
  };
}

/** The JSON text with the whitespace outside strings taken out, as JSON.stringify would write it with no indent. */
function withoutSpace(text: string): string {
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (inString) {
      out += c;
      if (c === '\\') out += text[++i] ?? '';
      else if (c === '"') inString = false;
    } else if (c === '"') {
      out += c;
      inString = true;
    } else if (c !== ' ' && c !== '\n' && c !== '\r' && c !== '\t') {
      out += c;
    }
  }
  return out;
}

/** The config with hasTrustDialogAccepted set for each key; every other field as it was. */
export function withTrust(config: Record<string, unknown>, keys: string[]): Record<string, unknown> {
  const projects = isObject(config.projects) ? { ...config.projects } : {};
  for (const key of keys) {
    const entry = projects[key];
    projects[key] = isObject(entry) ? { ...entry, hasTrustDialogAccepted: true } : { hasTrustDialogAccepted: true };
  }
  // The same key order: projects stays where it was, or goes last when the file had none.
  return Object.hasOwn(config, 'projects') ? Object.fromEntries(Object.entries(config).map(([k, v]) => [k, k === 'projects' ? projects : v])) : { ...config, projects };
}

/** Writes a temp file next to `target` with its mode, then renames it over `target` unless `target` changed since `before`. */
async function replaceIfUnchanged(target: string, text: string, before: Stats): Promise<boolean> {
  const temp = path.join(path.dirname(target), `.${path.basename(target)}.bulbboard-${process.pid}-${randomBytes(4).toString('hex')}.tmp`);
  const handle = await open(temp, 'wx', Number(before.mode) & 0o777);
  try {
    await handle.writeFile(text, 'utf8');
    await handle.sync();
  } catch (err) {
    await handle.close();
    await rm(temp, { force: true });
    throw err;
  }
  await handle.close();
  try {
    // The look and the rename in one go, with nothing awaited between them: another writer's rename can
    // only land in the few microseconds between two system calls, not across a trip through the event loop.
    const now = statSync(target);
    if (now.ino !== before.ino || now.size !== before.size || now.mtimeMs !== before.mtimeMs) {
      await rm(temp, { force: true });
      return false;
    }
    renameSync(temp, target);
    return true;
  } catch (err) {
    await rm(temp, { force: true });
    throw err;
  }
}

/** A copy of the file as it was, in backupDir (700), mode 600; only the newest `keepBackups` stay. */
async function keepBackup(text: string, options: GrantOptions): Promise<string> {
  await mkdir(options.backupDir, { recursive: true, mode: 0o700 });
  // mkdir leaves a folder that was already there as it was: the copies hold account details.
  await chmod(options.backupDir, 0o700);
  const stamp = (options.now?.() ?? new Date()).toISOString().replace(/[:.]/g, '-');
  const file = path.join(options.backupDir, `claude.json.${stamp}.${randomBytes(2).toString('hex')}.bak`);
  await writeFile(file, text, { mode: 0o600, flag: 'wx' });
  const keep = options.keepBackups ?? 10;
  const all = (await readdir(options.backupDir)).filter((n) => /^claude\.json\..+\.bak$/.test(n)).sort();
  for (const old of all.slice(0, Math.max(0, all.length - keep))) await rm(path.join(options.backupDir, old), { force: true });
  return file;
}

/** A lock older than this is a leftover (proper-lockfile's default). */
const STALE_LOCK_MS = 10_000;

/**
 * Takes Claude Code's config lock, a folder made with mkdir, when it is free within waitMs. Held by
 * someone else past that (or left over), the write goes on without it: the inode, size and time check
 * keeps it from overwriting a newer file. Never removes a lock it did not make.
 */
async function takeLock(lockDir: string, waitMs: number, onWait?: () => void): Promise<() => Promise<void>> {
  const until = Date.now() + waitMs;
  for (;;) {
    try {
      await mkdir(lockDir);
      return () => rmdir(lockDir).catch(() => undefined);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST') return async () => undefined;
      const age = await stat(lockDir).then((s) => Date.now() - s.mtimeMs, () => 0);
      if (age > STALE_LOCK_MS || Date.now() >= until) return async () => undefined;
      onWait?.();
      await sleep(5);
    }
  }
}

// ---------- Bulbboard's own folders: setup ----------

/** Whether this process runs inside a Claude Code session (its Bash tool), where nothing trusts a folder. */
export const inClaudeSession = (env: NodeJS.ProcessEnv): boolean => Boolean(env.CLAUDE_CODE_SESSION_ID || env.CLAUDECODE);

/**
 * How a folder's trust will stand once it exists: trustOf when it is there; else its key under the real
 * path of the nearest folder above it that is, trusted when an entry on it or above it says so (setup
 * plans before it makes the folder).
 */
async function plannedTrust(folder: string, keys: TrustedKeys, home: string): Promise<FolderTrust> {
  const there = await trustOf(folder, keys, home);
  if (there.real !== null) return there;
  let base = path.dirname(folder);
  let real: string | null = null;
  for (;;) {
    real = await realpath(base).then((r) => nfc(r), () => null);
    if (real !== null || path.dirname(base) === base) break;
    base = path.dirname(base);
  }
  const key = nfc(path.join(real ?? base, path.relative(base, folder)));
  const repo = real ? await gitRepoOf(real) : null;
  for (let dir = key; ; ) {
    if (keys.has(dir)) return { folder, real: null, key, trusted: true, by: dir === key ? 'own' : 'parent', from: dir, refused: null };
    if (repo && dir === repo.top) break;
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return { folder, real: null, key: repo ? repo.main : key, trusted: false, by: null, from: null, refused: grantProblem(repo ? repo.main : key, home) };
}

export interface OwnFolderTrust {
  /** What will happen, or why nothing will, in a line for `setup`. */
  detail: string;
  /** Makes the folders (700) and trusts them; absent when there is nothing to do or it may not be done now. */
  apply?: () => Promise<void>;
}

/**
 * `bulbboard setup` trusts Bulbboard's own folders (the orchestrator's and the reviews
 * folder) for Claude Code, as Claude Code's own trust prompt would; no other folder, and never from
 * inside a Claude Code session: there the line says to trust them on the page.
 */
export async function ownFolderTrust(folders: string[], { home, env, backupDir }: { home: string; env: NodeJS.ProcessEnv; backupDir: string }): Promise<OwnFolderTrust> {
  const file = claudeConfigFile(home, env);
  const read = await readTrusted(file);
  if ('error' in read) return { detail: `${read.error}; Bulbboard's folders are not trusted from here. Trust them on the page: Health, Folder trust.` };
  const states = await Promise.all(folders.map((f) => plannedTrust(f, read.keys, home)));
  const todo = states.filter((s) => !s.trusted);
  const names = (list: FolderTrust[]) => list.map((s) => s.folder).join(' and ');
  if (todo.length === 0) return { detail: `Claude Code trusts ${names(states)}.` };
  const refused = todo.filter((s) => s.refused !== null || s.key === null);
  if (refused.length) return { detail: refused.map((s) => s.refused ?? `${s.folder} cannot be trusted.`).join(' ') };
  if (inClaudeSession(env)) {
    return { detail: `${names(todo)} ${todo.length === 1 ? 'is' : 'are'} not trusted, and this runs inside a Claude Code session, which never trusts a folder. Trust them on the page (Health, Folder trust), or run this in a terminal of your own.` };
  }
  if (!(await stat(file).then(() => true, () => false))) {
    return { detail: `${file} is not there yet: run claude once in a terminal, then this again, to trust ${names(todo)}.` };
  }
  return {
    detail: `Trust ${names(todo)} for Claude Code: hasTrustDialogAccepted in ${file}, so the orchestrator and reviews start there. Only that field changes; a copy of the file goes to ${backupDir} first.`,
    apply: async () => {
      for (const s of todo) await mkdir(s.folder, { recursive: true, mode: 0o700 });
      const result = await grantTrust([...new Set(todo.map((s) => s.key!))], { file, backupDir });
      if (!result.ok) throw new Error(result.message);
    },
  };
}

// ---------- what the page shows ----------

/** A folder Bulbboard needs Claude Code to trust: each scanned repo, the orchestrator's folder, the reviews folder. */
export interface NeededFolder {
  folder: string;
  kind: 'repo' | 'orchestrator' | 'reviews';
  name: string;
  /** The repo folder it was found under (Settings, Repo folders); null for Bulbboard's own. */
  root: string | null;
}

/** A start Claude Code refused because its folder is untrusted: the folder, and the sessions that could not start. */
export interface RefusedStart {
  folder: string;
  names: string[];
  at: number;
}

export interface TrustView {
  /** ~/.claude.json, where trust is kept. */
  file: string;
  /** Why trust could not be read; the folders then all show as untrusted. */
  error: string | null;
  folders: Array<NeededFolder & FolderTrust>;
  /** Starts refused as untrusted whose folder is still untrusted, newest first. */
  refused: Array<RefusedStart & { trust: FolderTrust }>;
}

export interface TrustWatchOptions {
  file: string;
  home: string;
  backupDir: string;
  folders: () => NeededFolder[];
  now?: () => number;
  /** Tests: faster checks after a write. */
  grant?: Partial<Pick<GrantOptions, 'verifyAfterMs' | 'lockWaitMs' | 'attempts'>>;
}

export type TrustGrant = { ok: true; message: string; trusted: string[] } | { ok: false; code: 'invalid' | 'not-found' | 'failed'; message: string };

/** A refused start is forgotten after this, trusted or not. */
const REFUSED_FOR_MS = 24 * 60 * 60_000;

/**
 * The trust of the folders Bulbboard needs, read again when ~/.claude.json or the folders change, and
 * the starts Claude Code refused as untrusted (kept in memory: a restart forgets them, and the next
 * refused start brings one back).
 */
/** Whether `folder` is `parent` or a folder below it, by the paths as written. */
function isInside(folder: string, parent: string): boolean {
  const rel = path.relative(parent, folder);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export class TrustWatch {
  #options: TrustWatchOptions;
  #refused = new Map<string, RefusedStart>();
  #cache: { signature: string; view: TrustView } | null = null;

  constructor(options: TrustWatchOptions) {
    this.#options = options;
  }

  #now(): number {
    return this.#options.now?.() ?? Date.now();
  }

  /** Called when `claude --bg` answered "Workspace not trusted" in cwd. */
  refusedStart(cwd: string, name: string | null): void {
    // A start in a folder under Bulbboard's own (a review's folder under reviews) names that own folder:
    // its trust covers every plain folder below it, so one Trust serves every later review too.
    const own = this.#options.folders().find((f) => f.kind !== 'repo' && isInside(cwd, f.folder));
    const folder = own?.folder ?? cwd;
    const known = this.#refused.get(folder);
    const names = [...new Set([...(known?.names ?? []), ...(name ? [name] : [])])].slice(-10);
    // Taken out and put back, so the map holds the folders in the order of their last refusal: view()
    // lists them newest first by that order, never by the clock, where two refusals share a millisecond.
    this.#refused.delete(folder);
    this.#refused.set(folder, { folder, names, at: this.#now() });
    this.#cache = null;
  }

  async view(): Promise<TrustView> {
    const { file, home } = this.#options;
    const now = this.#now();
    for (const [folder, r] of this.#refused) if (now - r.at > REFUSED_FOR_MS) this.#refused.delete(folder);
    const folders = this.#options.folders();
    const seen = await stat(file).then((s) => `${s.ino}:${s.mtimeMs}:${s.size}`, () => 'none');
    const signature = JSON.stringify([seen, folders, [...this.#refused.values()]]);
    if (this.#cache?.signature === signature) return this.#cache.view;
    const read = await readTrusted(file);
    const keys = 'keys' in read ? read.keys : new Set<string>();
    const listed = await Promise.all(folders.map(async (f) => ({ ...f, ...(await trustOf(f.folder, keys, home)) })));
    const refused: TrustView['refused'] = [];
    for (const r of [...this.#refused.values()].reverse()) {
      const trust = await trustOf(r.folder, keys, home);
      if (trust.trusted) this.#refused.delete(r.folder);
      else refused.push({ ...r, trust });
    }
    const view: TrustView = { file, error: 'error' in read ? read.error : null, folders: listed, refused };
    // Keyed on what was there before refused starts that are trusted now were dropped.
    this.#cache = { signature: JSON.stringify([seen, folders, [...this.#refused.values()]]), view };
    return view;
  }

  /**
   * Trusts the named folders: each must be one the page lists (a needed folder, or one a start was
   * refused in), and none may be refused by grantProblem. The keys are worked out from the folders on
   * disk here, never taken from the request.
   */
  async grant(folders: string[]): Promise<TrustGrant> {
    if (folders.length === 0) return { ok: false, code: 'invalid', message: 'Name the folders to trust.' };
    const view = await this.view();
    const listed = new Set([...view.folders.map((f) => f.folder), ...view.refused.map((r) => r.folder)]);
    const unknown = folders.filter((f) => !listed.has(f));
    if (unknown.length) return { ok: false, code: 'not-found', message: `Bulbboard does not list ${unknown.join(', ')}: only the folders its page lists can be trusted from it.` };
    const read = await readTrusted(this.#options.file);
    if ('error' in read) return { ok: false, code: 'failed', message: read.error };
    const now = await Promise.all(folders.map((f) => trustOf(f, read.keys, this.#options.home)));
    const refused = now.filter((t) => !t.trusted && (t.refused !== null || t.key === null));
    if (refused.length) return { ok: false, code: 'invalid', message: refused.map((t) => t.refused ?? `${t.folder} cannot be trusted.`).join(' ') };
    const keys = [...new Set(now.filter((t) => !t.trusted).map((t) => t.key!))];
    if (keys.length === 0) return { ok: true, message: 'Already trusted.', trusted: [] };
    const result = await grantTrust(keys, { file: this.#options.file, backupDir: this.#options.backupDir, ...this.#options.grant });
    this.#cache = null;
    if (!result.ok) return { ok: false, code: 'failed', message: result.message };
    for (const f of folders) this.#refused.delete(f);
    const backup = result.backup ? ` The file as it was is kept in ${result.backup}.` : '';
    return { ok: true, message: `Trusted ${keys.length === 1 ? keys[0] : `${keys.length} folders`} for Claude Code.${backup}`, trusted: keys };
  }
}
