// `bulbboard serve` (bin/bulbboard.mjs) and the Node check at its top: every place that starts the server
// (npm start, the login item, the systemd unit, the Mac app) goes through it, so an old Node gets a message
// and exit 1 instead of a SyntaxError from src/main.ts.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { scratch } from './helpers.ts';

const REPO = path.join(import.meta.dirname, '..');
const BIN = path.join(REPO, 'bin', 'bulbboard.mjs');
const pkg = JSON.parse(readFileSync(path.join(REPO, 'package.json'), 'utf8')) as { engines: { node: string }; scripts: Record<string, string> };

/** A clone with the real bin and package.json, and a stand-in src/main.ts that says it ran and with what arguments. */
function clone(): string {
  const dir = scratch(null, 'serve');
  mkdirSync(path.join(dir, 'bin'));
  mkdirSync(path.join(dir, 'src'));
  copyFileSync(BIN, path.join(dir, 'bin', 'bulbboard.mjs'));
  copyFileSync(path.join(REPO, 'package.json'), path.join(dir, 'package.json'));
  writeFileSync(path.join(dir, 'src', 'main.ts'), "console.log('main ran with', process.argv.slice(2).join(' '));\n");
  return dir;
}

/** The same as `clone`, but as the npm package ships: lib/main.js, no src/. */
function installed(os: string[] | null = ['darwin']): string {
  const dir = clone();
  // As scripts/package.ts publishes it: the package.json of the repo plus "os".
  if (os) writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ ...pkg, os }));
  rmSync(path.join(dir, 'src'), { recursive: true });
  mkdirSync(path.join(dir, 'lib'));
  writeFileSync(path.join(dir, 'lib', 'main.js'), "console.log('main ran with', process.argv.slice(2).join(' '));\n");
  return dir;
}

/** Runs the bin of `root` as Node `version` on `platform` (process.versions.node and process.platform faked by a preload). */
function run(root: string, args: string[], version?: string, platform?: string) {
  const preload = [
    ...(version ? ['--import', `data:text/javascript,Object.defineProperty(process.versions,'node',{value:'${version}'})`] : []),
    ...(platform ? ['--import', `data:text/javascript,Object.defineProperty(process,'platform',{value:'${platform}'})`] : []),
  ];
  return spawnSync(process.execPath, [...preload, path.join(root, 'bin', 'bulbboard.mjs'), ...args], { cwd: root, encoding: 'utf8', timeout: 30_000, env: { PATH: process.env.PATH ?? '' } });
}

describe('the system check at the top of bin/bulbboard.mjs', () => {
  it('stops a package whose package.json says "os": ["darwin"] on a system that is not macOS, for every command, and lets a Mac and a clone (CI, contributors; its package.json has no "os") through, on any system', () => {
    const rows: Array<[string, () => string, string[], string, number, RegExp]> = [
      ['package on Linux', installed, ['serve'], 'linux', 1, /runs on macOS only, and this is linux.*Linux is for CI and contributors/s],
      ['package on Linux, another command', installed, ['url'], 'linux', 1, /runs on macOS only/],
      ['package on Windows', installed, ['serve'], 'win32', 1, /runs on macOS only, and this is win32/],
      ['package on a Mac', installed, ['serve'], 'darwin', 0, /^$/],
      ['package that names linux too', () => installed(['darwin', 'linux']), ['serve'], 'linux', 0, /^$/],
      ['package folder without "os" in its package.json (lib/, no src/), as the repo has it', () => installed(null), ['serve'], 'linux', 0, /^$/],
      ['clone on Linux', clone, ['serve'], 'linux', 0, /^$/],
      ['clone built once (lib/ beside src/) on Linux', () => {
        const dir = clone();
        mkdirSync(path.join(dir, 'lib'));
        writeFileSync(path.join(dir, 'lib', 'main.js'), '');
        return dir;
      }, ['serve'], 'linux', 0, /^$/],
    ];
    for (const [what, make, args, platform, status, said] of rows) {
      const r = run(make(), args, undefined, platform);
      assert.equal(r.status, status, `${what}: ${r.stderr}`);
      assert.match(r.stderr, said, what);
      assert.equal(/main ran/.test(r.stdout), status === 0, `${what}: main ${status === 0 ? 'ran' : 'did not run'}`);
    }
  });
});

