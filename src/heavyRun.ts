// bulbboard heavy-run: a queue for heavy commands (test suites, Playwright, builds) shared by every session
// of this user, in a few slots (the setting heavyRunSlots). The contract is in docs/cli.md, Heavy runs: the
// lock layout, the order --exclusive takes the slots in, how a waiter of a dead session ends, and how the
// leftovers clean-up knows a heavy run (src/leftovers.ts). Everything that waits or reads the Mac is passed
// in (QueueDeps), so the tests drive the clock, the memory reading and the session by hand.
import { spawn } from 'node:child_process';
import { closeSync, constants, fstatSync, ftruncateSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, writeSync } from 'node:fs';
import { constants as osConstants } from 'node:os';
import path from 'node:path';
import type { MemoryPressure } from './capacity.ts';
import type { LockFlags } from './platform/fileLock.ts';

/** How often a waiting run tries again. */
export const TRY_EVERY_MS = 2_000;
/** A waiting run says it still waits this often, on stderr. */
export const NOTE_EVERY_MS = 60_000;
/** The highest slot count: the ceiling of the setting heavyRunSlots (src/settings.ts reads it from here). */
export const MAX_SLOTS = 64;

/** heavy-run's own exit codes; any other is the command's. */
export const EXIT = { usage: 2, timedOut: 124, failed: 125, cannotRun: 126, notFound: 127 } as const;

/** The session id of a waiter, in its environment; the same id is in its arguments as --session=<id>. */
export const SESSION_ENV = 'BULBBOARD_HEAVY_RUN';
/** Set for the command a heavy run runs: a heavy-run under it runs at once, without a slot. */
export const HELD_ENV = 'BULBBOARD_HEAVY_RUN_HELD';
/** A Claude Code session id as heavy-run accepts it; the leftovers clean-up matches the same form. */
export const SESSION_ID = /^[0-9A-Za-z-]{8,64}$/;

export const EXCLUSIVE_FILE = 'exclusive.lock';
export const slotFile = (n: number) => `slot-${n}.lock`;
const SLOT_FILE = /^slot-([1-9]\d{0,3})\.lock$/;

/** The slot folder, or a lock file in it, is not safe to use: nothing runs. */
export class UnsafeLock extends Error {}

/**
 * The slot folder, made 0700 when missing. It must be a folder (not a link), owned by `uid`, with no
 * permission for group or others; anything else throws UnsafeLock and nothing runs.
 */
export function slotFolder(dir: string, uid: number): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = lstatSync(dir);
  if (!st.isDirectory()) throw new UnsafeLock(`${dir} is not a folder (a link or a file stands there); heavy-run uses only a folder of its own.`);
  if (st.uid !== uid) throw new UnsafeLock(`${dir} belongs to another user (uid ${st.uid}); heavy-run uses only a folder of yours.`);
  if ((st.mode & 0o077) !== 0) throw new UnsafeLock(`${dir} can be opened by group or others (mode ${(st.mode & 0o777).toString(8)}); run chmod 700 on it.`);
}

/**
 * Opens `file` and takes its lock in the same call, never waiting: the descriptor, or null while another
 * process holds a lock that conflicts. Made 0600 without following a link; a file that is not a plain file
 * of `uid` with no group or other permission, or that has another name too, throws UnsafeLock.
 */
export function tryLock(file: string, kind: 'exclusive' | 'shared', flags: LockFlags, uid: number): number | null {
  let fd: number;
  try {
    fd = openSync(file, constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK | flags[kind], 0o600);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'EAGAIN' || code === 'EWOULDBLOCK') return null;
    throw new UnsafeLock(code === 'ELOOP' ? `${file} is a link; heavy-run never follows one.` : `Could not open ${file} (${code ?? (err as Error).message}).`);
  }
  const st = fstatSync(fd);
  const problem = !st.isFile()
    ? 'is not a plain file'
    : st.uid !== uid
      ? `belongs to another user (uid ${st.uid})`
      : (st.mode & 0o077) !== 0
        ? `can be read or written by group or others (mode ${(st.mode & 0o777).toString(8)})`
        : st.nlink !== 1
          ? 'has another name too (a hard link)'
          : null;
  if (problem) {
    closeSync(fd);
    throw new UnsafeLock(`${file} ${problem}; heavy-run uses only lock files of its own.`);
  }
  return fd;
}

