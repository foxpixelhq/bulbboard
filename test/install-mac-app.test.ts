// The Mac app from setup, and Start at login when the server runs under launchd.
// Every test has a home of its own and a recorder for launchctl, swiftc and the build: nothing here
// touches the user's ~/Applications, LaunchAgents or running server.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { type InstallContext, launchAgentPlist, planInstall, planRemove } from '../src/install.ts';
import { appBundle, appState, sourceHash } from '../src/macApp.ts';
import { scratch } from './helpers.ts';

const projectRoot = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const NODE = '/Users/ada/.nvm/versions/node/v24.3.0/bin/node';
const LOGIN_ONLY = { login: true, statusLine: false, skill: false, cli: false, guardrails: false };
const APP_ONLY = { login: false, statusLine: false, skill: false, cli: false, guardrails: false, app: true };
const SERVICE = 'gui/501/com.bulbboard.server';

type Exec = InstallContext['exec'];

function context(extra: Partial<InstallContext> = {}, withSwiftc = false) {
  const home = scratch(null, 'install-app');
  const bin = path.join(home, 'bin');
  mkdirSync(bin, { recursive: true });
  if (withSwiftc) {
    // A fake compiler: only its presence on PATH matters to the plan; the build itself goes through the recorder.
    writeFileSync(path.join(bin, 'swiftc'), '#!/bin/sh\nexit 0\n');
    chmodSync(path.join(bin, 'swiftc'), 0o755);
  }
  const calls: string[][] = [];
  const ctx: InstallContext = {
    home,
    projectRoot,
    env: { BULBBOARD_HOME: path.join(home, '.config', 'bulbboard'), PATH: `${bin}:/nonexistent` },
    gitName: null,
    exec: async (command, args) => {
      if (command !== 'xattr') calls.push([command, ...args]);
      return { code: 0, stdout: '', stderr: '' };
    },
    portBusy: async () => false,
    uid: 501,
    node: NODE,
    os: 'darwin', // the LaunchAgent and app steps are macOS's, on whatever machine the tests run
    ...extra,
  };
  return { ctx, home, calls };
}

/** A launchctl and lsof that behave as launchd does: the job runs with `pid` until it is booted out. */
function launchd(pid: number, listener: number | null = pid) {
  const state = { loaded: true };
  const calls: string[][] = [];
  const exec: Exec = async (command, args) => {
    if (command === 'xattr') return { code: 0, stdout: '', stderr: '' };
    calls.push([command, ...args]);
    if (command === 'launchctl' && args[0] === 'print') {
      return args[1] === SERVICE && state.loaded
        ? { code: 0, stdout: `${SERVICE} = {\n\tstate = running\n\tpid = ${pid}\n}\n`, stderr: '' }
        : { code: 113, stdout: '', stderr: 'Could not find service' };
    }
    if (command === 'launchctl' && args[0] === 'bootout' && args[1] === SERVICE) state.loaded = false;
    if (command === 'launchctl' && args[0] === 'bootstrap') state.loaded = true;
    if (command.endsWith('lsof')) return { code: listener === null ? 1 : 0, stdout: listener === null ? '' : `${listener}\n`, stderr: '' };
    return { code: 0, stdout: '', stderr: '' };
  };
  return { exec, calls, state };
}

const loginStep = async (ctx: InstallContext, restartLogin: boolean) => {
  const step = (await planInstall(ctx, { ...LOGIN_ONLY, restartLogin })).find((s) => s.id === 'login')!;
  assert.ok(step, 'the plan has a Start at login step');
  return step;
};

