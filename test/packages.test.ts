import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { type IncomingMessage, type ServerResponse, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { HiddenRepos } from '../src/hidden.ts';
import { CLOUD_REASON, NOT_INSTALLED_REASON, PackageChecker, ownNpmRegistry } from '../src/sources/packages.ts';
import type { Repo } from '../src/sources/repos.ts';
import { type RunResult, type Runner, run as realRun } from '../src/run.ts';
import { scratch, withoutCompileCache } from './helpers.ts';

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

  it('runs npm outdated with its own git, registry and scripts setting: the .npmrc of a repo it scans cannot point it at another registry or hand that registry an environment secret', { timeout: 120_000 }, async (t) => {
    // Real npm, as the server runs it. The repo's .npmrc names a registry of its own and a token read from the environment (${...}).
    // Measured with npm 11.20: its `git=` setting is never used by `npm outdated` (a git dependency is skipped before any fetch), so
    // the registry is the way a scanned repo reaches out; git and ignore-scripts are fixed as well, for an npm that does use them.
    const requests = (log: string[]) => (req: IncomingMessage, res: ServerResponse) => {
      log.push(`${req.url} ${req.headers.authorization ?? 'no auth'}`);
      res.statusCode = 404;
      res.end('{}');
    };
    const seenByRepo: string[] = [];
    const seenByOurs: string[] = [];
    const listen = async (log: string[]) => {
      const server = createServer(requests(log));
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      t.after(() => void server.close());
      return `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    };
    const named = await listen(seenByRepo);
    const ours = await listen(seenByOurs);
    const dir = scratch(null, 'npmrc-registry');
    const repoDir = path.join(dir, 'repo');
    mkdirSync(path.join(repoDir, 'node_modules', 'left-pad'), { recursive: true });
    writeFileSync(path.join(repoDir, 'node_modules', 'left-pad', 'package.json'), JSON.stringify({ name: 'left-pad', version: '1.0.0' }));
    // A dependency of a scope the repo's .npmrc gives a registry of its own: the default registry setting does not reach it.
    mkdirSync(path.join(repoDir, 'node_modules', '@scope', 'pkg'), { recursive: true });
    writeFileSync(path.join(repoDir, 'node_modules', '@scope', 'pkg', 'package.json'), JSON.stringify({ name: '@scope/pkg', version: '1.0.0' }));
    writeFileSync(path.join(repoDir, 'package.json'), JSON.stringify({ name: 'x', version: '1.0.0', dependencies: { 'left-pad': '^1.0.0', '@scope/pkg': '^1.0.0' } }));
    writeFileSync(path.join(repoDir, '.npmrc'), `registry=${named}\n@scope:registry=${named}\n//${named.slice('http://'.length)}:_authToken=\${BULBBOARD_TEST_SECRET}\n`);
    process.env.BULBBOARD_TEST_SECRET = 'hunter2';
    t.after(() => void delete process.env.BULBBOARD_TEST_SECRET);
    // The person's own npm config, outside any repo: a (private) default registry and its token.
    const home = path.join(dir, 'home');
    mkdirSync(home);
    writeFileSync(path.join(home, '.npmrc'), `registry=${ours}\n//${ours.slice('http://'.length)}:_authToken=person-token\n`);
    // Its own user config, whatever the machine's environment says about where that is (the test runs set it).
    const atHome: Runner = withoutCompileCache((command, args, options) => realRun(command, args, { ...options, env: { ...options.env, HOME: home, npm_config_userconfig: path.join(home, '.npmrc') } }));
    const real = new PackageChecker({ run: atHome, cacheFile: path.join(dir, 'packages.json'), concurrency: 1, timeoutMs: 60_000, maxAgeMs: 60_000, registry: () => ownNpmRegistry(atHome, home) });
    real.ensureFresh([repo(repoDir)]);
    await real.idle();
    assert.equal(real.status(repoDir).check?.state, 'ok', JSON.stringify(real.status(repoDir).check));
    // The registry the repo's .npmrc named is asked only for the scope it was given for, and never gets the server's secret:
    // the environment npm runs in does not hold it, so `${BULBBOARD_TEST_SECRET}` stays the text it is.
    assert.equal(seenByRepo.every((r) => r.startsWith('/@scope%2fpkg ')), true, `asked for its scope only: ${seenByRepo.join(' | ')}`);
    assert.equal(seenByRepo.some((r) => r.includes('hunter2')), false, `the registry the .npmrc named never saw the secret: ${seenByRepo.join(' | ')}`);
    assert.equal(seenByOurs.length > 0 && seenByOurs.every((r) => r.startsWith('/left-pad') && r.endsWith('Bearer person-token')), true, `the person’s own registry was asked for the rest, with the person’s own token: ${seenByOurs.join(' | ')}`);
  });

  it('takes the registry from the person’s own npm config, outside any repo, once per checker, and the public one when that says nothing usable, with one line in the log saying why', async (t) => {
    const asked: Array<{ args: string[]; cwd: string | undefined }> = [];
    const answer = (extra: Partial<RunResult>): Runner => async (_command, args, options) => {
      asked.push({ args, cwd: options.cwd });
      return result(extra);
    };
    const lines: string[] = [];
    t.mock.method(console, 'log', (...a: unknown[]) => void lines.push(a.join(' ')));
    const rows: Array<[string, Partial<RunResult>, string, RegExp | null]> = [
      ['a private registry', { stdout: 'https://npm.example.test/registry/\n' }, 'https://npm.example.test/registry/', null],
      ['the default', { stdout: 'https://registry.npmjs.org/\n' }, 'https://registry.npmjs.org/', null],
      ['npm failed', { code: 1, stdout: '', stderr: 'npm error Failed to replace env in config: ${NPM_TOKEN}\n' }, 'https://registry.npmjs.org/', /exited with code 1.*Failed to replace env in config: \$\{NPM_TOKEN\}/],
      ['npm timed out', { code: null, timedOut: true }, 'https://registry.npmjs.org/', /timed out/],
      ['not a URL', { stdout: 'undefined\n' }, 'https://registry.npmjs.org/', /answered "undefined"/],
      ['a file URL', { stdout: 'file:///etc/passwd\n' }, 'https://registry.npmjs.org/', /answered "file:\/\/\/etc\/passwd"/],
      ['npm did not start', { code: null, spawnError: 'spawn npm ENOENT' }, 'https://registry.npmjs.org/', /spawn npm ENOENT/],
    ];
    for (const [what, extra, expected, said] of rows) {
      lines.length = 0;
      assert.equal(await ownNpmRegistry(answer(extra), '/Users/ada'), expected, what);
      if (said) {
        assert.equal(lines.length, 1, `${what}: one line`);
        assert.match(lines[0]!, /^\S+Z \[packages\] .*the registry of your own npm could not be read/, what);
        assert.match(lines[0]!, said, what);
        assert.match(lines[0]!, /uses https:\/\/registry\.npmjs\.org\/ instead/, what);
      } else {
        assert.deepEqual(lines, [], `${what}: nothing to say`);
      }
    }
    assert.deepEqual(asked[0], { args: ['config', 'get', 'registry'], cwd: '/Users/ada' }, 'asked from the home folder, not a repo');

    // A lookup that throws is told the same way, and the checks go on with the public registry.
    lines.length = 0;
    const used: Array<string | undefined> = [];
    const broken = new PackageChecker({
      run: async (_command, _args, options) => {
        used.push(options.env?.npm_config_registry);
        return result({ code: 0, stdout: '{}' });
      },
      cacheFile: path.join(scratch(null, 'registry-throws'), 'packages.json'),
      concurrency: 1,
      timeoutMs: 1000,
      maxAgeMs: 60_000,
      registry: async () => {
        throw new Error('lookup blew up');
      },
    });
    broken.ensureFresh([repo('/code/a')]);
    await broken.idle();
    assert.deepEqual(used, ['https://registry.npmjs.org/']);
    assert.equal(lines.length, 1);
    assert.match(lines[0]!, /\[packages\] .*lookup blew up.*uses https:\/\/registry\.npmjs\.org\/ instead/);

    // One answer for every repo of one start: the config is read once.
    let reads = 0;
    const checker = new PackageChecker({
      run: async () => result({ code: 0, stdout: '{}' }),
      cacheFile: path.join(scratch(null, 'registry-once'), 'packages.json'),
      concurrency: 2,
      timeoutMs: 1000,
      maxAgeMs: 60_000,
      registry: async () => {
        reads++;
        return 'https://npm.example.test/';
      },
    });
    checker.ensureFresh([repo('/code/a'), repo('/code/b'), repo('/code/c')]);
    await checker.idle();
    checker.request('/code/a');
    await checker.idle();
    assert.equal(reads, 1);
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
