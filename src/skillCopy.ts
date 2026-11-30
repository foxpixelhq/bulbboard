import { createHash } from 'node:crypto';
import { cp, lstat, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { isRecord } from './parsers/errors.ts';

/**
 * Setup's copies of the package's skills in ~/.claude/skills, and how it tells its own copy from a folder of the
 * person's that has the same name. Setup (src/install.ts), Health (src/setup.ts) and turning a skill on again
 * (src/builtinSkills.ts) use it; it imports nothing of Bulbboard's but the record check, so any of them can.
 */

/**
 * The file setup leaves in each skill folder it copies: the files it wrote and their hash. A later setup reads it to
 * know the folder is still its own, unedited copy (of whichever version) and may be updated; any other folder of that
 * name is the person's, and setup leaves it alone. No SKILL.md names it, so sessions have no cause to read it.
 */
export const COPY_MARK = '.bulbboard-copy.json';

/** Every file under `dir` as a path relative to it, sorted, without the copy mark; empty when there is no such folder. */
export async function filesUnder(dir: string, within = ''): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(path.join(dir, within), { withFileTypes: true });
  } catch {
    return [];
  }
  const found: string[] = [];
  for (const entry of entries) {
    const rel = path.join(within, entry.name);
    if (entry.isDirectory()) found.push(...(await filesUnder(dir, rel)));
    else if (entry.isFile() && rel !== COPY_MARK) found.push(rel);
  }
  return found.sort();
}

/** A hash of these files of a folder (their names and bytes); null when one is missing. */
export async function hashOf(dir: string, files: readonly string[]): Promise<string | null> {
  const hash = createHash('sha256');
  for (const file of files) {
    const bytes = await readFile(path.join(dir, file)).catch(() => null);
    if (bytes === null) return null;
    hash.update(`${file}\0`).update(bytes).update('\0');
  }
  return hash.digest('hex');
}

/** A file a mark may name: relative, and inside the folder. */
const inside = (file: unknown): file is string => typeof file === 'string' && file !== '' && !path.isAbsolute(file) && !path.normalize(file).split(path.sep).includes('..');

/**
 * What is at a skill's place in ~/.claude/skills, against the package's copy at `source`: nothing; the same files
 * as the package's (`current`); a copy setup made, unedited since, of another version (`ours`, setup may replace
 * it); or anything else (`foreign`: the person's own skill of that name, or a copy they edited), which setup
 * never replaces or removes.
 */
export type CopyState = 'none' | 'current' | 'ours' | 'foreign';

export async function copyState(source: string, target: string): Promise<CopyState> {
  const there = await lstat(target).then(
    () => true,
    () => false,
  );
  if (!there) return 'none';
  const files = await filesUnder(source);
  const shipped = await hashOf(source, files);
  if (shipped !== null && (await hashOf(target, files)) === shipped) return 'current';
  try {
    const mark: unknown = JSON.parse(await readFile(path.join(target, COPY_MARK), 'utf8'));
    if (
      isRecord(mark) && Array.isArray(mark.files) && mark.files.length > 0 && mark.files.every(inside) &&
      typeof mark.sha256 === 'string' && (await hashOf(target, mark.files)) === mark.sha256
    ) return 'ours';
  } catch {
    // No mark, or one that does not parse: not a copy setup can vouch for.
  }
  return 'foreign';
}

/** Writes the copy mark for the package's skill at `source` into `dir`, a fresh copy of it. */
export async function markCopy(source: string, dir: string): Promise<void> {
  const files = await filesUnder(source);
  await writeFile(path.join(dir, COPY_MARK), `${JSON.stringify({ files, sha256: await hashOf(source, files) })}\n`);
}

/** Setup's copy: the package's skill at `source` into `target` (new, or a copy of ours), with its copy mark. */
export async function copySkill(source: string, target: string): Promise<void> {
  await mkdir(target, { recursive: true });
  await cp(source, target, { recursive: true });
  await markCopy(source, target);
}
