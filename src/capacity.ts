import path from 'node:path';
import { type ProcessRow, type ProcessSampler, processSampler, readMeminfo, systemProcesses } from './platform/load.ts';
import type { Runner } from './run.ts';

export { type ProcessRow, parsePs } from './platform/load.ts';

/**
 * How much a new background session is counted as, until the Mac's readings show it: the cores and the
 * memory of a session that runs its tests and a Chrome now and then. A guess on purpose; the readings
 * correct it within minutes (src/control.ts counts a started session for RECENT_MS).
 */
export const LOAD_PER_SESSION = 2;
export const MEMORY_PER_SESSION = 1.5 * 2 ** 30;
/** An app counts as heavy at this many cores, in two readings in a row. */
const HEAVY_CORES = 1;
/** An older reading says nothing about now: nothing is held back on it. */
const STALE_MS = 120_000;

export type MemoryPressure = 'normal' | 'warn' | 'critical';

/** An app outside Bulbboard and Claude Code that used a core or more for a while (a game, iCloud syncing). */
export interface HeavyApp {
  name: string;
  /** Cores it uses now (100% CPU is one core). */
  cores: number;
}

/** One look at the Mac, made without any permission: os.cpus, os.loadavg, sysctl and ps. */
export interface MachineReading {
  at: number;
  cores: number;
  /** The 1-minute load average. On macOS it also counts processes waiting for the disk (iCloud, Spotlight), so it can be 10 on a Mac whose CPU is idle: it is only the fallback. */
  load: number;
  /**
   * How much of the CPU was busy over the last minute or so, in percent of all cores (100 minus the idle
   * share, from the CPU times of os.cpus); null until there are two readings far enough apart.
   */
  cpuBusyPercent: number | null;
  memory: {
    totalBytes: number;
    /** Memory free as macOS counts it (memory_pressure's "System-wide memory free percentage"); null when unknown. */
    freePercent: number | null;
    /** macOS's memory pressure; null off macOS or when it could not be read. */
    pressure: MemoryPressure | null;
  };
  heavy: HeavyApp[];
}

/** The lines from Settings, Limits: adaptToMac on. */
export interface CapacityPolicy {
  /** Busy at this share of the CPU, in percent of the cores: 100 is every core busy (the name is from when it was the load average). */
  busyLoadPercent: number;
  /** Keep this share of memory free, in percent. */
  minFreeMemoryPercent: number;
}

/** How many new background sessions the Mac takes now, and why not more. */
export interface Room {
  /** 0 to the ceiling (Trunks). */
  allowed: number;
  /** The Mac in a line: "CPU 41% busy on 12 cores, 63% of memory free". */
  summary: string;
  /** What keeps `allowed` under the ceiling, as a phrase; null when only the ceiling does. */
  limitedBy: string | null;
}

const one = (n: number) => n.toFixed(1);
const and = (names: string[]) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : (names[0] ?? ''));

function heavyWords(heavy: HeavyApp[]): string {
  const cores = heavy.reduce((sum, h) => sum + h.cores, 0);
  return `${and(heavy.map((h) => h.name))} ${heavy.length === 1 ? 'uses' : 'use'} ${one(cores)} cores`;
}

/**
 * New background sessions the Mac takes now, at most `max`: as many as fit under the busy line, each
 * counted as LOAD_PER_SESSION cores, with the cores heavy apps use kept free for them; and as many as
 * fit in the memory above the line Bulbboard keeps free, each counted as MEMORY_PER_SESSION. None while
 * macOS reports memory pressure. No reading, or one older than STALE_MS: only the ceiling counts.
 */