/** The highest slot whose file is in the folder, 0 for none. */
export function highestSlotFile(dir: string): number {
  let top = 0;
  for (const name of readdirSync(dir)) {
    const m = SLOT_FILE.exec(name);
    if (m) top = Math.max(top, Number(m[1]));
  }
  return Math.min(top, MAX_SLOTS);
}

/** What heavy-run reads from the settings at each try. */
export interface QueueLimits {
  slots: number;
  adaptToMac: boolean;
  minFreeMemoryPercent: number;
}

export interface QueueDeps {
  /** The slot folder (slotFolder checked it). */
  dir: string;
  uid: number;
  flags: LockFlags;
  /** The settings, read again at each try: a change applies to runs already waiting. */
  limits: () => Promise<QueueLimits>;
  /** Free memory now, read only when a slot above the first is about to be taken (src/capacity.ts, readMemory). */
  memory: () => Promise<{ freePercent: number | null; pressure: MemoryPressure | null }>;
  /** Why the session that started this run is gone, or null while it lives (or when there is none). */
  sessionGone: () => Promise<string | null>;
  now: () => number;
  /** Waits `ms` before the next try; the tests resolve it by hand. */
  wait: (ms: number) => Promise<void>;
  /** A line for stderr. */
  note: (line: string) => void;
}

/**
 * What a heavy run writes into the slot files it holds, so the server knows who runs what where (src/restartBlockers.ts:
 * a heavy run in the folder Bulbboard runs from holds its restart up). Emptied when the run lets go.
 */
export interface SlotMark {
  pid: number;
  cwd: string;
  command: string;
}

/** The locks a run holds; release() lets go of all of them (ending the process does too) and empties their marks. */
export interface Held {
  /** The slots held, 1 up. */
  slots: number[];
  exclusive: boolean;
  /** Writes `mark` into each slot file held (heavyRunsNow reads it). */
  mark(mark: SlotMark): void;
  release(): void;
}

export type Taken = { ok: true; held: Held } | { ok: false; why: string };

const clampSlots = (n: number) => (Number.isInteger(n) ? Math.min(MAX_SLOTS, Math.max(1, n)) : 1);

/** Why a slot above the first may not be taken now, or null when it may. */
export function memoryHoldsBack(limits: QueueLimits, memory: { freePercent: number | null; pressure: MemoryPressure | null }): string | null {
  if (!limits.adaptToMac) return null;
  if (memory.pressure === 'warn' || memory.pressure === 'critical') return 'macOS reports memory pressure, so only slot 1 is used';
  if (memory.freePercent === null) return 'free memory could not be read, so only slot 1 is used';
  if (memory.freePercent < limits.minFreeMemoryPercent) {
    return `${memory.freePercent}% of memory is free and Keep memory free is ${limits.minFreeMemoryPercent}%, so only slot 1 is used`;
  }
  return null;
}

function holding(fds: Array<{ slot: number | null; fd: number }>, exclusive: boolean): Held {
  let released = false;
  return {
    slots: fds.flatMap((f) => (f.slot === null ? [] : [f.slot])),
    exclusive,
    mark(mark) {
      const text = `${JSON.stringify(mark)}\n`;
      for (const f of fds) {
        if (f.slot === null) continue;
        try {
          ftruncateSync(f.fd, 0);
          writeSync(f.fd, text, 0);
        } catch {
          // A mark that cannot be written only means the server does not know this run: the run goes on.
        }
      }
    },
    release() {
      if (released) return;
      released = true;
      for (const f of fds) {
        // The mark goes before the lock: a slot file that is free says nobody runs in it.
        try {
          if (f.slot !== null) ftruncateSync(f.fd, 0);
        } catch {
          // Left as it was: the process ends soon, and a mark of a process that is gone counts for nothing.
        }
        closeSync(f.fd);
      }
    },
  };
}

/** Waits until the next try, saying why on stderr at the first wait and then once a minute. */
function waiter(deps: QueueDeps) {
  let noteAt = deps.now();
  let said = '';
  return async (why: string): Promise<void> => {
    const at = deps.now();
    if (at >= noteAt || why !== said) {
      deps.note(`heavy-run: waiting: ${why}.`);
      noteAt = at + NOTE_EVERY_MS;
      said = why;
    }
    await deps.wait(TRY_EVERY_MS);
  };
}