describe('Start at login when the server runs as the login item (finding 20261115-173500)', () => {
  it('replaces its own launchd job: bootout, the new plist, bootstrap, and says so', async () => {
    const fake = launchd(4242);
    const { ctx, home } = context({ portBusy: async () => true, exec: fake.exec });
    const step = await loginStep(ctx, true);
    assert.match(step.detail, /Port 4747 is held by Bulbboard's own login item \(pid 4242\)/);
    assert.match(step.detail, /stops it and starts it again/);
    assert.doesNotMatch(step.detail, /npm start/, 'it is not the npm start server');
    await step.apply!();
    const launchctl = fake.calls.filter((c) => c[0] === 'launchctl' && c[1] !== 'print').map((c) => c.join(' '));
    assert.deepEqual(launchctl, [`launchctl bootout ${SERVICE}`, `launchctl bootstrap gui/501 ${path.join(home, 'Library', 'LaunchAgents', 'com.bulbboard.server.plist')}`]);
    assert.equal(readFileSync(path.join(home, 'Library', 'LaunchAgents', 'com.bulbboard.server.plist'), 'utf8'), launchAgentPlist(ctx));
    assert.equal(fake.state.loaded, true, 'Bulbboard is up again');
  });

  it('only writes the plist from the page, whose server is that job: a bootout there would cut off the page', async () => {
    const fake = launchd(4242);
    const { ctx, home } = context({ portBusy: async () => true, exec: fake.exec });
    const step = await loginStep(ctx, false);
    assert.match(step.detail, /own login item/);
    assert.match(step.detail, /keeps running/);
    await step.apply!();
    assert.deepEqual(fake.calls.filter((c) => c[0] === 'launchctl' && c[1] !== 'print'), [], 'no bootout, no bootstrap');
    assert.ok(existsSync(path.join(home, 'Library', 'LaunchAgents', 'com.bulbboard.server.plist')));
  });

  it('leaves a server of another process alone: written, not started, and the way to start it says npm start', async () => {
    for (const fake of [launchd(4242, 9999), launchd(4242, null)]) {
      const { ctx } = context({ portBusy: async () => true, exec: fake.exec });
      const step = await loginStep(ctx, true);
      assert.match(step.detail, /Port 4747 is in use \(npm start\?\)/);
      await step.apply!();
      assert.deepEqual(fake.calls.filter((c) => c[0] === 'launchctl' && ['bootout', 'bootstrap'].includes(c[1]!)), [], 'launchd was not touched');
    }
    // A job that is not loaded at all: the port is someone else's.
    const fake = launchd(4242);
    fake.state.loaded = false;
    const { ctx } = context({ portBusy: async () => true, exec: fake.exec });
    assert.match((await loginStep(ctx, true)).detail, /npm start/);
  });
});

describe('the Mac app step of setup', () => {
  it('without swiftc on darwin is skipped, with the advice', async () => {
    const { ctx } = context();
    const step = (await planInstall(ctx, APP_ONLY)).find((s) => s.id === 'app')!;
    assert.equal(step.label, 'Mac app');
    assert.equal(step.apply, undefined);
    assert.match(step.detail, /^Skipped: The Xcode Command Line Tools are not installed, so the Bulbboard app cannot be built\. Install the command line tools \(xcode-select --install\)/);
  });

  it('with a swiftc builds into ~/Applications through mac/build-app.sh, and only with a stable root', async () => {
    const { ctx, home, calls } = context({}, true);
    const step = (await planInstall(ctx, APP_ONLY)).find((s) => s.id === 'app')!;
    assert.ok(step.apply, step.detail);
    assert.match(step.detail, new RegExp(`Build ${path.join(home, 'Applications', 'Bulbboard.app').replaceAll('.', '\\.')} `));
    assert.deepEqual(calls, [], 'planning builds nothing');
    await step.apply();
    assert.deepEqual(calls, [['/bin/sh', path.join(projectRoot, 'mac', 'build-app.sh'), '--out', path.join(home, 'Applications'), '--root', projectRoot]]);
    assert.equal(existsSync(path.join(home, 'Applications')), false, 'the recorder built nothing, and nothing outside this home was written');
  });

  it('is not planned unless setup asks for it, and not on Linux', async () => {
    const { ctx } = context({}, true);
    assert.equal((await planInstall(ctx, { ...APP_ONLY, app: false })).some((s) => s.id === 'app'), false);
    assert.equal((await planInstall({ ...ctx, os: 'linux' }, APP_ONLY)).some((s) => s.id === 'app'), false);
  });

  it('is up to date when the app carries the hash of the source, and a rebuild when it does not', async () => {
    const { ctx, home } = context({}, true);
    const hash = (await sourceHash(projectRoot))!;
    const plist = (h: string | null) =>
      `<?xml version="1.0"?>\n<plist><dict>\n<key>BulbboardRoot</key><string>${projectRoot}</string>\n${h ? `<key>BulbboardAppSource</key>\n  <string>${h}</string>\n` : ''}</dict></plist>\n`;
    const bundle = appBundle(home);
    mkdirSync(path.join(bundle, 'Contents'), { recursive: true });
    writeFileSync(path.join(bundle, 'Contents', 'Info.plist'), plist(hash));
    const current = (await planInstall(ctx, APP_ONLY)).find((s) => s.id === 'app')!;
    assert.equal(current.apply, undefined);
    assert.match(current.detail, /is up to date/);

    writeFileSync(path.join(bundle, 'Contents', 'Info.plist'), plist('0'.repeat(64)));
    const stale = (await planInstall(ctx, APP_ONLY)).find((s) => s.id === 'app')!;
    assert.ok(stale.apply);
    assert.match(stale.detail, /^Rebuild /);
  });

  it('--remove takes the app away and keeps everything else', async () => {
    const { ctx, home } = context();
    assert.equal((await planRemove(ctx)).some((s) => s.id === 'app'), false, 'no app, no step');
    const bundle = appBundle(home);
    mkdirSync(path.join(bundle, 'Contents'), { recursive: true });
    writeFileSync(path.join(bundle, 'Contents', 'Info.plist'), '<plist/>');
    const other = path.join(home, 'Applications', 'Other.app');
    mkdirSync(other, { recursive: true });
    const step = (await planRemove(ctx)).find((s) => s.id === 'app')!;
    assert.match(step.detail, /^Remove .*Bulbboard\.app/);
    assert.ok(existsSync(bundle), 'planning removes nothing');
    await step.apply!();
    assert.equal(existsSync(bundle), false);
    assert.ok(existsSync(other), 'another app in ~/Applications stays');
  });
});

describe('appStale: the app against the source of the install', () => {
  const stamped = (home: string, hash: string | null) => {
    const bundle = appBundle(home);
    mkdirSync(path.join(bundle, 'Contents'), { recursive: true });
    writeFileSync(path.join(bundle, 'Contents', 'Info.plist'), `<plist><dict>${hash ? `<key>BulbboardAppSource</key><string>${hash}</string>` : ''}</dict></plist>`);
  };

  it('is false without an app, false when the hash is the file’s, true when it differs or the app has no stamp', async () => {
    const home = scratch(null, 'app-stale');
    assert.deepEqual(await appState(home, projectRoot), { installed: false, stale: false });
    stamped(home, (await sourceHash(projectRoot))!);
    assert.deepEqual(await appState(home, projectRoot), { installed: true, stale: false });
    stamped(home, 'a'.repeat(64));
    assert.deepEqual(await appState(home, projectRoot), { installed: true, stale: true });
    stamped(home, null);
    assert.deepEqual(await appState(home, projectRoot), { installed: true, stale: true }, 'built before the stamp: cannot say, so rebuild');
  });
});
