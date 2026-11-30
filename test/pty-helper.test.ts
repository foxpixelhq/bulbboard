// node-pty's macOS prebuilds ship spawn-helper without the execute bit. The package has no postinstall
// script (Homebrew and newer npm skip it), so the server, setup and the selftest fix it (src/ptyCheck.ts).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ensureSpawnHelpersExecutable } from '../src/ptyHelper.ts';
import { scratch } from './helpers.ts';

const mode = (file: string) => statSync(file).mode & 0o777;

function helper(dir: string, ...where: string[]): string {
  const file = path.join(dir, ...where, 'spawn-helper');
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, '#!/bin/sh\n');
  chmodSync(file, 0o644);
  return file;
}

describe('ensureSpawnHelpersExecutable', () => {
  it('makes the prebuilt and the compiled spawn-helper executable, and reports which it changed', () => {
    const dir = scratch(null, 'pty');
    const arm = helper(dir, 'prebuilds', 'darwin-arm64');
    const intel = helper(dir, 'prebuilds', 'darwin-x64');
    const built = helper(dir, 'build', 'Release');
    assert.deepEqual(ensureSpawnHelpersExecutable(dir).sort(), [arm, built, intel].sort());
    for (const file of [arm, intel, built]) assert.equal(mode(file), 0o755, file);
  });

  it('changes nothing the second time, and leaves a helper that already runs alone', () => {
    const dir = scratch(null, 'pty');
    const file = helper(dir, 'prebuilds', 'darwin-arm64');
    chmodSync(file, 0o755);
    assert.deepEqual(ensureSpawnHelpersExecutable(dir), []);
  });

  it('is quiet when node-pty has no helper at all, or the folder is missing', () => {
    const dir = scratch(null, 'pty');
    mkdirSync(path.join(dir, 'prebuilds', 'linux-x64'), { recursive: true });
    assert.deepEqual(ensureSpawnHelpersExecutable(dir), []);
    assert.deepEqual(ensureSpawnHelpersExecutable(path.join(dir, 'missing')), []);
  });

  it('finds the real node-pty when no folder is given, without throwing', () => {
    assert.ok(Array.isArray(ensureSpawnHelpersExecutable()));
  });

  it('is called when the server starts (main.ts, in the listen callback), through checkPty', () => {
    const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
    assert.match(main, /server\.listen\([^]*?\n  const pty = checkPty\(\);/);
  });

  it('is called by setup, before it changes anything else', () => {
    const setup = readFileSync(new URL('../src/setupCli.ts', import.meta.url), 'utf8');
    assert.match(setup, /await check\(\);[^]*checkPty\(\)[^]*planInstall/);
  });
});

describe('the package has no postinstall', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { scripts: Record<string, string> };

  it('lists no install-time script of its own (brew and newer npm do not run them, and strict ones refuse the install)', () => {
    for (const name of ['preinstall', 'install', 'postinstall']) assert.equal(pkg.scripts[name], undefined, name);
  });

  it('no longer ships the script that fixed the helper', () => {
    assert.equal(existsSync(new URL('../scripts/fix-node-pty.mjs', import.meta.url)), false);
  });
});
