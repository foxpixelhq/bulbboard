import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { scratch } from './helpers.ts';

const GITIGNORE = path.join(import.meta.dirname, '..', '.gitignore');

/** Whether git, in a fresh repo holding `ignoreFile`, leaves `name` (made by `make`) out of its status. */
function ignored(ignoreFile: string, name: string, make: (target: string) => void): boolean {
  const root = scratch(null, 'gitignore');
  try {
    execFileSync('git', ['init', '-q'], { cwd: root });
    copyFileSync(ignoreFile, path.join(root, '.gitignore'));
    make(path.join(root, name));
    const status = execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: root, encoding: 'utf8' });
    return status.split('\n').every((line) => !line.includes(name));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/** A node_modules folder with a file in it: git never lists an empty folder, ignored or not. */
const folder = (target: string) => {
  mkdirSync(path.join(target, 'pkg'), { recursive: true });
  writeFileSync(path.join(target, 'pkg', 'index.js'), '');
};

describe('.gitignore', () => {
  // A worktree shares the main checkout's node_modules through a symlink; a pattern ending in a slash
  // matches only folders, which left "?? node_modules" in git status and the worktree "with changes".
  it('ignores node_modules as a folder and as a symlink', () => {
    assert.ok(ignored(GITIGNORE, 'node_modules', folder), 'folder');
    assert.ok(ignored(GITIGNORE, 'node_modules', (target) => symlinkSync('../elsewhere', target)), 'symlink');
  });

  // lib/ is what the build makes for npm pack (tsconfig.build.json): a clone that built it must stay clean.
  it('ignores lib/, the build of the package', () => {
    assert.ok(ignored(GITIGNORE, 'lib', folder));
  });

  it('sees both when nothing ignores them, so the check above can fail', () => {
    const none = path.join(scratch(null, 'gitignore-none'), '.gitignore');
    writeFileSync(none, '');
    assert.equal(ignored(none, 'node_modules', folder), false, 'folder');
    assert.equal(ignored(none, 'node_modules', (target) => symlinkSync('../elsewhere', target)), false, 'symlink');
    assert.equal(ignored(none, 'lib', folder), false, 'lib');
  });
});
