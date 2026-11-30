// How busy the machine's processes are, for "Adapt to the Mac" (src/capacity.ts): each process's CPU
// over the last few seconds, the processes the system itself keeps busy, and free memory. macOS asks
// ps, whose %CPU there is a decaying average over about a minute. On Linux ps's %CPU is the average
// over the process's whole life (ps(1), procps-ng), so a game that has run since the morning would
// never count and a build that just started would; Linux reads the CPU ticks in /proc/<pid>/stat
// instead and takes the difference between two readings. Windows is not here yet: ps, as before.
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import type { Runner } from '../run.ts';

export interface ProcessRow {
  pid: number;
  ppid: number;
  /** %CPU over the last while (100 is one core): ps's on macOS, the ticks since the reading before on Linux. */
  cpu: number;
  command: string;
}

/** `ps -A -o pid=,ppid=,pcpu=,comm=`; a decimal comma is read as a dot. */
export function parsePs(text: string): ProcessRow[] {
  const rows: ProcessRow[] = [];
  for (const line of text.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+(?:[.,]\d+)?)\s+(.+?)\s*$/.exec(line);
    if (!match) continue;
    rows.push({ pid: Number(match[1]), ppid: Number(match[2]), cpu: Number(match[3]!.replace(',', '.')), command: match[4]! });
  }
  return rows;
}

/**
 * Busy on their own account, not because of an app. macOS: kernel_task cools the Mac, WindowServer
 * draws the screen. Linux: the display servers (Xorg, Xwayland), the desktops' compositors (GNOME's
 * gnome-shell, KDE's kwin and plasmashell) and init (systemd); the kernel's own threads are left out
 * where they are read.
 */
const SYSTEM: Partial<Record<NodeJS.Platform, ReadonlySet<string>>> = {
  darwin: new Set(['kernel_task', 'WindowServer']),
  linux: new Set(['Xorg', 'X', 'Xwayland', 'gnome-shell', 'kwin_wayland', 'kwin_x11', 'plasmashell', 'systemd', 'systemd-journald']),
};

/** The names of the processes the system keeps busy on `os` (the Mac's where none are known). */
export function systemProcesses(os: NodeJS.Platform): ReadonlySet<string> {
  return SYSTEM[os] ?? SYSTEM.darwin!;
}

/** One process in /proc/<pid>/stat: its CPU ticks so far (user and system) and when it started, in ticks since boot. */
export interface ProcStat {
  pid: number;
  ppid: number;
  command: string;
  ticks: number;
  start: number;
}

/**
 * Reads /proc/<pid>/stat (proc_pid_stat(5)): pid, the name in parentheses (which may hold spaces and
 * parentheses itself, so it ends at the last ")"), then state, ppid … utime (field 14), stime (15) …
 * starttime (22).
 */
export function parseProcStat(text: string): ProcStat | null {
  const open = text.indexOf('(');
  const close = text.lastIndexOf(')');
  if (open < 1 || close < open) return null;
  const pid = Number(text.slice(0, open).trim());
  const rest = text.slice(close + 1).trim().split(/\s+/);
  // rest[0] is field 3 (state), so field n is rest[n - 3].
  const [ppid, utime, stime, start] = [rest[1], rest[11], rest[12], rest[19]].map((f) => (f !== undefined && /^\d+$/.test(f) ? Number(f) : Number.NaN));
  if (!Number.isInteger(pid) || [ppid, utime, stime, start].some((n) => Number.isNaN(n))) return null;
  return { pid, ppid: ppid!, command: text.slice(open + 1, close), ticks: utime! + stime!, start: start! };
}

/** MemTotal and MemAvailable from /proc/meminfo, in bytes; null without MemAvailable (kernels before 3.14). */
export function parseMeminfo(text: string): { totalBytes: number; availableBytes: number } | null {
  const kB = (name: string) => {
    const match = new RegExp(`^${name}:\\s+(\\d+)\\s+kB$`, 'm').exec(text);
    return match ? Number(match[1]) * 1024 : null;
  };
  const totalBytes = kB('MemTotal');
  const availableBytes = kB('MemAvailable');
  return totalBytes && availableBytes !== null ? { totalBytes, availableBytes } : null;
}

/** Linux: MemTotal and MemAvailable from <procRoot>/meminfo, or null when it cannot be read. */
export function readMeminfo(procRoot: string): { totalBytes: number; availableBytes: number } | null {
  try {
    return parseMeminfo(readFileSync(path.join(procRoot, 'meminfo'), 'utf8'));
  } catch {
    return null;
  }
}

export interface SamplerDeps {
  run: Runner;
  timeoutMs: number;
  /** Linux: where proc is mounted; tests pass a folder of their own. */
  procRoot: string;
  now: () => number;
}

/** Each process with its CPU over the last while, or null when they cannot be read. */
export interface ProcessSampler {
  sample(): Promise<ProcessRow[] | null>;
}

/**
 * Clock ticks a second in /proc (USER_HZ). The kernel reports 100 on x86 and ARM, whatever its own
 * tick rate; Node cannot ask sysconf(_SC_CLK_TCK).
 */
const TICKS_PER_SECOND = 100;

/** The kernel's threads: kthreadd (pid 2) and its children. */
const isKernelThread = (p: ProcStat) => p.pid === 2 || p.ppid === 2;

/** The processes on `os`: from /proc on Linux, from ps elsewhere. */
export function processSampler(os: NodeJS.Platform, deps: SamplerDeps): ProcessSampler {
  if (os === 'linux') return procSampler(deps);
  return {
    sample: () =>
      deps
        .run('ps', ['-A', '-o', 'pid=,ppid=,pcpu=,comm='], { timeoutMs: deps.timeoutMs, env: { LC_ALL: 'C' } })
        .then((r) => (r.code === 0 ? parsePs(r.stdout) : null)),
  };
}

/**
 * Linux: the ticks each process used since the reading before, per second, as %CPU. The first reading,
 * and a process the reading before did not see (or a new process that took a used pid, told apart by
 * its start), count 0: the time to measure over starts there.
 */
function procSampler(deps: SamplerDeps): ProcessSampler {
  let before: { at: number; ticks: Map<number, { start: number; ticks: number }> } | null = null;
  return {
    async sample() {
      let pids: string[];
      try {
        pids = readdirSync(deps.procRoot).filter((name) => /^\d+$/.test(name));
      } catch {
        return null;
      }
      const at = deps.now();
      const stats: ProcStat[] = [];
      for (const pid of pids) {
        let text: string;
        try {
          text = readFileSync(path.join(deps.procRoot, pid, 'stat'), 'utf8');
        } catch {
          continue; // Ended between the listing and the read.
        }
        const stat = parseProcStat(text);
        if (stat && !isKernelThread(stat)) stats.push(stat);
      }
      stats.sort((a, b) => a.pid - b.pid);
      const seconds = before ? (at - before.at) / 1000 : 0;
      const rows = stats.map((s) => {
        const last = before?.ticks.get(s.pid);
        const used = last && last.start === s.start && seconds > 0 ? Math.max(0, s.ticks - last.ticks) : 0;
        const cpu = used > 0 ? Math.round(((used * 100) / (TICKS_PER_SECOND * seconds)) * 10) / 10 : 0;
        return { pid: s.pid, ppid: s.ppid, cpu, command: s.command };
      });
      before = { at, ticks: new Map(stats.map((s) => [s.pid, { start: s.start, ticks: s.ticks }])) };
      return rows;
    },
  };
}
