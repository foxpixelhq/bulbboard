import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { type FileHandle, lstat, open, readFile, readdir } from 'node:fs/promises';
import { homedir, userInfo } from 'node:os';
import path from 'node:path';
import { ENV_PREFIX, NAME } from './brand.ts';
import { parseConnect } from './moduleProxy.ts';
import { isRecord } from './parsers/errors.ts';
import { writeAtomically } from './store.ts';

/**
 * Modules: code of the person's own that plugs into the page (docs/modules.md). Each one is a folder
 * ~/.config/bulbboard/modules/<id>/ with a manifest (module.json) and one ES module file. The page runs
 * that code with its own rights, so only this folder counts, and only when nobody else could have
 * written it:
 * - the modules folder and every folder above it, up to your home folder (up to / when the modules
 *   folder is outside it), is no link, belongs to you (the folders above it may belong to root) and
 *   nobody else may write it: no group or other write bit, and on macOS no ACL entry that lets someone
 *   else write;
 * - each module folder, its manifest and its code file are no link, are yours, and nobody else may
 *   write them, by mode bits or ACL.
 * A link could point into a repo, which anyone with a pull request can write. Nothing comes from the
 * network, and nothing is read from a repo.
 *
 * Any program running as you can still write a module there, a session included. So a module runs only
 * after you approved its code in Settings › Modules: the SHA-256 of its manifest, its code file and its
 * server part (when it has one) is kept outside the modules folder (module-approvals.json), and a module
 * that is new or changed since waits for you again.
 *
 * The addresses a module lists in "connect" (its own server) are reached only through the relay
 * (src/moduleProxy.ts), and only those you allowed: that consent is kept in the same file, by origin.
 */

/** A module's id, which is its folder's name: lowercase letters, digits and dashes, starting with a letter. */
export const MODULE_ID = /^[a-z][a-z0-9-]{0,39}$/;
export const MANIFEST = 'module.json';
const DEFAULT_MAIN = 'module.js';
const MAIN = /^[\w-]+\.m?js$/;
const VERSION = /^\d+\.\d+\.\d+(?:-[\w.]+)?$/;
const HASH = /^[0-9a-f]{64}$/;
const MAX_MANIFEST = 16 * 1024;
export const MAX_CODE = 512 * 1024;
/** More folders than this are not read: a modules folder is a handful, not a package store. */
export const MAX_MODULES = 20;
const MAX_NAME = 40;
const MAX_DESCRIPTION = 200;

/** A module as the server found it: ready for the page (approved or waiting for you), or refused with the reason. */
export type InstalledModule =
  | {
      id: string;
      folder: string;
      ok: true;
      name: string;
      version: string;
      main: string;
      description: string | null;
      /** SHA-256 of module.json and of the code file, as read now. */
      manifestHash: string;
      codeHash: string;
      /** The server part's file name and SHA-256 (docs/modules.md, server.js); null without one. */
      server: string | null;
      serverHash: string | null;
      /** The addresses it lists in "connect", each with whether you allowed it for the relay. */
      connect: Array<{ origin: string; allowed: boolean }>;
      /** When the manifest or the code file last changed (ISO). */
      changedAt: string;
      /** You approved exactly this manifest and code (Settings › Modules); only then does it run. */
      approved: boolean;
    }
  | { id: string; folder: string; ok: false; reason: string };

/** GET /api/modules: the folder modules live in, what is in it, and what is wrong with the folder itself. */
export interface ModulesAnswer {
  dir: string;
  modules: InstalledModule[];
  /** Why no module in the folder is read (it is a link, someone else may write it, modules are off); null when none. */
  problem: string | null;
}

/** For each path that someone else may write through an ACL entry, that entry; a path missing from the answer is refused. */
export type AclCheck = (paths: string[]) => Promise<Map<string, string | null>>;

export interface ModuleOptions {
  /** The person Bulbboard runs as; each folder and file must be theirs. Tests hand in another. */
  uid?: number | null;
  /** Where the walk up from the modules folder stops (your home folder); tests hand in their own. */
  home?: string;
  /** Who an ACL lets write (macOS); tests hand in their own. */
  acl?: AclCheck;
  /** The approvals you gave, by module id; none when left out. */
  approvals?: Approvals;
  /** The addresses you allowed, by module id; none when left out. */
  consents?: Consents;
}

