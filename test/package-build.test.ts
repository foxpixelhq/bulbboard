// What npm pack ships: src/*.ts built into lib/*.js (tsconfig.build.json), and bin/bulbboard.mjs choosing
// which of the two to load. A package has lib/ and no src/ (type stripping does not work under
// node_modules); a clone has src/ and no lib/. Built into a scratch folder: lib/ of this checkout is
// left alone.
import { before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { NODE_MODULES, freePort, scratch } from './helpers.ts';

const execFileAsync = promisify(execFile);
const REPO = path.join(import.meta.dirname, '..');
const BIN = path.join(REPO, 'bin', 'bulbboard.mjs');
const TSC = path.join(NODE_MODULES, 'typescript', 'bin', 'tsc');

/** A package folder as npm unpacks it: package.json, bin/bulbboard.mjs, and the built lib/. */
let installed = '';

const files = (dir: string): string[] => (readdirSync(dir, { recursive: true }) as string[]).filter((name) => name.endsWith('.js'));

before(() => {
  installed = scratch(null, 'package');
  execFileSync(process.execPath, [TSC, '-p', path.join(REPO, 'tsconfig.build.json'), '--outDir', path.join(installed, 'lib')], { cwd: REPO, stdio: 'pipe' });
  mkdirSync(path.join(installed, 'bin'));
  copyFileSync(BIN, path.join(installed, 'bin', 'bulbboard.mjs'));
  copyFileSync(path.join(REPO, 'package.json'), path.join(installed, 'package.json'));
});

/** bin/bulbboard.mjs of a folder, run from that folder, with a data folder of its own and nothing of yours on the port. */
async function cli(root: string, args: string[], env: Record<string, string> = {}): Promise<{ code: number; stdout: string; stderr: string }> {
  const home = scratch(null, 'package-home');
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [path.join(root, 'bin', 'bulbboard.mjs'), ...args], {
      cwd: root,
      timeout: 30_000,
      env: { PATH: process.env.PATH ?? '', BULBBOARD_HOME: home, BULBBOARD_TOKEN: 't0k', BULBBOARD_URL: '', BULBBOARD_PORT: String(await freePort()), ...env },
    });
    return { code: 0, stdout, stderr };
  } catch (err) {
    const failed = err as { code?: number; stdout?: string; stderr?: string };
    return { code: Number(failed.code), stdout: failed.stdout ?? '', stderr: failed.stderr ?? '' };
  }
}