/**
 * One slot: the first free one from slot 1 up, never while an exclusive run is announced, and above the
 * first only while memoryHoldsBack allows. Tries at once, then every TRY_EVERY_MS; between tries it checks
 * the session, and a waiter whose session is gone gives up.
 */
export async function takeSlot(deps: QueueDeps): Promise<Taken> {
  const exclusiveFile = path.join(deps.dir, EXCLUSIVE_FILE);
  const pause = waiter(deps);
  for (;;) {
    const why = await (async (): Promise<string | Held> => {
      const probe = tryLock(exclusiveFile, 'shared', deps.flags, deps.uid);
      if (probe === null) return 'an exclusive run goes first';
      closeSync(probe);
      const limits = await deps.limits();
      const slots = clampSlots(limits.slots);
      for (let n = 1; n <= slots; n++) {
        if (n === 2) {
          const held = memoryHoldsBack(limits, await deps.memory());
          if (held) return `slot 1 is in use; ${held}`;
        }
        const fd = tryLock(path.join(deps.dir, slotFile(n)), 'exclusive', deps.flags, deps.uid);
        if (fd !== null) return holding([{ slot: n, fd }], false);
      }
      return slots === 1 ? 'the one slot is in use' : `all ${slots} slots are in use`;
    })();
    if (typeof why !== 'string') return { ok: true, held: why };
    const gone = await deps.sessionGone();
    if (gone) return { ok: false, why: gone };
    await pause(why);
  }
}

/**
 * Every slot, alone: first exclusive.lock (one exclusive run at a time; once it holds it, it is announced
 * and no new one-slot run starts), then slot 1, 2 and so on up to the slot count or the highest slot file,
 * whichever is higher, in that order, waiting at each and never letting go of one it holds. Gives up, and
 * lets go of everything, when its session is gone.
 */
export async function takeAll(deps: QueueDeps): Promise<Taken> {
  const pause = waiter(deps);
  const fds: Array<{ slot: number | null; fd: number }> = [];
  const giveUp = (why: string): Taken => {
    holding(fds, true).release();
    return { ok: false, why };
  };
  for (;;) {
    const fd = tryLock(path.join(deps.dir, EXCLUSIVE_FILE), 'exclusive', deps.flags, deps.uid);
    if (fd !== null) {
      fds.push({ slot: null, fd });
      break;
    }
    const gone = await deps.sessionGone();
    if (gone) return giveUp(gone);
    await pause('another exclusive run goes first');
  }
  deps.note('heavy-run: --exclusive is announced: new heavy runs wait behind it.');
  let next = 1;
  for (;;) {
    const top = Math.max(clampSlots((await deps.limits()).slots), highestSlotFile(deps.dir));
    while (next <= top) {
      const fd = tryLock(path.join(deps.dir, slotFile(next)), 'exclusive', deps.flags, deps.uid);
      if (fd === null) break;
      fds.push({ slot: next, fd });
      next++;
    }
    if (next > top) return { ok: true, held: holding(fds, true) };
    const gone = await deps.sessionGone();
    if (gone) return giveUp(gone);
    await pause(`slot ${next} of ${top} is still in use`);
  }
}

/**
 * Why the session a heavy run belongs to is gone, or null while it lives: its claude process (CLAUDE_PID)
 * ended, or that pid's ~/.claude/sessions/<pid>.json names another session. With no pid to check, never
 * gone; a session file that cannot be read says nothing.
 */
export function sessionGone(sessionId: string, claudePid: number | null, claudeDir: string, alive: (pid: number) => boolean): string | null {
  if (claudePid === null) return null;
  if (!alive(claudePid)) return `the session that started it (${sessionId.slice(0, 8)}) has ended`;
  try {
    const data: unknown = JSON.parse(readFileSync(path.join(claudeDir, 'sessions', `${claudePid}.json`), 'utf8'));
    const other = data && typeof data === 'object' ? (data as Record<string, unknown>).sessionId : undefined;
    if (typeof other === 'string' && other !== sessionId) return `the session that started it (${sessionId.slice(0, 8)}) has ended; process ${claudePid} runs another one`;
  } catch {
    // No file, or one being written: the process still runs.
  }
  return null;
}

