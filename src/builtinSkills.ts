import { randomBytes } from 'node:crypto';
import { cp, lstat, mkdir, readFile, readdir, rename, rm, rmdir } from 'node:fs/promises';
import path from 'node:path';
import { isRecord } from './parsers/errors.ts';
import { settingProblem } from './settings.ts';
import { markCopy } from './skillCopy.ts';

/**
 * The skills Bulbboard ships (the folders of skills/ in the package, each with a SKILL.md) and the one
 * thing only they need: turning a turned-off one on again. Turning off is a move into the archive
 * (src/agentRemoval.ts) plus the name in the setting turnedOffSkills (src/settings.ts); setup, updates
 * and Health read that setting and leave the skill alone (src/install.ts, src/setup.ts).
 */

/** The names of the skills in the package, sorted; none without a package skills folder. */
export async function packageSkillNames(projectRoot: string | null): Promise<string[]> {
  if (!projectRoot) return [];
  const dir = path.join(projectRoot, 'skills');
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const names: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const hasSkill = await lstat(path.join(dir, entry.name, 'SKILL.md')).then(
      (s) => s.isFile(),
      () => false,
    );
    if (hasSkill) names.push(entry.name);
  }
  return names.sort();
}

/**
 * The names in the setting turnedOffSkills, read straight from the settings file (setup runs without the
 * server, and reading must change nothing). An unreadable file or a bad value means none are turned off.
 */
export async function readTurnedOff(settingsFile: string): Promise<string[]> {
  try {
    const raw: unknown = JSON.parse(await readFile(settingsFile, 'utf8'));
    const value = isRecord(raw) ? raw.turnedOffSkills : undefined;
    return Array.isArray(value) && settingProblem('turnedOffSkills', value) === null ? (value as string[]) : [];
  } catch {
    return [];
  }
}

export type PlaceBack = { ok: true } | { ok: false; code: 'forbidden' | 'failed'; message: string };

/**
 * Copies the package's skill into ~/.claude/skills/<name>, as setup does, and never over anything that
 * is there. The copy is made beside it first, under a name sessions skip (a leading dot); then the place is
 * claimed with mkdir, which fails with EEXIST whatever holds it, and the copy is renamed onto that empty
 * folder of ours. A failure on the way removes only what this call made.
 */
export async function installBuiltinSkill(projectRoot: string, home: string, name: string): Promise<PlaceBack> {
  const source = path.join(projectRoot, 'skills', name);
  const skills = path.join(home, '.claude', 'skills');
  const target = path.join(skills, name);
  const temp = path.join(skills, `.${name}.${randomBytes(4).toString('hex')}`);
  const fail = (err: unknown, what: string): PlaceBack => {
    const code = (err as NodeJS.ErrnoException).code;
    return { ok: false, code: 'failed', message: `Could not ${what}${code ? ` (${code})` : ''}.` };
  };
  try {
    // ~/.claude/skills may be missing (nothing was ever installed) but is never a link to somewhere else.
    await mkdir(skills, { recursive: true });
    if ((await lstat(skills)).isSymbolicLink()) return { ok: false, code: 'forbidden', message: `${skills} is a link to somewhere else; Bulbboard does not copy through links.` };
  } catch (err) {
    return fail(err, `make ${skills}`);
  }
  try {
    await cp(source, temp, { recursive: true, errorOnExist: true, force: false });
    await markCopy(source, temp);
  } catch (err) {
    await rm(temp, { recursive: true, force: true }).catch(() => undefined);
    return fail(err, `copy the skill into ${skills}`);
  }
  try {
    await mkdir(target);
  } catch (err) {
    await rm(temp, { recursive: true, force: true }).catch(() => undefined);
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') return { ok: false, code: 'forbidden', message: `Something is at ${target} already, so Bulbboard did not copy over it.` };
    return fail(err, `make ${target}`);
  }
  try {
    await rename(temp, target); // replaces only the empty folder just made; anything put inside it meanwhile makes this fail
  } catch (err) {
    await rmdir(target).catch(() => undefined); // only while empty: never what someone put in it
    await rm(temp, { recursive: true, force: true }).catch(() => undefined);
    return fail(err, `put the skill at ${target}`);
  }
  return { ok: true };
}
