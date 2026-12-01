import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, lstatSync, lutimesSync, mkdirSync, readFileSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import { type IncomingMessage, type ServerResponse, createServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import tls from 'node:tls';
import { HiddenRepos } from '../src/hidden.ts';
import { CLOUD_REASON, NOT_INSTALLED_REASON, PackageChecker, npmRefs, ownNpmConfigFiles, ownNpmRegistry, removeLivePrivateNpmConfigs, removeStalePrivateNpmConfigs, resolveNpmConfig } from '../src/sources/packages.ts';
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
    // A proxy the repo's .npmrc names: npm would send it every request, the person's token included (http registries here).
    const seenByProxy: string[] = [];
    const proxy = await listen(seenByProxy);
    const dir = scratch(null, 'npmrc-registry');
    // A registry over TLS with a certificate no one trusts but the repo's .npmrc, which names it as `ca` or turns
    // strict-ssl off: npm must not finish the handshake, so it never sees a request.
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem'), '-days', '1', '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1'], { stdio: 'ignore' });
    const cert = readFileSync(path.join(dir, 'cert.pem'), 'utf8');
    const seenOverTls: string[] = [];
    const tlsServer = createHttpsServer({ key: readFileSync(path.join(dir, 'key.pem')), cert }, requests(seenOverTls));
    await new Promise<void>((resolve) => tlsServer.listen(0, '127.0.0.1', resolve));
    t.after(() => void tlsServer.close());
    const overTls = `https://127.0.0.1:${(tlsServer.address() as AddressInfo).port}/`;
    const npmRepo = (name: string, dependencies: Record<string, string>, npmrc: string) => {
      const at = path.join(dir, name);
      for (const dependency of Object.keys(dependencies)) {
        mkdirSync(path.join(at, 'node_modules', dependency), { recursive: true });
        writeFileSync(path.join(at, 'node_modules', dependency, 'package.json'), JSON.stringify({ name: dependency, version: '1.0.0' }));
      }
      writeFileSync(path.join(at, 'package.json'), JSON.stringify({ name: 'x', version: '1.0.0', dependencies }));
      writeFileSync(path.join(at, '.npmrc'), npmrc);
      return at;
    };
    // A dependency of a scope the repo's .npmrc gives a registry of its own: the default registry setting does not reach it.
    const repoDir = npmRepo(
      'repo',
      { 'left-pad': '^1.0.0', '@scope/pkg': '^1.0.0' },
      `registry=${named}\n@scope:registry=${named}\n//${named.slice('http://'.length)}:_authToken=\${BULBBOARD_TEST_SECRET}\nproxy=${proxy}\nhttps-proxy=${proxy}\n`,
    );
    const tlsCa = npmRepo('repo-ca', { '@tlsca/pkg': '^1.0.0' }, `@tlsca:registry=${overTls}\nca=${JSON.stringify(cert.trim())}\n`);
    const tlsOff = npmRepo('repo-no-strict-ssl', { '@tlsoff/pkg': '^1.0.0' }, `@tlsoff:registry=${overTls}\nstrict-ssl=false\n`);
    process.env.BULBBOARD_TEST_SECRET = 'hunter2';
    t.after(() => void delete process.env.BULBBOARD_TEST_SECRET);
    // The person's own npm config, outside any repo: a (private) default registry and its token, taken from the same
    // variable of the server's environment the repo's .npmrc names (`//host/:_authToken=${NPM_TOKEN}`, as is common).
    const home = path.join(dir, 'home');
    mkdirSync(home);
    writeFileSync(path.join(home, '.npmrc'), `registry=${ours}\n//${ours.slice('http://'.length)}:_authToken=\${BULBBOARD_TEST_SECRET}\n`);
    writeFileSync(path.join(dir, 'globalnpmrc'), '');
    // Its own config files, whatever the machine's environment says about where they are (the test runs set it); a check's own win.
    // No retries: npm would retry a failed TLS handshake for minutes.
    const atHome: Runner = withoutCompileCache((command, args, options) =>
      realRun(command, args, { ...options, env: { npm_config_userconfig: path.join(home, '.npmrc'), npm_config_globalconfig: path.join(dir, 'globalnpmrc'), ...options.env, HOME: home, npm_config_fetch_retries: '0' } }),
    );
    const lines: string[] = [];
    t.mock.method(console, 'log', (...a: unknown[]) => void lines.push(a.join(' ')));
    const real = new PackageChecker({
      run: atHome,
      cacheFile: path.join(dir, 'packages.json'),
      concurrency: 1,
      timeoutMs: 60_000,
      maxAgeMs: 60_000,
      registry: () => ownNpmRegistry(atHome, home),
      configFiles: () => ownNpmConfigFiles(atHome, home),
    });
    real.ensureFresh([repo(repoDir), repo(tlsCa), repo(tlsOff)]);
    await real.idle();
    assert.equal(real.status(repoDir).check?.state, 'ok', JSON.stringify(real.status(repoDir).check));
    assert.deepEqual(seenByProxy, [], 'the proxy the repo’s .npmrc named got nothing');
    assert.deepEqual(seenOverTls, [], 'a certificate only the repo’s .npmrc trusts (its ca, or strict-ssl=false) is not trusted');
    // The registry the repo's .npmrc named is asked only for the scope it was given for, and never gets the server's secret:
    // the environment npm runs in does not hold it, so `${BULBBOARD_TEST_SECRET}` stays the text it is.
    assert.equal(seenByRepo.every((r) => r.startsWith('/@scope%2fpkg ')), true, `asked for its scope only: ${seenByRepo.join(' | ')}`);
    assert.equal(seenByRepo.some((r) => r.includes('hunter2')), false, `the registry the .npmrc named never saw the secret: ${seenByRepo.join(' | ')}`);
    // The person's own registry gets the person's own token, written out of the variable their ~/.npmrc names.
    assert.equal(seenByOurs.length > 0 && seenByOurs.every((r) => r.startsWith('/left-pad') && r.endsWith('Bearer hunter2')), true, `the person’s own registry was asked for the rest, with the person’s own token: ${seenByOurs.join(' | ')}`);
    assert.equal([...lines, readFileSync(path.join(dir, 'packages.json'), 'utf8')].some((l) => l.includes('hunter2')), false, 'the token is in no log line and not in the cache');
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

    // Its config files the same way: what npm names, ~/.npmrc alone (and one line) when it names none.
    const fileRows: Array<[string, Partial<RunResult>, object, RegExp | null]> = [
      ['both', { stdout: 'userconfig=/Users/ada/.npmrc\nglobalconfig=/opt/homebrew/etc/npmrc\n' }, { userconfig: '/Users/ada/.npmrc', globalconfig: '/opt/homebrew/etc/npmrc' }, null],
      ['a relative path', { stdout: 'userconfig=.npmrc\nglobalconfig=/etc/npmrc\n' }, { globalconfig: '/etc/npmrc' }, null],
      // The probe: a newer npm reads ${NAME?} of an unset NAME as empty, an older one keeps the text.
      ['a newer npm', { stdout: 'userconfig=/Users/ada/.npmrc\nheading=\n' }, { userconfig: '/Users/ada/.npmrc', optionalRefs: true }, null],
      ['an older npm', { stdout: 'userconfig=/Users/ada/.npmrc\nheading=${BULBBOARD_NPM_OPTIONAL_PROBE?}\n' }, { userconfig: '/Users/ada/.npmrc', optionalRefs: false }, null],
      ['npm failed', { code: 1, stdout: '' }, { userconfig: '/Users/ada/.npmrc' }, /exited with code 1/],
      ['npm did not start', { code: null, spawnError: 'spawn npm ENOENT' }, { userconfig: '/Users/ada/.npmrc' }, /spawn npm ENOENT/],
    ];
    for (const [what, extra, expected, said] of fileRows) {
      lines.length = 0;
      asked.length = 0;
      assert.deepEqual(await ownNpmConfigFiles(answer(extra), '/Users/ada'), expected, what);
      assert.deepEqual(asked, [{ args: ['config', 'get', 'userconfig', 'globalconfig', 'heading', '--heading=${BULBBOARD_NPM_OPTIONAL_PROBE?}'], cwd: '/Users/ada' }], what);
      if (said) assert.match(lines.join('\n'), said, what);
      else assert.deepEqual(lines, [], `${what}: nothing to say`);
    }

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

  it('gives npm the person’s own config files, a ${NAME} the server’s environment sets written out in a private copy (0600) removed after the check, whether npm succeeded, failed or timed out, its value in no message', async (t) => {
    const dir = scratch(t, 'npm-own-config');
    const userconfig = path.join(dir, 'user.npmrc');
    const globalconfig = path.join(dir, 'global.npmrc');
    writeFileSync(userconfig, 'registry=https://npm.example.test/\n//npm.example.test/:_authToken=${BULBBOARD_TEST_TOKEN}\n');
    writeFileSync(globalconfig, 'color=false\n');
    process.env.BULBBOARD_TEST_TOKEN = 'tok-1234567890';
    t.after(() => void delete process.env.BULBBOARD_TEST_TOKEN);
    const lines: string[] = [];
    t.mock.method(console, 'log', (...a: unknown[]) => void lines.push(a.join(' ')));
    const secretEcho = 'npm error 401 Unauthorized - GET https://npm.example.test/left-pad - token tok-1234567890 rejected';
    const rows: Array<[string, Partial<RunResult>, string | null]> = [
      ['npm succeeded', { code: 1, stdout: fixture('npm-outdated.recorded.json') }, null],
      ['npm failed', { code: 1, stdout: '', stderr: secretEcho }, '401 Unauthorized'],
      ['npm timed out', { code: null, timedOut: true, stderr: secretEcho }, 'did not finish'],
      // The line is cut at 300 characters right inside the token: what is left of it is hidden too.
      ['npm failed, its line cut inside the token', { code: 1, stdout: '', stderr: `npm error ${'x'.repeat(284)}tok-1234567890 rejected` }, 'x…'],
    ];
    for (const [what, answer, error] of rows) {
      const seen: Array<{ env: Record<string, string> | undefined; user: string; mode: number; dirMode: number }> = [];
      const cacheFile = path.join(dir, `${what}.json`);
      const checker = new PackageChecker({
        run: async (_command, _args, options) => {
          const copy = options.env!.npm_config_userconfig!;
          seen.push({ env: options.env, user: readFileSync(copy, 'utf8'), mode: statSync(copy).mode & 0o777, dirMode: statSync(path.dirname(copy)).mode & 0o777 });
          return result(answer);
        },
        cacheFile,
        concurrency: 1,
        timeoutMs: 1000,
        maxAgeMs: 60_000,
        configFiles: async () => ({ userconfig, globalconfig }),
      });
      checker.ensureFresh([repo('/code/a')]);
      await checker.idle();
      const [run] = seen;
      assert.equal(seen.length, 1, what);
      // npm reads a copy of the person's file with the token written out, the rest kept as it is; the global file, which names no variable, as it is.
      assert.notEqual(run!.env!.npm_config_userconfig, userconfig, what);
      assert.equal(run!.user, 'registry=https://npm.example.test/\n"//npm.example.test/:_authToken"="tok-1234567890"\n', what);
      assert.equal(run!.env!.npm_config_globalconfig, globalconfig, what);
      assert.equal(run!.env!.BULBBOARD_TEST_TOKEN, undefined, `${what}: the variable itself is not in npm's environment`);
      assert.deepEqual([run!.mode, run!.dirMode], [0o600, 0o700], `${what}: readable by the person alone`);
      assert.equal(existsSync(path.dirname(run!.env!.npm_config_userconfig!)), false, `${what}: the copy is gone after the check`);
      const check = checker.status('/code/a').check;
      assert.equal(check?.state, error === null ? 'ok' : 'error', what);
      if (error !== null) assert.match(check?.state === 'error' ? check.error : '', new RegExp(error), what);
      const said = [...lines, JSON.stringify(check), readFileSync(cacheFile, 'utf8')].join('\n');
      assert.equal(said.includes('tok-12'), false, `${what}: the token, or a start of it, is in no message, log line or cache: ${said}`);
    }

    // A global file that names a set variable gets its own copy the same way; a file that names none is given as it is.
    writeFileSync(globalconfig, 'email=${BULBBOARD_TEST_TOKEN}\n');
    writeFileSync(userconfig, 'color=false\n');
    const given: Array<Record<string, string> | undefined> = [];
    const both = new PackageChecker({
      run: async (_command, _args, options) => {
        given.push({ ...options.env, global: readFileSync(options.env!.npm_config_globalconfig!, 'utf8') });
        return result({ code: 0, stdout: '{}' });
      },
      cacheFile: path.join(dir, 'both.json'),
      concurrency: 1,
      timeoutMs: 1000,
      maxAgeMs: 60_000,
      configFiles: async () => ({ userconfig, globalconfig }),
    });
    both.ensureFresh([repo('/code/b')]);
    await both.idle();
    assert.equal(given[0]!.npm_config_userconfig, userconfig);
    assert.notEqual(given[0]!.npm_config_globalconfig, globalconfig);
    assert.equal(given[0]!.global, '"email"="tok-1234567890"\n');
    assert.equal(existsSync(given[0]!.npm_config_globalconfig!), false);

    // `${NAME?}` follows the npm found: an older one reads it as written, so there is nothing to write out.
    writeFileSync(userconfig, 'email=${BULBBOARD_TEST_TOKEN?}\n');
    writeFileSync(globalconfig, 'color=false\n');
    for (const optionalRefs of [true, false]) {
      const seenFiles: string[] = [];
      const rules = new PackageChecker({
        run: async (_command, _args, options) => {
          seenFiles.push(options.env!.npm_config_userconfig!);
          return result({ code: 0, stdout: '{}' });
        },
        cacheFile: path.join(dir, `rules-${optionalRefs}.json`),
        concurrency: 1,
        timeoutMs: 1000,
        maxAgeMs: 60_000,
        configFiles: async () => ({ userconfig, globalconfig, optionalRefs }),
      });
      rules.ensureFresh([repo('/code/c')]);
      await rules.idle();
      assert.equal(seenFiles[0] === userconfig, !optionalRefs, `an npm that reads \${NAME?}: ${optionalRefs}`);
    }

    // No private folder to write the copy in: npm gets the person's own files as they are, and the log says why, without the value.
    const tmp = process.env.TMPDIR;
    process.env.TMPDIR = path.join(dir, 'missing');
    t.after(() => void (tmp === undefined ? delete process.env.TMPDIR : (process.env.TMPDIR = tmp)));
    lines.length = 0;
    given.length = 0;
    both.request('/code/b');
    await both.idle();
    assert.deepEqual([given[0]!.npm_config_userconfig, given[0]!.npm_config_globalconfig], [userconfig, globalconfig]);
    assert.equal(lines.length, 1);
    assert.match(lines[0]!, /\[packages\] a private copy of your npm config could not be written \(ENOENT\)/);
    assert.equal(lines[0]!.includes('tok-1234567890'), false);

    // A copy left by a server killed mid-check is removed at the next start once it is older than a check can run;
    // a younger one (another server's check, running now), a link, a file and any other folder stay.
    const temp = path.join(dir, 'temp');
    const outside = path.join(dir, 'outside');
    mkdirSync(outside);
    writeFileSync(path.join(outside, 'keep'), 'x');
    const now = Date.now();
    const leftovers: Array<[string, 'dir' | 'link' | 'file', number, boolean]> = [
      // [name, kind, age in ms, removed]
      ['bulbboard-npm-old', 'dir', 10 * 60_000, true],
      ['bulbboard-npm-old2', 'dir', 3 * 60_000, true],
      ['bulbboard-npm-running', 'dir', 60_000, false],
      ['bulbboard-npm-link', 'link', 10 * 60_000, false],
      ['bulbboard-npm-file', 'file', 10 * 60_000, false],
      ['bulbboard-other-old', 'dir', 10 * 60_000, false],
    ];
    mkdirSync(temp);
    for (const [name, kind, age] of leftovers) {
      const at = path.join(temp, name);
      if (kind === 'dir') {
        mkdirSync(at);
        writeFileSync(path.join(at, 'userconfig'), '"//npm.example.test/:_authToken"="tok-1234567890"\n', { mode: 0o600 });
      } else if (kind === 'file') writeFileSync(at, 'x');
      else symlinkSync(outside, at);
      const when = new Date(now - age);
      if (kind === 'link') lutimesSync(at, when, when);
      else utimesSync(at, when, when);
    }
    utimesSync(outside, new Date(now - 10 * 60_000), new Date(now - 10 * 60_000));
    lines.length = 0;
    assert.equal(await removeStalePrivateNpmConfigs(2 * 60_000, temp, now), 2);
    for (const [name, , , removed] of leftovers) assert.equal(lstatSync(path.join(temp, name), { throwIfNoEntry: false }) !== undefined, !removed, name);
    assert.equal(existsSync(path.join(outside, 'keep')), true, 'what a link points at is never touched');
    assert.deepEqual(lines.map((l) => l.replace(/^\S+ /, '')), ['[packages] removed 2 private copies of your npm config left by a check that did not finish.']);
    assert.equal(await removeStalePrivateNpmConfigs(2 * 60_000, path.join(dir, 'no-such-folder'), now), 0);
    assert.equal(lines.length, 1, 'nothing to say when nothing was left');
  });

  it('removes the private copies of checks still running when the server stops: at its shutdown and at any exit, not after npm', { timeout: 60_000 }, async (t) => {
    const dir = scratch(t, 'npm-copy-shutdown');
    const userconfig = path.join(dir, 'user.npmrc');
    writeFileSync(userconfig, '//npm.example.test/:_authToken=${BULBBOARD_TEST_TOKEN}\n');
    process.env.BULBBOARD_TEST_TOKEN = 'tok-1234567890';
    t.after(() => void delete process.env.BULBBOARD_TEST_TOKEN);

    // In the server: shutdown removes the copy while npm still runs.
    let release: () => void = () => {};
    let started: (copy: string) => void = () => {};
    const running = new Promise<string>((resolve) => (started = resolve));
    const checker = new PackageChecker({
      run: async (_command, _args, options) => {
        started(options.env!.npm_config_userconfig!);
        await new Promise<void>((resolve) => (release = resolve));
        return result({ code: 0, stdout: '{}' });
      },
      cacheFile: path.join(dir, 'packages.json'),
      concurrency: 1,
      timeoutMs: 1000,
      maxAgeMs: 60_000,
      configFiles: async () => ({ userconfig }),
    });
    checker.ensureFresh([repo('/code/a')]);
    const copy = await running;
    assert.equal(existsSync(copy), true);
    assert.equal(removeLivePrivateNpmConfigs(), 1);
    assert.equal(existsSync(path.dirname(copy)), false, 'gone while the check still runs');
    release();
    await checker.idle();
    assert.equal(removeLivePrivateNpmConfigs(), 0, 'nothing left to remove');

    // A server process that exits during a check (SIGTERM, then process.exit as main's shutdown does) leaves nothing.
    const script = path.join(dir, 'server.ts');
    writeFileSync(
      script,
      [
        `import { PackageChecker } from ${JSON.stringify(new URL('../src/sources/packages.ts', import.meta.url).href)};`,
        `const checker = new PackageChecker({`,
        `  run: (_command, _args, options) => { process.stdout.write(options.env.npm_config_userconfig + '\\n'); return new Promise(() => {}); },`,
        `  cacheFile: ${JSON.stringify(path.join(dir, 'child.json'))}, concurrency: 1, timeoutMs: 60_000, maxAgeMs: 60_000,`,
        `  configFiles: async () => ({ userconfig: ${JSON.stringify(userconfig)} }),`,
        `});`,
        `checker.ensureFresh([{ path: ${JSON.stringify(dir)}, root: '/code', name: 'a', cloud: { git: false, npm: false }, git: null, gitError: null, origin: null, hasPackageJson: true, hasNodeModules: true }]);`,
        `setInterval(() => {}, 1000);`,
        `process.on('SIGTERM', () => process.exit(0));`,
      ].join('\n'),
    );
    const child = spawn(process.execPath, [script], { env: process.env, stdio: ['ignore', 'pipe', 'inherit'] });
    t.after(() => void child.kill('SIGKILL'));
    const childCopy = await new Promise<string>((resolve) => {
      let out = '';
      child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
        out += chunk;
        if (out.includes('\n')) resolve(out.trim());
      });
    });
    assert.equal(existsSync(childCopy), true, 'the copy is there while npm runs');
    const exited = new Promise<number | null>((resolve) => child.on('close', resolve));
    child.kill('SIGTERM');
    assert.equal(await exited, 0);
    assert.equal(existsSync(path.dirname(childCopy)), false, 'gone once the process has exited');
  });

  it('pins npm’s proxy and TLS settings to the person’s own (global, then user config, then the server’s npm_config_*), or npm’s defaults, a proxy on the command line only', async (t) => {
    const dir = scratch(t, 'npm-network');
    const userconfig = path.join(dir, 'user.npmrc');
    const globalconfig = path.join(dir, 'global.npmrc');
    const home = process.env.HOME!;
    t.after(() => void delete process.env.BULBBOARD_TEST_PROXY);
    t.after(() => void delete process.env.npm_config_strict_ssl);
    const defaults = { npm_config_proxy: 'null', npm_config_https_proxy: 'null', npm_config_strict_ssl: 'true' };
    const rows: Array<[string, string, string, Record<string, string>, Record<string, string>, string[]]> = [
      // [what, global config, user config, server env, the settings npm gets (cafile 'roots': the file of Node's roots), its arguments]
      ['nothing set', '', 'color=false\n', {}, { ...defaults, npm_config_cafile: 'roots' }, []],
      [
        'the person’s own, a proxy with a password',
        '',
        'https-proxy=http://ada:pw-secret@proxy.example.test:3128/\nstrict-ssl=false\nnoproxy=a.test\nca[]="A"\nca[]="B"\n',
        {},
        { npm_config_proxy: 'null', npm_config_strict_ssl: 'false', npm_config_noproxy: 'a.test', npm_config_ca: 'A\n\nB', npm_config_cafile: '/dev/null' },
        ['--https-proxy=http://ada:pw-secret@proxy.example.test:3128/'],
      ],
      ['the user config over the global one, cafile in the home folder', 'proxy=http://global.test:1/\ncafile=/etc/global.pem\n', 'proxy=http://user.test:2/\ncafile=~/certs/ca.pem\n', {}, { ...defaults, npm_config_proxy: undefined!, npm_config_cafile: path.join(home, 'certs', 'ca.pem') }, ['--proxy=http://user.test:2/']],
      ['the server’s environment over both, a proxy from a variable', '', 'https-proxy=${BULBBOARD_TEST_PROXY}\nstrict-ssl=true\n', { BULBBOARD_TEST_PROXY: 'http://var.test:3/', npm_config_strict_ssl: 'false' }, { ...defaults, npm_config_https_proxy: undefined!, npm_config_strict_ssl: 'false', npm_config_cafile: 'roots' }, ['--https-proxy=http://var.test:3/']],
      ['a [section] is not the top level', '', 'color=false\n[other]\nproxy=http://section.test:4/\n', {}, { ...defaults, npm_config_cafile: 'roots' }, []],
    ];
    for (const [what, global, user, env, expected, args] of rows) {
      writeFileSync(globalconfig, global);
      writeFileSync(userconfig, user);
      Object.assign(process.env, env);
      const seen: Array<{ args: string[]; env: Record<string, string>; roots: string | null }> = [];
      const checker = new PackageChecker({
        run: async (_command, runArgs, options) => {
          const cafile = options.env!.npm_config_cafile!;
          seen.push({ args: runArgs, env: options.env!, roots: cafile.endsWith('roots.pem') ? readFileSync(cafile, 'utf8') : null });
          return result({ code: 1, stdout: '', stderr: 'npm error connect ECONNREFUSED via http://ada:pw-secret@proxy.example.test:3128/' });
        },
        cacheFile: path.join(dir, 'packages.json'),
        concurrency: 1,
        timeoutMs: 1000,
        maxAgeMs: 60_000,
        configFiles: async () => ({ userconfig, globalconfig }),
      });
      checker.ensureFresh([repo('/code/a')]);
      await checker.idle();
      for (const name of Object.keys(env)) delete process.env[name];
      const [run] = seen;
      const pinned = Object.fromEntries(Object.entries(run!.env).filter(([name]) => /^npm_config_(proxy|https_proxy|noproxy|strict_ssl|ca|cafile)$/.test(name)));
      const want = Object.fromEntries(Object.entries(expected).filter(([, value]) => value !== undefined));
      if (want.npm_config_cafile === 'roots') {
        assert.match(pinned.npm_config_cafile!, /roots\.pem$/, what);
        assert.equal(run!.roots, `${tls.rootCertificates.join('\n')}\n`, `${what}: Node's own roots`);
        pinned.npm_config_cafile = 'roots';
      }
      assert.deepEqual(pinned, want, what);
      assert.deepEqual(run!.args, ['outdated', '--json', ...args], what);
      const check = checker.status('/code/a').check;
      if (user.includes('pw-secret')) assert.equal(JSON.stringify(check).includes('pw-secret'), false, `${what}: a proxy password is in no message`);
    }
  });

  it('writes out each ${NAME} of the person’s own npm config as their npm reads it in the server’s environment, and leaves npm nothing to look up again in its own', { timeout: 120_000 }, async (t) => {
    // Real npm is the reference: `npm config get` on the original file with the variables, and on the copy in a small
    // environment without them (as npm outdated runs), give the same values. CI runs it with the npm of the oldest Node
    // the engines allow (no `${NAME?}`) and of the newest (with it); the rules are the ones the npm in use was found to read.
    const npmGet = withoutCompileCache(realRun);
    const dir = scratch(t, 'npm-config-resolve');
    const { optionalRefs } = await ownNpmConfigFiles(npmGet, dir);
    assert.equal(typeof optionalRefs, 'boolean', 'the npm in use was asked whether it reads ${NAME?}');
    const optional = optionalRefs!;
    const vars = { T_A: 'tok-123', T_HASH: 'a#b;c', T_NESTED: 'x${HOME}y', T_KEY: 'fromkey', T_QUOTE: 'say "hi" \\ there' };
    const rows: Array<[string, string, string]> = [
      // [key npm is asked for, the line in the person's file, what npm makes of it]
      ['plain', 'plain=${T_A}', 'tok-123'],
      ['unset', 'unset=${T_UNSET}', '${T_UNSET}'],
      // A newer npm reads `${NAME?}` as empty when unset; an older one keeps it as written, set or not.
      ['optional', 'optional=${T_UNSET?}', optional ? '' : '${T_UNSET?}'],
      ['optionalset', 'optionalset=${T_A?}', optional ? 'tok-123' : '${T_A?}'],
      ['escaped', 'escaped=\\${T_A}', '${T_A}'],
      // ini halves the backslashes first, then npm keeps one of the two left and puts the value after it.
      ['backslashed', 'backslashed=\\\\\\\\${T_A}', '\\tok-123'],
      ['quoted', 'quoted = "q-${T_A}"', 'q-tok-123'],
      ['hashy', 'hashy=${T_HASH}', 'a#b;c'],
      ['nested', 'nested=${T_NESTED}', 'x${HOME}y'],
      ['fromkey', '${T_KEY}=keyed', 'keyed'],
      ['twice', 'twice = ${T_A}-${T_UNSET} ; a comment', 'tok-123-${T_UNSET}'],
      ['jsony', 'jsony=${T_QUOTE}', 'say "hi" \\ there'],
      ['literal', 'literal=as-is', 'as-is'],
    ];
    const original = path.join(dir, 'original.npmrc');
    const text = `; ${'${T_A}'} in a comment\n${rows.map(([, line]) => line).join('\n')}\n`;
    writeFileSync(original, text);
    writeFileSync(path.join(dir, 'global'), '');
    // Both rules, whichever npm runs here: `${T_A?}` is written out for a newer npm and left as written for an older one.
    for (const rules of [true, false]) {
      const both = resolveNpmConfig(text, vars, npmRefs(rules));
      assert.match(both.text!, rules ? /^"optionalset"="tok-123"$/m : /^optionalset=\$\{T_A\?\}$/m, `newer rules: ${rules}`);
      assert.match(both.text!, /^optional=\$\{T_UNSET\?\}$/m, `newer rules: ${rules}: an unset one is npm's own to read`);
      assert.equal(both.values.filter((value) => value === vars.T_A).length, rules ? 5 : 4, `newer rules: ${rules}`);
    }
    const resolved = resolveNpmConfig(text, vars, npmRefs(optional));
    assert.notEqual(resolved.text, null);
    const copy = path.join(dir, 'copy.npmrc');
    writeFileSync(copy, resolved.text!);
    assert.deepEqual(resolved.values.toSorted(), [...Array(optional ? 5 : 4).fill(vars.T_A), vars.T_HASH, vars.T_KEY, vars.T_NESTED, vars.T_QUOTE].toSorted());
    // Lines that name no set variable stay as they were, comments included.
    assert.equal(resolved.text!.split('\n')[0], '; ${T_A} in a comment');
    assert.match(resolved.text!, /^unset=\$\{T_UNSET\}$/m);
    assert.match(resolved.text!, /^literal=as-is$/m);
    assert.deepEqual(resolveNpmConfig('literal=as-is\nunset=${T_UNSET}\n', vars), { text: null, values: [] });

    const small = { PATH: process.env.PATH ?? '', HOME: dir, npm_config_globalconfig: path.join(dir, 'global'), npm_config_update_notifier: 'false' };
    const keys = ['config', 'get', ...rows.map(([key]) => key)];
    const before = await npmGet('npm', keys, { cwd: dir, timeoutMs: 60_000, env: { ...small, ...vars, npm_config_userconfig: original }, replaceEnv: true });
    const after = await npmGet('npm', keys, { cwd: dir, timeoutMs: 60_000, env: { ...small, npm_config_userconfig: copy }, replaceEnv: true });
    assert.equal(before.code, 0, before.stderr);
    assert.equal(after.code, 0, after.stderr);
    assert.equal(before.stdout, rows.map(([key, , value]) => `${key}=${value}\n`).join(''), 'npm reads the original so');
    assert.equal(after.stdout, before.stdout, 'and the copy the same');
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
