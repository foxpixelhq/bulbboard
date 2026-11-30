import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { type CpuTimes, LOAD_PER_SESSION, MEMORY_PER_SESSION, type MachineReading, MachineWatch, appName, assess, outsideApps, parsePs } from '../src/capacity.ts';
import type { Runner } from '../src/run.ts';
import { result, scratch } from './helpers.ts';

const GiB = 2 ** 30;
const NOW = 1_800_000_000_000;
const policy = { busyLoadPercent: 100, minFreeMemoryPercent: 20 };

/** A 12-core Mac with 24 GB, mostly idle, read just now. */
const reading = (extra: Partial<MachineReading> = {}): MachineReading => ({
  at: NOW,
  cores: 12,
  load: 2,
  cpuBusyPercent: null,
  memory: { totalBytes: 24 * GiB, freePercent: 63, pressure: 'normal' },
  heavy: [],
  ...extra,
});

describe('assess: how many new background sessions the Mac takes now', () => {
  it('lets in as many as the load and memory leave room for, each new session counted as 2 cores and 1.5 GB', () => {
    assert.equal(LOAD_PER_SESSION, 2);
    assert.equal(MEMORY_PER_SESSION, 1.5 * GiB);
    // Load: (12 - 2) / 2 = 5. Memory: (63% - 20%) of 24 GB = 10.3 GB, / 1.5 = 6.
    assert.deepEqual(assess(reading(), policy, 6, NOW), { allowed: 5, summary: 'load 2.0 on 12 cores, 63% of memory free', limitedBy: 'load 2.0 on 12 cores' });
  });

  it('never lets in more than Trunks allows, and then names nothing as the limit', () => {
    assert.deepEqual(assess(reading(), policy, 3, NOW), { allowed: 3, summary: 'load 2.0 on 12 cores, 63% of memory free', limitedBy: null });
  });

  it('lets in none while the load is at the line, and says the load', () => {
    const room = assess(reading({ load: 11 }), policy, 6, NOW);
    assert.equal(room.allowed, 0);
    assert.equal(room.limitedBy, 'load 11.0 on 12 cores');
  });

  it('follows the busy line: at 50% a load of 5 leaves room for none on 12 cores', () => {
    assert.equal(assess(reading({ load: 5 }), { ...policy, busyLoadPercent: 50 }, 6, NOW).allowed, 0);
    assert.equal(assess(reading({ load: 5 }), policy, 6, NOW).allowed, 3);
  });

  // macOS counts processes waiting for the disk (iCloud, Spotlight) in the load: a load near 10 on a Mac whose
  // CPU is nearly idle held every start back for nothing.
  it('judges by the CPU’s busy share, not the load average: a load of 10 on an idle CPU leaves room', () => {
    const idle = assess(reading({ load: 10, cpuBusyPercent: 8 }), policy, 6, NOW);
    // (12 - 0.08 * 12) / 2 = 5.5, where a load of 10 would leave 1.
    assert.deepEqual(idle, { allowed: 5, summary: 'CPU 8% busy on 12 cores, 63% of memory free', limitedBy: 'CPU 8% busy on 12 cores' });
    assert.equal(assess(reading({ load: 10 }), policy, 6, NOW).allowed, 1, 'without a CPU reading the load stands in');
  });

  it('lets in none while the CPU is busy up to the line, and says the CPU share, not a load', () => {
    const room = assess(reading({ load: 1, cpuBusyPercent: 92 }), policy, 6, NOW);
    assert.equal(room.allowed, 0);
    assert.equal(room.limitedBy, 'CPU 92% busy on 12 cores');
    assert.equal(assess(reading({ load: 1, cpuBusyPercent: 40 }), { ...policy, busyLoadPercent: 40 }, 6, NOW).allowed, 0, 'the busy line is a CPU share too');
  });

  it('lets in none while less memory is free than Bulbboard keeps', () => {
    const room = assess(reading({ memory: { totalBytes: 24 * GiB, freePercent: 15, pressure: 'normal' } }), policy, 6, NOW);
    assert.deepEqual(room, { allowed: 0, summary: 'load 2.0 on 12 cores, 15% of memory free', limitedBy: '15% of memory free, Bulbboard keeps 20% free' });
  });

  it('lets in none while macOS reports memory pressure, whatever the free percentage says', () => {
    const room = assess(reading({ memory: { totalBytes: 24 * GiB, freePercent: 40, pressure: 'warn' } }), policy, 6, NOW);
    assert.equal(room.allowed, 0);
    assert.equal(room.limitedBy, 'macOS reports memory pressure');
  });

  it('keeps the cores a heavy app outside Bulbboard uses (a 3D renderer) free for it', () => {
    const room = assess(reading({ load: 6, heavy: [{ name: 'Blender', cores: 3.4 }] }), policy, 6, NOW);
    // (12 - 6 - 3.4) / 2 = 1.3, where the load alone would leave 3.
    assert.equal(room.allowed, 1);
    assert.equal(room.summary, 'load 6.0 on 12 cores, 63% of memory free, Blender uses 3.4 cores');
    assert.equal(room.limitedBy, 'load 6.0 on 12 cores, and Blender uses 3.4 cores');
  });

  it('names several heavy apps together', () => {
    const room = assess(reading({ load: 8, heavy: [{ name: 'Blender', cores: 3 }, { name: 'cloudd', cores: 1.2 }] }), policy, 6, NOW);
    assert.equal(room.allowed, 0);
    assert.equal(room.limitedBy, 'load 8.0 on 12 cores, and Blender and cloudd use 4.2 cores');
  });

  it('does not hold anything back without a reading, or with one older than two minutes: the ceiling still holds', () => {
    assert.deepEqual(assess(null, policy, 6, NOW), { allowed: 6, summary: 'no reading of the Mac yet', limitedBy: null });
    assert.equal(assess(reading({ load: 30, at: NOW - 3 * 60_000 }), policy, 6, NOW).allowed, 6);
  });

  it('leaves memory out when it could not be read', () => {
    const room = assess(reading({ memory: { totalBytes: 24 * GiB, freePercent: null, pressure: null } }), policy, 6, NOW);
    assert.equal(room.allowed, 5);
    assert.equal(room.summary, 'load 2.0 on 12 cores');
  });
});