describe('npm package: lib/', () => {
  it('builds src/ into lib/ one file for one, and no import of lib/ names a .ts file', () => {
    const lib = path.join(installed, 'lib');
    const built = files(lib);
    const sources = (readdirSync(path.join(REPO, 'src'), { recursive: true }) as string[]).filter((name) => name.endsWith('.ts'));
    assert.deepEqual(built.sort(), sources.map((name) => name.replace(/\.ts$/, '.js')).sort());
    // Specifiers only: loginCommand.ts has `src/main.ts` in the text of a shell command, not in an import.
    const specifier = /(?:\bfrom\s*|\bimport\s*\(?\s*)(['"])[^'"\n]*\.ts\1/;
    assert.deepEqual(
      built.filter((name) => specifier.test(readFileSync(path.join(lib, name), 'utf8'))),
      [],
    );
    // Declarations and maps are not shipped.
    assert.deepEqual((readdirSync(lib, { recursive: true }) as string[]).filter((name) => /\.(d\.ts|map)$/.test(name)), []);
  });

  it('runs the command from a folder without src/: url, and a command that loads lib/', async () => {
    assert.ok(!(readdirSync(installed) as string[]).includes('src'));
    const url = await cli(installed, ['url'], { BULBBOARD_PORT: '4747' });
    assert.equal(url.code, 0, url.stderr);
    assert.equal(url.stdout.trim(), 'http://127.0.0.1:4747/#token=t0k');
    // sessions checks who listens on the port first (src/launch.ts, src/run.ts, src/timing.ts): nothing does.
    const sessions = await cli(installed, ['sessions']);
    assert.equal(sessions.code, 1, sessions.stderr);
    assert.match(sessions.stderr, /Nothing of yours listens/);
    assert.doesNotMatch(sessions.stderr, /ERR_MODULE_NOT_FOUND|\.\.\/src\//);
  });

  it('names in bin/bulbboard.mjs code(...) are all modules the build makes', () => {
    const names = [...readFileSync(BIN, 'utf8').matchAll(/\bcode\('([\w/]+)'\)/g)].map((m) => m[1]!);
    assert.ok(names.length >= 10, `found ${names.length} code(...) calls`);
    const built = new Set(files(path.join(installed, 'lib')));
    assert.deepEqual(
      [...new Set(names)].filter((name) => !built.has(`${name}.js`)),
      [],
    );
    assert.doesNotMatch(readFileSync(BIN, 'utf8'), /await import\(/, 'a command loads code without code(...)');
  });
});

describe('npm scripts', () => {
  const scripts = (JSON.parse(readFileSync(path.join(REPO, 'package.json'), 'utf8')) as { scripts: Record<string, string> }).scripts;

  it('build the package with tsconfig.build.json, before npm pack packs', () => {
    assert.equal(scripts.build, 'tsc -p tsconfig.build.json');
    assert.equal(scripts.prepack, 'npm run build');
  });

  it('postpack takes lib/ away again, so a clone never keeps a stale one', async () => {
    assert.ok(scripts.postpack, 'a postpack script');
    const clone = scratch(null, 'postpack');
    mkdirSync(path.join(clone, 'lib'));
    writeFileSync(path.join(clone, 'lib', 'main.js'), '');
    await execFileAsync('sh', ['-c', scripts.postpack!], { cwd: clone });
    assert.ok(!existsSync(path.join(clone, 'lib')));
    // And it does not mind a clone that was never built.
    await execFileAsync('sh', ['-c', scripts.postpack!], { cwd: clone });
  });
});

/**
 * A folder with the three modules the CLI loads for `sessions` (launch, run, timing) as stubs that name
 * the folder they sit in, and a main module beside them where `main` says. `shipped` is which folders it has.
 */
function layout(shipped: Array<'src' | 'lib'>): string {
  const root = scratch(null, `layout-${shipped.join('-') || 'none'}`);
  mkdirSync(path.join(root, 'bin'));
  copyFileSync(BIN, path.join(root, 'bin', 'bulbboard.mjs'));
  writeFileSync(path.join(root, 'package.json'), '{"type":"module"}');
  for (const dir of shipped) {
    mkdirSync(path.join(root, dir));
    const ext = dir === 'src' ? 'ts' : 'js';
    const put = (name: string, body: string) => writeFileSync(path.join(root, dir, `${name}.${ext}`), body);
    put('main', '');
    put('launch', `export const NOTHING_LISTENS = 'Nothing of yours listens, from ${dir}/';\nexport const listenerGuard = () => ({ problem: async () => NOTHING_LISTENS, forget() {} });\n`);
    put('run', 'export const run = async () => ({});\n');
    put('timing', 'export const TIMING = { timeout: { portOwnerMs: 1 } };\n');
  }
  return root;
}

describe('which folder bin/bulbboard.mjs loads its code from', () => {
  it('a clone (src/, no lib/) loads src/', async () => {
    assert.match((await cli(layout(['src']), ['sessions'])).stderr, /from src\//);
  });

  it('a package (lib/, no src/) loads lib/', async () => {
    assert.match((await cli(layout(['lib']), ['sessions'])).stderr, /from lib\//);
  });

  it('both (a clone that was built) loads src/, so a stale lib/ is never what runs', async () => {
    assert.match((await cli(layout(['src', 'lib']), ['sessions'])).stderr, /from src\//);
  });
});