/** What you approved of one module: the SHA-256 of its manifest, its code file and its server part (if any), and when. */
export interface Approval {
  manifest: string;
  code: string;
  server?: string;
  at: string;
}
export type Approvals = Record<string, Approval>;
/** The origins you allowed each module to reach through the relay, with when. */
export type Consents = Record<string, Record<string, string>>;

type Checked = { ok: true } | { ok: false; reason: string };

const ROOT = 0;
const own = (uid: number | null, fileUid: number, rootToo = false): boolean => uid === null || fileUid === uid || (rootToo && fileUid === ROOT);
/** Writable by the group or by everyone: someone else could change the code. */
const othersWrite = (mode: number): boolean => (mode & 0o022) !== 0;
const myUid = (options: ModuleOptions): number | null => (options.uid !== undefined ? options.uid : (process.getuid?.() ?? null));
const sha256 = (text: Buffer | string): string => createHash('sha256').update(text).digest('hex');

/** Why a folder or file someone else could have written must not run, or ok. */
function safe(what: string, info: { uid: number; mode: number }, uid: number | null, rootToo = false): Checked {
  if (!own(uid, info.uid, rootToo)) return { ok: false, reason: `${what} belongs to another user.` };
  if (othersWrite(info.mode)) return { ok: false, reason: `${what} can be written by other users (chmod go-w).` };
  return { ok: true };
}

/**
 * ACL rights that let someone change a file or what a folder holds. An "allow" entry with one of these
 * for anyone but you makes the path writable by them, whatever its mode bits say (chmod +a on macOS).
 */
const WRITE_RIGHTS = new Set(['write', 'append', 'delete', 'add_file', 'add_subdirectory', 'delete_child', 'writeattr', 'writeextattr', 'writesecurity', 'chown']);
const ACL_ENTRY = /^\s*\d+:\s+(.+?)\s+(?:inherited\s+)?(allow|deny)\s+([\w,]+)\s*$/;

/**
 * The ACL entries `ls -led` prints under each path, read back by path: the entry that lets someone else
 * write, or null. A path ls did not print (gone, unreadable) is left out, and so refused.
 */
export function parseAcl(output: string, paths: string[], me: string): Map<string, string | null> {
  const found = new Map<string, string | null>();
  let current: string | null = null;
  for (const line of output.split('\n')) {
    const entry = ACL_ENTRY.exec(line);
    if (entry && current !== null) {
      const [, who, kind, rights] = entry;
      const writes = rights!.split(',').some((r) => WRITE_RIGHTS.has(r));
      if (kind === 'allow' && writes && who !== `user:${me}` && found.get(current) === null) found.set(current, line.trim().replace(/^\d+:\s+/, ''));
      continue;
    }
    // A path's own line ends in the path, as given: " /Users/me/.config/bulbboard/modules".
    current = paths.find((p) => line.endsWith(` ${p}`)) ?? null;
    if (current !== null && !found.has(current)) found.set(current, null);
  }
  return found;
}

/** macOS: ls -led prints each path's ACL. Elsewhere none is read: a POSIX ACL shows in the group bits. */
const lsAcl: AclCheck = (paths) =>
  process.platform !== 'darwin'
    ? Promise.resolve(new Map(paths.map((p) => [p, null])))
    : new Promise((resolve) => {
        // ls exits 1 when a path is gone; what it printed for the others still counts.
        execFile('/bin/ls', ['-led', '--', ...paths], { timeout: 10_000, maxBuffer: 1024 * 1024 }, (_err, stdout) => resolve(parseAcl(String(stdout ?? ''), paths, userInfo().username)));
      });

/** The paths an ACL lets someone else write, or that could not be checked, as a refusal. */
async function aclProblem(paths: Array<[what: string, file: string]>, acl: AclCheck): Promise<Checked> {
  const found = await acl(paths.map(([, file]) => file));
  for (const [what, file] of paths) {
    if (!found.has(file)) return { ok: false, reason: `Who else may write ${what} could not be checked.` };
    const entry = found.get(file);
    if (entry) return { ok: false, reason: `${what} can be written by someone else through an ACL (${entry}); remove it with chmod -N.` };
  }
  return { ok: true };
}

/** The folders from `dir` up to `home` when it is inside it, else up to /: each is checked. */
export function foldersUp(dir: string, home: string): string[] {
  const folders = [dir];
  let at = dir;
  while (at !== home && path.dirname(at) !== at) {
    at = path.dirname(at);
    folders.push(at);
  }
  return folders;
}