/** ps -A -o pid=,ppid=,pcpu=,comm= on a Mac where Bulbboard (pid 500) and two sessions run beside a game. */
const PS = [
  '    1     0   0.0 /sbin/launchd',
  '  500     1   2.0 node',
  '  501   500 120,0 /usr/bin/git',
  '  600     1   1.0 claude bg-pty-host',
  '  601   600 310.5 node',
  '  602   601 150.0 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '  700     1  20.0 /Applications/Blender.app/Contents/MacOS/Blender-helper',
  '  701   700 340.0 /Applications/Blender.app/Contents/MacOS/Blender',
  '  800     1  60.0 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '  801   800  50.0 /Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Framework.framework/Helpers/Google Chrome Helper (Renderer).app/Contents/MacOS/Google Chrome Helper (Renderer)',
  '  900     1 200.0 kernel_task',
  '  901     1  95.0 /System/Library/PrivateFrameworks/SkyLight.framework/Resources/WindowServer',
  '  950     1  40.0 /System/Library/PrivateFrameworks/CloudKitDaemon.framework/Support/cloudd',
].join('\n');

describe('the processes outside Bulbboard and Claude Code', () => {
  it('reads ps, with a comma or a dot in the CPU column', () => {
    const rows = parsePs(PS);
    assert.equal(rows.length, 13);
    assert.deepEqual(rows[2], { pid: 501, ppid: 500, cpu: 120, command: '/usr/bin/git' });
    assert.equal(rows[10]!.command, 'kernel_task');
  });

  it('names an app by its bundle, else by the program', () => {
    assert.equal(appName('/Applications/Blender.app/Contents/MacOS/Blender'), 'Blender');
    assert.equal(appName('/Applications/Google Chrome.app/Contents/Frameworks/X.framework/Helpers/Google Chrome Helper.app/Contents/MacOS/Google Chrome Helper'), 'Google Chrome');
    assert.equal(appName('/System/Library/PrivateFrameworks/CloudKitDaemon.framework/Support/cloudd'), 'cloudd');
    assert.equal(appName('node'), 'node');
  });

  it('adds up each app in cores, leaving out Bulbboard, Claude Code and everything they started, kernel_task and WindowServer', () => {
    const apps = outsideApps(parsePs(PS), 500);
    assert.deepEqual(Object.fromEntries(apps), { Blender: 3.6, 'Google Chrome': 1.1, cloudd: 0.4 });
  });
});

