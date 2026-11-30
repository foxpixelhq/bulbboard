// BuildWatch for a Homebrew install: it reads the saved path's package.json (the opt
// link), not `root` (a Cellar that brew removes), and says once when root is gone. With the updater wired
// the way src/main.ts wires them, a removed root restarts Bulbboard by itself.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { BuildWatch } from '../src/build.ts';
import type { InstallInfo } from '../src/installKind.ts';
import type { Runner } from '../src/run.ts';
import { Updater } from '../src/updates.ts';
import { result, scratch } from './helpers.ts';

/** No git repo anywhere: a Homebrew install is a folder of files. */
const noGit: Runner = async () => result({ code: 128, stderr: 'fatal: not a git repository' });

function brewLayout(version = '1.2.0') {
  const prefix = scratch(null, 'brew-build');
  const root = path.join(prefix, 'Cellar', 'bulbboard', version, 'libexec', 'lib', 'node_modules', 'bulbboard');
  const stableRoot = path.join(prefix, 'opt', 'bulbboard', 'libexec', 'lib', 'node_modules', 'bulbboard');
  for (const dir of [root, stableRoot]) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'bulbboard', version }));
  }
  /** `brew upgrade`: the opt path now leads to the new version, and the old Cellar is gone. */
  const upgrade = (to: string, { removeOld = true } = {}) => {
    writeFileSync(path.join(stableRoot, 'package.json'), JSON.stringify({ name: 'bulbboard', version: to, more: 'a different size' }));
    if (removeOld) rmSync(path.join(prefix, 'Cellar'), { recursive: true, force: true });
  };
  return { prefix, root, stableRoot, upgrade };
}

describe('BuildWatch of a Homebrew install', () => {
  it('reads the saved path, not root: after the Cellar is gone the disk still says the new version', async () => {
    const { root, stableRoot, upgrade } = brewLayout();
    const watch = new BuildWatch({ root, stableRoot, run: noGit });
    await watch.start();
    watch.stop();
    assert.equal(watch.running.version, '1.2.0');
    upgrade('1.3.0');
    await watch.check();
    const view = watch.view();
    assert.equal(view.disk.version, '1.3.0');
    assert.equal(view.running.version, '1.2.0', 'what this server runs does not change');
    assert.notEqual(view.staleSince, null, 'the bar for "Restart to update" has its reason');
  });

  it('with root still there and a newer version on disk it only marks the build stale (the bar), no callback', async () => {
    const { root, stableRoot, upgrade } = brewLayout();
    let gone = 0;
    const watch = new BuildWatch({ root, stableRoot, run: noGit, onRootGone: () => void gone++ });
    await watch.start();
    watch.stop();
    upgrade('1.3.0', { removeOld: false });
    await watch.check();
    assert.notEqual(watch.view().staleSince, null);
    assert.equal(gone, 0, 'HOMEBREW_NO_INSTALL_CLEANUP keeps the old folder: today\'s bar, no automatic restart');
  });

  it('says once that root is gone, when the saved path has the files', async () => {
    const { root, stableRoot, upgrade } = brewLayout();
    let gone = 0;
    const watch = new BuildWatch({ root, stableRoot, run: noGit, onRootGone: () => void gone++ });
    await watch.start();
    watch.stop();
    await watch.check();
    assert.equal(gone, 0, 'root is there');
    upgrade('1.3.0');
    await watch.check();
    await watch.check();
    assert.equal(gone, 1, 'once, not at every look');
  });

  it('waits while the saved path has no package.json yet (a half-done upgrade)', async () => {
    const { root, stableRoot, prefix } = brewLayout();
    let gone = 0;
    const watch = new BuildWatch({ root, stableRoot, run: noGit, onRootGone: () => void gone++ });
    await watch.start();
    watch.stop();
    rmSync(path.join(prefix, 'Cellar'), { recursive: true, force: true });
    rmSync(path.join(stableRoot, 'package.json'));
    await watch.check();
    assert.equal(gone, 0);
    writeFileSync(path.join(stableRoot, 'package.json'), JSON.stringify({ name: 'bulbboard', version: '1.3.0' }));
    await watch.check();
    assert.equal(gone, 1, 'as soon as the new files are there');
  });

  it('npm and a clone keep root and the saved path the same: a vanishing root is no signal (npm replaces files in place)', async () => {
    const dir = scratch(null, 'npm-build');
    writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'bulbboard', version: '1.2.0' }));
    let gone = 0;
    const watch = new BuildWatch({ root: dir, run: noGit, onRootGone: () => void gone++ });
    await watch.start();
    watch.stop();
    rmSync(dir, { recursive: true, force: true });
    await watch.check();
    assert.equal(gone, 0);
  });
});

describe('a removed root restarts Bulbboard (the wiring of src/main.ts)', () => {
  it('saves the tabs, then asks the login item to restart', async () => {
    const { root, stableRoot, upgrade } = brewLayout();
    const calls: string[] = [];
    const install: InstallInfo = { kind: 'homebrew', root, stableRoot, node: null, script: null };
    const launchctl: Runner = async (command, args) => {
      if (command === 'launchctl') return result({ stdout: 'gui/501/com.bulbboard.server = {\n\tstate = running\n\tpid = 7\n}\n' });
      return noGit(command, args, { timeoutMs: 1 });
    };
    const updater = new Updater({
      root,
      install,
      current: '1.2.0',
      run: launchctl,
      cacheFile: path.join(scratch(null, 'cache'), 'updates.json'),
      recordFile: path.join(scratch(null, 'record'), 'last-update.json'),
      uid: 501,
      pid: 7,
      os: 'darwin',
      startedAt: 1,
      saveTabs: async () => void calls.push('save tabs'),
      tabsRestored: () => true,
      detach: (command, args) => void calls.push(`detach ${command} ${args.join(' ')}`),
      log: () => {},
      freezePage: async () => {},
      thawPage: () => {},
      restartDelayMs: 0,
    });
    const watch = new BuildWatch({ root, stableRoot, run: noGit, onRootGone: () => void updater.restartAfterUpgrade() });
    await watch.start();
    watch.stop();
    upgrade('1.3.0');
    await watch.check();
    await updater.settled();
    assert.deepEqual(calls, ['save tabs', 'detach launchctl kickstart -k gui/501/com.bulbboard.server']);
    assert.equal(updater.view().progress?.to, '1.3.0');
  });
});
