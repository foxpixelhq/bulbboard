// npm run package (scripts/package.ts): the checks it makes on a packed tarball and on the tree it packs
// from, each as a function with its inputs given, so no test packs or installs anything. The real pack and
// smoke install is test/package-smoke.check.ts (npm run test:package).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import path from 'node:path';
import { parseFormula } from '../src/registry.ts';
import { type RunResult, type Runner, run } from '../src/run.ts';
import { LIMITS, type PackInfo, checkContents, checkTree, inspectUnpacked, publishSteps, registryTime, renderFormula, restrictToMac, scanText, smokeFromCopy, smokePacked, smokePlan, writeChecksums, youngDependencies } from '../scripts/package.ts';
import { type Artifact, type CiRun, type Exec, MIN_NPM, atLeast, checkArtifact, checkEnvironment, checkOnMain, ciRuns, ciVerdict, githubRelease, npmDecision, publishToNpm, releaseVersion, runCheck, waitForGreenCi } from '../scripts/publish.ts';
import { scratch, withoutCompileCache } from './helpers.ts';

/** The real runner, for the tests that run the real npm without leaving a compile cache in the temp folder. */
const npmRun = withoutCompileCache(run);

const REPO = path.join(import.meta.dirname, '..');
const KB = 1024;

/** What `npm pack --json` reports for a package that is as it should be. */
const clean = (over: Partial<PackInfo> = {}): PackInfo => ({
  filename: 'bulbboard-1.2.3.tgz',
  size: 900 * KB,
  unpackedSize: 2800 * KB,
  entryCount: 195,
  files: [
    'package.json',
    'README.md',
    'LICENSE',
    'CHANGELOG.md',
    'THIRD_PARTY_NOTICES.md',
    'bin/bulbboard.mjs',
    'bin/statusline.mjs',
    'lib/main.js',
    'lib/brand.js',
    'lib/sub/thing.js',
    'public/index.html',
    'public/app.js',
    'public/archivo-latin.woff2',
    'reviewers/PROTOCOL.md',
    'reviewers/presets/a.json',
    'skills/bulbboard-park-finding/SKILL.md',
    'mac/Bulbboard.swift',
    'mac/icon.svg',
    'mac/build-app.sh',
  ].map((p) => ({ path: p, size: 1000 })),
  ...over,
});

