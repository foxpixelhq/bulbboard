import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { HiddenRepos } from '../src/hidden.ts';
import { CLOUD_REASON, NOT_INSTALLED_REASON, PackageChecker } from '../src/sources/packages.ts';
import type { Repo } from '../src/sources/repos.ts';
import type { RunResult, Runner } from '../src/run.ts';
import { scratch } from './helpers.ts';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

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

const result = (extra: Partial<RunResult>): RunResult => ({
  code: 0,
  stdout: '',
  stderr: '',
  timedOut: false,
  spawnError: null,
  durationMs: 5,
  truncated: false,
  ...extra,
});

function setup(
  responses: Record<string, RunResult>,
  options: { concurrency?: number; now?: () => number; ignore?: (repoPath: string) => boolean } = {},
) {
  const calls: string[] = [];
  let live = 0;
  let maxLive = 0;
  const run: Runner = async (command, args, opts) => {
    calls.push(`${opts.cwd}: ${command} ${args.join(' ')}`);
    live++;
    maxLive = Math.max(maxLive, live);
    await new Promise((r) => setTimeout(r, 5));
    live--;
    return responses[opts.cwd!] ?? result({});
  };
  const cacheFile = path.join(scratch(null, 'test'), 'packages.json');
  const checker = new PackageChecker({
    run,
    cacheFile,
    concurrency: options.concurrency ?? 2,
    timeoutMs: 1000,
    maxAgeMs: 60_000,
    now: options.now,
    ignore: options.ignore,
  });
  return { checker, calls, cacheFile, maxLive: () => maxLive };
}