/**
 * The modules folder and every folder above it, up to your home folder (or /): real folders, no link,
 * yours (above the modules folder root's too), writable by nobody else, by mode or ACL. Null when the
 * modules folder is not there: nothing installed.
 */
async function checkDir(dir: string, uid: number | null, options: ModuleOptions): Promise<Checked | null> {
  const info = await lstat(dir).catch(() => null);
  if (!info) return null;
  const folders = foldersUp(dir, options.home ?? homedir());
  for (const folder of folders) {
    const at = folder === dir ? info : await lstat(folder).catch(() => null);
    if (!at) return { ok: false, reason: `${folder} cannot be read.` };
    if (at.isSymbolicLink()) return { ok: false, reason: `${folder} is a link; modules are read only from real folders, every folder on the way included.` };
    if (!at.isDirectory()) return { ok: false, reason: `${folder} is not a folder.` };
    const mine = safe(folder, at, uid, folder !== dir);
    if (!mine.ok) return mine;
  }
  return aclProblem(
    folders.map((f) => [f, f]),
    options.acl ?? lsAcl,
  );
}

/** Opens a file of a module without following a link, and checks it is a plain file of yours that fits. */
async function openSafe(file: string, max: number, uid: number | null): Promise<{ handle: FileHandle; changed: number } | { reason: string }> {
  let handle: FileHandle;
  try {
    handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return { reason: `${path.basename(file)} is missing.` };
    if (code === 'ELOOP') return { reason: `${path.basename(file)} is a link; a module's files must be real files.` };
    return { reason: `${path.basename(file)} cannot be read (${code ?? 'error'}).` };
  }
  // The checks are made on the file opened, so a file swapped after them is not the one read.
  const info = await handle.stat();
  const problem = !info.isFile()
    ? `${path.basename(file)} is not a file.`
    : info.size > max
      ? `${path.basename(file)} is larger than ${Math.round(max / 1024)} KB.`
      : (() => {
          const mine = safe(path.basename(file), info, uid);
          return mine.ok ? null : mine.reason;
        })();
  if (problem) {
    await handle.close();
    return { reason: problem };
  }
  return { handle, changed: info.mtimeMs };
}

async function readSafe(file: string, max: number, uid: number | null): Promise<{ text: Buffer; changed: number } | { reason: string }> {
  const opened = await openSafe(file, max, uid);
  if ('reason' in opened) return opened;
  try {
    return { text: await opened.handle.readFile(), changed: opened.changed };
  } finally {
    await opened.handle.close();
  }
}

const oneLine = (value: unknown): string | null => (typeof value === 'string' && !/[\x00-\x1f\x7f]/.test(value) ? value.trim() : null);

/** The manifest's fields, or what is wrong with them. */
export function parseManifest(
  raw: unknown,
  id: string,
): { name: string; version: string; main: string; description: string | null; server: string | null; connect: string[] } | { reason: string } {
  if (!isRecord(raw)) return { reason: `${MANIFEST} must be a JSON object.` };
  if (raw.id !== id) return { reason: `${MANIFEST} must say "id": "${id}", the folder's name.` };
  const name = oneLine(raw.name);
  if (!name || name.length > MAX_NAME) return { reason: `${MANIFEST} needs a "name" of 1 to ${MAX_NAME} characters on one line.` };
  if (typeof raw.version !== 'string' || !VERSION.test(raw.version)) return { reason: `${MANIFEST} needs a "version" such as 1.0.0.` };
  const main = raw.main === undefined ? DEFAULT_MAIN : raw.main;
  if (typeof main !== 'string' || !MAIN.test(main)) return { reason: `${MANIFEST}'s "main" must be a file name in the module's folder, ending in .js or .mjs.` };
  const description = raw.description === undefined ? null : oneLine(raw.description);
  if (description === null && raw.description !== undefined) return { reason: `${MANIFEST}'s "description" must be text on one line.` };
  if (description !== null && description.length > MAX_DESCRIPTION) return { reason: `${MANIFEST}'s "description" is at most ${MAX_DESCRIPTION} characters.` };
  const server = raw.server === undefined ? null : raw.server;
  if (server !== null && (typeof server !== 'string' || !MAIN.test(server) || server === main)) {
    return { reason: `${MANIFEST}'s "server" must be a file name in the module's folder, ending in .js or .mjs, other than "main".` };
  }
  const connect = parseConnect(raw.connect);
  if ('reason' in connect) return { reason: `${MANIFEST}: ${connect.reason}` };
  return { name, version: raw.version, main, description, server, connect: connect.origins };
}