describe('MachineWatch', () => {
  function watch(psOutputs: string[], sysctl = '63\n1\n', platform: NodeJS.Platform = 'darwin', cpu: () => CpuTimes = () => ({ busy: 0, idle: 0 })) {
    const calls: Array<{ command: string; args: string[] }> = [];
    let now = NOW;
    const run: Runner = async (command, args) => {
      calls.push({ command, args });
      if (command === 'sysctl') return result({ stdout: sysctl });
      return result({ stdout: psOutputs.length > 1 ? psOutputs.shift()! : psOutputs[0]! });
    };
    const machine = new MachineWatch({
      run,
      timeoutMs: 1000,
      platform,
      selfPid: 500,
      cores: () => 12,
      loadavg: () => [4.86, 5.9, 5.8],
      cpuTimes: () => cpu(),
      totalmem: () => 24 * GiB,
      freemem: () => 6 * GiB,
      now: () => (now += 20_000),
      // An empty /proc of its own: the platform 'linux' readings never read the machine's.
      procRoot: scratch(null, 'proc'),
    });
    return { machine, calls };
  }

  it('reads the load, the cores and memory as macOS counts it, with no special permission', async () => {
    const { machine, calls } = watch([PS]);
    const first = await machine.read();
    assert.equal(first.cores, 12);
    assert.equal(first.load, 4.86);
    assert.deepEqual(first.memory, { totalBytes: 24 * GiB, freePercent: 63, pressure: 'normal' });
    assert.deepEqual(calls.map((c) => c.command).sort(), ['ps', 'sysctl']);
  });

  it('reads the CPU’s busy share from the CPU times since the first reading, and nothing before there is a span', async () => {
    let times = { busy: 0, idle: 0 };
    const { machine } = watch([PS], '63\n1\n', 'darwin', () => times);
    // Taken when the watch was made: 0 ticks. 20 s later the CPU spent 30 ticks busy and 270 idle.
    times = { busy: 30, idle: 270 };
    assert.equal((await machine.read()).cpuBusyPercent, 10);
    times = { busy: 330, idle: 270 + 270 };
    // Over both spans (40 s): 330 busy of 870 ticks.
    assert.equal(Math.round((await machine.read()).cpuBusyPercent!), 38);
    assert.equal((await watch([PS], '63\n1\n', 'darwin', () => ({ busy: 0, idle: 0 })).machine.read()).cpuBusyPercent, null, 'no ticks passed');
  });

  it('has no CPU share where the CPU times cannot be read', async () => {
    const run: Runner = async (command) => (command === 'sysctl' ? result({ stdout: '63\n1\n' }) : result({ stdout: PS }));
    const machine = new MachineWatch({ run, timeoutMs: 1000, platform: 'darwin', selfPid: 1, cores: () => 8, loadavg: () => [9, 9, 9], totalmem: () => GiB, freemem: () => GiB });
    assert.equal((await machine.read()).cpuBusyPercent, null);
  });

  it('reads memory pressure as warn and critical', async () => {
    assert.equal((await watch([PS], '30\n2\n').machine.read()).memory.pressure, 'warn');
    assert.equal((await watch([PS], '8\n4\n').machine.read()).memory.pressure, 'critical');
  });

  it('counts an app as heavy only once it used a core or more in two readings in a row', async () => {
    const spike = PS.replace('  950     1  40.0', '  950     1 140.0');
    const { machine } = watch([PS, spike, PS]);
    assert.deepEqual((await machine.read()).heavy, [], 'one reading is not "for a while"');
    // Blender and Chrome stayed above a core; cloudd jumped for this reading only.
    assert.deepEqual((await machine.read()).heavy, [
      { name: 'Blender', cores: 3.6 },
      { name: 'Google Chrome', cores: 1.1 },
    ]);
    assert.deepEqual((await machine.read()).heavy.map((h) => h.name), ['Blender', 'Google Chrome']);
  });

  it('falls back to free memory as Node reports it off macOS, and to nothing when sysctl fails on a Mac', async () => {
    assert.deepEqual((await watch([PS], '', 'linux').machine.read()).memory, { totalBytes: 24 * GiB, freePercent: 25, pressure: null });
    assert.deepEqual((await watch([PS], 'garbage').machine.read()).memory, { totalBytes: 24 * GiB, freePercent: null, pressure: null });
  });

  for (const os of ['win32', 'freebsd'] as const) {
    it(`${os}, which has no reading of its own: Node's free memory, no sysctl, ps for the apps`, async () => {
      const { machine, calls } = watch([PS], '63\n1\n', os);
      const read = await machine.read();
      assert.deepEqual(read.memory, { totalBytes: 24 * GiB, freePercent: 25, pressure: null });
      assert.deepEqual(calls.map((c) => c.command), ['ps'], 'sysctl is a Mac and BSD tool: nothing asks it here');
      assert.equal(read.cores, 12);
      assert.equal(read.load, 4.86);
    });
  }

  it('still reads load and memory when ps fails', async () => {
    const run: Runner = async (command) => (command === 'sysctl' ? result({ stdout: '63\n1\n' }) : result({ code: 1, stderr: 'ps: no' }));
    const machine = new MachineWatch({ run, timeoutMs: 1000, platform: 'darwin', selfPid: 1, cores: () => 8, loadavg: () => [1, 1, 1], totalmem: () => GiB, freemem: () => GiB });
    const read = await machine.read();
    assert.equal(read.load, 1);
    assert.deepEqual(read.heavy, []);
  });
});
