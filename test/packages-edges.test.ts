// The package checker and the repo scan at their edges. Each case closes a gap that
// scripts/mutation-check.ts found in test/packages.test.ts and test/repos.test.ts.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import type { RunOptions, RunResult, Runner } from '../src/run.ts';
import { PackageChecker } from '../src/sources/packages.ts';
import { RepoScanner, type Repo, findRepos, readRepo } from '../src/sources/repos.ts';
import { scratch } from './helpers.ts';

const outdated = '{"left-pad":{"current":"1.0.0","wanted":"1.0.0","latest":"2.0.0"}}';
const result = (extra: Partial<RunResult>): RunResult => ({ code: 1, stdout: outdated, stderr: '', timedOut: false, spawnError: null, durationMs: 5, truncated: false, ...extra });
const repo = (p: string, extra: Partial<Repo> = {}): Repo => ({
  path: p,
  root: '/code',
  name: path.basename(p),
  cloud: { git: false, npm: false },
  git: null,
  gitError: null,
  origin: null,
  hasPackageJson: true,
  hasNodeModules: true,
  ...extra,
});

function checker(respond: (cwd: string) => RunResult, extra: { now?: () => number; ignore?: (p: string) => boolean; concurrency?: number } = {}) {
  const calls: Array<{ cwd: string | undefined; env: RunOptions['env']; replaceEnv: boolean | undefined }> = [];
  const run: Runner = async (_command, _args, options) => {
    calls.push({ cwd: options.cwd, env: options.env, replaceEnv: options.replaceEnv });
    await new Promise((resolve) => setTimeout(resolve, 5));
    return respond(options.cwd!);
  };
  const cacheFile = path.join(scratch(null, 'pkg'), 'packages.json');
  return { calls, cacheFile, make: () => new PackageChecker({ run, cacheFile, concurrency: extra.concurrency ?? 2, timeoutMs: 1000, maxAgeMs: 60_000, now: extra.now, ignore: extra.ignore }) };
}

describe('PackageChecker cache file', () => {
  it('loads only a file of its own version, and only entries that carry a time', async () => {
    const { make, cacheFile } = checker(() => result({}));
    const entry = { state: 'ok', checkedAt: 5, durationMs: 1, packages: [] };
    writeFileSync(cacheFile, JSON.stringify({ version: 2, results: { '/code/a': entry } }));
    const other = make();
    await other.load();
    assert.equal(other.status('/code/a').check, null, 'a file of another version');

    writeFileSync(cacheFile, JSON.stringify({ version: 1, results: { '/code/a': entry, '/code/b': { state: 'ok' } } }));
    const mine = make();
    await mine.load();
    assert.equal(mine.status('/code/a').check?.state, 'ok');
    assert.equal(mine.status('/code/b').check, null, 'an entry without checkedAt');
  });
});

describe('PackageChecker queue', () => {
  it('does not queue a repo again while its check is running', async () => {
    const { make, calls } = checker(() => result({}));
    const packages = make();
    packages.ensureFresh([repo('/code/a')]);
    packages.ensureFresh([repo('/code/a')]);
    await packages.idle();
    assert.equal(calls.length, 1, 'one npm for one repo, though it was asked for twice');
  });

  it('leaves repos that are hidden alone, also on request', async () => {
    let hidden = true;
    const { make, calls } = checker(() => result({}), { ignore: () => hidden });
    const packages = make();
    packages.ensureFresh([repo('/code/a')]);
    await packages.idle();
    assert.equal(calls.length, 0, 'a hidden repo is not queued');
    hidden = false;
    packages.ensureFresh([repo('/code/a')]);
    await packages.idle();
    assert.equal(calls.length, 1);
    hidden = true;
    assert.equal(packages.request('/code/a'), false, 'a hidden repo cannot be asked for');
  });

  it('checks again only after the age limit, not at it', async () => {
    let now = 1_000_000;
    const { make, calls } = checker(() => result({}), { now: () => now });
    const packages = make();
    packages.ensureFresh([repo('/code/a')]);
    await packages.idle();
    now += 60_000;
    packages.ensureFresh([repo('/code/a')]);
    await packages.idle();
    assert.equal(calls.length, 1, 'exactly as old as the limit is still fresh');
    now += 1;
    packages.ensureFresh([repo('/code/a')]);
    await packages.idle();
    assert.equal(calls.length, 2);
  });

  it('does not queue a repo that waits in the queue a second time', async () => {
    const { make, calls } = checker(() => result({}), { concurrency: 1 });
    const packages = make();
    packages.ensureFresh([repo('/code/a'), repo('/code/b')]);
    assert.equal(packages.request('/code/b'), true);
    await packages.idle();
    assert.deepEqual(calls.map((c) => c.cwd).sort(), ['/code/a', '/code/b']);
  });

  it('keeps npm quiet: no update notifier and no fund message', async () => {
    const { make, calls, cacheFile } = checker(() => result({}));
    const packages = make();
    packages.ensureFresh([repo('/code/a')]);
    await packages.idle();
    // The whole environment of npm, not what is added to the server's: PATH and HOME, and the settings that win over any
    // .npmrc, proxy and TLS ones included (npm's defaults here, and Node's own root certificates, kept next to the cache).
    assert.equal(calls[0]?.replaceEnv, true);
    assert.deepEqual(calls[0]?.env, {
      PATH: process.env.PATH ?? '',
      HOME: process.env.HOME ?? homedir(),
      npm_config_proxy: 'null',
      npm_config_https_proxy: 'null',
      npm_config_strict_ssl: 'true',
      npm_config_cafile: path.join(path.dirname(cacheFile), 'npm-roots.pem'),
      npm_config_update_notifier: 'false',
      npm_config_fund: 'false',
      npm_config_git: '/usr/bin/git',
      npm_config_registry: 'https://registry.npmjs.org/',
      npm_config_ignore_scripts: 'true',
    });
  });
});

