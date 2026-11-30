// Keep awake on Linux: the platform layer's systemd-inhibit command (src/platform/linux.ts) and KeepAwake
// driving it. Everything is a fake: the platform gets a fake file system view and the spawner only writes
// down what it was asked to start. Nothing here starts a real systemd-inhibit or sleep.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { KeepAwake, MAX_RESTARTS } from '../src/keepAwake.ts';
import { platformFor } from '../src/platform/index.ts';
import type { Daemon, DaemonSpawner } from '../src/run.ts';
import { fakeMachine } from './platform-helpers.ts';

const INHIBIT = '/usr/bin/systemd-inhibit';
const SYSTEMD = ['/run/systemd/system', INHIBIT, '/usr/bin/sh'];

const linuxHold = (paths: string[] = SYSTEMD, env: NodeJS.ProcessEnv = {}) => {
  const { deps } = fakeMachine({ paths, env: { PATH: '/nowhere', ...env } });
  return platformFor('linux', deps).keepAwake;
};

describe('linux keep awake: the platform layer', () => {
  it('holds sleep and idle with a block lock, by absolute path, on a child that ends with the server', () => {
    const hold = linuxHold();
    assert.equal(hold.unavailable, null);
    assert.equal(hold.tool, 'systemd-inhibit');
    const { file, args } = hold.command(4242);
    assert.equal(file, INHIBIT, 'found in /usr/bin, not on PATH (which is /nowhere here)');
    assert.deepEqual(args.slice(0, 4), ['--what=sleep:idle', '--who=Bulbboard', '--why=Bulbboard keeps this computer awake while sessions work', '--mode=block']);
    assert.equal(args[4], '/usr/bin/sh', 'the child is found by absolute path too');
    assert.deepEqual(args.slice(5, 7), ['-c', 'while kill -0 "$1" 2>/dev/null; do sleep 1; done']);
    assert.deepEqual(args.slice(7), ['sh', '4242'], 'the server pid is data, not part of the script');
  });

  it('takes /bin when /usr/bin has no systemd-inhibit', () => {
    const hold = linuxHold(['/run/systemd/system', '/bin/systemd-inhibit', '/bin/sh']);
    assert.equal(hold.command(1).file, '/bin/systemd-inhibit');
  });

  it('is unavailable, with the reason, when systemd-inhibit is missing', () => {
    const hold = linuxHold(['/run/systemd/system', '/usr/bin/sh']);
    assert.match(hold.unavailable ?? '', /systemd-inhibit was not found in \/usr\/bin or \/bin/);
    assert.throws(() => hold.command(1), /not available/);
    const onPathOnly = fakeMachine({ paths: ['/run/systemd/system', '/usr/bin/sh'], programs: { 'systemd-inhibit': '/opt/x/systemd-inhibit' } });
    assert.notEqual(platformFor('linux', onPathOnly.deps).keepAwake.unavailable, null, 'a copy on PATH does not count');
  });

  it('is unavailable without a running systemd (a container, another init)', () => {
    assert.match(linuxHold([INHIBIT, '/usr/bin/sh']).unavailable ?? '', /needs systemd.*does not run here/);
  });

  it('is unavailable under WSL, and says sleep is governed by Windows', () => {
    for (const env of [{ WSL_DISTRO_NAME: 'Ubuntu' }, { WSL_DISTRO_NAME: '' }]) {
      const texts = env.WSL_DISTRO_NAME === '' ? { '/proc/version': 'Linux version 5.15-microsoft-standard-WSL2' } : undefined;
      const { deps } = fakeMachine({ paths: SYSTEMD, env: { PATH: '/nowhere', ...env }, texts });
      assert.match(platformFor('linux', deps).keepAwake.unavailable ?? '', /Under WSL, sleep is governed by Windows/, 'even with systemd and systemd-inhibit there');
    }
  });

  it('stays unavailable, honestly, on Windows', () => {
    assert.match(platformFor('win32', fakeMachine().deps).keepAwake.unavailable ?? '', /not available on Windows yet/);
  });
});

interface FakeChild extends Daemon {
  file: string;
  args: string[];
  stopped: boolean;
  end(result?: { code: number | null; spawnError: string | null }): void;
}

/** A spawner that starts nothing: it records the command and lets the test end the "process". */
function fakeSpawner() {
  const spawned: FakeChild[] = [];
  const spawn: DaemonSpawner = (file, args) => {
    let end!: FakeChild['end'];
    const exited = new Promise<{ code: number | null; spawnError: string | null }>((resolve) => {
      end = (result = { code: 0, spawnError: null }) => resolve(result);
    });
    const child: FakeChild = {
      pid: 9000 + spawned.length,
      file,
      args,
      stopped: false,
      exited,
      end: (result) => end(result),
      stop: () => {
        child.stopped = true;
        end({ code: null, spawnError: null });
      },
    };
    spawned.push(child);
    return child;
  };
  return { spawn, spawned, running: () => spawned.filter((c) => !c.stopped) };
}

