import { randomBytes } from 'node:crypto';
import { chmod, mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

/** How a store writes its file: writeAtomically, or in tests one that lands late. */
export type Write = (file: string, text: string, mode?: number) => Promise<void>;

/**
 * Writes through a temp file and a rename, so a reader (another session, the status line script, the
 * server) never sees half a file. Folders it creates are private to the user.
 */
export async function writeAtomically(file: string, text: string, mode = 0o600): Promise<void> {
  const dir = path.dirname(file);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const temp = path.join(dir, `.${path.basename(file)}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`);
  try {
    // wx: a new file or nothing, never through a link already sitting at that name.
    await writeFile(temp, text, { mode, flag: 'wx' });
    await rename(temp, file);
  } catch (err) {
    // A write that failed half way (disk full, file too large) leaves part of the file; take it away.
    await rm(temp, { force: true });
    throw err;
  }
}

/**
 * Sets the folder to 700 and the named files in it to 600, the modes that keep the token and the logs
 * from other accounts. mkdir never changes a folder that already exists, and a log launchd or the Mac
 * app made may be 644. Only what belongs to `uid` (you) is changed; anything missing is skipped.
 */
export async function keepPrivate(dir: string, files: string[], uid = process.getuid?.()): Promise<void> {
  const targets: Array<[string, number]> = [[dir, 0o700], ...files.map((f): [string, number] => [path.join(dir, f), 0o600])];
  for (const [target, mode] of targets) {
    try {
      const info = await stat(target);
      if (info.uid === uid && (info.mode & 0o777) !== mode) await chmod(target, mode);
    } catch {
      // Not there (yet), or not ours to change.
    }
  }
}
