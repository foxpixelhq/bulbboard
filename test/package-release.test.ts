// npm run package (scripts/package.ts): the checks it makes on a packed tarball and on the tree it packs
// from, each as a function with its inputs given, so no test packs or installs anything. The real pack and
// smoke install is test/package-smoke.check.ts (npm run test:package).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import path from 'node:path';
import { type RunResult, type Runner, run } from '../src/run.ts';
import { LIMITS, type PackInfo, checkContents, checkTree, inspectUnpacked, publishSteps, registryTime, renderFormula, restrictToMac, scanText, smokePlan, youngDependencies } from '../scripts/package.ts';
import { type Artifact, type CiRun, type Exec, MIN_NPM, atLeast, checkArtifact, checkOnMain, ciVerdict, githubRelease, npmDecision, publishToNpm, releaseVersion, waitForGreenCi } from '../scripts/publish.ts';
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
  });

  it('starts its test server with BULBBOARD_PORT: there is no --port', () => {
    const rb = renderFormula(template, values);
    assert.match(rb, /BULBBOARD_PORT/);
    assert.doesNotMatch(rb, /--port/);
  });

  it("passes brew audit --strict (formula_opt_bin) and its test server never opens a browser: the tap's formula is this one", () => {
    const rb = renderFormula(template, values);
    assert.doesNotMatch(rb, /Formula\["node"\]\.opt_bin/);
    assert.equal(rb.match(/formula_opt_bin\("node"\)/g)?.length, 2);
    // serve opens the page on its first start when stdout is a terminal, which brew test's is: log to a file.
    assert.match(rb, /pid = spawn bin\/"bulbboard", "serve", \[:out, :err\] => \(testpath\/"serve\.log"\)\.to_s/);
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
      /dist\/release\/bulbboard-1\.2\.3\.tgz against its \.sha256, that v1\.2\.3 is on origin's main, and waits until CI's full run/,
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

  /** A tarball like the package job's, and its .sha256 line, in a folder of its own. */
  const artifact = async (t: { after(fn: () => void): void }, manifest: Record<string, unknown>, sha256Line?: (sha: string) => string) => {
    const dir = scratch(t, 'publish-artifact');
    mkdirSync(path.join(dir, 'src', 'package'), { recursive: true });
    writeFileSync(path.join(dir, 'src', 'package', 'package.json'), JSON.stringify(manifest));
    execFileSync('tar', ['-czf', path.join(dir, 'bulbboard-1.2.3.tgz'), '-C', path.join(dir, 'src'), 'package']);
    const bytes = readFileSync(path.join(dir, 'bulbboard-1.2.3.tgz'));
    const sha = createHash('sha256').update(bytes).digest('hex');
    writeFileSync(path.join(dir, 'bulbboard-1.2.3.tgz.sha256'), sha256Line ? sha256Line(sha) : `${sha}  bulbboard-1.2.3.tgz\n`);
    return { dir, sha, bytes };
  };
  const good = { name: 'bulbboard', version: '1.2.3', os: ['darwin'] };

  it('checks the tarball against its .sha256 and the package.json inside it', async (t) => {
    const ok = await artifact(t, good);
    assert.deepEqual(await checkArtifact(ok.dir, '1.2.3'), {
      tarball: path.join(ok.dir, 'bulbboard-1.2.3.tgz'),
      sha256File: path.join(ok.dir, 'bulbboard-1.2.3.tgz.sha256'),
      sha256: ok.sha,
      integrity: `sha512-${createHash('sha512').update(ok.bytes).digest('base64')}`,
    });
    for (const [what, manifest, line, refusal] of [
      ['another sha256', good, () => `${'0'.repeat(64)}  bulbboard-1.2.3.tgz\n`, /has the sha256 [0-9a-f]{64}, and its \.sha256 file says 0{64}/],
      ['a .sha256 of another file', good, (sha: string) => `${sha}  bulbboard-1.2.4.tgz\n`, /is not "<sha256>  bulbboard-1\.2\.3\.tgz"/],
      ['another version inside', { ...good, version: '1.2.4' }, undefined, /holds bulbboard@1\.2\.4, not bulbboard@1\.2\.3/],
      ['another package inside', { ...good, name: 'bulb' }, undefined, /holds bulb@1\.2\.3/],
      ['no "os"', { name: 'bulbboard', version: '1.2.3' }, undefined, /lacks "os": \["darwin"\]/],
    ] as const) {
      const made = await artifact(t, manifest, line);
      await assert.rejects(checkArtifact(made.dir, '1.2.3'), refusal, what);
    }
    await assert.rejects(checkArtifact(ok.dir, '1.2.4'), /bulbboard-1\.2\.4\.tgz is not in the artifact/);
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

  it("reads CI's runs of the commit: a full run that passed is green, a pull request's run is no full run", () => {
    const run = (event: string, status: string, conclusion: string | null): CiRun => ({ event, status, conclusion, html_url: `https://x/${event}` });
    for (const [runs, state] of [
      [[run('push', 'completed', 'success')], 'green'],
      [[run('workflow_dispatch', 'completed', 'success'), run('push', 'completed', 'failure')], 'green'],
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

  it("waits while CI's full run runs, and stops at a failed run, at none, and at its time limit", async () => {
    /** gh api answering, one call after the other, with these runs; the clock moves a minute per sleep. */
    const sequence = (...answers: CiRun[][]) => {
      let clock = 0;
      let calls = 0;
      const run: Exec = async (command, args) => {
        assert.deepEqual([command, ...args], ['gh', 'api', 'repos/o/r/actions/workflows/ci.yml/runs?head_sha=abc&per_page=100']);
        const runs = answers[Math.min(calls++, answers.length - 1)]!;
        return { code: 0, stdout: JSON.stringify({ workflow_runs: runs }), stderr: '' };
      };
      return { options: { repo: 'o/r', sha: 'abc', run, sleep: async () => void (clock += 60_000), now: () => clock, timeoutMs: 10 * 60_000, noneMs: 3 * 60_000 }, calls: () => calls };
    };
    const running = [{ event: 'push', status: 'in_progress', conclusion: null }];
    const passed = [{ event: 'push', status: 'completed', conclusion: 'success' }];
    const failed = [{ event: 'push', status: 'completed', conclusion: 'failure' }];
    const green = sequence([], running, running, passed);
    assert.match(await waitForGreenCi(green.options), /full run passed/);
    assert.equal(green.calls(), 4);
    const red = sequence(running, failed);
    await assert.rejects(waitForGreenCi(red.options), /did not pass[^]*Nothing was published/);
    const none = sequence([]);
    await assert.rejects(waitForGreenCi(none.options), /no full run of this commit yet[^]*after 3 minutes/);
    assert.equal(none.calls(), 4);
    const slow = sequence(running);
    await assert.rejects(waitForGreenCi(slow.options), /in_progress \(push\) after 10 minutes, the longest this job waits/);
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
    for (const [what, views, publish, outcome, published] of [
      ['not on npm yet: published, then the same integrity', [e404, e404, has('sha512-local')], 0, 'published', true],
      ['a re-run, the same tarball on npm', [has('sha512-local')], 0, 'done', false],
      ['a re-run, another tarball on npm', [has('sha512-other')], 0, /on npm with another integrity than this tarball[^]*never replaced/, false],
      ['npm publish failing', [e404], 1, /npm publish failed/, true],
      ['npm showing another integrity after the publish', [e404, has('sha512-other')], 0, /dist\.integrity is not this tarball's/, true],
      ['npm never showing the version', [e404], 0, /still did not show the version after 3 tries/, true],
      ['npm view failing otherwise', [{ code: 1, stdout: '', stderr: 'npm error code ETIMEDOUT' }], 0, /not known whether it is published: npm error code ETIMEDOUT/, false],
    ] as const) {
      const ran: string[][] = [];
      let view = 0;
      const run: Exec = async (command, args) => {
        ran.push([command, ...args]);
        if (args[0] === 'view') return views[Math.min(view++, views.length - 1)]!;
        return { code: publish, stdout: '', stderr: publish ? 'npm error 403' : '' };
      };
      const call = publishToNpm({ version: '1.2.3', artifact: ART, run, sleep: async () => {}, tries: 3 });
      if (typeof outcome === 'string') assert.equal(await call, outcome, what);
      else await assert.rejects(call, outcome, what);
      const publishes = ran.filter((args) => args[1] === 'publish');
      assert.equal(publishes.length, published ? 1 : 0, what);
      if (published) assert.deepEqual(publishes[0], ['npm', 'publish', '/a/bulbboard-1.2.3.tgz', '--provenance', '--access', 'public', '--ignore-scripts'], what);
      assert.deepEqual(ran[0], ['npm', 'view', 'bulbboard@1.2.3', 'dist.integrity', '--json', '--prefer-online'], what);
    }
    assert.deepEqual([npmDecision('a', null), npmDecision('a', 'a'), npmDecision('a', 'b')], ['publish', 'done', 'mismatch']);
  });
});

describe('package-lock.json: what runtime dependencies there are', () => {
  it('the lock of this repo names runtime dependencies for the age check', () => {
    const lock = JSON.parse(readFileSync(path.join(REPO, 'package-lock.json'), 'utf8')) as { packages: Record<string, { dev?: boolean }> };
    const runtime = Object.entries(lock.packages).filter(([k, v]) => k.startsWith('node_modules/') && !v.dev);
    assert.ok(runtime.length >= 5, `${runtime.length} runtime packages`);
  });
});