/**
 * The heavy runs that hold a slot in `dir` now, by the marks they wrote (Held.mark), one for each process. A mark of a
 * process that is gone (killed before it let go) counts for nothing; a folder that cannot be read has none.
 */
export function heavyRunsNow(dir: string, isAlive: (pid: number) => boolean = alive): SlotMark[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const runs = new Map<number, SlotMark>();
  for (const name of names) {
    if (!SLOT_FILE.test(name)) continue;
    try {
      const mark: unknown = JSON.parse(readFileSync(path.join(dir, name), 'utf8'));
      if (typeof mark !== 'object' || mark === null) continue;
      const { pid, cwd, command } = mark as Record<string, unknown>;
      if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0 || typeof cwd !== 'string' || typeof command !== 'string') continue;
      if (!runs.has(pid) && isAlive(pid)) runs.set(pid, { pid, cwd, command });
    } catch {
      // Empty (free) or being written: nobody to name.
    }
  }
  return [...runs.values()];
}

/** Whether process `pid` runs (one of another user counts: it is there). */
export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** heavy-run's words: --session=<id> (heavy-run's own), --exclusive, then the command after -- (or the first word that is no option). */
export interface HeavyArgs {
  exclusive: boolean;
  session: string | null;
  command: string;
  args: string[];
}

export function parseHeavyArgs(words: string[]): HeavyArgs | string {
  let exclusive = false;
  let session: string | null = null;
  let i = 0;
  for (; i < words.length; i++) {
    const word = words[i]!;
    if (word === '--') {
      i++;
      break;
    }
    if (word === '--exclusive') exclusive = true;
    else if (word.startsWith('--session=')) session = word.slice('--session='.length);
    else if (word.startsWith('-')) return `heavy-run has no option ${word}.`;
    else break;
  }
  const [command, ...args] = words.slice(i);
  if (!command) return 'heavy-run needs a command after --.';
  return { exclusive, session, command, args };
}

export const HEAVY_USAGE = 'Usage: bulbboard heavy-run [--exclusive] -- <command> [args]';

/**
 * The command's environment: no waiter's mark, and HELD_ENV naming the holder (`<pid>:<slots>`), so a
 * heavy-run under it runs at once, while that holder is one of its ancestors (heldBy).
 */
export function commandEnv(env: NodeJS.ProcessEnv, holder: number, slots: number[]): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env, [HELD_ENV]: `${holder}:${slots.join(',')}` };
  delete out[SESSION_ENV];
  return out;
}

/**
 * The heavy run a process runs under, from its HELD_ENV: the holder's pid and slots, only while that holder
 * is an ancestor of `self` in `parents` (pid to parent pid, read now). A holder that ended is not in the
 * table, and a process it left behind was moved under another parent, so neither skips the queue; nor
 * does a mark copied into another process's environment, or one of another form.
 */
export function heldBy(mark: string | undefined, self: number, parents: ReadonlyMap<number, number>): { pid: number; slots: number[] } | null {
  const m = /^([1-9]\d{0,9}):([1-9]\d{0,3}(?:,[1-9]\d{0,3})*)$/.exec(mark ?? '');
  if (!m) return null;
  const holder = Number(m[1]);
  const seen = new Set<number>();
  for (let at = parents.get(self); at !== undefined && at > 1 && !seen.has(at); at = parents.get(at)) {
    if (at === holder) return { pid: holder, slots: m[2]!.split(',').map(Number) };
    seen.add(at);
  }
  return null;
}

/** pid to parent pid from `ps -A -o pid=,ppid=`. */
export function parseParents(stdout: string): Map<number, number> {
  const out = new Map<number, number>();
  for (const line of stdout.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s*$/.exec(line);
    if (m) out.set(Number(m[1]), Number(m[2]));
  }
  return out;
}

/** Sets a timer and gives the function that cancels it; the tests pass one they fire by hand. */
export type Timer = (fn: () => void, ms: number) => () => void;

export const realTimer: Timer = (fn, ms) => {
  const handle = setTimeout(fn, ms);
  return () => clearTimeout(handle);
};