type Read = { module: InstalledModule; code: string | null; serverCode: string | null };

/** One module's folder, read and checked: its manifest, its code and their hashes. */
async function readModule(dir: string, id: string, uid: number | null, options: ModuleOptions): Promise<Read> {
  const folder = path.join(dir, id);
  const refused = (reason: string): Read => ({ module: { id, folder, ok: false, reason }, code: null, serverCode: null });
  if (!MODULE_ID.test(id)) return refused('A module folder is named with lowercase letters, digits and dashes, starting with a letter.');
  const info = await lstat(folder).catch(() => null);
  if (!info) return refused('The folder is gone.');
  if (info.isSymbolicLink()) return refused('The folder is a link; a module must be a real folder in the modules folder.');
  if (!info.isDirectory()) return refused('Not a folder.');
  const mine = safe('The folder', info, uid);
  if (!mine.ok) return refused(mine.reason);
  const manifestFile = path.join(folder, MANIFEST);
  const manifest = await readSafe(manifestFile, MAX_MANIFEST, uid);
  if ('reason' in manifest) return refused(manifest.reason);
  let raw: unknown;
  try {
    raw = JSON.parse(manifest.text.toString('utf8'));
  } catch {
    return refused(`${MANIFEST} is not valid JSON.`);
  }
  const fields = parseManifest(raw, id);
  if ('reason' in fields) return refused(fields.reason);
  const codeFile = path.join(folder, fields.main);
  const code = await readSafe(codeFile, MAX_CODE, uid);
  if ('reason' in code) return refused(code.reason);
  const serverFile = fields.server === null ? null : path.join(folder, fields.server);
  const server = serverFile === null ? null : await readSafe(serverFile, MAX_CODE, uid);
  if (server && 'reason' in server) return refused(server.reason);
  const files: Array<[what: string, file: string]> = [
    ['The folder', folder],
    [MANIFEST, manifestFile],
    [fields.main, codeFile],
  ];
  if (serverFile !== null) files.push([fields.server!, serverFile]);
  const acl = await aclProblem(files, options.acl ?? lsAcl);
  if (!acl.ok) return refused(acl.reason);
  const manifestHash = sha256(manifest.text);
  const codeHash = sha256(code.text);
  const serverHash = server ? sha256(server.text) : null;
  const approval = options.approvals?.[id];
  const allowed = options.consents?.[id] ?? {};
  const { connect, ...rest } = fields;
  return {
    module: {
      id,
      folder,
      ok: true,
      ...rest,
      manifestHash,
      codeHash,
      serverHash,
      connect: connect.map((origin) => ({ origin, allowed: Object.hasOwn(allowed, origin) })),
      changedAt: new Date(Math.max(manifest.changed, code.changed, server?.changed ?? 0)).toISOString(),
      approved: approval?.manifest === manifestHash && approval.code === codeHash && (approval.server ?? null) === serverHash,
    },
    code: code.text.toString('utf8'),
    serverCode: server ? server.text.toString('utf8') : null,
  };
}

/** Every module in `dir` (~/.config/bulbboard/modules), by id; none when the folder is not there. */
export async function listModules(dir: string, options: ModuleOptions = {}): Promise<ModulesAnswer> {
  const uid = myUid(options);
  const checked = await checkDir(dir, uid, options);
  if (checked === null) return { dir, modules: [], problem: null };
  if (!checked.ok) return { dir, modules: [], problem: checked.reason };
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  // Hidden entries (.DS_Store) and plain files are not modules; a folder or a link is one, or a refused one.
  const names = entries
    .filter((e) => !e.name.startsWith('.') && (e.isDirectory() || e.isSymbolicLink()))
    .map((e) => e.name)
    .sort();
  const modules = await Promise.all(names.slice(0, MAX_MODULES).map(async (id) => (await readModule(dir, id, uid, options)).module));
  const problem = names.length > MAX_MODULES ? `Only the first ${MAX_MODULES} module folders are read.` : null;
  return { dir, modules, problem };
}

/**
 * Module `id` as it is now, checked again as it is read: its code and hash, and whether you approved
 * exactly this code; null when it may not run at all.
 */
