import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { MachineWatch, outsideApps } from '../src/capacity.ts';
import { parseMeminfo, parseProcStat, processSampler, systemProcesses } from '../src/platform/load.ts';
import type { Runner } from '../src/run.ts';
import { result, scratch } from './helpers.ts';

const GiB = 2 ** 30;

/**
 * One line of /proc/<pid>/stat (proc_pid_stat(5)): pid, (comm), state, ppid, then pgrp … and utime
 * (field 14) and stime (15) in clock ticks, starttime (22). Written by hand from the man page.
 */
function statLine(p: { pid: number; comm: string; ppid: number; utime: number; stime: number; start: number }): string {
  return `${p.pid} (${p.comm}) S ${p.ppid} ${p.pid} ${p.pid} 0 -1 4194560 81256 0 0 0 ${p.utime} ${p.stime} 0 0 20 0 12 0 ${p.start} 2000000000 50000 18446744073709551615 1 1 0 0 0 0 0 4096 0 0 0 0 17 3 0 0 0 0 0`;
}

type Proc = { pid: number; comm: string; ppid: number; utime: number; stime: number; start: number };

/** Writes `processes` as /proc/<pid>/stat under `root`, replacing what was there. */
function writeProc(root: string, processes: Proc[]): void {
  for (const name of ['1', '2', '700', '701', '800', '900', '901', '950', '960', '500', '501']) rmSync(path.join(root, name), { recursive: true, force: true });
  for (const p of processes) {
    mkdirSync(path.join(root, String(p.pid)), { recursive: true });
    writeFileSync(path.join(root, String(p.pid), 'stat'), `${statLine(p)}\n`);
  }
}

describe('/proc/<pid>/stat', () => {
  it('reads pid, ppid, the CPU ticks and the start, with spaces and parentheses in the name', () => {
    assert.deepEqual(parseProcStat(statLine({ pid: 2345, comm: 'Web Content', ppid: 2300, utime: 1500, stime: 300, start: 123456 })), {
      pid: 2345,
      ppid: 2300,
      command: 'Web Content',
      ticks: 1800,
      start: 123456,
    });
    assert.equal(parseProcStat(statLine({ pid: 7, comm: 'tmux: (server)', ppid: 1, utime: 1, stime: 1, start: 9 }))?.command, 'tmux: (server)');
    assert.equal(parseProcStat('garbage'), null);
    assert.equal(parseProcStat(''), null);
  });
});

describe('/proc/meminfo', () => {
  it('reads MemTotal and MemAvailable, in kB', () => {
    const text = 'MemTotal:       16384000 kB\nMemFree:          512000 kB\nMemAvailable:    4096000 kB\nBuffers:          100000 kB\n';
    assert.deepEqual(parseMeminfo(text), { totalBytes: 16384000 * 1024, availableBytes: 4096000 * 1024 });
    assert.equal(parseMeminfo('MemTotal: 16384000 kB\nMemFree: 1 kB\n'), null, 'a kernel before 3.14 has no MemAvailable');
  });
});

describe('the processes the system keeps busy', () => {
  it('names the Linux desktop and init on Linux, and keeps the Mac’s names on a Mac', () => {
    for (const name of ['Xorg', 'Xwayland', 'gnome-shell', 'kwin_wayland', 'kwin_x11', 'systemd']) assert.ok(systemProcesses('linux').has(name), name);
    assert.deepEqual([...systemProcesses('darwin')].sort(), ['WindowServer', 'kernel_task']);
  });

  it('leaves them out of the apps on Linux', () => {
    const rows = [
      { pid: 900, ppid: 1, cpu: 150, command: 'gnome-shell' },
      { pid: 901, ppid: 900, cpu: 120, command: 'Xwayland' },
      { pid: 950, ppid: 1, cpu: 230, command: 'java' },
    ];
    assert.deepEqual(Object.fromEntries(outsideApps(rows, 500, systemProcesses('linux'))), { java: 2.3 });
    assert.deepEqual(Object.fromEntries(outsideApps(rows, 500)), { 'gnome-shell': 1.5, Xwayland: 1.2, java: 2.3 }, 'a Mac knows none of them');
  });
});