/** How long a command that was told to end (SIGTERM) has before its group gets SIGKILL. */
export const KILL_GRACE_MS = 10_000;

export interface RunLimit {
  /** The time limit of the command; none when absent. */
  limitMs?: number;
  timer?: Timer;
  /**
   * false for a run that takes no slot (a heavy-run under a heavy run): it stays in the process group of
   * the outer command, which the outer run ends as a whole, and keeps the Mac awake no more than it does.
   */
  ownGroup?: boolean;
}

/**
 * Keeps the Mac from idle sleep while process `pid` runs: caffeinate -i -w <pid> holds a
 * PreventUserIdleSystemSleep assertion that ends with that process (a Mac that sleeps in a heavy run times
 * its tests out). Gives the function that stops it. Only macOS has caffeinate; elsewhere it does nothing.
 */
export function keepAwake(pid: number, platform: NodeJS.Platform = process.platform): () => void {
  if (platform !== 'darwin') return () => undefined;
  const child = spawn('caffeinate', ['-i', '-w', String(pid)], { stdio: 'ignore' });
  child.on('error', () => undefined); // no caffeinate: the command runs, the Mac may sleep
  return () => {
    child.kill('SIGTERM');
  };
}

const minutesText = (ms: number) => `${ms / 60_000} minute${ms === 60_000 ? '' : 's'}`;

/**
 * Runs the command as argv (no shell) with the terminal's input and output and the folder of heavy-run, in a
 * process group of its own, and gives its exit code: 128 + the signal's number when a signal ended it, 127
 * when it was not found, 126 when it could not run, EXIT.timedOut when it ran past `limit.limitMs`.
 * SIGTERM, SIGHUP and SIGINT sent to heavy-run are passed on to the whole group (it has no terminal of its own
 * to take Ctrl-C from). Past the limit the group gets SIGTERM, and SIGKILL after KILL_GRACE_MS; what the group
 * left behind is ended with it. The Mac is kept awake while the command runs (keepAwake).
 */
export function runCommand(command: string, args: string[], env: NodeJS.ProcessEnv, note: (line: string) => void, limit: RunLimit = {}): Promise<number> {
  return new Promise((resolve) => {
    const own = limit.ownGroup !== false;
    const child = spawn(command, args, { stdio: 'inherit', env, detached: own });
    const group = (signal: NodeJS.Signals) => {
      try {
        if (child.pid) process.kill(own ? -child.pid : child.pid, signal);
      } catch {
        // The group is gone.
      }
    };
    const pass = (signal: NodeJS.Signals) => () => group(signal);
    const handlers = { SIGTERM: pass('SIGTERM'), SIGHUP: pass('SIGHUP'), SIGINT: own ? pass('SIGINT') : () => undefined } as const;
    for (const [signal, handler] of Object.entries(handlers)) process.on(signal, handler);
    const timer = limit.timer ?? realTimer;
    const cleanups: Array<() => void> = [];
    if (child.pid && own) cleanups.push(keepAwake(child.pid));
    let timedOut = false;
    if (limit.limitMs !== undefined && child.pid) {
      cleanups.push(
        timer(() => {
          timedOut = true;
          group('SIGTERM');
          cleanups.push(timer(() => group('SIGKILL'), KILL_GRACE_MS));
        }, limit.limitMs),
      );
    }
    let finished = false;
    const done = (code: number) => {
      if (finished) return; // 'error' and 'exit' can both come
      finished = true;
      for (const [signal, handler] of Object.entries(handlers)) process.off(signal, handler);
      for (const cancel of cleanups) cancel();
      if (timedOut) {
        group('SIGKILL'); // what the group left behind
        note(`heavy-run: ${command} ran past the time limit of ${minutesText(limit.limitMs!)} (Settings, Limits, Heavy-run time limit); it ended the whole process group and the slot is free.`);
        resolve(EXIT.timedOut);
        return;
      }
      resolve(code);
    };
    child.on('error', (err: NodeJS.ErrnoException) => {
      note(`heavy-run: could not run ${command}: ${err.code ?? err.message}`);
      done(err.code === 'ENOENT' ? EXIT.notFound : EXIT.cannotRun);
    });
    child.on('exit', (code, signal) => done(code ?? 128 + (signal ? (osConstants.signals[signal] ?? 0) : 0)));
  });
}