describe('npm run package: content check', () => {
  it('passes a package that has only what the allowlist names', () => {
    assert.deepEqual(checkContents(clean()), []);
  });

  it('refuses a test/ file that the allowlist in package.json planted', () => {
    const info = clean();
    info.files.push({ path: 'test/package-release.test.ts', size: 10 });
    const problems = checkContents(info);
    assert.equal(problems.length, 1, problems.join('\n'));
    assert.match(problems[0]!, /test\/package-release\.test\.ts/);
    assert.match(problems[0]!, /test\//);
  });

  it('refuses docs/, a .ts file in lib/, a source map, and .DS_Store wherever it is', () => {
    const info = clean();
    for (const p of ['docs/install.md', 'lib/main.ts', 'lib/main.d.ts', 'lib/main.js.map', 'public/.DS_Store', 'src/main.ts']) info.files.push({ path: p, size: 1 });
    const problems = checkContents(info).join('\n');
    for (const p of ['docs/install.md', 'lib/main.ts', 'lib/main.d.ts', 'lib/main.js.map', 'public/.DS_Store', 'src/main.ts']) assert.match(problems, new RegExp(p.replace(/\./g, '\\.')), p);
  });

  it('refuses a package that lacks what the runtime reads', () => {
    const info = clean();
    info.files = info.files.filter((f) => !['public/index.html', 'lib/main.js', 'lib/brand.js'].includes(f.path));
    const problems = checkContents(info).join('\n');
    assert.match(problems, /public\/index\.html/);
    assert.match(problems, /lib\/main\.js/);
    assert.match(problems, /lib\/brand\.js is missing/, 'mac/build-app.sh reads the bundle ids from it');
  });

  it('refuses a package without the licences: LICENSE and THIRD_PARTY_NOTICES.md ship with it', () => {
    for (const licence of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) {
      const info = clean();
      info.files = info.files.filter((f) => f.path !== licence);
      const problems = checkContents(info);
      assert.equal(problems.length, 1, problems.join('\n'));
      assert.equal(problems[0], `${licence} is missing, and the licences ship with the package`);
    }
  });

  it('refuses a size over its limit: a limit of 1 KB refuses even a clean package, one by one', () => {
    assert.equal(checkContents(clean(), { ...LIMITS, tarballBytes: 1 * KB }).length, 1);
    assert.match(checkContents(clean(), { ...LIMITS, tarballBytes: 1 * KB }).join('\n'), /tarball is 900\.0 KB, over the limit of 1\.0 KB/);
    assert.match(checkContents(clean(), { ...LIMITS, unpackedBytes: 1 * KB }).join('\n'), /unpacked/);
    assert.match(checkContents(clean(), { ...LIMITS, files: 3 }).join('\n'), /19 files, over the limit of 3/);
  });

  it('keeps the limits of the package: 1.5 MB tarball, 4 MB unpacked, 300 files', () => {
    assert.deepEqual(LIMITS, { tarballBytes: 1.5 * 1024 * KB, unpackedBytes: 4 * 1024 * KB, files: 300 });
  });

  it('finds a /Users/ path of a real home, in any text file', () => {
    assert.deepEqual(scanText('lib/a.js', 'const x = 1;\n'), []);
    assert.match(scanText('lib/a.js', "const root = '/Users/jan/dev';\n").join('\n'), /lib\/a\.js.*\/Users\/jan/);
    assert.equal(scanText('public/app.js', "a('/Users/ada/x'); b('/Users/jan/y');").length, 1, 'one problem for the second path only');
  });

  it('lets the made-up home of the examples through (/Users/ada, /Users/me) and a bare /Users/', () => {
    assert.deepEqual(scanText('lib/demo.js', "const HOME = '/Users/ada'; // like /Users/me/.config/bulbboard, or /Users/\n"), []);
  });
});

describe('npm run package: the files allowlist of package.json', () => {
  const pkg = JSON.parse(readFileSync(path.join(REPO, 'package.json'), 'utf8')) as { name?: string; private?: boolean; repository?: { type?: string; url?: string }; bin?: Record<string, string>; files?: string[]; scripts: Record<string, string> };

  it('names what the runtime reads and nothing of test/ or docs/', () => {
    assert.ok(Array.isArray(pkg.files), 'files is set');
    for (const need of ['lib/', 'public/', 'reviewers/', 'skills/', 'bin/bulbboard.mjs', 'bin/statusline.mjs', 'mac/Bulbboard.swift', 'mac/icon.svg', 'CHANGELOG.md', 'THIRD_PARTY_NOTICES.md']) {
      assert.ok(pkg.files!.includes(need), `${need} is in files`);
    }
    for (const entry of pkg.files!) assert.doesNotMatch(entry, /^(test|docs|src)\b/, entry);
  });

  it('is publishable: no "private" flag, the name bulbboard, the repository foxpixelhq/bulbboard and the command in bin', () => {
    assert.notEqual(pkg.private, true, 'npm publish refuses a private package');
    assert.equal(pkg.name, 'bulbboard');
    assert.equal(pkg.repository?.type, 'git');
    assert.equal(pkg.repository?.url, 'git+https://github.com/foxpixelhq/bulbboard.git');
    assert.deepEqual(pkg.bin, { bulbboard: 'bin/bulbboard.mjs' });
    assert.ok(pkg.files!.includes(pkg.bin!.bulbboard!), 'the command is in files');
  });

  it('has npm run package and npm run test:package', () => {
    assert.equal(pkg.scripts.package, 'node scripts/package.ts');
    assert.match(pkg.scripts['test:package']!, /package-smoke\.check\.ts/);
  });

  it('has no "os" field: npm checks it for this package too, so npm ci of a clone on Linux (CI, contributors) would fail with EBADPLATFORM', () => {
    assert.equal('os' in pkg, false);
  });
});

describe('npm run package: the published package is for macOS only', () => {
  const manifest = { name: 'bulbboard', version: '1.2.3', bin: { bulbboard: 'bin/bulbboard.mjs' }, engines: { node: '>=24.3' } };

  /** A tarball the way npm packs one: package/package.json and a file beside it. */
  function tarballOf(t: { after(fn: () => void): void }, over: Record<string, unknown> = {}): string {
    const dir = scratch(t, 'pkg-os');
    mkdirSync(path.join(dir, 'package', 'bin'), { recursive: true });
    writeFileSync(path.join(dir, 'package', 'package.json'), `${JSON.stringify({ ...manifest, ...over }, null, 2)}\n`);
    writeFileSync(path.join(dir, 'package', 'bin', 'bulbboard.mjs'), '#!/usr/bin/env node\n');
    const tarball = path.join(dir, 'bulbboard-1.2.3.tgz');
    execFileSync('tar', ['-czf', tarball, '-C', dir, 'package']);
    return tarball;
  }
  const unpack = (t: { after(fn: () => void): void }, tarball: string): string => {
    const dir = scratch(t, 'pkg-os-out');
    execFileSync('tar', ['-xzf', tarball, '-C', dir]);
    return path.join(dir, 'package');
  };

  it('adds "os": ["darwin"] to the tarball’s package.json and nothing else, and reports the tarball that is left: its files, sizes, integrity and shasum, as npm pack reports them', async (t) => {
    const tarball = tarballOf(t);
    const out = await restrictToMac(tarball, npmRun);
    assert.equal(typeof out, 'object', String(out));
    const info = out as PackInfo;
    const root = unpack(t, tarball);
    assert.deepEqual(JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')), { ...manifest, os: ['darwin'] });
    assert.equal(readFileSync(path.join(root, 'bin', 'bulbboard.mjs'), 'utf8'), '#!/usr/bin/env node\n');
    // What the content and size gates read is the tarball that ships, not npm's report from before the edit.
    const bytes = readFileSync(tarball);
    assert.equal(info.filename, 'bulbboard-1.2.3.tgz');
    assert.equal(info.size, bytes.length);
    assert.equal(info.integrity, `sha512-${createHash('sha512').update(bytes).digest('base64')}`);
    assert.equal(info.shasum, createHash('sha1').update(bytes).digest('hex'));
    const listed = execFileSync('tar', ['-tzf', tarball], { encoding: 'utf8' }).split('\n').filter((l) => l && !l.endsWith('/')).map((l) => l.replace(/^package\//, '')).sort();
    assert.deepEqual(info.files.map((f) => f.path).sort(), listed);
    assert.deepEqual(listed, ['bin/bulbboard.mjs', 'package.json']);
  });

  it('packs the same bytes whoever builds it and whenever: the archive is npm’s, with no user name and no file time of the builder', async (t) => {
    const a = tarballOf(t);
    const b = tarballOf(t);
    // The second build differs the way two machines do: other file times.
    const root = unpack(t, b);
    const later = new Date('2031-01-01T00:00:00Z');
    for (const file of ['package.json', 'bin/bulbboard.mjs']) utimesSync(path.join(root, file), later, later);
    execFileSync('tar', ['-czf', b, '-C', path.dirname(root), 'package']);
    await restrictToMac(a, npmRun);
    await restrictToMac(b, npmRun);
    const sha = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');
    assert.equal(sha(a), sha(b));
    const listing = execFileSync('tar', ['-tvzf', a], { encoding: 'utf8' });
    const user = userInfo().username;
    assert.doesNotMatch(listing, new RegExp(`\\b${user.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`), 'no builder user name in the headers');
    assert.match(listing, /1985/, 'npm’s fixed file time, not a real one');
  });

  it('says why when it cannot: no tarball, or a tarball without a package.json', async (t) => {
    assert.match(String(await restrictToMac(path.join(scratch(t, 'pkg-os-none'), 'none.tgz'), npmRun)), /could not unpack the tarball/);
    const dir = scratch(t, 'pkg-os-empty');
    mkdirSync(path.join(dir, 'package'));
    writeFileSync(path.join(dir, 'package', 'README.md'), 'x');
    const tarball = path.join(dir, 'x.tgz');
    execFileSync('tar', ['-czf', tarball, '-C', dir, 'package']);
    assert.match(String(await restrictToMac(tarball, npmRun)), /no readable package\.json/);
  });

  it('installs and runs the tarball only where it can be installed: on a Mac; elsewhere the pack and the content checks stay, and it says so', () => {
    const rows: Array<[boolean | undefined, NodeJS.Platform, boolean, RegExp | null]> = [
      [undefined, 'darwin', true, null],
      [undefined, 'linux', false, /smoke install skipped.*darwin-only.*macOS job/s],
      [undefined, 'win32', false, /smoke install skipped/],
      [false, 'darwin', false, null],
      [true, 'linux', false, /smoke install skipped/],
    ];
    for (const [smoke, platform, runs, said] of rows) {
      const plan = smokePlan(smoke, platform);
      assert.equal(plan.run, runs, `${smoke} on ${platform}`);
      if (said) assert.match(plan.skipped ?? '', said, `${smoke} on ${platform}`);
      else assert.equal(plan.skipped, null, `${smoke} on ${platform}`);
    }
  });

  it('refuses an unpacked package whose package.json lacks it', (t) => {
    const rows: Array<[string, Record<string, unknown>, boolean]> = [
      ['no os', {}, true],
      ['os linux', { os: ['linux'] }, true],
      ['os darwin and linux', { os: ['darwin', 'linux'] }, true],
      ['os darwin', { os: ['darwin'] }, false],
    ];
    for (const [what, over, refused] of rows) {
      const root = unpack(t, tarballOf(t, over));
      const { problems } = inspectUnpacked(root, []);
      assert.equal(problems.some((p) => /"os": \["darwin"\]/.test(p)), refused, what);
    }
  });
});

describe('npm run package: runtime dependencies older than 2 days', () => {
  const NOW = new Date('2026-11-15T12:00:00Z');
  const lock = JSON.stringify({
    packages: {
      '': { name: 'bulbboard' },
      'node_modules/ws': { version: '8.22.0' },
      'node_modules/node-pty': { version: '1.1.0' },
      'node_modules/typescript': { version: '7.0.2', dev: true },
    },
  });
  const days = (n: number) => new Date(NOW.getTime() - n * 86_400_000);

  it('refuses a dependency published 1 day ago, and names it and its age', async () => {
    const asked: string[] = [];
    const view = async (name: string, version: string) => {
      asked.push(`${name}@${version}`);
      return name === 'ws' ? days(1) : days(400);
    };
    const problems = await youngDependencies(lock, view, NOW);
    assert.equal(problems.length, 1, problems.join('\n'));
    assert.match(problems[0]!, /ws@8\.22\.0/);
    assert.match(problems[0]!, /1 day/);
    assert.deepEqual(asked.sort(), ['node-pty@1.1.0', 'ws@8.22.0'], 'runtime dependencies only, not typescript');
  });

  it('passes dependencies that are 2 days or older', async () => {
    assert.deepEqual(await youngDependencies(lock, async () => days(2), NOW), []);
  });

  it('refuses a dependency whose date it cannot find: it cannot say it is old enough', async () => {
    const problems = await youngDependencies(lock, async (name) => (name === 'ws' ? null : days(90)), NOW);
    assert.equal(problems.length, 1);
    assert.match(problems[0]!, /ws@8\.22\.0.*could not/);
  });
});

describe('npm run package: the publish date from the registry', () => {
  const ran = (over: Partial<RunResult>): Runner => async () => ({ code: 0, stdout: '', stderr: '', timedOut: false, spawnError: null, durationMs: 0, truncated: false, ...over });
  const times = JSON.stringify({ created: '2011-12-04T10:32:12.839Z', '8.22.0': '2026-11-01T08:00:00.000Z' });

  it('reads the version out of npm view <name> time --json', async () => {
    const asked: string[][] = [];
    const runner: Runner = async (_cmd, args, options) => {
      asked.push(args);
      return ran({ stdout: times })(_cmd, args, options);
    };
    assert.equal((await registryTime(runner, '/r')('ws', '8.22.0'))?.toISOString(), '2026-11-01T08:00:00.000Z');
    assert.deepEqual(asked, [['view', 'ws', 'time', '--json']]);
  });

  it('says null for a version it does not list, a failed npm and text that is not JSON', async () => {
    assert.equal(await registryTime(ran({ stdout: times }), '/r')('ws', '9.9.9'), null);
    assert.equal(await registryTime(ran({ code: 1, stdout: times }), '/r')('ws', '8.22.0'), null);
    assert.equal(await registryTime(ran({ stdout: 'npm ERR!' }), '/r')('ws', '8.22.0'), null);
  });
});

describe('npm run package: tree and tag', () => {
  /** A git that answers as a table says. Anything else it is asked fails. */
  const gitSays =
    (answers: Record<string, Partial<RunResult>>): Runner =>
    async (_cmd, args) => {
      const hit = answers[args.join(' ')];
      return { code: 128, stdout: '', stderr: 'fatal', timedOut: false, spawnError: null, durationMs: 0, truncated: false, ...hit };
    };
  const ok = { code: 0 };
  const HEAD = 'a'.repeat(40);
  const good = {
    'status --porcelain': { ...ok, stdout: '' },
    'rev-parse HEAD': { ...ok, stdout: `${HEAD}\n` },
    'rev-parse --verify --quiet refs/tags/v1.2.3^{commit}': { ...ok, stdout: `${HEAD}\n` },
  };

  it('passes a clean tree at its tag', async () => {
    assert.deepEqual(await checkTree('/r', '1.2.3', { run: gitSays(good), dev: false }), { problems: [], warnings: [] });
  });

  it('refuses uncommitted changes', async () => {
    const run = gitSays({ ...good, 'status --porcelain': { ...ok, stdout: ' M src/main.ts\n' } });
    const { problems } = await checkTree('/r', '1.2.3', { run, dev: false });
    assert.match(problems.join('\n'), /uncommitted changes/);
  });

  it('refuses a HEAD that is not the tag, and a tag that does not exist', async () => {
    const moved = gitSays({ ...good, 'rev-parse --verify --quiet refs/tags/v1.2.3^{commit}': { ...ok, stdout: `${'b'.repeat(40)}\n` } });
    assert.match((await checkTree('/r', '1.2.3', { run: moved, dev: false })).problems.join('\n'), /HEAD is not at v1\.2\.3/);
    const missing = gitSays({ ...good, 'rev-parse --verify --quiet refs/tags/v1.2.3^{commit}': { code: 1 } });
    assert.match((await checkTree('/r', '1.2.3', { run: missing, dev: false })).problems.join('\n'), /no tag v1\.2\.3/);
  });

  it('--dev skips both checks and says so, loudly, even on a dirty tree without a tag', async () => {
    const run = gitSays({ 'status --porcelain': { ...ok, stdout: ' M a\n' } });
    const { problems, warnings } = await checkTree('/r', '1.2.3', { run, dev: true });
    assert.deepEqual(problems, []);
    assert.match(warnings.join('\n'), /--dev/);
    assert.match(warnings.join('\n'), /NOT a release/);
  });
});

describe('npm run package: formula and publish steps', () => {
  const template = readFileSync(path.join(REPO, 'scripts', 'formula.rb.tmpl'), 'utf8');
  const values = { version: '1.2.3', sha256: 'f'.repeat(64) };

  it('renders the template of 3.1: url, sha256 and a version in no other place', () => {
    const rb = renderFormula(template, values);
    assert.match(rb, /^class Bulbboard < Formula$/m);
    assert.match(rb, /url "https:\/\/github\.com\/foxpixelhq\/bulbboard\/releases\/download\/v1\.2\.3\/bulbboard-1\.2\.3\.tgz"/);
    assert.match(rb, new RegExp(`sha256 "${'f'.repeat(64)}"`));
    assert.doesNotMatch(rb, /\{\{|\}\}/);
    assert.match(rb, /depends_on :macos/);
    assert.match(rb, /depends_on "node"/);
    assert.match(rb, /std_npm_args/);
    assert.match(rb, /chmod 0755, pty\/"prebuilds\/darwin-#\{arch\}\/spawn-helper"/);
    assert.match(rb, /"kind":"homebrew"/);
    assert.match(rb, /selftest/);
    // A Homebrew install reads its newest version from this formula on the tap (src/registry.ts): it can read it.
    assert.deepEqual(parseFormula(rb), { ok: true, version: '1.2.3' });
  });

  it('starts its test server with BULBBOARD_PORT: there is no --port', () => {
    const rb = renderFormula(template, values);
    // The setting itself, not the comment that names it.
    assert.match(rb, /^ {4}ENV\["BULBBOARD_PORT"\] = port\.to_s$/m);
    assert.doesNotMatch(rb, /--port/);
  });

  it("passes brew audit --strict (formula_opt_bin) and its test server never opens a browser: the tap's formula is this one", () => {
    const rb = renderFormula(template, values);
    assert.doesNotMatch(rb, /Formula\["node"\]\.opt_bin/);
    assert.equal(rb.match(/formula_opt_bin\("node"\)/g)?.length, 2);
    // serve opens the page on its first start when stdout is a terminal, which brew test's is: log to a file.
    assert.match(rb, /pid = spawn bin\/"bulbboard", "serve", \[:out, :err\] => \(testpath\/"serve\.log"\)\.to_s/);
    // The tap's test block (tap commits 80cc6e8, 83d4b9a): it waits up to 30 s for the server, and a refused
    // connection while it starts is not a failure, so a tap update is only url and sha256.
    assert.match(rb, /30\.times do\n {6}page = shell_output\("curl -s http:\/\/127\.0\.0\.1:#\{port\}\/ \|\| true"\)\n {6}break if page\.include\?\("Bulbboard"\)/);
    assert.match(rb, /assert_match "Bulbboard", page/);
    assert.doesNotMatch(rb, /sleep [2-9]/, 'no fixed sleep before the server is asked');
  });

  it('refuses a template with a placeholder it has no value for, and a sha256 that is not one', () => {
    assert.throws(() => renderFormula('url "{{VERSION}}" {{OTHER}}', values), /OTHER/);
    assert.throws(() => renderFormula(template, { version: '1.2.3', sha256: 'abc' }), /sha256/);
    assert.throws(() => renderFormula(template, { version: '1.2', sha256: values.sha256 }), /version/);
  });

  it("prints the publish steps in the release job's order: checks and CI, GitHub Release, npm, then the tap by hand", () => {
    const steps = publishSteps('1.2.3', 'dist/release');
    const at = (re: RegExp) => steps.findIndex((s) => re.test(s));
    const order = [
      /the environment npm and the ruleset "release tags", dist\/release\/bulbboard-1\.2\.3\.tgz against its \.sha256 and \.integrity, that v1\.2\.3 is on origin's main, and waits until CI's full run/,
      /gh release create v1\.2\.3 dist\/release\/bulbboard-1\.2\.3\.tgz dist\/release\/bulbboard-1\.2\.3\.tgz\.sha256 --verify-tag/,
      /npm publish dist\/release\/bulbboard-1\.2\.3\.tgz --provenance --access public --ignore-scripts/,
      /npm view bulbboard@1\.2\.3 dist\.integrity/,
      /homebrew-tap/,
      /brew audit --strict --online/,
      /brew test bulbboard/,
    ].map(at);
    assert.ok(order.every((i) => i >= 0), `every step is there: ${order.join(',')}`);
    assert.deepEqual([...order].sort((a, b) => a - b), order, 'in order');
    assert.match(steps.join('\n'), /Nothing was published by this script\. On the pushed tag v1\.2\.3, the release job of package\.yml/);
    assert.doesNotMatch(steps.join('\n'), /git push origin main/, 'no direct push to main');
  });
});

describe('the release job (scripts/publish.ts): what it checks before it publishes', () => {
  it('takes the version from a release tag only, and npm from 11.5.1 on', () => {
    for (const [ref, version] of [
      ['refs/tags/v1.2.3', '1.2.3'],
      ['refs/tags/v10.0.12', '10.0.12'],
      ['refs/tags/v1.2', null],
      ['refs/tags/v1.2.3-rc.1', null],
      ['refs/tags/1.2.3', null],
      ['refs/heads/v1.2.3', null],
      ['refs/heads/main', null],
    ] as const) {
      assert.equal(releaseVersion(ref), version, ref);
    }
    for (const [npm, ok] of [
      ['11.5.1', true],
      ['11.19.1', true],
      ['12.0.0', true],
      ['11.5.0', false],
      ['10.9.3', false],
      ['', false],
    ] as const) {
      assert.equal(atLeast(npm, MIN_NPM), ok, npm);
    }
  });

  /** A tarball like the package job's, with its .sha256 and .integrity lines (writeChecksums), in a folder of its own. */
  const artifact = async (t: { after(fn: () => void): void }, manifest: Record<string, unknown>, sha256Line?: (sha: string) => string, integrityLine?: (integrity: string) => string | null) => {
    const dir = scratch(t, 'publish-artifact');
    mkdirSync(path.join(dir, 'src', 'package'), { recursive: true });
    writeFileSync(path.join(dir, 'src', 'package', 'package.json'), JSON.stringify(manifest));
    const tarball = path.join(dir, 'bulbboard-1.2.3.tgz');
    execFileSync('tar', ['-czf', tarball, '-C', path.join(dir, 'src'), 'package']);
    const bytes = readFileSync(tarball);
    const { sha256: sha, integrity } = writeChecksums(tarball, `sha512-${createHash('sha512').update(bytes).digest('base64')}`);
    if (sha256Line) writeFileSync(`${tarball}.sha256`, sha256Line(sha));
    const other = integrityLine?.(integrity);
    if (other === null) rmSync(`${tarball}.integrity`);
    else if (other !== undefined) writeFileSync(`${tarball}.integrity`, other);
    return { dir, sha, bytes, integrity };
  };
  const good = { name: 'bulbboard', version: '1.2.3', os: ['darwin'] };

  it("checks the tarball against its .sha256 and npm pack's .integrity, and the package.json inside it", async (t) => {
    const ok = await artifact(t, good);
    assert.deepEqual(await checkArtifact(ok.dir, '1.2.3'), {
      tarball: path.join(ok.dir, 'bulbboard-1.2.3.tgz'),
      sha256File: path.join(ok.dir, 'bulbboard-1.2.3.tgz.sha256'),
      sha256: ok.sha,
      integrity: `sha512-${createHash('sha512').update(ok.bytes).digest('base64')}`,
    });
    const otherIntegrity = () => `sha512-${'A'.repeat(86)}==  bulbboard-1.2.3.tgz\n`;
    for (const [what, manifest, line, integrityLine, refusal] of [
      ['another sha256', good, () => `${'0'.repeat(64)}  bulbboard-1.2.3.tgz\n`, undefined, /has the sha256 [0-9a-f]{64}, and its \.sha256 file says 0{64}/],
      ['a .sha256 of another file', good, (sha: string) => `${sha}  bulbboard-1.2.4.tgz\n`, undefined, /bulbboard-1\.2\.3\.tgz\.sha256 is not "<sum>  bulbboard-1\.2\.3\.tgz"/],
      ["another integrity than npm pack's", good, undefined, otherIntegrity, /has the integrity sha512-\S+, and npm pack made sha512-A{86}==: not the tarball npm pack made/],
      ['no .integrity', good, undefined, () => null, /bulbboard-1\.2\.3\.tgz\.integrity is not in the artifact/],
      ['another version inside', { ...good, version: '1.2.4' }, undefined, undefined, /holds bulbboard@1\.2\.4, not bulbboard@1\.2\.3/],
      ['another package inside', { ...good, name: 'bulb' }, undefined, undefined, /holds bulb@1\.2\.3/],
      ['no "os"', { name: 'bulbboard', version: '1.2.3' }, undefined, undefined, /lacks "os": \["darwin"\]/],
    ] as const) {
      const made = await artifact(t, manifest, line, integrityLine);
      await assert.rejects(checkArtifact(made.dir, '1.2.3'), refusal, what);
    }
    await assert.rejects(checkArtifact(ok.dir, '1.2.4'), /bulbboard-1\.2\.4\.tgz is not in the artifact/);
  });

  it('writes the checksums before the smoke install, which gets a copy, and ships nothing that changed while it ran', async (t) => {
    const dir = scratch(t, 'package-sums');
    const tarball = path.join(dir, 'bulbboard-1.2.3.tgz');
    const formula = path.join(dir, 'bulbboard.rb');
    writeFileSync(tarball, 'packed bytes');
    const packed = `sha512-${createHash('sha512').update('packed bytes').digest('base64')}`;
    assert.throws(() => writeChecksums(tarball, `sha512-${'A'.repeat(86)}==`), /npm pack reported the integrity sha512-A+==, and the tarball on disk has sha512-/);
    assert.throws(() => writeChecksums(tarball, undefined), /reported no integrity/);
    const sums = writeChecksums(tarball, packed);
    assert.deepEqual(sums, { sha256: createHash('sha256').update('packed bytes').digest('hex'), integrity: packed });
    assert.equal(readFileSync(`${tarball}.sha256`, 'utf8'), `${sums.sha256}  bulbboard-1.2.3.tgz\n`);
    assert.equal(readFileSync(`${tarball}.integrity`, 'utf8'), `${packed}  bulbboard-1.2.3.tgz\n`);

    for (const [what, during, problem] of [
      ['an install that leaves the files alone', () => {}, null],
      ['an install that changes the tarball', () => writeFileSync(tarball, 'other bytes'), /bulbboard-1\.2\.3\.tgz changed during the smoke install \(sha256 [0-9a-f]{64}, packed [0-9a-f]{64}\): it is not shipped/],
      ['an install that writes a new .sha256 to match', () => writeFileSync(`${tarball}.sha256`, `${'0'.repeat(64)}  bulbboard-1.2.3.tgz\n`), /bulbboard-1\.2\.3\.tgz\.sha256 changed during the smoke install/],
      ['an install that removes the .integrity', () => rmSync(`${tarball}.integrity`), /bulbboard-1\.2\.3\.tgz\.integrity changed during the smoke install/],
      ['an install that rewrites the formula', () => writeFileSync(formula, 'class Other\n'), /bulbboard\.rb changed during the smoke install/],
    ] as const) {
      writeFileSync(tarball, 'packed bytes');
      writeChecksums(tarball, packed);
      writeFileSync(formula, 'class Bulbboard\n');
      let installed = '';
      const result = await smokeFromCopy(
        tarball,
        sums,
        async (copy) => {
          installed = copy;
          assert.equal(readFileSync(copy, 'utf8'), 'packed bytes', `${what}: the copy is the tarball`);
          during();
          return { problems: [], passed: ['npm install -g from the tarball'] };
        },
        { [formula]: 'class Bulbboard\n' },
      );
      assert.notEqual(path.dirname(installed), dir, `${what}: the install gets a copy in a folder of its own`);
      assert.equal(existsSync(installed), false, `${what}: the copy is removed after`);
      assert.deepEqual(result.passed, ['npm install -g from the tarball'], what);
      if (problem === null) assert.deepEqual(result.problems, [], what);
      else assert.ok(result.problems.some((p) => problem.test(p)), `${what}: ${result.problems.join(' | ')}`);
    }
    writeChecksums(tarball, packed);
    const failed = await smokeFromCopy(tarball, sums, async () => ({ problems: ['selftest failed'], passed: [] }));
    assert.deepEqual(failed.problems, ['selftest failed'], "the install's own problems come through");
  });

  it('runs the smoke install alone (--smoke-only, after CI uploaded the artifact) only on a tarball that still matches its checksums', async (t) => {
    const made = await artifact(t, good);
    const formula = path.join(made.dir, 'bulbboard.rb');
    writeFileSync(formula, 'class Bulbboard\n');
    const installs: string[] = [];
    const smoke = (during: () => void = () => {}) => async (copy: string) => {
      installs.push(copy);
      during();
      return { problems: [], passed: ['npm install -g from the tarball'] };
    };
    assert.deepEqual(await smokePacked(made.dir, '1.2.3', smoke()), { problems: [], passed: ['npm install -g from the tarball'] });
    assert.equal(installs.length, 1);
    assert.notEqual(path.dirname(installs[0]!), made.dir, 'a copy');
    assert.match((await smokePacked(made.dir, '1.2.3', smoke(() => writeFileSync(formula, 'class Other\n')))).problems.join('\n'), /bulbboard\.rb changed during the smoke install/);
    // A tarball that no longer matches what was packed is not installed at all.
    writeFileSync(path.join(made.dir, 'bulbboard-1.2.3.tgz'), 'other bytes');
    installs.length = 0;
    assert.match((await smokePacked(made.dir, '1.2.3', smoke())).problems.join('\n'), /has the sha256 [0-9a-f]{64}, and its \.sha256 file says/);
    assert.deepEqual(installs, [], 'no install');
  });

  it('wants the tag on the commit the run is for, and that commit on main', async (t) => {
    const root = scratch(t, 'publish-main');
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com' }, encoding: 'utf8' }).trim();
    git('init', '--quiet', '--initial-branch=main');
    git('commit', '--quiet', '--allow-empty', '-m', 'One');
    const merged = git('rev-parse', 'HEAD');
    git('tag', '-a', 'v1.2.3', '-m', 'Bulbboard 1.2.3');
    git('switch', '--quiet', '-c', 'side');
    git('commit', '--quiet', '--allow-empty', '-m', 'Not merged');
    const side = git('rev-parse', 'HEAD');
    git('tag', '-a', 'v1.2.4', '-m', 'Bulbboard 1.2.4');
    git('switch', '--quiet', 'main');
    await assert.rejects(checkOnMain('v1.2.3', merged, root), /origin's main is not in the checkout/);
    git('update-ref', 'refs/remotes/origin/main', merged);
    await checkOnMain('v1.2.3', merged, root);
    await assert.rejects(checkOnMain('v1.2.4', side, root), /v1\.2\.4 \([0-9a-f]{40}\) is not on origin's main/);
    await assert.rejects(checkOnMain('v1.2.3', side, root), /v1\.2\.3 is at [0-9a-f]{40}, and this run is for [0-9a-f]{40}: the tag moved/);
    await assert.rejects(checkOnMain('v9.9.9', merged, root), /there is no tag v9\.9\.9/);
  });

  /** gh api answering from a table of endpoints under repos/o/r/ (a missing one is GitHub's 404), and the rest of `also`. */
  const github =
    (answers: Record<string, unknown>, also: Exec = async (command, args) => ({ code: 1, stdout: '', stderr: `not expected: ${command} ${args.join(' ')}` })): Exec =>
    async (command, args, options) => {
      if (command !== 'gh' || args[0] !== 'api') return also(command, args, options);
      const endpoint = args[1]!.replace(/^repos\/o\/r\//, '');
      if (answers[endpoint] === undefined) return { code: 1, stdout: '', stderr: 'gh: Not Found (HTTP 404)' };
      return { code: 0, stdout: JSON.stringify(answers[endpoint]), stderr: '' };
    };
  const RULESET = { target: 'tag', enforcement: 'active', conditions: { ref_name: { include: ['refs/tags/v*'], exclude: [] } }, rules: [{ type: 'creation' }, { type: 'update' }, { type: 'deletion' }], bypass_actors: [{ actor_id: 5, actor_type: 'RepositoryRole', bypass_mode: 'always' }] };
  const SETTINGS: Record<string, unknown> = {
    'environments/npm': { name: 'npm', deployment_branch_policy: { protected_branches: false, custom_branch_policies: true } },
    'environments/npm/deployment-branch-policies': { total_count: 1, branch_policies: [{ id: 1, name: 'v*', type: 'tag' }] },
    rulesets: [
      { id: 7, name: 'main' },
      { id: 9, name: 'release tags' },
    ],
    'rulesets/9': RULESET,
  };

  it('reads the environment npm and the ruleset "release tags" before anything is published, and stops when either is loosened', async () => {
    const policies = (...list: unknown[]) => ({ 'environments/npm/deployment-branch-policies': { branch_policies: list } });
    for (const [what, over, refusal] of [
      ['as set up', {}, null],
      ['as a caller who cannot edit the ruleset sees it: no bypass list', { 'rulesets/9': { ...RULESET, bypass_actors: undefined } }, null],
      ['no environment npm', { 'environments/npm': undefined }, /gh api repos\/o\/r\/environments\/npm failed: gh: Not Found \(HTTP 404\)\. Nothing was published/],
      ['deployments from protected branches', { 'environments/npm': { deployment_branch_policy: { protected_branches: true, custom_branch_policies: false } } }, /does not limit deployments to its own policies/],
      ['any branch may deploy', { 'environments/npm': { deployment_branch_policy: null } }, /does not limit deployments to its own policies \(deployment_branch_policy null\)/],
      ['a branch named v*', policies({ name: 'v*', type: 'branch' }), /lets \[\{"name":"v\*","type":"branch"\}\] deploy, not exactly the tags v\*/],
      ['a second policy', policies({ name: 'v*', type: 'tag' }, { name: 'main', type: 'branch' }), /lets \[.*"main".*\] deploy/],
      ['no policy', policies(), /lets \[\] deploy/],
      ['no ruleset', { rulesets: [{ id: 7, name: 'main' }] }, /There is no ruleset "release tags"/],
      ['the ruleset only evaluated', { 'rulesets/9': { ...RULESET, enforcement: 'evaluate' } }, /enforcement evaluate/],
      ['the ruleset on other refs', { 'rulesets/9': { ...RULESET, conditions: { ref_name: { include: ['refs/tags/*'], exclude: [] } } } }, /include \["refs\/tags\/\*"\]/],
      ['tags left out of it', { 'rulesets/9': { ...RULESET, conditions: { ref_name: { include: ['refs/tags/v*'], exclude: ['refs/tags/v9*'] } } } }, /exclude \["refs\/tags\/v9\*"\]/],
      ['no deletion rule', { 'rulesets/9': { ...RULESET, rules: [{ type: 'creation' }, { type: 'update' }] } }, /no rule deletion/],
      ['an app that may bypass it', { 'rulesets/9': { ...RULESET, bypass_actors: [...RULESET.bypass_actors, { actor_id: 3, actor_type: 'Integration' }] } }, /bypass \[/],
    ] as const) {
      const call = checkEnvironment('o/r', github({ ...SETTINGS, ...over }));
      if (refusal === null) assert.match((await call).join('\n'), /only the tags v\* deploy\n.*"release tags" \(9\) is active on refs\/tags\/v\*/, what);
      else await assert.rejects(call, refusal, what);
    }
  });

  it("runs the release job's checks in order, and with --dry-run the same without a tag: no check of main, CI's runs read once", async (t) => {
    const root = scratch(t, 'publish-check');
    const made = await artifact(t, good);
    mkdirSync(path.join(root, 'dist'));
    renameSync(made.dir, path.join(root, 'dist', 'release'));
    const sha = 'a'.repeat(40);
    const runs = { workflow_runs: [{ event: 'pull_request', status: 'in_progress', conclusion: null }] };
    const check = async (dryRun: boolean, answers: Record<string, unknown> = SETTINGS) => {
      const calls: string[] = [];
      const log: string[] = [];
      const run = github({ ...answers, [`actions/workflows/ci.yml/runs?head_sha=${sha}&per_page=100`]: runs, 'actions/workflows/ci.yml/runs?per_page=100': runs }, async (command, args) => {
        if (command === 'tar') return { code: 0, stdout: execFileSync('tar', args, { encoding: 'utf8' }), stderr: '' };
        if (command === 'npm') return { code: 0, stdout: '11.19.1\n', stderr: '' };
        // git: the tag on the run's commit, which is on origin's main.
        if (args[0] === 'rev-parse') return { code: 0, stdout: `${args.includes('refs/remotes/origin/main') ? 'b'.repeat(40) : sha}\n`, stderr: '' };
        return { code: 0, stdout: '', stderr: '' };
      });
      const recording: Exec = (command, args, options) => {
        calls.push(command === 'gh' ? `gh ${args[1]!.replace(/^repos\/o\/r\//, '').replace(/\?.*/, '')}` : `${command} ${args[0]}`);
        return run(command, args, options);
      };
      const done = runCheck({ root, repo: 'o/r', sha, version: '1.2.3', dryRun, run: recording, log: (line) => log.push(line) });
      return { done, calls, log };
    };
    const settings = ['gh environments/npm', 'gh environments/npm/deployment-branch-policies', 'gh rulesets', 'gh rulesets/9'];

    const release = await check(false);
    await release.done;
    assert.deepEqual(release.calls, [...settings, 'npm --version', 'tar -xzOf', 'git rev-parse', 'git rev-parse', 'git merge-base']);
    assert.match(release.log.join('\n'), /v1\.2\.3 \(a{40}\) is on origin's main/);

    const dry = await check(true);
    await dry.done;
    assert.deepEqual(dry.calls, [...settings, 'npm --version', 'tar -xzOf', 'gh actions/workflows/ci.yml/runs', 'gh actions/workflows/ci.yml/runs'], 'no git: no tag and no check of main');
    assert.match(dry.log.join('\n'), /CI's runs of a{40}: CI has no full run of this commit yet[^]*read once[^]*Dry run: there is no tag/);

    const loosened = await check(true, { ...SETTINGS, 'environments/npm': undefined });
    await assert.rejects(loosened.done, /environments\/npm failed/);
    assert.deepEqual(loosened.calls, ['gh environments/npm'], "GitHub's settings first: nothing else runs");
  });

  it("reads CI's runs of the commit: a full run that passed is green, a pull request's run is no full run", () => {
    const run = (event: string, status: string, conclusion: string | null): CiRun => ({ event, status, conclusion, html_url: `https://x/${event}` });
    for (const [runs, state] of [
      [[run('push', 'completed', 'success')], 'green'],
      [[run('schedule', 'completed', 'failure'), run('push', 'completed', 'success')], 'green'],
      [[run('workflow_dispatch', 'completed', 'success'), run('push', 'in_progress', null)], 'green'],
      // The tag's own run failing stops it, even beside a full run that passed: re-running the tag's run goes on.
      [[run('workflow_dispatch', 'completed', 'success'), run('push', 'completed', 'failure')], 'red'],
      [[run('schedule', 'completed', 'success'), run('push', 'completed', 'cancelled')], 'red'],
      [[run('schedule', 'completed', 'failure'), run('push', 'in_progress', null)], 'pending'],
      [[run('push', 'queued', null)], 'pending'],
      [[run('push', 'completed', 'failure')], 'red'],
      [[run('push', 'completed', 'cancelled'), run('schedule', 'completed', 'failure')], 'red'],
      [[run('pull_request', 'completed', 'success')], 'none'],
      [[], 'none'],
    ] as const) {
      assert.equal(ciVerdict([...runs]).state, state, JSON.stringify(runs));
    }
  });

  it("waits while CI's full run runs, also when GitHub's filtered lists do not show it, and stops at a failed run, at none, and at its time limit", async () => {
    type Answer = { filtered?: CiRun[]; latest?: CiRun[] };
    /** gh api answering one round (the head_sha list, then the unfiltered list) after the other; the clock moves a minute per sleep. */
    const sequence = (...answers: Answer[]) => {
      let clock = 0;
      let rounds = 0;
      const run: Exec = async (command, args) => {
        const url = args[1]!;
        const filtered = url === 'repos/o/r/actions/workflows/ci.yml/runs?head_sha=abc&per_page=100';
        assert.ok(command === 'gh' && (filtered || url === 'repos/o/r/actions/workflows/ci.yml/runs?per_page=100'), url);
        const answer = answers[Math.min(rounds, answers.length - 1)]!;
        if (!filtered) rounds++;
        return { code: 0, stdout: JSON.stringify({ workflow_runs: (filtered ? answer.filtered : answer.latest) ?? [] }), stderr: '' };
      };
      return { options: { repo: 'o/r', sha: 'abc', run, sleep: async () => void (clock += 60_000), now: () => clock, timeoutMs: 10 * 60_000, noneMs: 3 * 60_000 }, rounds: () => rounds };
    };
    const tag = (status: string, conclusion: string | null): CiRun => ({ event: 'push', status, conclusion, id: 1, head_sha: 'abc' });
    const other: CiRun = { event: 'push', status: 'completed', conclusion: 'success', id: 9, head_sha: 'def' };
    const running = [tag('in_progress', null)];
    const passed = [tag('completed', 'success')];
    const failed = [tag('completed', 'failure')];
    const green = sequence({}, { filtered: running }, { filtered: running }, { filtered: passed });
    assert.match(await waitForGreenCi(green.options), /full run passed/);
    assert.equal(green.rounds(), 4);
    const red = sequence({ filtered: running }, { filtered: failed });
    await assert.rejects(waitForGreenCi(red.options), /did not pass[^]*Nothing was published/);
    // v1.0.5: the head_sha list stayed empty while the run ran and after it ended; the unfiltered list had it.
    const lagging = sequence({ latest: [other] }, { latest: [other, ...running] }, { latest: running }, { latest: running }, { latest: [...passed, other] });
    assert.match(await waitForGreenCi(lagging.options), /full run passed/);
    assert.equal(lagging.rounds(), 5, "a run of the tag in the unfiltered list alone keeps the wait going past noneMs (3 minutes) until it ends");
    await assert.rejects(waitForGreenCi(sequence({ latest: failed }).options), /did not pass[^]*Nothing was published/);
    // The same run in both lists counts once; another commit's run counts never.
    assert.deepEqual(await ciRuns('o/r', 'abc', sequence({ filtered: running, latest: [other, ...running] }).options.run), running);
    const none = sequence({ latest: [other] });
    await assert.rejects(waitForGreenCi(none.options), /no full run of this commit yet[^]*after 3 minutes/);
    assert.equal(none.rounds(), 4);
    await assert.rejects(waitForGreenCi(sequence({ latest: running }).options), /in_progress \(push\) after 10 minutes, the longest this job waits/);
    assert.equal(await ciRuns('o/r', 'abc', async () => ({ code: 1, stdout: '', stderr: 'gh: down' })), null);
    // One list failing and the other empty is not "none" (ask again); a run the other list shows still counts.
    const oneDown = (failing: 'filtered' | 'latest', runs: CiRun[]): Exec => async (_command, args) =>
      args[1]!.includes('head_sha=') === (failing === 'filtered') ? { code: 1, stdout: '', stderr: 'gh: 502' } : { code: 0, stdout: JSON.stringify({ workflow_runs: args[1]!.includes('head_sha=') ? runs.filter((r) => r.head_sha === 'abc') : runs }), stderr: '' };
    for (const failing of ['filtered', 'latest'] as const) {
      assert.equal(await ciRuns('o/r', 'abc', oneDown(failing, [other])), null, failing);
      assert.deepEqual(await ciRuns('o/r', 'abc', oneDown(failing, running)), running, failing);
    }
  });
});

describe('the release job (scripts/publish.ts): the GitHub Release, then npm, each once', () => {
  const ART: Artifact = { tarball: '/a/bulbboard-1.2.3.tgz', sha256File: '/a/bulbboard-1.2.3.tgz.sha256', sha256: 'f'.repeat(64), integrity: 'sha512-local' };
  const CHANGELOG = '# Changelog\n\n## [Unreleased]\n\n## [1.2.3] - 2026-12-02\n\n### Added\n\n- Publishing from CI.\n\n## [1.2.2] - 2026-12-01\n\n### Fixed\n\n- Old.\n';

  it('makes the Release from the tarball with the version section as notes, and checks one that is there instead of making it again', async () => {
    const ran: string[][] = [];
    let notes = '';
    const gh =
      (view: { code: number; stdout?: string; stderr?: string }, downloaded?: Buffer): Exec =>
      async (command, args) => {
        ran.push([command, ...args]);
        if (args[1] === 'view') return { code: view.code, stdout: view.stdout ?? '', stderr: view.stderr ?? '' };
        if (args[1] === 'download') {
          writeFileSync(path.join(args[args.indexOf('--dir') + 1]!, 'bulbboard-1.2.3.tgz'), downloaded!);
          return { code: 0, stdout: '', stderr: '' };
        }
        notes = readFileSync(args[args.indexOf('--notes-file') + 1]!, 'utf8');
        return { code: 0, stdout: '', stderr: '' };
      };
    const notFound = { code: 1, stderr: 'release not found' };
    assert.equal(await githubRelease({ repo: 'o/r', version: '1.2.3', artifact: ART, changelog: CHANGELOG, run: gh(notFound) }), 'created');
    const create = ran.find((args) => args[2] === 'create')!;
    assert.deepEqual(create.slice(0, 6), ['gh', 'release', 'create', 'v1.2.3', '/a/bulbboard-1.2.3.tgz', '/a/bulbboard-1.2.3.tgz.sha256']);
    assert.ok(create.includes('--verify-tag'), 'never makes a tag of its own');
    assert.equal(notes, '## [1.2.3] - 2026-12-02\n\n### Added\n\n- Publishing from CI.\n');

    // A re-run: the Release is there. Same tarball: done; another: the job fails and changes nothing.
    const bytes = Buffer.from('the tarball');
    const same = { ...ART, sha256: createHash('sha256').update(bytes).digest('hex') };
    const there = { code: 0, stdout: JSON.stringify({ tagName: 'v1.2.3', assets: [{ name: 'bulbboard-1.2.3.tgz' }, { name: 'bulbboard-1.2.3.tgz.sha256' }] }) };
    for (const [what, view, artifact, outcome] of [
      ['the same tarball', there, same, 'there'],
      ['another tarball', there, ART, /has another bulbboard-1\.2\.3\.tgz[^]*Nothing was changed or published/],
      ['no tarball', { code: 0, stdout: JSON.stringify({ assets: [] }) }, same, /is there without bulbboard-1\.2\.3\.tgz/],
      ['gh failing otherwise', { code: 1, stderr: 'HTTP 502' }, same, /gh release view v1\.2\.3 failed: HTTP 502/],
    ] as const) {
      ran.length = 0;
      const call = githubRelease({ repo: 'o/r', version: '1.2.3', artifact, changelog: CHANGELOG, run: gh(view, bytes) });
      if (typeof outcome === 'string') assert.equal(await call, outcome, what);
      else await assert.rejects(call, outcome, what);
      assert.ok(!ran.some((args) => args[2] === 'create'), `${what}: no Release made`);
    }
    await assert.rejects(githubRelease({ repo: 'o/r', version: '1.2.4', artifact: ART, changelog: CHANGELOG, run: gh(notFound) }), /no ## \[1\.2\.4\] section/);
  });

  it('publishes to npm once: a version npm has with the same integrity is done, with another one the job fails, both without publishing', async () => {
    const e404 = { code: 1, stdout: JSON.stringify({ error: { code: 'E404', summary: 'No match found for version 1.2.3' } }), stderr: 'npm error code E404' };
    const has = (integrity: string) => ({ code: 0, stdout: JSON.stringify(integrity), stderr: '' });
    const ok = { code: 0, stdout: '+ bulbboard@1.2.3', stderr: '' };
    // npm documents no fixed line for a staged publish: a made-up one with its words (docs.npmjs.com/staged-publishing).
    const staged = { code: 0, stdout: '+ bulbboard@1.2.3 (staged)', stderr: 'npm notice Staged for approval. A maintainer can approve it with npm stage approve 1f2e' };
    // views: npm view's answers in turn; asks: how many npm view calls; slept: the waits between them, in ms.
    for (const [what, views, publish, outcome, published, asks, slept] of [
      ['not on npm yet: published, then the same integrity', [e404, e404, has('sha512-local')], ok, 'published', true, 3, 30_000],
      ['a re-run, the same tarball on npm', [has('sha512-local')], ok, 'done', false, 1, 0],
      ['a re-run, another tarball on npm', [has('sha512-other')], ok, /on npm with another integrity than this tarball[^]*never replaced/, false, 1, 0],
      ['npm publish failing', [e404], { code: 1, stdout: '', stderr: 'npm error 403' }, /npm publish failed: npm error 403/, true, 1, 0],
      ['npm showing another integrity after the publish', [e404, has('sha512-other')], ok, /dist\.integrity is not this tarball's/, true, 2, 0],
      // 3 asks 30 s apart: the whole wait, said in minutes, and what to do about a staged version.
      ['npm never showing the version', [e404], ok, /still did not show the version after 1 minute \(3 asks\)[^]*Staged Packages[^]*re-run this job/, true, 4, 60_000],
      ['npm staging the version for approval', [e404], staged, /staged bulbboard@1\.2\.3 for approval[^]*Staged Packages[^]*re-run this job/, true, 1, 0],
      ['npm view failing otherwise', [{ code: 1, stdout: '', stderr: 'npm error code ETIMEDOUT' }], ok, /not known whether it is published: npm error code ETIMEDOUT/, false, 1, 0],
    ] as const) {
      const ran: string[][] = [];
      let view = 0;
      let waited = 0;
      const run: Exec = async (command, args) => {
        ran.push([command, ...args]);
        if (args[0] === 'view') return views[Math.min(view++, views.length - 1)]!;
        return publish;
      };
      const call = publishToNpm({ version: '1.2.3', artifact: ART, run, sleep: async (ms) => void (waited += ms), tries: 3 });
      if (typeof outcome === 'string') assert.equal(await call, outcome, what);
      else await assert.rejects(call, outcome, what);
      assert.equal(ran.filter((args) => args[1] === 'view').length, asks, `${what}: npm view asked`);
      assert.equal(waited, slept, `${what}: waited`);
      const publishes = ran.filter((args) => args[1] === 'publish');
      assert.equal(publishes.length, published ? 1 : 0, what);
      if (published) assert.deepEqual(publishes[0], ['npm', 'publish', '/a/bulbboard-1.2.3.tgz', '--provenance', '--access', 'public', '--ignore-scripts'], what);
      assert.deepEqual(ran[0], ['npm', 'view', 'bulbboard@1.2.3', 'dist.integrity', '--json', '--prefer-online'], what);
    }
    assert.deepEqual([npmDecision('a', null), npmDecision('a', 'a'), npmDecision('a', 'b')], ['publish', 'done', 'mismatch']);

    // The release job's own wait (its defaults): at least 15 minutes before it gives up. 1.0.3 and 1.0.4 showed on npm
    // 2 to 3 minutes after a wait of 2.5 minutes had given up.
    let waited = 0;
    const never: Exec = async (_command, args) => (args[0] === 'view' ? e404 : { code: 0, stdout: '+ bulbboard@1.2.3', stderr: '' });
    await assert.rejects(publishToNpm({ version: '1.2.3', artifact: ART, run: never, sleep: async (ms) => void (waited += ms) }), /still did not show the version after 15 minutes/);
    assert.ok(waited >= 15 * 60_000, `the default wait is ${waited / 60_000} minutes`);
  });
});

describe('package-lock.json: what runtime dependencies there are', () => {
  it('the lock of this repo names runtime dependencies for the age check', () => {
    const lock = JSON.parse(readFileSync(path.join(REPO, 'package-lock.json'), 'utf8')) as { packages: Record<string, { dev?: boolean }> };
    const runtime = Object.entries(lock.packages).filter(([k, v]) => k.startsWith('node_modules/') && !v.dev);
    assert.ok(runtime.length >= 5, `${runtime.length} runtime packages`);
  });
});