describe('CPU per process on Linux', () => {
  it('is the ticks used between two readings, not ps’s average over the process’s life', async () => {
    const root = scratch(null, 'proc');
    let now = 1_000_000;
    const ran: string[] = [];
    const run: Runner = async (command) => (ran.push(command), result({ code: 1 }));
    const sampler = processSampler('linux', { run, timeoutMs: 1000, procRoot: root, now: () => now });
    // A daemon that ran hard all morning and is idle now; a game that just started.
    writeProc(root, [
      { pid: 700, comm: 'daemon', ppid: 1, utime: 2_000_000, stime: 100_000, start: 10 },
      { pid: 800, comm: 'game', ppid: 1, utime: 0, stime: 0, start: 5_000 },
    ]);
    const first = await sampler.sample();
    assert.deepEqual(first?.map((r) => [r.command, r.cpu]), [['daemon', 0], ['game', 0]], 'no span yet: nothing counts');
    now += 5_000;
    // 5 s later, at 100 ticks a second: the game used 1000 ticks (2 cores), the daemon 5 (1%).
    writeProc(root, [
      { pid: 700, comm: 'daemon', ppid: 1, utime: 2_000_005, stime: 100_000, start: 10 },
      { pid: 800, comm: 'game', ppid: 1, utime: 900, stime: 100, start: 5_000 },
    ]);
    const second = await sampler.sample();
    assert.deepEqual(second?.map((r) => [r.pid, r.ppid, r.command, r.cpu]), [[700, 1, 'daemon', 1], [800, 1, 'game', 200]]);
    assert.deepEqual(ran, [], 'no ps');
  });

  it('starts a process that took a used pid from nothing, and leaves out the kernel’s threads', async () => {
    const root = scratch(null, 'proc');
    let now = 0;
    const sampler = processSampler('linux', { run: async () => result({ code: 1 }), timeoutMs: 1000, procRoot: root, now: () => now });
    writeProc(root, [
      { pid: 2, comm: 'kthreadd', ppid: 0, utime: 0, stime: 0, start: 1 },
      { pid: 960, comm: 'kworker/u8:3', ppid: 2, utime: 0, stime: 0, start: 2 },
      { pid: 800, comm: 'old', ppid: 1, utime: 100, stime: 0, start: 50 },
    ]);
    await sampler.sample();
    now += 1_000;
    writeProc(root, [
      { pid: 2, comm: 'kthreadd', ppid: 0, utime: 0, stime: 0, start: 1 },
      { pid: 960, comm: 'kworker/u8:3', ppid: 2, utime: 300, stime: 0, start: 2 },
      { pid: 800, comm: 'new', ppid: 1, utime: 9_000, stime: 0, start: 99_999 },
    ]);
    assert.deepEqual((await sampler.sample())?.map((r) => [r.command, r.cpu]), [['new', 0]]);
  });

  it('gives no rows when /proc cannot be read', async () => {
    const sampler = processSampler('linux', { run: async () => result({ code: 1 }), timeoutMs: 1000, procRoot: path.join(scratch(null, 'proc'), 'none'), now: () => 0 });
    assert.equal(await sampler.sample(), null);
  });

  it('asks ps on a Mac, as before', async () => {
    const calls: Array<{ command: string; args: string[]; env: unknown }> = [];
    const run: Runner = async (command, args, options) => (calls.push({ command, args, env: options.env }), result({ stdout: '  1  0  2.5 /sbin/launchd\n' }));
    const rows = await processSampler('darwin', { run, timeoutMs: 1000, procRoot: '/nowhere', now: () => 0 }).sample();
    assert.deepEqual(rows, [{ pid: 1, ppid: 0, cpu: 2.5, command: '/sbin/launchd' }]);
    assert.deepEqual(calls, [{ command: 'ps', args: ['-A', '-o', 'pid=,ppid=,pcpu=,comm='], env: { LC_ALL: 'C' } }]);
  });
});

describe('MachineWatch on Linux', () => {
  function linuxWatch(root: string) {
    const ran: string[] = [];
    let now = 0;
    const run: Runner = async (command) => (ran.push(command), result({ code: 1 }));
    const machine = new MachineWatch({
      run,
      timeoutMs: 1000,
      platform: 'linux',
      selfPid: 500,
      cores: () => 8,
      loadavg: () => [1, 1, 1],
      totalmem: () => 24 * GiB,
      freemem: () => 6 * GiB,
      now: () => now,
      procRoot: root,
    });
    /** Reads 5 s after the reading before. */
    const read = () => ((now += 5_000), machine.read());
    return { machine, ran, read };
  }

  it('counts an app heavy after a core or more in two readings in a row, from /proc, and names it by its program', async () => {
    const root = scratch(null, 'proc');
    const { read, ran } = linuxWatch(root);
    const at = (game: number, daemon: number, shell: number, ours: number) => [
      { pid: 500, comm: 'node', ppid: 1, utime: 0, stime: 0, start: 1 },
      { pid: 501, comm: 'git', ppid: 500, utime: ours, stime: 0, start: 2 },
      { pid: 700, comm: 'daemon', ppid: 1, utime: 5_000_000 + daemon, stime: 0, start: 3 },
      { pid: 800, comm: 'java', ppid: 1, utime: game, stime: 0, start: 4 },
      { pid: 900, comm: 'gnome-shell', ppid: 1, utime: shell, stime: 0, start: 5 },
    ];
    writeProc(root, at(0, 0, 0, 0));
    assert.deepEqual((await read()).heavy, []);
    // Each reading is 5 s on: 1000 ticks is 2 cores. Bulbboard's own git and the desktop shell are no app.
    writeProc(root, at(1_000, 0, 1_000, 1_000));
    assert.deepEqual((await read()).heavy, [], 'one reading is not "for a while"');
    writeProc(root, at(2_000, 0, 2_000, 2_000));
    assert.deepEqual((await read()).heavy, [{ name: 'java', cores: 2 }]);
    assert.ok(!ran.includes('ps'), 'ps’s %CPU on Linux is the average over the process’s life');
    assert.ok(!ran.includes('sysctl'));
  });

  it('reads memory from /proc/meminfo’s MemAvailable, and from Node when it cannot', async () => {
    const root = scratch(null, 'proc');
    writeFileSync(path.join(root, 'meminfo'), 'MemTotal:       16384000 kB\nMemFree:          512000 kB\nMemAvailable:    8192000 kB\n');
    assert.deepEqual((await linuxWatch(root).machine.read()).memory, { totalBytes: 16384000 * 1024, freePercent: 50, pressure: null });
    const none = scratch(null, 'proc');
    assert.deepEqual((await linuxWatch(none).machine.read()).memory, { totalBytes: 24 * GiB, freePercent: 25, pressure: null });
  });
});
