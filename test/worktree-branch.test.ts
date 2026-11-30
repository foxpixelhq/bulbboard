// The branch a session's folder is on, read from git's own files (.git/HEAD, or the .git file of a linked
// worktree that points at <repo>/.git/worktrees/<name>/HEAD), without running git.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { branchOf } from '../src/worktreeBranch.ts';
import { scratch } from './helpers.ts';

describe('branchOf', () => {
  it('reads the branch of a plain repo and of a linked worktree', async (t) => {
    const dir = scratch(t, 'branch-');
    const repo = path.join(dir, 'app');
    mkdirSync(path.join(repo, '.git', 'worktrees', 'feature-x'), { recursive: true });
    writeFileSync(path.join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n');
    writeFileSync(path.join(repo, '.git', 'worktrees', 'feature-x', 'HEAD'), 'ref: refs/heads/worktree-feature-x\n');
    const tree = path.join(repo, '.claude', 'worktrees', 'feature-x');
    mkdirSync(tree, { recursive: true });
    writeFileSync(path.join(tree, '.git'), `gitdir: ${path.join(repo, '.git', 'worktrees', 'feature-x')}\n`);
    assert.equal(await branchOf(repo), 'main');
    assert.equal(await branchOf(tree), 'worktree-feature-x');
  });

  it('finds the repo from a folder inside it, and says detached for a commit', async (t) => {
    const dir = scratch(t, 'branch-sub-');
    mkdirSync(path.join(dir, '.git'), { recursive: true });
    mkdirSync(path.join(dir, 'src', 'deep'), { recursive: true });
    writeFileSync(path.join(dir, '.git', 'HEAD'), '0123456789abcdef0123456789abcdef01234567\n');
    assert.equal(await branchOf(path.join(dir, 'src', 'deep')), 'detached 0123456');
  });

  it('gives null where there is no repo or it cannot be read', async (t) => {
    assert.equal(await branchOf(scratch(t, 'branch-none-')), null);
    assert.equal(await branchOf('/no/such/folder'), null);
  });
});
