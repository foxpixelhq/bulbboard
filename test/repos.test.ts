import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { RepoScanner, findRepos, readRepo } from '../src/sources/repos.ts';
import { type Runner, run } from '../src/run.ts';
import { scratch } from './helpers.ts';

function tree(): string {
  const base = scratch(null, 'repos');
  const dirs = [
    'GitHub/api/.git',
    'GitHub/web/.git',
    'GitHub/web/node_modules/dep/.git',
    'ada-labs/ada-labs/.git',
    'deep/one/two/.git',
    'node_modules/pkg/.git',
    '.hidden/repo/.git',
    'notes',
  ];
  for (const dir of dirs) mkdirSync(path.join(base, dir), { recursive: true });
  // A worktree has a .git file instead of a folder.
  mkdirSync(path.join(base, 'GitHub/api-worktree'));
  writeFileSync(path.join(base, 'GitHub/api-worktree/.git'), 'gitdir: ../api/.git/worktrees/x\n');
  return base;
}

describe('findRepos', () => {
  it('finds repos to the scan depth and gives each to its most specific root', async () => {
    const base = tree();
    const found = await findRepos([path.join(base, 'GitHub'), base], 2);
    assert.deepEqual(
      found.map((r) => [path.relative(base, r.root) || '.', r.name]),
      [
        ['.', 'ada-labs/ada-labs'],
        ['GitHub', 'api'],
        ['GitHub', 'api-worktree'],
        ['GitHub', 'web'],
      ],
    );
  });

  it('returns nothing for a root that does not exist', async () => {
    assert.deepEqual(await findRepos(['/does/not/exist'], 2), []);
  });
});

describe('readRepo', () => {
  it('reads branch, changes and origin with git -C', async () => {
    const dir = scratch(null, 'git');
    const git = (...args: string[]) => execFileSync('git', ['-C', dir, ...args], { stdio: 'ignore' });
    git('init', '-q', '-b', 'trunk');
    git('remote', 'add', 'origin', 'git@github.com:Org/app.git');
    writeFileSync(path.join(dir, 'package.json'), '{}');
    writeFileSync(path.join(dir, 'notes.md'), 'x');

    const repo = await readRepo({ path: dir, root: tmpdir(), name: 'app' }, run, 10_000);
    assert.equal(repo.gitError, null);
    assert.equal(repo.git?.branch, 'trunk');
    assert.equal(repo.git?.untracked, 2);
    assert.equal(repo.origin, 'git@github.com:Org/app.git');
    assert.equal(repo.hasPackageJson, true);
    assert.equal(repo.hasNodeModules, false);
  });

  it('does not run git when git’s own files are only in iCloud', async () => {
    const calls: string[] = [];
    const fake: Runner = async (command, args) => {
      calls.push(command);
      const evicted = command === 'find' && args.some((a) => a.endsWith('/.git/objects'));
      return {
        code: 0,
        stdout: evicted ? '/code/old/.git/objects/pack/pack-1.idx\n' : '',
        stderr: '',
        timedOut: false,
        spawnError: null,
        durationMs: 1,
        truncated: false,
      };
    };
    const repo = await readRepo({ path: '/code/old', root: '/code', name: 'old' }, fake, 1000);
    if (process.platform === 'darwin') {
      assert.deepEqual(repo.cloud, { git: true, npm: false });
      assert.equal(repo.git, null);
      assert.equal(repo.gitError, null);
      assert.deepEqual(calls, ['find', 'find']);
    } else {
      assert.deepEqual(repo.cloud, { git: false, npm: false });
    }
  });

  it('reports a folder that git does not accept', async () => {
    const dir = scratch(null, 'notgit');
    mkdirSync(path.join(dir, '.git'));
    const repo = await readRepo({ path: dir, root: tmpdir(), name: 'broken' }, run, 10_000);
    assert.equal(repo.git, null);
    assert.match(String(repo.gitError), /^git status exited with code 128/);
  });
});

describe('RepoScanner', () => {
  it('reads git status of repos with a session every scan, the others every 5 minutes, origin and iCloud state every 10', async () => {
    const root = path.join(tree(), 'GitHub');
    const names = ['api', 'api-worktree', 'web'];
    const calls: string[] = [];
    const fake: Runner = async (command, args) => {
      const name = names.find((n) => args.some((a) => a === path.join(root, n) || a.startsWith(`${path.join(root, n)}/`))) ?? '?';
      // The read of the repo's filter drivers before its status (src/gitSafe.ts) goes with the status.
      const what = command === 'git' ? (args.includes('status') ? 'status' : args.includes('--get-regexp') ? 'drivers' : 'origin') : 'find';
      if (what === 'drivers') return { code: 1, stdout: '', stderr: '', timedOut: false, spawnError: null, durationMs: 1, truncated: false };
      if (what !== 'find') calls.push(`${name} ${what}`);
      const stdout = what === 'status' ? '# branch.head main\n' : what === 'origin' ? `git@github.com:org/${name}.git\n` : '';
      return { code: 0, stdout, stderr: '', timedOut: false, spawnError: null, durationMs: 1, truncated: false };
    };
    let now = 0;
    const scanner = new RepoScanner({ run: fake, timeoutMs: 1000, now: () => now });
    const scan = async (at: number, busy: string[]) => {
      now = at;
      calls.length = 0;
      const repos = await scanner.scan([root], 2, (p) => busy.includes(path.basename(p)));
      return { calls: [...calls].sort(), repos };
    };
    const all = ['api origin', 'api status', 'api-worktree origin', 'api-worktree status', 'web origin', 'web status'];

    assert.deepEqual((await scan(0, ['api'])).calls, all, 'the first scan reads everything');
    const second = await scan(60_000, ['api']);
    assert.deepEqual(second.calls, ['api status'], 'a minute later only the repo with a session');
    const web = second.repos.find((r) => r.name === 'web')!;
    assert.deepEqual([web.git?.branch, web.origin], ['main', 'git@github.com:org/web.git'], 'the others keep what was read');
    assert.deepEqual((await scan(301_000, ['api'])).calls, ['api status', 'api-worktree status', 'web status'], 'after 5 minutes every status');
    assert.deepEqual((await scan(610_000, ['api'])).calls, all, 'after 10 minutes the origins too');
    assert.deepEqual((await scan(670_000, [])).calls, ['api status'], 'once more after its session ended');
    assert.deepEqual((await scan(730_000, [])).calls, []);
    scanner.forget();
    assert.deepEqual((await scan(740_000, [])).calls, all, 'Read now forgets what was read');
  });

  it('checks iCloud state only every 10 minutes', { skip: process.platform !== 'darwin' && 'find -flags runs on macOS only' }, async () => {
    const root = path.join(tree(), 'GitHub');
    let finds = 0;
    const fake: Runner = async (command) => {
      if (command === 'find') finds++;
      return { code: 0, stdout: command === 'git' ? '# branch.head main\n' : '', stderr: '', timedOut: false, spawnError: null, durationMs: 1, truncated: false };
    };
    let now = 0;
    const scanner = new RepoScanner({ run: fake, timeoutMs: 1000, now: () => now });
    await scanner.scan([root], 2, () => true);
    assert.equal(finds, 6, 'two per repo');
    now = 300_000;
    await scanner.scan([root], 2, () => true);
    assert.equal(finds, 6);
    now = 600_000;
    await scanner.scan([root], 2, () => true);
    assert.equal(finds, 12);
  });
});