describe('PackageChecker results', () => {
  const stateOf = async (answer: RunResult) => {
    const { make } = checker(() => answer);
    const packages = make();
    packages.ensureFresh([repo('/code/a')]);
    await packages.idle();
    return packages.status('/code/a').check?.state;
  };

  it('trusts no output from an npm that timed out, and takes exit code 1 without output as an error', async () => {
    assert.equal(await stateOf(result({ code: null, timedOut: true })), 'error');
    assert.equal(await stateOf(result({ code: 0, timedOut: true, stdout: '' })), 'error');
    assert.equal(await stateOf(result({ code: 1, timedOut: true })), 'error', 'a list cut off at the time limit is not the whole list');
    assert.equal(await stateOf(result({ code: 1, stdout: '' })), 'error');
  });

  it('takes exit code 0 and 1 with a list as a result', async () => {
    assert.equal(await stateOf(result({ code: 1 })), 'ok');
    assert.equal(await stateOf(result({ code: 0, stdout: '' })), 'ok');
  });
});

describe('repo scan edges', () => {
  it('skips app bundles and lists repos in the order of their paths', async () => {
    const base = scratch(null, 'repos');
    for (const dir of ['zeta/.git', 'Tool.app/.git', 'alpha/.git', 'mid/.git']) mkdirSync(path.join(base, dir), { recursive: true });
    const found = await findRepos([base], 1);
    assert.deepEqual(found.map((r) => r.name), ['alpha', 'mid', 'zeta']);
  });

  it('reads at most six repos at a time in a scan', async () => {
    const base = scratch(null, 'repos');
    for (let i = 0; i < 20; i++) mkdirSync(path.join(base, `r${String(i).padStart(2, '0')}`, '.git'), { recursive: true });
    let inFlight = 0;
    let most = 0;
    const run: Runner = async (command, args) => {
      if (command !== 'git' || !args.includes('status')) return result({ code: 0, stdout: '' });
      most = Math.max(most, ++inFlight);
      await new Promise((resolve) => setTimeout(resolve, 15));
      inFlight--;
      return result({ code: 0, stdout: '# branch.head main\n' });
    };
    const repos = await new RepoScanner({ run, timeoutMs: 1000 }).scan([base], 1, () => false);
    assert.equal(repos.length, 20);
    assert.ok(most > 1 && most <= 6, `${most} git status runs at once`);
  });

  it('asks git for status without taking the index lock, and gives no origin when that lookup fails', async () => {
    const calls: string[][] = [];
    const run: Runner = async (command, args) => {
      calls.push([command, ...args]);
      if (command === 'git' && args.includes('config')) return result({ code: 1, stdout: 'https://example.com/leaked.git\n' });
      if (command === 'git') return result({ code: 0, stdout: '# branch.head main\n' });
      return result({ code: 0, stdout: '' });
    };
    const read = await readRepo({ path: '/code/a', root: '/code', name: 'a' }, run, 1000);
    assert.equal(read.origin, null);
    assert.ok(calls.some((c) => c[0] === 'git' && c.includes('--no-optional-locks') && c.includes('status')));
  });

  it('notices evicted npm files and looks only for files that are dataless', async () => {
    const finds: string[][] = [];
    const run: Runner = async (command, args) => {
      if (command === 'find') {
        finds.push(args);
        return result({ code: 0, stdout: args.some((a) => a.endsWith('package.json')) ? '/code/a/package.json\n' : '' });
      }
      return result({ code: 0, stdout: '# branch.head main\n' });
    };
    const read = await readRepo({ path: '/code/a', root: '/code', name: 'a' }, run, 1000);
    if (process.platform === 'darwin') {
      assert.deepEqual(read.cloud, { git: false, npm: true });
      assert.ok(finds.every((args) => args.join(' ').includes('-flags +dataless')));
    }
  });
});