export function assess(reading: MachineReading | null, policy: CapacityPolicy, max: number, now = Date.now()): Room {
  if (!reading || now - reading.at > STALE_MS) return { allowed: max, summary: 'no reading of the Mac yet', limitedBy: null };
  const { cores, load, cpuBusyPercent, memory, heavy } = reading;
  const line = (policy.busyLoadPercent / 100) * cores;
  const heavyCores = heavy.reduce((sum, h) => sum + h.cores, 0);
  // The CPU's busy share, not the load average: on macOS the load also counts processes waiting for the
  // disk, so a Mac with an idle CPU can show a load of 10. The load stands in until a CPU reading exists.
  const busyCores = cpuBusyPercent !== null ? (cpuBusyPercent / 100) * cores : load;
  const byLoad = Math.max(0, Math.floor((line - busyCores - heavyCores) / LOAD_PER_SESSION));
  const loadWords = cpuBusyPercent !== null ? `CPU ${Math.round(cpuBusyPercent)}% busy on ${cores} cores` : `load ${one(load)} on ${cores} cores`;

  let byMemory = Number.POSITIVE_INFINITY;
  let memoryWords: string | null = null;
  if (memory.pressure === 'warn' || memory.pressure === 'critical') {
    byMemory = 0;
    memoryWords = 'macOS reports memory pressure';
  } else if (memory.freePercent !== null) {
    const spare = ((memory.freePercent - policy.minFreeMemoryPercent) / 100) * memory.totalBytes;
    byMemory = Math.max(0, Math.floor(spare / MEMORY_PER_SESSION));
    memoryWords = `${Math.round(memory.freePercent)}% of memory free, Bulbboard keeps ${policy.minFreeMemoryPercent}% free`;
  }

  const summary = [
    loadWords,
    memory.freePercent !== null ? `${Math.round(memory.freePercent)}% of memory free` : null,
    heavy.length ? heavyWords(heavy) : null,
  ]
    .filter(Boolean)
    .join(', ');
  const allowed = Math.min(max, byLoad, byMemory);
  let limitedBy: string | null = null;
  if (allowed < max) {
    if (byMemory < byLoad) limitedBy = memoryWords;
    else {
      // The heavy apps are named when the room they keep made a difference.
      const withoutHeavy = Math.floor((line - busyCores) / LOAD_PER_SESSION);
      limitedBy = heavy.length && withoutHeavy > byLoad ? `${loadWords}, and ${heavyWords(heavy)}` : loadWords;
    }
  }
  return { allowed, summary, limitedBy };
}

/** An app by its outermost bundle (Google Chrome for its helpers), else by its program's name. */
export function appName(command: string): string {
  const bundle = /(?:^|\/)([^/]+)\.app\//.exec(command);
  return bundle ? bundle[1]! : path.basename(command);
}

/**
 * Cores each app uses now, by appName, apps at no CPU left out. Left out too: Bulbboard (`selfPid`),
 * Claude Code (any program with "claude" in its name) and everything either started, so the tests and
 * the Chrome a session runs are its own load, not an app's; and the processes the system keeps busy
 * (`system`: kernel_task and WindowServer on a Mac, src/platform/load.ts).
 */
export function outsideApps(rows: ProcessRow[], selfPid: number, system: ReadonlySet<string> = systemProcesses('darwin')): Map<string, number> {
  const byPid = new Map(rows.map((r) => [r.pid, r]));
  const ours = new Map<number, boolean>();
  const isOurs = (row: ProcessRow): boolean => {
    const seen: ProcessRow[] = [];
    let found = false;
    for (let at: ProcessRow | undefined = row; at && at.pid > 1; at = byPid.get(at.ppid)) {
      const known = ours.get(at.pid);
      if (known !== undefined) {
        found = known;
        break;
      }
      seen.push(at);
      if (at.pid === selfPid || /claude/i.test(at.command)) {
        found = true;
        break;
      }
      if (seen.length > 64) break;
    }
    for (const r of seen) ours.set(r.pid, found);
    return found;
  };
  const percent = new Map<string, number>();
  for (const row of rows) {
    if (row.cpu <= 0 || isOurs(row)) continue;
    const name = appName(row.command);
    if (system.has(name)) continue;
    percent.set(name, (percent.get(name) ?? 0) + row.cpu);
  }
  // In cores, to one decimal.
  return new Map([...percent].map(([name, cpu]) => [name, Math.round(cpu / 10) / 10]));
}

/** What os.cpus says in total: ticks spent busy (user, nice, system, irq) and idle, since boot. */
export interface CpuTimes {
  busy: number;
  idle: number;
}

export interface MachineDeps {
  run: Runner;
  timeoutMs: number;
  platform: NodeJS.Platform;
  /** Bulbboard's own process: it and what it started are not an app. */
  selfPid: number;
  cores: () => number;
  loadavg: () => number[];
  /** The CPU's times since boot, summed over the cores; left out where they cannot be read. */
  cpuTimes?: () => CpuTimes;
  totalmem: () => number;
  freemem: () => number;
  now?: () => number;
  /** Linux: where proc is mounted (/proc); tests pass a folder of their own. */
  procRoot?: string;
}

const PRESSURE: Record<string, MemoryPressure> = { '1': 'normal', '2': 'warn', '4': 'critical' };

/** The CPU share is measured over the last minute or so, so one short burst does not hold starts back and one quiet moment does not let them all in. */
const CPU_WINDOW_MS = 60_000;
/** Less than this between two CPU readings says nothing yet. */
const CPU_MIN_MS = 1_000;

