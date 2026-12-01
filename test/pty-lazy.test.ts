// node-pty is loaded on the first terminal, and a loader that throws does not stop the server: it starts, Health
// (the checkup in /api/state) names the cause with the fix, and a terminal tab shows the same cause. Before this
// the import sat at the top of src/pty.ts and a native build that did not load killed the process.
import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { TERMINALS } from '../src/checkup.ts';
import { PTY_LOAD_FIX, ptyLoadError, setPtyLoader, spawnPty } from '../src/pty.ts';
import { checkPty } from '../src/ptyCheck.ts';
import { TerminalManager } from '../src/terminals.ts';
import { scratch, startBulbboard, type RunningBulbboard } from './helpers.ts';

const failing = (): never => {
  throw new Error('fake: pty.node was not built for this machine\n    at somewhere');
};
const SPAWN = { cwd: tmpdir(), cols: 80, rows: 24 };

describe('node-pty that does not load', () => {
  afterEach(() => setPtyLoader());

  it('is reported with its first line and the fix, once, and spawnPty throws that cause', () => {
    let tries = 0;
    setPtyLoader(() => {
      tries++;
      return failing();
    });
    const problem = ptyLoadError();
    assert.match(problem ?? '', /pty\.node was not built for this machine/);
    assert.ok(!/somewhere/.test(problem ?? ''), 'the first line only');
    assert.ok((problem ?? '').includes(PTY_LOAD_FIX));
    assert.throws(() => spawnPty('/bin/echo', [], SPAWN), /pty\.node was not built/);
    assert.equal(tries, 1, 'one attempt, not one per terminal');
  });

  it('shows in the terminal tab as the reason it could not open', () => {
    setPtyLoader(failing);
    const manager = new TerminalManager({ spawn: spawnPty, max: () => 3, home: '/h' });
    const result = manager.open({ kind: 'attach', target: 'aaaaaaa1', label: 'Orchestrator' });
    assert.ok('error' in result);
    assert.equal(result.code, 'failed');
    assert.match(result.error, /Orchestrator/);
    assert.match(result.error, /pty\.node was not built/);
  });

  it('adds the fix to an EPERM from the spawn', () => {
    setPtyLoader(() => ({
      spawn: () => {
        throw new Error('spawn EPERM');
      },
    }));
    // A program that is there: one that is not is refused before the spawn (src/pty.ts notFound).
    assert.throws(() => spawnPty('/bin/echo', [], SPAWN), /EPERM[^]*chmod \+x/);
  });
});

describe('checkPty', () => {
  afterEach(() => setPtyLoader());

  function helperIn(dir: string): string {
    const helper = path.join(dir, 'prebuilds', 'darwin-arm64', 'spawn-helper');
    mkdirSync(path.dirname(helper), { recursive: true });
    return helper;
  }

  it('makes a spawn-helper without +x executable (the install script no longer does)', (t) => {
    const dir = scratch(t, 'pty-check');
    const helper = helperIn(dir);
    writeFileSync(helper, '#!/bin/sh\n');
    chmodSync(helper, 0o644);
    const found = checkPty(dir);
    assert.deepEqual(found.changed, [helper]);
    assert.equal(statSync(helper).mode & 0o777, 0o755);
  });

  it('says what to run when the helper cannot be changed (EPERM: a root-owned install)', (t) => {
    if (process.getuid?.() === 0) return t.skip('root can change /etc/hosts');
    const dir = scratch(t, 'pty-check');
    // /etc/hosts is root's and not executable: chmod on it fails like it does on a sudo-installed helper.
    symlinkSync('/etc/hosts', helperIn(dir));
    const found = checkPty(dir);
    assert.deepEqual(found.changed, []);
    assert.match(found.problem ?? '', /sudo chmod \+x .*spawn-helper/);
    assert.match(found.problem ?? '', /EPERM|EACCES/);
  });

  it('adds the load failure to the result, and is clean when node-pty loads', (t) => {
    const dir = scratch(t, 'pty-check');
    setPtyLoader(failing);
    assert.match(checkPty(dir).problem ?? '', /did not load/);
    setPtyLoader(() => ({ spawn: (() => {}) as never }));
    assert.equal(checkPty(dir).problem, null);
  });
});

describe('the server when node-pty does not load', () => {
  const TOKEN = 'test-token-0123456789';
  const home = mkdtempSync(path.join(tmpdir(), 'bulbboard-pty-lazy-'));
  const appDir = path.join(home, '.config', 'bulbboard');
  let running: RunningBulbboard | null = null;

  before(async () => {
    const bin = path.join(home, 'bin');
    mkdirSync(bin);
    mkdirSync(appDir, { recursive: true });
    writeFileSync(path.join(appDir, 'settings.json'), JSON.stringify({ adaptToMac: 'off' }));
    writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "2.1.325 (Claude Code)"; fi\nif [ "$1" = "agents" ]; then echo "[]"; fi\n');
    chmodSync(path.join(bin, 'claude'), 0o755);
    running = await startBulbboard({
      PATH: `${bin}:/usr/bin:/bin:${path.dirname(process.execPath)}`,
      HOME: home,
      BULBBOARD_HOME: appDir,
      BULBBOARD_TOKEN: TOKEN,
      BULBBOARD_ROOTS: path.join(home, 'code'),
      NODE_OPTIONS: `--import ${new URL('./fixtures/node-pty-fails.mjs', import.meta.url).pathname}`,
    });
  });

  after(async () => {
    await running?.stop();
    await rm(home, { recursive: true, force: true });
  });

  it('starts, and the checkup in /api/state gives the cause and the fix', async () => {
    assert.ok(running!.output().includes('Bulbboard is running.'));
    assert.match(running!.output(), /pty\.node was not built for this machine/, 'the start logs the cause');
    let text = '';
    for (let i = 0; i < 100 && !text.includes(TERMINALS); i++) {
      const res = await fetch(`http://127.0.0.1:${running!.port}/api/state`, { headers: { authorization: `Bearer ${TOKEN}` } });
      text = await res.text();
      if (!text.includes(TERMINALS)) await new Promise((r) => setTimeout(r, 200));
    }
    assert.ok(text.includes(TERMINALS), 'the Terminals check is in the state');
    assert.ok(text.includes('pty.node was not built for this machine'), 'with the cause');
    assert.ok(text.includes('npm rebuild'), 'and the fix');
  });
});