describe('PackageChecker', () => {
  it('treats exit code 1 with a report as success and caps concurrency', async () => {
    const { checker, calls, maxLive } = setup(
      {
        '/code/a': result({ code: 1, stdout: fixture('npm-outdated.recorded.json') }),
        '/code/b': result({ code: 0, stdout: '{}' }),
        '/code/c': result({ code: 0, stdout: '' }),
      },
      { concurrency: 2 },
    );
    checker.ensureFresh([repo('/code/a'), repo('/code/b'), repo('/code/c'), repo('/code/d', { hasPackageJson: false })]);
    assert.equal(checker.status('/code/c').pending, true);
    await checker.idle();

    assert.equal(calls.length, 3);
    assert.equal(maxLive(), 2);
    const a = checker.status('/code/a').check;
    assert.equal(a?.state, 'ok');
    assert.equal(a?.state === 'ok' && a.packages.length, Object.keys(JSON.parse(fixture('npm-outdated.recorded.json'))).length);
    assert.deepEqual(checker.status('/code/b').check?.state, 'ok');
    assert.equal(checker.status('/code/c').pending, false);
    assert.equal(checker.status('/code/d').check, null);
  });

  it('reports npm errors, timeouts and missing binaries in one line', async () => {
    const { checker } = setup({
      '/code/offline': result({ code: 1, stdout: fixture('npm-outdated.error.synthetic.json') }),
      '/code/slow': result({ code: null, timedOut: true }),
      '/code/nonpm': result({ code: null, spawnError: 'spawn npm ENOENT' }),
    });
    checker.ensureFresh([repo('/code/offline'), repo('/code/slow'), repo('/code/nonpm')]);
    await checker.idle();

    const error = (p: string) => {
      const check = checker.status(p).check;
      return check?.state === 'error' ? check.error : check?.state;
    };
    assert.match(String(error('/code/offline')), /getaddrinfo ENOTFOUND registry\.npmjs\.org/);
    assert.equal(error('/code/slow'), 'npm outdated did not finish within 1 s');
    assert.equal(error('/code/nonpm'), 'npm outdated could not start: spawn npm ENOENT');
  });

  it('skips clones without node_modules and re-checks them after an install', async () => {
    const { checker, calls } = setup({});
    checker.ensureFresh([repo('/code/fresh', { hasNodeModules: false })]);
    await checker.idle();
    assert.deepEqual(checker.status('/code/fresh').check, {
      state: 'skipped',
      checkedAt: checker.status('/code/fresh').check!.checkedAt,
      cause: 'not-installed',
      reason: NOT_INSTALLED_REASON,
    });
    assert.equal(calls.length, 0);

    checker.ensureFresh([repo('/code/fresh', { hasNodeModules: true })]);
    await checker.idle();
    assert.equal(calls.length, 1);
    assert.equal(checker.status('/code/fresh').check?.state, 'ok');
  });

  it('never runs npm in a clone whose npm files are only in iCloud', async () => {
    const { checker, calls } = setup({});
    checker.ensureFresh([
      repo('/code/evicted', { cloud: { git: false, npm: true } }),
      repo('/code/stale', { cloud: { git: true, npm: false } }),
    ]);
    await checker.idle();
    for (const p of ['/code/evicted', '/code/stale']) {
      const check = checker.status(p).check;
      assert.equal(check?.state === 'skipped' && check.cause, 'cloud');
      assert.equal(check?.state === 'skipped' && check.reason, CLOUD_REASON);
    }
    assert.equal(calls.length, 0);

    // Still in the cloud on the next scan: no new check is queued.
    checker.ensureFresh([repo('/code/evicted', { cloud: { git: false, npm: true } })]);
    assert.equal(checker.status('/code/evicted').pending, false);
  });

  it('serves fresh results from the disk cache and re-checks stale ones', async () => {
    let now = 1_000_000;
    const first = setup({}, { now: () => now });
    first.checker.ensureFresh([repo('/code/a')]);
    await first.checker.idle();

    const second = new PackageChecker({
      run: async () => {
        throw new Error('should not run');
      },
      cacheFile: first.cacheFile,
      concurrency: 1,
      timeoutMs: 1000,
      maxAgeMs: 60_000,
      now: () => now,
    });
    await second.load();
    second.ensureFresh([repo('/code/a')]);
    assert.equal(second.status('/code/a').pending, false);
    assert.equal(second.status('/code/a').check?.state, 'ok');

    // Same cache file, now older than maxAgeMs.
    now += 61_000;
    const stale = new PackageChecker({
      run: async () => result({ stdout: '{}' }),
      cacheFile: first.cacheFile,
      concurrency: 1,
      timeoutMs: 1000,
      maxAgeMs: 60_000,
      now: () => now,
    });
    await stale.load();
    stale.ensureFresh([repo('/code/a')]);
    assert.equal(stale.status('/code/a').pending, true);
    await stale.idle();
  });

  it('never checks a hidden repo, and checks it right away once it is shown again', async () => {
    const hidden = await HiddenRepos.load(path.join(scratch(null, 'test'), 'hidden.json'));
    await hidden.hide('/code/b');
    const { checker, calls } = setup({}, { ignore: (p) => hidden.has(p) });
    const scan = [repo('/code/a'), repo('/code/b')];

    checker.ensureFresh(scan);
    assert.equal(checker.status('/code/b').pending, false);
    await checker.idle();
    assert.deepEqual(calls, ['/code/a: npm outdated --json']);
    assert.equal(checker.status('/code/b').check, null);
    assert.equal(checker.request('/code/b'), false, 'no Check again for a hidden repo either');

    await hidden.show('/code/b');
    checker.ensureFresh(scan);
    assert.equal(checker.status('/code/b').pending, true);
    await checker.idle();
    assert.deepEqual(calls, ['/code/a: npm outdated --json', '/code/b: npm outdated --json']);
    assert.equal(checker.status('/code/b').check?.state, 'ok');
  });

  it('drops a waiting check when its repo is hidden before it runs', async () => {
    const hidden = await HiddenRepos.load(path.join(scratch(null, 'test'), 'hidden.json'));
    const { checker, calls } = setup({}, { concurrency: 1, ignore: (p) => hidden.has(p) });
    checker.ensureFresh([repo('/code/a'), repo('/code/b')]);
    assert.equal(checker.status('/code/b').pending, true);
    await hidden.hide('/code/b');
    await checker.idle();
    assert.deepEqual(calls, ['/code/a: npm outdated --json']);
    assert.equal(checker.status('/code/b').check, null);
  });

  it('refuses a refresh for a path it never saw as an npm repo', () => {
    const { checker } = setup({});
    checker.ensureFresh([repo('/code/a')]);
    assert.equal(checker.request('/etc'), false);
    assert.equal(checker.request('/code/a'), true);
  });
});