/**
 * Reads the Mac for the start queue, every few seconds from a poller: the CPU's busy share (and the load,
 * only as a fallback), the cores, memory as
 * macOS counts it (sysctl kern.memorystatus_level, the free percentage memory_pressure prints, and
 * kern.memorystatus_vm_pressure_level), and the apps outside Bulbboard and Claude Code that used a
 * core or more in this reading and the one before (ps). Nothing needs a permission, a screen recording
 * or Accessibility.
 */
export class MachineWatch {
  #deps: MachineDeps;
  /** Each app's cores in the reading before, for "for a while". */
  #before = new Map<string, number>();
  /** The CPU times of the readings in the last CPU_WINDOW_MS, oldest first; the first is taken when this is made. */
  #cpu: Array<{ at: number; times: CpuTimes }> = [];

  /** Each process's CPU over the last while (src/platform/load.ts). */
  #processes: ProcessSampler;

  constructor(deps: MachineDeps) {
    this.#deps = deps;
    this.#processes = processSampler(deps.platform, { run: deps.run, timeoutMs: deps.timeoutMs, procRoot: deps.procRoot ?? '/proc', now: deps.now ?? Date.now });
    const times = deps.cpuTimes?.();
    if (times) this.#cpu.push({ at: (deps.now ?? Date.now)(), times });
  }

  /** The busy share of the CPU since the oldest reading in the window, in percent; null when there is no span to measure. */
  #cpuBusyPercent(at: number): number | null {
    const times = this.#deps.cpuTimes?.();
    if (!times) return null;
    this.#cpu = this.#cpu.filter((sample, i) => at - sample.at <= CPU_WINDOW_MS || i === this.#cpu.length - 1);
    const from = this.#cpu[0];
    this.#cpu.push({ at, times });
    if (!from || at - from.at < CPU_MIN_MS) return null;
    const busy = times.busy - from.times.busy;
    const total = busy + (times.idle - from.times.idle);
    return total > 0 ? Math.max(0, Math.min(100, (busy / total) * 100)) : null;
  }

  async read(): Promise<MachineReading> {
    const [memory, rows] = await Promise.all([this.#memory(), this.#processes.sample()]);
    const now = rows === null ? new Map<string, number>() : outsideApps(rows, this.#deps.selfPid, systemProcesses(this.#deps.platform));
    const heavy = [...now]
      .filter(([name, cores]) => cores >= HEAVY_CORES && (this.#before.get(name) ?? 0) >= HEAVY_CORES)
      .sort((a, b) => b[1] - a[1])
      .map(([name, cores]) => ({ name, cores }));
    this.#before = now;
    const at = (this.#deps.now ?? Date.now)();
    return {
      at,
      cores: this.#deps.cores(),
      load: this.#deps.loadavg()[0] ?? 0,
      cpuBusyPercent: this.#cpuBusyPercent(at),
      memory,
      heavy,
    };
  }

  #memory(): Promise<MachineReading['memory']> {
    return readMemory(this.#deps);
  }
}

/**
 * Memory as macOS counts it (sysctl kern.memorystatus_level, the free percentage memory_pressure prints,
 * and kern.memorystatus_vm_pressure_level); on Linux MemAvailable; elsewhere Node's free memory. The start
 * queue reads it through MachineWatch, and a heavy run before it takes a slot above the first (src/heavyRun.ts).
 */
export async function readMemory(deps: Pick<MachineDeps, 'run' | 'timeoutMs' | 'platform' | 'totalmem' | 'freemem' | 'procRoot'>): Promise<MachineReading['memory']> {
  const totalBytes = deps.totalmem();
  if (deps.platform === 'linux') {
    // What the kernel says it can hand out without swapping; Node's count where meminfo cannot be read.
    const meminfo = readMeminfo(deps.procRoot ?? '/proc');
    if (meminfo) return { totalBytes: meminfo.totalBytes, freePercent: Math.round((meminfo.availableBytes / meminfo.totalBytes) * 100), pressure: null };
  }
  if (deps.platform !== 'darwin') {
    // Elsewhere Node's free memory is what the system can hand out (MemAvailable on Linux).
    return { totalBytes, freePercent: Math.round((deps.freemem() / totalBytes) * 100), pressure: null };
  }
  // On a Mac it is only the pages nobody uses, a few percent on a Mac that is fine: macOS's own count instead.
  const read = await deps.run('sysctl', ['-n', 'kern.memorystatus_level', 'kern.memorystatus_vm_pressure_level'], { timeoutMs: deps.timeoutMs, env: { LC_ALL: 'C' } });
  const [level, pressure] = read.code === 0 ? read.stdout.trim().split(/\s+/) : [];
  const freePercent = level !== undefined && /^\d+$/.test(level) && Number(level) <= 100 ? Number(level) : null;
  return { totalBytes, freePercent, pressure: freePercent === null ? null : (PRESSURE[pressure ?? ''] ?? null) };
}