export async function moduleCode(
  dir: string,
  id: string,
  options: ModuleOptions = {},
): Promise<{
  text: string;
  hash: string;
  manifestHash: string;
  approved: boolean;
  module: Extract<InstalledModule, { ok: true }>;
  /** The server part as read now, with its SHA-256; null without one. */
  server: { text: string; hash: string } | null;
} | null> {
  if (!MODULE_ID.test(id)) return null;
  const uid = myUid(options);
  const checked = await checkDir(dir, uid, options);
  if (!checked?.ok) return null;
  const found = await readModule(dir, id, uid, options);
  if (!found.module.ok || found.code === null) return null;
  const server = found.serverCode !== null && found.module.serverHash !== null ? { text: found.serverCode, hash: found.module.serverHash } : null;
  return { text: found.code, hash: found.module.codeHash, manifestHash: found.module.manifestHash, approved: found.module.approved, module: found.module, server };
}

/** The approvals in `file`; none when it is missing or not what Bulbboard writes. */
export async function readApprovals(file: string): Promise<Approvals> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return {};
  }
  const kept: Approvals = {};
  const modules = isRecord(raw) && isRecord(raw.modules) ? raw.modules : {};
  for (const [id, value] of Object.entries(modules)) {
    if (!MODULE_ID.test(id) || !isRecord(value)) continue;
    if (typeof value.manifest === 'string' && HASH.test(value.manifest) && typeof value.code === 'string' && HASH.test(value.code)) {
      const server = typeof value.server === 'string' && HASH.test(value.server) ? { server: value.server } : {};
      kept[id] = { manifest: value.manifest, code: value.code, ...server, at: typeof value.at === 'string' ? value.at : '' };
    }
  }
  return kept;
}

/** The addresses you allowed in `file`, by module and origin; none when missing or not what Bulbboard writes. */
export async function readConsents(file: string): Promise<Consents> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return {};
  }
  const kept: Consents = {};
  const connect = isRecord(raw) && isRecord(raw.connect) ? raw.connect : {};
  for (const [id, origins] of Object.entries(connect)) {
    if (!MODULE_ID.test(id) || !isRecord(origins)) continue;
    for (const [origin, at] of Object.entries(origins)) {
      const parsed = parseConnect([origin]);
      if ('origins' in parsed && parsed.origins[0] === origin) (kept[id] ??= {})[origin] = typeof at === 'string' ? at : '';
    }
  }
  return kept;
}

/** What the server does with modules: list them, send an approved one's code, record an approval. */
export interface ModuleStore {
  list(): Promise<ModulesAnswer>;
  /** The code of an approved module, with its hash; null when it may not run or waits for approval. */
  code(id: string): Promise<{ text: string; hash: string } | null>;
  /** The server part of an approved module, as read and checked now; null without one, or when it may not run. */
  serverPart(id: string): Promise<{ text: string; hash: string; name: string; version: string } | null>;
  /**
   * Approves module `id` as it is now, if it is still the manifest and code the page showed (their
   * hashes, the server part's too when it has one): the page approves only what the person saw.
   */
  approve(id: string, seen: { manifest: unknown; code: unknown; server?: unknown }): Promise<Approved>;
  /** Allows an address module `id` lists for the relay, or takes it back; only the page does. */
  consent(id: string, origin: unknown, allow: boolean): Promise<Approved>;
  /** For the relay: what an approved module lists and what you allowed of it; null when it is not there or not approved as it is now. */
  allowed(id: string): Promise<{ listed: string[]; consented: string[] } | null>;
}

export type Approved = { ok: true; name: string } | { ok: false; code: 'not-found' | 'changed' | 'invalid'; message: string };

export interface StoreOptions extends Omit<ModuleOptions, 'approvals'> {
  dir: string;
  /** module-approvals.json, outside the modules folder. */
  approvals: string;
  /** <prefix>MODULES=off: no module is listed or sent, for a module that hangs the page. */
  off?: boolean;
  now?: () => Date;
}

export const MODULES_OFF = `Modules are off: ${NAME} was started with ${ENV_PREFIX}MODULES=off.`;

