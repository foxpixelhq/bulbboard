// The demo build in a git worktree. A worktree (.claude/worktrees/<name>) has no node_modules of its own:
// Node finds the main checkout's a few folders up, and so must scripts/build-demo.ts, which every page test
// builds from. It once copied xterm from <worktree>/node_modules, and each page test was cancelled in its
// before() hook with ENOENT.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { modulesDirOf } from '../src/modulesDir.ts';
import { scratch } from './helpers.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const MODULES = modulesDirOf('@xterm/xterm', path.join(ROOT, 'package.json'))!;

describe('the demo build in a worktree', () => {
  it('copies xterm from the node_modules Node finds, not from one the worktree does not have', async (t) => {
    // <checkout>/node_modules, and the worktree's files, without node_modules, under <checkout>/.claude/worktrees/one.
    const checkout = scratch(t, 'demo-worktree');
    symlinkSync(MODULES, path.join(checkout, 'node_modules'));
    const worktree = path.join(checkout, '.claude', 'worktrees', 'one');
    mkdirSync(worktree, { recursive: true });
    // What the build reads: the script, the page, the demo's state (src) and the reviewer catalog it lists.
    for (const name of ['package.json', 'src', 'scripts', 'public', 'reviewers', 'skills']) cpSync(path.join(ROOT, name), path.join(worktree, name), { recursive: true });

    await promisify(execFile)(process.execPath, [path.join(worktree, 'scripts', 'build-demo.ts')], { cwd: worktree, timeout: 60_000 });
    const vendor = path.join(worktree, 'dist', 'demo', 'vendor');
    assert.equal(readFileSync(path.join(vendor, 'xterm.mjs'), 'utf8'), readFileSync(path.join(MODULES, '@xterm/xterm/lib/xterm.mjs'), 'utf8'));
    assert.equal(readFileSync(path.join(vendor, 'addon-fit.mjs'), 'utf8'), readFileSync(path.join(MODULES, '@xterm/addon-fit/lib/addon-fit.mjs'), 'utf8'));
  });
});
