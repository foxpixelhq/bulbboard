import { safeGitEnv } from './gitSafe.ts';
import { defaultOf, sameBranch } from './refGuard.ts';
import type { Runner } from './run.ts';

// `claude rm` counts a commit on no remote as work that deleting the worktree would lose, also when the repo's
// local default branch holds it. Git is asked here before Bulbboard repeats that.

/** The sentence about loss that ends an unpushed-commits reason (src/parsers/remove.ts). */
const LOSS = /\s*(?:It|They) exists? on no remote, so deleting the worktree would lose (?:it|them)\.$/;
// A branch name holds no space and no colon; the message for several commits was seen without quotes around it.
const COMMITS = /^\d+ unpushed commits? on [“"]?([^\s:“”"]+)[”"]?:/;

/**
 * The reason without the loss, and the local default branch that holds the commits; null unless `reason` is
 * about unpushed commits, the worktree has no submodule and no uncommitted or untracked file, the default
 * branch is neither the one checked out there nor the one named, and both its HEAD and the branch the reason names
 * (the reason may list only some commits) are entirely on that branch. Any git failure, timeout or unknown default
 * branch is null too.
 */
export async function onDefaultBranch(
  reason: string,
  worktree: string,
  run: Runner,
  timeoutMs: number,
): Promise<{ commits: string; branch: string } | null> {
  const named = COMMITS.exec(reason)?.[1];
  if (!named || !LOSS.test(reason)) return null;
  // No transport at all: in a partial clone a read fetches what is missing, through programs the repo names.
  const env = { ...(await safeGitEnv(run, worktree, timeoutMs)), GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '' };
  const git = (args: string[]) => run('git', args, { cwd: worktree, timeoutMs, env });

  // With a submodule the answer stays cautious: git would run inside it, under its own config and drivers.
  for (const args of [['ls-files', '--stage'], ['ls-tree', '-r', 'HEAD']]) {
    const listed = await git(args);
    if (listed.code !== 0 || /^160000 /m.test(listed.stdout)) return null;
  }
  const status = await git(['--no-optional-locks', 'status', '--porcelain', '--untracked-files=normal', '--ignore-submodules=all']);
  if (status.code !== 0 || status.stdout.trim() !== '') return null;

  // --quiet exits 1 when there is no origin/HEAD.
  const origin = await git(['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD']);
  if (origin.code !== 0 && origin.code !== 1) return null;
  const mains = await git(['for-each-ref', '--format=%(refname:short)', 'refs/heads/main', 'refs/heads/master']);
  if (mains.code !== 0) return null;
  const branch = defaultOf({
    defaultBranch: /^refs\/remotes\/origin\/(.+)$/.exec(origin.stdout.trim())?.[1] ?? null,
    localMains: mains.stdout.split('\n').filter(Boolean),
  });
  if (branch === null) return null;
  // Deleting the worktree deletes its branch: that one cannot be what keeps the commits.
  const head = await git(['symbolic-ref', '--quiet', '--short', 'HEAD']);
  if (head.code !== 0 && head.code !== 1) return null;
  if (sameBranch(branch, named) || sameBranch(branch, head.stdout.trim())) return null;

  for (const ref of ['HEAD', `refs/heads/${named}`]) {
    const contained = await git(['--no-replace-objects', 'merge-base', '--is-ancestor', ref, `refs/heads/${branch}`]);
    if (contained.code !== 0) return null;
  }
  return { commits: reason.replace(LOSS, ''), branch };
}