export function createModuleStore({ dir, approvals: file, off = false, now = () => new Date(), ...options }: StoreOptions): ModuleStore {
  const withApprovals = async (): Promise<ModuleOptions> => ({ ...options, approvals: await readApprovals(file), consents: await readConsents(file) });
  let writing: Promise<unknown> = Promise.resolve();
  /** One write at a time, each from the file as the one before left it. */
  const queued = <T>(change: () => Promise<T>): Promise<T> => {
    const result = writing.then(change);
    writing = result.catch(() => undefined);
    return result;
  };
  const save = (modules: Approvals, connect: Consents) => writeAtomically(file, `${JSON.stringify({ modules, connect }, null, 2)}\n`);
  /** Whether module `id`'s folder is gone for sure (not there at all; a folder that cannot be read is not gone). */
  const gone = async (id: string) => MODULE_ID.test(id) && (await lstat(path.join(dir, id)).then(() => false, (err: NodeJS.ErrnoException) => err.code === 'ENOENT'));
  /** The addresses allowed for a module whose folder is gone are forgotten: a later module with its id asks again. */
  const forgetGone = async () => {
    const candidates: string[] = [];
    for (const id of Object.keys(await readConsents(file))) if (await gone(id)) candidates.push(id);
    if (candidates.length === 0) return;
    await queued(async () => {
      const consents = await readConsents(file);
      let changed = false;
      for (const id of candidates) {
        if (consents[id] && (await gone(id))) {
          delete consents[id];
          changed = true;
        }
      }
      if (changed) await save(await readApprovals(file), consents);
    });
  };
  /** Module `id` as listed now, or why it cannot be approved or allowed anything. */
  const current = async (id: string): Promise<Extract<InstalledModule, { ok: true }> | { ok: false; code: 'not-found'; message: string }> => {
    const found = (await listModules(dir, await withApprovals())).modules.find((m) => m.id === id);
    if (!found || !found.ok) return { ok: false, code: 'not-found', message: found && !found.ok ? found.reason : 'No such module, or it may not run.' };
    return found;
  };
  return {
    async list() {
      if (off) return { dir, modules: [], problem: MODULES_OFF };
      await forgetGone().catch((err) => console.error('Could not forget the addresses of a deleted module:', err));
      return listModules(dir, await withApprovals());
    },
    async code(id) {
      if (off) return null;
      const found = await moduleCode(dir, id, await withApprovals());
      return found?.approved ? { text: found.text, hash: found.hash } : null;
    },
    async serverPart(id) {
      if (off) return null;
      const found = await moduleCode(dir, id, await withApprovals());
      return found?.approved && found.server ? { ...found.server, name: found.module.name, version: found.module.version } : null;
    },
    async approve(id, seen) {
      if (off) return { ok: false, code: 'invalid', message: MODULES_OFF };
      const isHash = (value: unknown): value is string => typeof value === 'string' && HASH.test(value);
      const { manifest, code } = seen;
      const server = seen.server ?? null;
      if (!isHash(manifest) || !isHash(code) || (server !== null && !isHash(server))) {
        return { ok: false, code: 'invalid', message: 'Name the module and the hashes of what you saw.' };
      }
      // One approval at a time: each starts from the file the one before wrote.
      return queued(async (): Promise<Approved> => {
        const found = await current(id);
        if (!found.ok) return found;
        if (found.manifestHash !== manifest || found.codeHash !== code || found.serverHash !== server) {
          return { ok: false, code: 'changed', message: 'The module changed since this page listed it. Look at it again before you approve it.' };
        }
        const all = await readApprovals(file);
        all[id] = { manifest, code, ...(server !== null ? { server } : {}), at: now().toISOString() };
        await save(all, await readConsents(file));
        return { ok: true, name: found.name };
      });
    },
    async consent(id, origin, allow) {
      if (off) return { ok: false, code: 'invalid', message: MODULES_OFF };
      if (typeof origin !== 'string') return { ok: false, code: 'invalid', message: 'Name the address, such as https://team.example.com.' };
      return queued(async (): Promise<Approved> => {
        const found = await current(id);
        if (!found.ok) return found;
        if (allow && !found.connect.some((c) => c.origin === origin)) return { ok: false, code: 'invalid', message: `${found.name} does not list ${origin} in its module.json.` };
        const consents = await readConsents(file);
        const mine = { ...consents[id] };
        if (allow) mine[origin] = now().toISOString();
        else delete mine[origin];
        if (Object.keys(mine).length > 0) consents[id] = mine;
        else delete consents[id];
        await save(await readApprovals(file), consents);
        return { ok: true, name: found.name };
      });
    },
    async allowed(id) {
      if (off) return null;
      const found = await moduleCode(dir, id, await withApprovals());
      if (!found?.approved) return null;
      return { listed: found.module.connect.map((c) => c.origin), consented: found.module.connect.filter((c) => c.allowed).map((c) => c.origin) };
    },
  };
}
