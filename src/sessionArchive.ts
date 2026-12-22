import { randomBytes } from 'node:crypto';
import { access, chmod, cp, lstat, mkdir, readFile, readdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { writeAtomically } from './store.ts';

/**
 * The archive of removed sessions' tmp/ files (paths.sessionArchive): one folder per session. A folder is
 * the last copy of those files, so: only what a marker proves is scratch is left out, a copy appears under
 * its name only when complete, and what is deleted is only a real folder directly in the archive.
 *
 * Beside each folder, `.<name>.archived` holds when it was copied. The times of the files in it say when the
 * work was written, so they are never used.
 */

/** At most this much of one session's tmp/ is kept, smallest files first. */
export const SESSION_KEEP_BYTES = 200 * 1024 * 1024;

const DAY_MS = 86_400_000;
/** The -<os>-<arch> of a Node release file, and of the folder it unpacks to. */
const NODE_PLATFORM = '-(?:aix|darwin|linux|sunos|win)-(?:x64|x86|arm64|armv7l|armv6l|ppc64|ppc64le|s390x)';
/** A copy in progress. archiveLabel strips leading dots, so no archive has such a name. */
const STAGING = '.staging-';

export type ScratchMarker = 'node_modules' | 'node-download';

/** The file names of nodejs.org/dist/v<version>/: builds, sources, headers and installers. */
const NODE_DOWNLOAD = new RegExp(`^node-v\\d+\\.\\d+\\.\\d+(?:${NODE_PLATFORM}\\.(?:tar\\.gz|tar\\.xz|zip|7z)|-headers\\.tar\\.(?:gz|xz)|-(?:x64|x86|arm64)\\.msi|\\.pkg|\\.tar\\.(?:gz|xz))$`);

/** A download unpacked: the folder keeps the archive's name, or only its version. */
const NODE_FOLDER = new RegExp(`^node-v\\d+\\.\\d+\\.\\d+(?:${NODE_PLATFORM})?$`);
/** A folder of that name counts as Node only when it holds this file. */
const NODE_HEADER = path.join('include', 'node', 'node_version.h');

/** What proves a file or folder of tmp/ is scratch, or null: everything not recognised is kept. */
export function scratchMarker(name: string, isDirectory: boolean, holdsNodeHeader = false): ScratchMarker | null {
  if (!isDirectory) return NODE_DOWNLOAD.test(name) ? 'node-download' : null;
  if (name === 'node_modules') return 'node_modules';
  return holdsNodeHeader && NODE_FOLDER.test(name) ? 'node-download' : null;
}

/** The limits as the two settings say them: GB of 1024, days; 0 is off. */
export function limitsOf(maxGb: number, keepDays: number): ArchiveLimits {
  return { maxBytes: maxGb * 1024 ** 3, maxDays: keepDays };
}

/** Whether `folder` is an unpacked Node by its header; a folder that cannot tell is kept or throws. */
async function holdsNodeHeader(folder: string): Promise<boolean> {
  try {
    return (await lstat(path.join(folder, NODE_HEADER))).isFile();
  } catch (err) {
    const { code } = err as NodeJS.ErrnoException;
    if (code === 'ENOENT' || code === 'ENOTDIR') return false;
    throw err;
  }
}

export interface Amount {
  items: number;
  bytes: number;
}

export interface ArchiveResult {
  /** Where the copy is; null when everything was left out. */
  dir: string | null;
  files: number;
  /** node_modules folders and Node downloads left out. */
  scratch: Amount;
  /** Files over the limit per session, with their paths under tmp/. */
  tooBig: Amount & { names: string[] };
  /** Why the time of the copy could not be recorded. */
  undated?: string;
}

export interface ArchiveEntry {
  name: string;
  bytes: number;
  /** When it was copied; null when that was not recorded, and then age never takes it. */
  archivedAt: number | null;
  /** When the folder was made: only orders the folders without a recorded time. */
  createdAt: number;
}

/** 0 turns a limit off. */
export interface ArchiveLimits {
  maxBytes: number;
  maxDays: number;
}

export interface ArchivePrune {
  name: string;
  bytes: number;
  why: 'age' | 'size';
}

/** A folder name for the archive: the session's name kept plain. */
export function archiveLabel(name: string | null, id: string): string {
  const plain = (name ?? '').replace(/[^\w.-]+/g, '-').replace(/^[.-]+/, '').slice(0, 48);
  return `${plain || 'session'}-${id}`;
}

const exists = (file: string) => access(file).then(() => true, () => false);
const recordOf = (dir: string) => path.join(path.dirname(dir), `.${path.basename(dir)}.archived`);
const sum = (files: ReadonlyArray<{ bytes: number }>) => files.reduce((total, f) => total + f.bytes, 0);

/** Every file and link under `dir`, with its own size: a link is never followed. */
async function filesUnder(dir: string, found: Array<{ file: string; bytes: number }> = []): Promise<Array<{ file: string; bytes: number }>> {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const file = path.join(dir, e.name);
    // One shared list: a subtree passed on as call arguments overflows the stack when it is large.
    if (e.isDirectory()) await filesUnder(file, found);
    else found.push({ file, bytes: (await lstat(file)).size });
  }
  return found;
}

