// The real pack and install of npm run package, on this machine: npm pack of this checkout, the content
// check on what came out, the tarball installed into a temp prefix, and the installed command run
// (--version, selftest, serve with GET / = 200, url). Not in npm test: it packs, installs and starts a
// server, about 10 s on a warm npm cache and up to a minute or two when the dependencies are downloaded.
// The release gate runs it with:
//
//   npm run test:package
//
// Not named *.test.ts on purpose: scripts/test.ts runs every *.test.ts, and a gate run fails on a skipped
// test, so a test that skips without a flag cannot live there. What each check refuses is in
// test/package-release.test.ts, with no pack.
import { before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { userInfo } from 'node:os';
import path from 'node:path';
import { run } from '../src/run.ts';
import { LIMITS, packageRelease, smokeInstall } from '../scripts/package.ts';
import { scratch } from './helpers.ts';

const REPO = path.join(import.meta.dirname, '..');
const VERSION = (JSON.parse(readFileSync(path.join(REPO, 'package.json'), 'utf8')) as { version: string }).version;
const OLD = async () => new Date('2020-01-01T00:00:00Z');
const quiet = () => {};

describe('npm run package, for real (--dev: this checkout is not at a tag)', { timeout: 600_000 }, () => {
  let out = '';
  let result: Awaited<ReturnType<typeof packageRelease>>;

  before(async () => {
    out = path.join(scratch(null, 'package-release'), 'release');
    result = await packageRelease({ root: REPO, outDir: out, dev: true, run, viewTime: OLD, now: new Date(), log: quiet });
  });

  it('packs, checks, installs and runs the tarball: selftest and url among them', () => {
    assert.ok(result.ok, result.ok ? '' : result.problems.join('\n'));
    assert.deepEqual(
      result.passed.map((line) => line.split(':')[0]),
      ['npm install -g from the tarball', '--version', 'selftest passed', 'serve', 'url', 'serve stopped'],
    );
    assert.match(result.warnings.join('\n'), /--dev.*NOT a release/);
    assert.deepEqual(result.steps, [], 'a dev build prints no publish steps');
  });

  it('leaves the tarball, its sha256 and a formula that names both', () => {
    assert.ok(result.ok);
    assert.equal(path.basename(result.tarball), `bulbboard-${VERSION}.tgz`);
    assert.match(readFileSync(`${result.tarball}.sha256`, 'utf8'), new RegExp(`^${result.sha256}  bulbboard-${VERSION}\\.tgz\\n$`));
    const formula = readFileSync(result.formula, 'utf8');
    assert.ok(formula.includes(`sha256 "${result.sha256}"`));
    assert.ok(formula.includes(`/v${VERSION}/bulbboard-${VERSION}.tgz`));
    assert.match(readFileSync(`${result.tarball}.integrity`, 'utf8'), new RegExp(`^${result.integrity.replace(/[+/]/g, '\\$&')}  bulbboard-${VERSION}\\.tgz\\n$`));
    assert.deepEqual(readdirSync(out).sort(), ['bulbboard.rb', `bulbboard-${VERSION}.tgz`, `bulbboard-${VERSION}.tgz.sha256`, `bulbboard-${VERSION}.tgz.integrity`].sort());
  });

  it('is in the size limits, with room', () => {
    assert.ok(result.ok);
    const bytes = readFileSync(result.tarball).length;
    assert.ok(bytes <= LIMITS.tarballBytes, `${bytes} bytes`);
  });

  it('is the same tarball when it is packed again from the same commit: the same sha256, with no builder name in its headers', async () => {
    assert.ok(result.ok);
    const again = await packageRelease({ root: REPO, outDir: path.join(scratch(null, 'package-again'), 'release'), dev: true, run, viewTime: OLD, now: new Date(), log: quiet, smoke: false });
    assert.ok(again.ok, again.ok ? '' : again.problems.join('\n'));
    assert.equal(again.sha256, result.sha256);
    const listing = execFileSync('tar', ['-tvzf', result.tarball], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
    assert.doesNotMatch(listing, new RegExp(`\\b${userInfo().username.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`));
  });

  it('is refused, and its tarball taken away, when a limit is 1 KB', async () => {
    const small = path.join(scratch(null, 'package-small'), 'release');
    const refused = await packageRelease({ root: REPO, outDir: small, dev: true, run, viewTime: OLD, now: new Date(), log: quiet, limits: { ...LIMITS, tarballBytes: 1024 }, smoke: false });
    assert.ok(!refused.ok);
    assert.match(refused.problems.join('\n'), /tarball is .* over the limit of 1\.0 KB/);
    assert.deepEqual(readdirSync(small), [], 'a refused tarball is not left to be shipped');
  });

  it('is refused when a dependency was published 1 day ago', async () => {
    const young = path.join(scratch(null, 'package-young'), 'release');
    const now = new Date();
    const refused = await packageRelease({ root: REPO, outDir: young, dev: true, run, viewTime: async (name) => (name === 'ws' ? new Date(now.getTime() - 86_400_000) : OLD()), now, log: quiet, smoke: false });
    assert.ok(!refused.ok);
    assert.match(refused.problems.join('\n'), /ws@\d+\.\d+\.\d+ was published 1 day ago/);
  });
});

describe('the smoke install of a package that is broken', { timeout: 600_000 }, () => {
  it('fails when the page is missing from the tarball (selftest says so), and still stops what it started', async () => {
    const out = path.join(scratch(null, 'package-broken'), 'release');
    const good = await packageRelease({ root: REPO, outDir: out, dev: true, run, viewTime: OLD, now: new Date(), log: quiet, smoke: false });
    assert.ok(good.ok, good.ok ? '' : good.problems.join('\n'));
    // The same package without public/index.html: unpacked, one file taken away, packed again.
    const work = scratch(null, 'package-broken-tar');
    execFileSync('tar', ['-xzf', good.tarball, '-C', work]);
    execFileSync('rm', [path.join(work, 'package', 'public', 'index.html')]);
    mkdirSync(path.join(work, 'out'));
    const broken = path.join(work, 'out', 'bulbboard-broken.tgz');
    execFileSync('tar', ['-czf', broken, '-C', work, 'package']);
    assert.ok(existsSync(broken));
    const smoke = await smokeInstall(broken, VERSION, quiet);
    assert.match(smoke.problems.join('\n'), /selftest failed.*public\/index\.html/s);
  });
});
