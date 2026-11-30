// Where the server finds the terminal library it serves to the page (xterm): beside the package that
// needs it, wherever npm put it, not only in the package's own node_modules.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { checkoutModulesDir, modulesDirOf, vendorFiles, vendorLicenses, xtermModuleDirs } from '../src/modulesDir.ts';
import { staticFiles } from '../src/server.ts';
import { scratch } from './helpers.ts';

/** A folder with the files named by their relative path, empty or with the text given. */
function tree(t: { after(fn: () => void): void }, files: Record<string, string>): string {
  const root = realpathSync(scratch(t, 'modules-dir'));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), text);
  }
  return root;
}

const PACKAGE = '{"name":"@xterm/xterm","version":"6.0.0"}';

describe('modulesDirOf', () => {
  it('finds the node_modules beside the package when npm hoisted the dependency out of it', (t) => {
    // npm i bulbboard in a project: bulbboard and @xterm/xterm are both in <project>/node_modules.
    const root = tree(t, { 'node_modules/@xterm/xterm/package.json': PACKAGE, 'node_modules/bulbboard/lib/main.js': '' });
    const found = modulesDirOf('@xterm/xterm', path.join(root, 'node_modules', 'bulbboard', 'lib', 'main.js'));
    assert.equal(found, path.join(root, 'node_modules'));
  });

  it("finds the package's own node_modules (a clone, or a global install), and a name without a scope", (t) => {
    const root = tree(t, { 'node_modules/ws/package.json': '{"name":"ws"}', 'src/main.ts': '' });
    assert.equal(modulesDirOf('ws', path.join(root, 'src', 'main.ts')), path.join(root, 'node_modules'));
    const global = tree(t, {
      'lib/node_modules/bulbboard/node_modules/@xterm/xterm/package.json': PACKAGE,
      'lib/node_modules/bulbboard/lib/main.js': '',
    });
    assert.equal(
      modulesDirOf('@xterm/xterm', path.join(global, 'lib', 'node_modules', 'bulbboard', 'lib', 'main.js')),
      path.join(global, 'lib', 'node_modules', 'bulbboard', 'node_modules'),
    );
  });

  it('takes a file: URL as a string (import.meta.url) and never reads it against the current folder', (t) => {
    const root = tree(t, { 'node_modules/@xterm/xterm/package.json': PACKAGE, 'node_modules/bulbboard/lib/selftest.js': '' });
    // A folder with no node_modules above it: the old code joined the URL to this folder and found nothing.
    const elsewhere = tree(t, { 'empty/keep': '' });
    const before = process.cwd();
    process.chdir(path.join(elsewhere, 'empty'));
    try {
      const url = pathToFileURL(path.join(root, 'node_modules', 'bulbboard', 'lib', 'selftest.js')).href;
      assert.equal(modulesDirOf('@xterm/xterm', url), path.join(root, 'node_modules'));
      assert.equal(xtermModuleDirs(url, path.join(root, 'nowhere')).xterm, path.join(root, 'node_modules'));
    } finally {
      process.chdir(before);
    }
  });

  it('is null when the package is nowhere to be found', (t) => {
    const root = tree(t, { 'src/main.ts': '' });
    assert.equal(modulesDirOf('@xterm/not-installed-anywhere', path.join(root, 'src', 'main.ts')), null);
  });
});

describe('xtermModuleDirs', () => {
  const FIT = '{"name":"@xterm/addon-fit","version":"0.11.0"}';

  it('finds xterm and addon-fit each where Node finds it, also when they are in different node_modules', (t) => {
    // xterm hoisted into the project, addon-fit left nested under bulbboard (a version clash, or a partial hoist).
    const root = tree(t, {
      'node_modules/@xterm/xterm/package.json': PACKAGE,
      'node_modules/bulbboard/node_modules/@xterm/addon-fit/package.json': FIT,
      'node_modules/bulbboard/lib/main.js': '',
    });
    const dirs = xtermModuleDirs(path.join(root, 'node_modules', 'bulbboard', 'lib', 'main.js'), path.join(root, 'nowhere'));
    assert.equal(dirs.xterm, path.join(root, 'node_modules'));
    assert.equal(dirs.fit, path.join(root, 'node_modules', 'bulbboard', 'node_modules'));
  });

  it("falls back to the project's node_modules for a package it cannot find", (t) => {
    const root = tree(t, { 'node_modules/@xterm/xterm/package.json': PACKAGE, 'src/main.ts': '' });
    const dirs = xtermModuleDirs(path.join(root, 'src', 'main.ts'), '/project');
    assert.equal(dirs.fit, path.join('/project', 'node_modules'));
  });

  it('serves addon-fit from its own folder', async (t) => {
    const root = tree(t, {});
    const files = await staticFiles(path.join(root, 'public'), path.join(root, 'a'), path.join(root, 'b'));
    assert.ok(files.includes(path.join(root, 'a', '@xterm', 'xterm', 'lib', 'xterm.mjs')));
    assert.ok(files.includes(path.join(root, 'b', '@xterm', 'addon-fit', 'lib', 'addon-fit.mjs')));
    assert.ok(!files.includes(path.join(root, 'a', '@xterm', 'addon-fit', 'lib', 'addon-fit.mjs')));
  });

  it("finds a worktree's node_modules in the main checkout, and falls back to the checkout's own", (t) => {
    const root = tree(t, { 'node_modules/@xterm/xterm/package.json': PACKAGE, '.claude/worktrees/one/package.json': '{}' });
    assert.equal(checkoutModulesDir(path.join(root, '.claude', 'worktrees', 'one')), path.join(root, 'node_modules'));
    const outside = realpathSync(scratch(t, 'modules-dir-alone'));
    assert.equal(checkoutModulesDir(outside), path.join(outside, 'node_modules'));
  });

  it('names each vendor file in its own package (the one map the server, the demo and the visual tests use), and each is there', () => {
    const made = { xterm: path.join('/x', 'node_modules'), fit: path.join('/f', 'node_modules') };
    for (const [name, file] of Object.entries({ ...vendorFiles(made), ...vendorLicenses(made) })) {
      const own = name.startsWith('addon-fit') ? path.join(made.fit, '@xterm', 'addon-fit') : path.join(made.xterm, '@xterm', 'xterm');
      assert.ok(file.startsWith(own + path.sep), `${name} is in ${own}: ${file}`);
    }
    const real = xtermModuleDirs(import.meta.url, fileURLToPath(new URL('..', import.meta.url)));
    for (const file of Object.values({ ...vendorFiles(real), ...vendorLicenses(real) })) assert.ok(existsSync(file), `${file} is installed`);
  });
});