async function makeWritable(dir: string): Promise<void> {
  await chmod(dir, 0o700).catch(() => {});
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (e.isDirectory()) await makeWritable(path.join(dir, e.name));
  }
}

/** rm that also takes folders copied read-only (a Go module cache). rm never follows a link. */
async function removeTree(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true }).catch(async () => {
    await makeWritable(dir);
    await rm(dir, { recursive: true, force: true });
  });
}

/** Removes one archive folder and the record of its time. */
export async function removeArchive(dir: string): Promise<void> {
  await removeTree(dir);
  await rm(recordOf(dir), { force: true });
}

/** What of `tmp` is copied: all but scratch and what is over the limit per session. */
async function choose(tmp: string, maxBytes: number) {
  const candidates: Array<{ file: string; bytes: number }> = [];
  const left = new Set<string>();
  const scratch: Amount = { items: 0, bytes: 0 };
  const visit = async (dir: string): Promise<void> => {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const file = path.join(dir, e.name);
      const header = e.isDirectory() && NODE_FOLDER.test(e.name) && (await holdsNodeHeader(file));
      if ((e.isDirectory() || e.isFile()) && scratchMarker(e.name, e.isDirectory(), header)) {
        const inside = e.isDirectory() ? await filesUnder(file) : [{ file, bytes: (await lstat(file)).size }];
        if (inside.length) {
          scratch.items++;
          scratch.bytes += sum(inside);
        }
        left.add(file);
      } else if (e.isDirectory()) await visit(file);
      else candidates.push({ file, bytes: (await lstat(file)).size });
    }
  };
  await visit(tmp);

  const tooBig: ArchiveResult['tooBig'] = { items: 0, bytes: 0, names: [] };
  let files = 0;
  let used = 0;
  for (const c of candidates.sort((a, b) => a.bytes - b.bytes || a.file.localeCompare(b.file))) {
    if (used + c.bytes <= maxBytes) {
      used += c.bytes;
      files++;
    } else {
      left.add(c.file);
      tooBig.items++;
      tooBig.bytes += c.bytes;
      tooBig.names.push(path.relative(tmp, c.file));
    }
  }
  return { left, files, scratch, tooBig };
}

/**
 * Copies a session's tmp/ folder into `archiveRoot/<label>` before `claude rm` deletes it with the session's
 * folder. null when it holds no file. The copy is made under a staging name and renamed when complete; a copy
 * that fails leaves nothing and throws. An archive folder of the same name is never written into.
 */