describe('linux keep awake: KeepAwake with the Linux holder', () => {
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const setup = (hold = linuxHold(), options: { maxRestarts?: number } = {}) => {
    let now = 1_000_000;
    const fake = fakeSpawner();
    const logged: string[] = [];
    const keeper = new KeepAwake({ spawn: fake.spawn, hold, pid: 4242, now: () => now, log: (l) => logged.push(l), ...options });
    return { ...fake, keeper, logged, tick: (ms: number) => (now += ms) };
  };

  it('turned on: starts one systemd-inhibit for this server and says it runs', () => {
    const { keeper, spawned } = setup();
    const status = keeper.update('always', null, null);
    assert.equal(status.running, true);
    assert.equal(status.problem, null);
    assert.equal(spawned.length, 1);
    assert.equal(spawned[0]!.file, INHIBIT);
    assert.deepEqual(spawned[0]!.args.slice(-2), ['sh', '4242']);
    keeper.update('always', null, null);
    assert.equal(spawned.length, 1, 'still one');
  });

  it('turned off: stops the inhibitor', () => {
    const { keeper, spawned, running } = setup();
    keeper.update('always', null, null);
    const off = keeper.update('off', null, null);
    assert.equal(off.running, false);
    assert.equal(spawned[0]!.stopped, true);
    assert.deepEqual(running(), []);
  });

  it('server stop: stops the inhibitor and starts no new one', () => {
    const { keeper, running } = setup();
    keeper.update('always', null, null);
    keeper.stop();
    assert.deepEqual(running(), []);
    assert.equal(keeper.update('always', null, null).running, false);
    assert.deepEqual(running(), []);
  });

  it('missing binary: never shows on, starts nothing, says why, logs it once', () => {
    const { keeper, spawned, logged } = setup(linuxHold(['/run/systemd/system', '/usr/bin/sh']));
    const status = keeper.update('always', null, null);
    keeper.update('always', null, null);
    assert.equal(status.running, false);
    assert.match(status.problem ?? '', /systemd-inhibit was not found/);
    assert.equal(spawned.length, 0);
    assert.equal(logged.length, 1);
  });

  it('child dies: not shown as on, restarted after the pause, and the problem names systemd-inhibit', async () => {
    const { keeper, spawned, tick } = setup();
    keeper.update('always', null, null);
    spawned[0]!.end({ code: 1, spawnError: null });
    await settle();
    const down = keeper.update('always', null, null);
    assert.equal(down.running, false, 'nothing holds the inhibitor now');
    assert.match(down.problem ?? '', /^systemd-inhibit exited with code 1\. Bulbboard tries again in 60 s\.$/);
    assert.equal(spawned.length, 1);
    tick(60_000);
    assert.equal(keeper.update('always', null, null).running, true);
    assert.equal(spawned.length, 2);
  });

  it('child keeps dying: gives up after the limit, until it is turned off and on', async () => {
    const { keeper, spawned, tick, logged } = setup();
    for (let i = 0; i < MAX_RESTARTS + 1; i++) {
      keeper.update('always', null, null);
      spawned.at(-1)!.end({ code: 1, spawnError: null });
      await settle();
      tick(60_000);
    }
    assert.equal(spawned.length, MAX_RESTARTS + 1, 'the first start and MAX_RESTARTS restarts');
    const stuck = keeper.update('always', null, null);
    assert.equal(spawned.length, MAX_RESTARTS + 1, 'no more');
    assert.equal(stuck.running, false);
    assert.match(stuck.problem ?? '', /gives up; turn Keep awake off and on/);
    assert.match(logged.at(-1) ?? '', /gives up/);

    keeper.update('off', null, null);
    assert.equal(keeper.update('always', null, null).running, true, 'off and on starts it again');
  });

  it('one that held for a while before it died does not count towards the limit', async () => {
    const { keeper, spawned, tick } = setup(linuxHold(), { maxRestarts: 1 });
    for (let i = 0; i < 4; i++) {
      keeper.update('always', null, null);
      tick(120_000);
      spawned.at(-1)!.end({ code: 1, spawnError: null });
      await settle();
      tick(60_000);
    }
    assert.equal(keeper.update('always', null, null).running, true, 'still restarting: each one held for two minutes');
    assert.equal(spawned.length, 5);
  });
});
