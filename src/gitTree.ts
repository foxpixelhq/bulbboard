import { readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';

/** The real path, links resolved (macOS's /var is /private/var), or the path as it is when it cannot be resolved. */
const real = (p: string): string => {
  try {
    return realpathSync.native(p);
  } catch {
    return p;
  }
};

/**
 * The git working tree a folder is in, read from git's own files without running git: the `.git` folder of a
 * main checkout, or the `.git` file of a linked worktree with the `commondir` its git folder names. Synchronous
 * and small, for a hook that answers within its budget and for the server's session reading.
 */
export interface GitTree {
  /** The top of the working tree. */
  top: string;
  /** The tree's own git folder: <top>/.git, or <common>/worktrees/<name> for a linked worktree. */
  gitDir: string;
  /** The repo's common git folder, where its branches (refs/heads, packed-refs) are. */
  common: string;
  /** Whether this is a linked worktree (`git worktree add`), not the main checkout. */
  linked: boolean;
  /** The branch HEAD is a symbolic ref to (refs/heads/<branch>); null for a detached HEAD or one that cannot be read. */
  branch: string | null;
}

/** How far up from the folder the top is looked for. */
const MAX_UP = 40;
/** HEAD, a `.git` file and `commondir` are one line each. */
const MAX_BYTES = 4096;

const firstLine = (file: string): string | null => {
  try {
    if (statSync(file).size > MAX_BYTES) return null;
    return readFileSync(file, 'utf8').split('\n')[0]!.trim();
  } catch {
    return null;
  }
};

/** The branch a HEAD file names; null when it is detached or not a branch. */
export function headBranch(gitDir: string): string | null {
  const head = firstLine(path.join(gitDir, 'HEAD'));
  const ref = head === null ? null : /^ref: refs\/heads\/(.+)$/.exec(head);
  return ref ? ref[1]! : null;
}

/**
 * Whether the tree's branch is checked out in another worktree of the repo too (the main checkout or another linked
 * one): a branch that is someone else's as well, after a checkout that ignored the other worktrees.
 */
export function branchElsewhere(tree: GitTree): boolean {
  if (tree.branch === null) return false;
  const others = [tree.common];
  try {
    for (const name of readdirSync(path.join(tree.common, 'worktrees'))) others.push(path.join(tree.common, 'worktrees', name));
  } catch {
    // No linked worktrees.
  }
  return others.some((gitDir) => real(gitDir) !== tree.gitDir && headBranch(gitDir) === tree.branch);
}

/**
 * The local branches of the repo whose common git folder is `common`: the loose refs under refs/heads and those in
 * packed-refs, sorted. Read from the files, so it runs no git.
 */
export function localBranches(common: string): string[] {
  const found = new Set<string>();
  const walk = (dir: string, prefix: string) => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names) {
      const full = path.join(dir, name);
      let folder = false;
      try {
        folder = statSync(full).isDirectory();
      } catch {
        continue;
      }
      if (folder) walk(full, `${prefix}${name}/`);
      else found.add(`${prefix}${name}`);
    }
  };
  walk(path.join(common, 'refs', 'heads'), '');
  let packed = '';
  try {
    packed = readFileSync(path.join(common, 'packed-refs'), 'utf8');
  } catch {
    // No packed refs.
  }
  for (const line of packed.split('\n')) {
    const ref = /^[0-9a-f]{40,64} refs\/heads\/(.+)$/.exec(line.trim());
    if (ref) found.add(ref[1]!);
  }
  return [...found].sort();
}

/** The branch origin/HEAD names (refs/remotes/origin/HEAD, a symbolic ref git keeps as a file); null without one. */
export function originHead(common: string): string | null {
  const ref = /^ref: refs\/remotes\/origin\/(.+)$/.exec(firstLine(path.join(common, 'refs', 'remotes', 'origin', 'HEAD')) ?? '');
  return ref ? ref[1]! : null;
}

/** The tree `folder` is in (it or a folder above it); null outside a git repo or when its files cannot be read. */
export function gitTreeAt(folder: string): GitTree | null {
  let at = path.resolve(folder);
  for (let i = 0; i <= MAX_UP; i++) {
    let isFile: boolean | null = null;
    try {
      const info = statSync(path.join(at, '.git'));
      isFile = info.isFile() ? true : info.isDirectory() ? false : null;
    } catch {
      // Not here: one folder up.
    }
    const dir = real(at);
    const dotGit = path.join(dir, '.git');
    if (isFile === false) return { top: dir, gitDir: dotGit, common: dotGit, linked: false, branch: headBranch(dotGit) };
    if (isFile === true) {
      const pointer = /^gitdir:\s*(.+)$/.exec(firstLine(dotGit) ?? '');
      if (!pointer) return null;
      const gitDir = real(path.resolve(dir, pointer[1]!.trim()));
      const commondir = firstLine(path.join(gitDir, 'commondir'));
      const common = commondir ? real(path.resolve(gitDir, commondir)) : gitDir;
      return { top: dir, gitDir, common, linked: common !== gitDir, branch: headBranch(gitDir) };
    }
    const parent = path.dirname(at);
    if (parent === at) return null;
    at = parent;
  }
  return null;
}