export async function archiveTmp(
  jobDir: string,
  archiveRoot: string,
  label: string,
  now: number,
  { maxBytes = SESSION_KEEP_BYTES }: { maxBytes?: number } = {},
): Promise<ArchiveResult | null> {
  const tmp = path.join(jobDir, 'tmp');
  // Only a missing tmp/ means there is nothing. A file that goes while it is read throws, so the session stays.
  try {
    await stat(tmp);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
  const { left, files, scratch, tooBig } = await choose(tmp, maxBytes);
  if (files === 0) return scratch.items || tooBig.items ? { dir: null, files, scratch, tooBig } : null;

  await mkdir(archiveRoot, { recursive: true, mode: 0o700 });
  const staging = path.join(archiveRoot, `${STAGING}${randomBytes(6).toString('hex')}`);
  let dir = path.join(archiveRoot, label);
  try {
    await cp(tmp, staging, { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true, verbatimSymlinks: true, filter: (src) => !left.has(src) });
    for (let n = 1; await exists(dir); n++) dir = path.join(archiveRoot, `${label}-${now}${n > 1 ? `-${n}` : ''}`);
    // A record left by a folder of this name deleted by hand must not date the new one.
    await rm(recordOf(dir), { force: true });
    await rename(staging, dir);
  } catch (err) {
    await removeTree(staging).catch(() => {});
    throw err;
  }
  // Not written: the time stays unknown and age never takes the folder.
  const undated = await writeAtomically(recordOf(dir), `${now}\n`).then(() => undefined, (err: Error) => err.message);
  return { dir, files, scratch, tooBig, ...(undated && { undated }) };
}

/** Whether there is an archive to delete from; throws when its root is a link or no folder. */
async function rootThere(root: string): Promise<boolean> {
  let info;
  try {
    info = await lstat(root);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw err;
  }
  // lstat: a link is no folder here, wherever it points.
  if (!info.isDirectory()) throw new Error(`${root} is a link or not a folder: nothing in it is deleted`);
  return true;
}

/** The archive folders: real folders directly in the root, none of them hidden. */
async function folders(root: string): Promise<string[]> {
  if (!(await rootThere(root))) return [];
  const entries = await readdir(root, { withFileTypes: true });
  return entries.filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => e.name);
}

/** Each archive folder with its size and time. One that cannot be read is left out, so it is never deleted, and told to `unreadable`. */
export async function readArchive(root: string, unreadable: (name: string, reason: string) => void = () => {}): Promise<ArchiveEntry[]> {
  const found: ArchiveEntry[] = [];
  for (const name of await folders(root)) {
    const dir = path.join(root, name);
    try {
      const recorded = Number((await readFile(recordOf(dir), 'utf8').catch(() => '')).trim());
      found.push({
        name,
        bytes: sum(await filesUnder(dir)),
        archivedAt: Number.isFinite(recorded) && recorded > 0 ? recorded : null,
        createdAt: (await lstat(dir)).birthtimeMs,
      });
    } catch (err) {
      // Gone meanwhile is nothing to say.
      const { code, message } = err as NodeJS.ErrnoException;
      if (code !== 'ENOENT') unreadable(name, message);
    }
  }
  return found;
}

/**
 * Which archive folders go, oldest first: those copied more than `maxDays` ago, then the oldest of the rest
 * until all together are within `maxBytes`.
 */
export function planArchivePrune(entries: readonly ArchiveEntry[], limits: ArchiveLimits, now: number): ArchivePrune[] {
  const at = (e: ArchiveEntry) => e.archivedAt ?? e.createdAt;
  const oldestFirst = [...entries].sort((a, b) => at(a) - at(b) || a.name.localeCompare(b.name));
  const gone = new Map<ArchiveEntry, ArchivePrune['why']>();
  if (limits.maxDays > 0) {
    const cutoff = now - limits.maxDays * DAY_MS;
    for (const e of oldestFirst) if (e.archivedAt !== null && e.archivedAt < cutoff) gone.set(e, 'age');
  }
  if (limits.maxBytes > 0) {
    let total = sum(oldestFirst.filter((e) => !gone.has(e)));
    for (const e of oldestFirst) {
      if (total <= limits.maxBytes) break;
      if (gone.has(e)) continue;
      gone.set(e, 'size');
      total -= e.bytes;
    }
  }
  return oldestFirst.filter((e) => gone.has(e)).map((e) => ({ name: e.name, bytes: e.bytes, why: gone.get(e)! }));
}

/** Deletes the named archive folders. A name that is not a real folder directly in the archive is passed over. */
export async function deleteArchives(root: string, names: readonly string[]): Promise<{ deleted: string[]; failed: Array<{ name: string; reason: string }> }> {
  const real = new Set(await folders(root));
  const done = { deleted: [] as string[], failed: [] as Array<{ name: string; reason: string }> };
  for (const name of names) {
    if (!real.has(name)) continue;
    try {
      await removeArchive(path.join(root, name));
      done.deleted.push(name);
    } catch (err) {
      done.failed.push({ name, reason: err instanceof Error ? err.message : String(err) });
    }
  }
  return done;
}

/** Removes what copies that never finished left. Only call while no copy is in progress. */
export async function clearStaging(root: string): Promise<void> {
  if (!(await rootThere(root))) return;
  for (const e of await readdir(root, { withFileTypes: true })) {
    if (e.isDirectory() && e.name.startsWith(STAGING)) await removeTree(path.join(root, e.name));
  }
}
