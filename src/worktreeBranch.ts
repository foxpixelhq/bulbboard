import { open, stat } from 'node:fs/promises';
import path from 'node:path';
import { cleanText } from './parsers/clean.ts';

/** HEAD is one line; the .git file of a worktree is one line too. */
const HEAD_BYTES = 4096;
export const MAX_BRANCH = 100;
/** A linked worktree's .git file points into <repo>/.git/worktrees/<name>, a submodule's into .git/modules/<name>. */
const GIT_FOLDER = /[\\/]\.git[\\/](?:worktrees|modules)[\\/]/;

async function firstBytes(file: string): Promise<string> {
  const handle = await open(file, 'r');
  try {
    const buffer = Buffer.alloc(HEAD_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, HEAD_BYTES, 0);
    return buffer.subarray(0, bytesRead).toString('utf8');
  } finally {
    await handle.close();
  }
}

const MAX_UP = 8;

/**
 * The branch the folder is on, read from git's own files: `.git/HEAD`, or for a linked worktree the `.git` file
 * that names its git folder (<repo>/.git/worktrees/<name>). No git process runs and nothing is written. Looks
 * in the folder and up to MAX_UP folders above it, since a session may work in a subfolder. Null when there is
 * no repo or a file cannot be read (a folder iCloud moved to the cloud, say: it is left alone, not waited for).
 */
export async function branchOf(folder: string): Promise<string | null> {
  let dir = folder;
  for (let i = 0; i <= MAX_UP; i++) {
    const git = path.join(dir, '.git');
    let info;
    try {
      info = await stat(git);
    } catch {
      const parent = path.dirname(dir);
      if (parent === dir) return null;
      dir = parent;
      continue;
    }
    try {
      let gitDir = git;
      if (info.isFile()) {
        const pointer = /^gitdir:\s*(.+)$/m.exec(await firstBytes(git));
        if (!pointer) return null;
        gitDir = path.resolve(dir, pointer[1]!.trim());
        // Only git's own folders: a pointer to any other path would have its HEAD file read.
        if (!GIT_FOLDER.test(`${gitDir}${path.sep}`)) return null;
      }
      const head = (await firstBytes(path.join(gitDir, 'HEAD'))).trim();
      const ref = /^ref: refs\/heads\/(.+)$/.exec(head);
      if (ref) return cleanText(ref[1], MAX_BRANCH) || null;
      return /^[0-9a-f]{7,64}$/.test(head) ? `detached ${head.slice(0, 7)}` : null;
    } catch {
      return null;
    }
  }
  return null;
}