describe('the Node check at the top of bin/bulbboard.mjs', () => {
  it('stops Node 24.2.0 with exit 1 and a message that names the floor and the version, before main.ts', () => {
    const r = run(clone(), ['serve'], '24.2.0');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /needs Node 24\.3 or newer/);
    assert.match(r.stderr, /24\.2\.0/);
    assert.doesNotMatch(r.stdout, /main ran/);
  });

  it('is for every command, not only serve', () => {
    const r = run(clone(), ['url'], '24.2.0');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /needs Node 24\.3/);
  });

  it('lets the floor itself and newer through', () => {
    assert.match(run(clone(), ['serve'], '24.3.0').stdout, /main ran/);
    assert.match(run(clone(), ['serve'], '25.0.1').stdout, /main ran/);
  });

  it('reads the floor from engines.node of package.json', () => {
    assert.equal(pkg.engines.node, '>=24.3');
    const root = clone();
    writeFileSync(path.join(root, 'package.json'), JSON.stringify({ ...pkg, engines: { node: '>=99.1' } }));
    const r = run(root, ['serve']);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /needs Node 99\.1 or newer/);
  });
});

describe('bulbboard serve', () => {
  it('starts the server through main, with its options (--open)', () => {
    const r = run(clone(), ['serve', '--open']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /main ran with serve --open/);
  });

  it('is in USAGE', () => {
    assert.match(run(clone(), ['help']).stdout, /^ {2}serve /m);
  });
});

describe('every start of the server goes through bin/bulbboard.mjs serve', () => {
  it('npm start and npm run open', () => {
    assert.equal(pkg.scripts.start, 'node bin/bulbboard.mjs serve');
    assert.equal(pkg.scripts.open, 'node bin/bulbboard.mjs serve --open');
  });

  it('the Mac app, which also tells a Bulbboard folder by that file', () => {
    const swift = readFileSync(path.join(REPO, 'mac', 'Bulbboard.swift'), 'utf8');
    assert.doesNotMatch(swift, /src\/main\.ts/);
    // The script by absolute path under the recorded stable root (runtime.json), not a cd and a relative bin/.
    assert.match(swift, /exec \\\(node\) \\\(shellQuoted\(script\)\) serve/);
    assert.match(swift, /appendingPathComponent\("bin\/bulbboard\.mjs"\)/);
    assert.doesNotMatch(swift, /cd \\\(shellQuoted\(root\)\) && exec/);
    // runtime.json (setup's stable pair) comes before the root the build script wrote into the app.
    assert.ok(swift.indexOf('recordedRuntime().root, isProject(recorded)') < swift.indexOf('if let built, isProject(built)'));
  });

  // The typecheck of the whole Mac app (`swiftc -typecheck -target <arch>-apple-macos13.0 mac/Bulbboard.swift`, some 5 s) is
  // one step of the release gate and of CI, not part of every test run: this only keeps that step where it is, and
  // on the macOS 13 target (mac/build-app.sh builds for it too), so an API newer than macOS 13 fails the check.
  it('the Mac app is typechecked for macOS 13 by the release gate and by CI, as a step of their own', () => {
    const step = /^\s*(?:- run: )?swiftc -typecheck -target "\$\(uname -m\)-apple-macos13\.0" mac\/Bulbboard\.swift\b/m;
    assert.match(readFileSync(path.join(REPO, 'docs', 'updates.md'), 'utf8'), step, 'docs/updates.md, the release gate');
    assert.match(readFileSync(path.join(REPO, '.github', 'workflows', 'ci.yml'), 'utf8'), step, 'ci.yml');
  });
});
