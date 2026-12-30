import { type ChildProcess, fork, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { type AddressInfo, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TEST_HOME_ENV } from '../src/notify.ts';
import type { Session } from '../src/parsers/agents.ts';
import type { Pty, PtyFactory } from '../src/pty.ts';
import type { RunResult, Runner } from '../src/run.ts';
import type { SessionsAnswer } from '../src/state.ts';
import { type Write, writeAtomically } from '../src/store.ts';
import { checkoutModulesDir, xtermModuleDirs } from '../src/modulesDir.ts';

/**
 * Where a test server sends xterm and its fit addon from (ServerOptions), and the node_modules the checkout
 * uses: found the way Node finds them. A git worktree has no node_modules of its own; Node finds the main
 * checkout's a few folders up, and <repo>/node_modules is not there.
 */
const REPO = fileURLToPath(new URL('..', import.meta.url));
const MODULE_DIRS = xtermModuleDirs(import.meta.url, REPO);
export const SERVER_MODULES = { modulesDir: MODULE_DIRS.xterm, fitModulesDir: MODULE_DIRS.fit };
export const NODE_MODULES = checkoutModulesDir(REPO);

/** GET /api/sessions with nothing running, for a test server whose sessions do not matter. */
export const noSessions = (): SessionsAnswer => ({ sessions: [], room: { used: 0, max: 6, free: 6, full: null, mac: null }, queueFailed: [], problem: null, listed: true });

export const result = (extra: Partial<RunResult>): RunResult => ({
  code: 0,
  stdout: '',
  stderr: '',
  timedOut: false,
  spawnError: null,
  durationMs: 5,
  truncated: false,
  ...extra,
});

/**
 * writeAtomically, except that the next write after holdNext() lands 50 ms late. Two saves that
 * overlap then reach the disk in the wrong order, unless the store waits for one before the next.
 */
export function lateWrite(): { write: Write; holdNext(): void } {
  let hold = false;
  return {
    holdNext: () => void (hold = true),
    write: async (file, text, mode) => {
      if (hold) {
        hold = false;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      await writeAtomically(file, text, mode);
    },
  };
}

export const background = (extra: Partial<Session>): Session => ({
  sessionId: `${extra.id ?? 'aaaaaaaa'}-0000-4000-8000-000000000000`,
  id: 'aaaaaaaa',
  name: 'worker',
  cwd: '/code/app',
  kind: 'background',
  status: 'idle',
  state: 'done',
  waitingFor: null,
  activity: 'idle',
  live: true,
  pid: 100,
  startedAt: 1,
  ...extra,
});

export interface FakePty extends Pty {
  file: string;
  args: string[];
  cwd: string;
  /** The extra environment the terminal was started with (PATH of an update tab). */
  env: Record<string, string> | undefined;
  writes: string[];
  /** Every resize, as [cols, rows]. */
  resizes: Array<[number, number]>;
  killed: boolean;
  emit(data: string): void;
  exit(code: number): void;
}

/**
 * A fake terminal factory. `script(pty)` runs right after spawn, so a test can make the fake print a
 * screen or react to what gets written.
 */
export function fakePtys(script: (pty: FakePty) => void = () => {}): { spawn: PtyFactory; spawned: FakePty[] } {
  const spawned: FakePty[] = [];
  const spawn: PtyFactory = (file, args, options) => {
    const dataListeners: Array<(d: string) => void> = [];
    const exitListeners: Array<(e: { exitCode: number }) => void> = [];
    const pty: FakePty = {
      pid: 1000 + spawned.length,
      file,
      args,
      cwd: options.cwd,
      env: options.env,
      writes: [],
      resizes: [],
      killed: false,
      onData: (l) => void dataListeners.push(l),
      onExit: (l) => void exitListeners.push(l),
      write: (d) => void pty.writes.push(d),
      resize: (cols, rows) => void pty.resizes.push([cols, rows]),
      kill: () => {
        pty.killed = true;
      },
      emit: (d) => dataListeners.forEach((l) => l(d)),
      exit: (code) => exitListeners.forEach((l) => l({ exitCode: code })),
    };
    spawned.push(pty);
    queueMicrotask(() => script(pty));
    return pty;
  };
  return { spawn, spawned };
}

/**
 * Runs `fn` with the process in another time zone (Node rereads TZ when it is assigned), then puts the
 * old one back. Tests in a file run one after another, so no other test sees the change.
 */
export async function inTimeZone<T>(zone: string, fn: () => T | Promise<T>): Promise<T> {
  const saved = process.env.TZ;
  process.env.TZ = zone;
  try {
    return await fn();
  } finally {
    if (saved === undefined) delete process.env.TZ;
    else process.env.TZ = saved;
  }
}

/** Folders scratch() made that are not removed yet: whatever is left goes when the test file's process ends. */
const scratchDirs = new Set<string>();
process.on('exit', () => {
  for (const dir of scratchDirs) removeScratch(dir);
});

/**
 * Servers startBulbboard started that are still running, with the environment each got. node:test runs a test's
 * t.after hooks in the order they were registered, so a scratch folder made before the server is removed before
 * the server is stopped, and the server, stopping, wrote its files into the folder again (the temp-folder check of
 * npm test then found `bulbboard-<prefix>-XXXXXX` left behind). removeScratch ends such a server first.
 */
const liveServers = new Set<{ child: ChildProcess; env: Record<string, string> }>();

/** Removes a scratch folder, also one a test made read-only. A server that uses the folder is killed first (SIGKILL: no shutdown to write into it). */
function removeScratch(dir: string): void {
  scratchDirs.delete(dir);
  for (const server of liveServers) {
    if (Object.values(server.env).some((value) => value === dir || value.startsWith(dir + path.sep))) server.child.kill('SIGKILL');
  }
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  } catch {
    // A folder a test made read-only (chmod 0o500) cannot have its entries removed: give the owner write back.
    const writable = (at: string) => {
      try {
        chmodSync(at, 0o700);
        for (const entry of readdirSync(at, { withFileTypes: true })) if (entry.isDirectory()) writable(path.join(at, entry.name));
      } catch {}
    };
    writable(dir);
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

/**
 * A new empty folder in the temp folder, `bulbboard-<prefix>-XXXXXX`, removed after the test `t` (its
 * TestContext, through t.after), or with `t` null when the test file's process ends: for a folder made in
 * a before() hook, at the top of a file or in a helper that has no context at hand. Never left behind, but
 * for one case: a file that throws while it loads ends without an 'exit' event, so make them in before().
 */
/**
 * `runner` for a test that runs the real `npm`: npm turns on Node's compile cache, which writes `node-compile-cache` into
 * the temp folder, and the unit gate fails a test that leaves anything there (scripts/test.ts). Told not to, it leaves nothing.
 */
export const withoutCompileCache = (runner: Runner): Runner => (command, args, options) => runner(command, args, { ...options, env: { ...options.env, NODE_DISABLE_COMPILE_CACHE: '1' } });

export function scratch(t: { after(fn: () => void): void } | null, prefix: string): string {
  return removedLater(mkdtempSync(path.join(tmpdir(), `bulbboard-${prefix}-`)), t);
}

/**
 * A `claude` in `<home>/bin` that lists no session (`claude agents` prints []), and that bin folder to put first
 * on the server's PATH. A server that cannot read its session list refuses every action sent with the page's Origin
 * (it cannot tell the page from a session, src/personOnly.ts), page-only or not, so a test that takes one as the page
 * gives it this list.
 */
export function emptySessionList(home: string): string {
  const bin = path.join(home, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\n[ "$1" = agents ] && echo "[]"\nexit 0\n');
  chmodSync(path.join(bin, 'claude'), 0o755);
  return bin;
}

/** Takes a folder a test made elsewhere (a scratch folder it moved, say) into the same cleanup as scratch(). */
export function removedLater(dir: string, t: { after(fn: () => void): void } | null = null): string {
  scratchDirs.add(dir);
  t?.after(() => removeScratch(dir));
  return dir;
}

const BULBBOARD_MAIN = fileURLToPath(new URL('../src/main.ts', import.meta.url));
/** Preloaded into each server: the names of the test runner's parents count for nothing (test/fixtures/no-claude-parents.mjs). */
const NO_CLAUDE_PARENTS = new URL('./fixtures/no-claude-parents.mjs', import.meta.url).href;

/**
 * A token rotation as the page and the CLI ask for it: a confirmation ticket first
 * (POST /api/token/rotate/ticket), then the rotation with it. Resolves with the rotation's answer, or
 * with the ticket's when that was refused.
 */
export async function rotateConfirmed(origin: string, token: string, headers: Record<string, string> = {}): Promise<Response> {
  const auth = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...headers };
  const asked = await fetch(`${origin}/api/token/rotate/ticket`, { method: 'POST', headers: auth, body: '{}' });
  if (!asked.ok) return asked;
  const { ticket } = (await asked.json()) as { ticket: string };
  return fetch(`${origin}/api/token/rotate`, { method: 'POST', headers: auth, body: JSON.stringify({ ticket }) });
}

/** A port nothing listens on right now. Another process can take it before it is used: see startBulbboard. */
export const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });

/**
 * For a start that must be refused (a store file that cannot be read): the Error the start ends with. A
 * server that starts after all is stopped before the call fails, saying so. A live child keeps the test
 * process from ever ending (`node --test` without a force exit waits for it at 0% CPU), so a test whose
 * assertion fails on a started server must not leave it running. The start is tried once and waits at most
 * `readyMs`: it fails with what the server printed, never waits for ever.
 */
export async function startRefused(env: Record<string, string>, { readyMs = 15_000 }: { readyMs?: number } = {}): Promise<Error> {
  let running: RunningBulbboard;
  try {
    running = await startBulbboard(env, { tries: 1, readyMs });
  } catch (err) {
    return err as Error;
  }
  await running.stop();
  throw new Error(`Bulbboard started on port ${running.port}, but the start should have been refused. It printed:\n${running.output()}`);
}

export interface RunningBulbboard {
  child: ChildProcess;
  port: number;
  /** Everything it printed so far, stdout and stderr. */
  output(): string;
  /** SIGTERM, then SIGKILL if it has not ended in 10 s; resolves once it has. */
  stop(): Promise<void>;
}

/** Ends `child`: SIGTERM, SIGKILL after `graceMs`. Resolves once it has exited. */
export async function stopChild(child: ChildProcess, graceMs = 10_000): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  child.kill('SIGTERM');
  const timer = setTimeout(() => child.kill('SIGKILL'), graceMs);
  await exited;
  clearTimeout(timer);
}

/**
 * Starts the real server (src/main.ts, or `main`: a copy of the checkout a test changes under it) with `env` on a free port and resolves once it says it is running.
 * The names of the test runner's parents count for nothing in its person-only check (test/fixtures/no-claude-parents.mjs).
 * The port is free when picked but not held: a parallel test file can take it before the server listens,
 * and the server then exits ("Port N is already in use", or "already running" when the taker is another
 * Bulbboard). That is no failure of the test: it starts again on another port, up to `tries` times. Any
 * other exit before it is ready, or no start within `readyMs`, fails with the server's output.
 */
export async function startBulbboard(
  env: Record<string, string>,
  { tries = 5, readyMs = 30_000, pickPort = freePort, main = BULBBOARD_MAIN }: { tries?: number; readyMs?: number; pickPort?: () => Promise<number>; main?: string } = {},
): Promise<RunningBulbboard> {
  const lost: string[] = [];
  for (let attempt = 1; attempt <= tries; attempt++) {
    const port = await pickPort();
    const child = spawn(process.execPath, ['--import', NO_CLAUDE_PARENTS, main], { env: { ...env, BULBBOARD_PORT: String(port), [TEST_HOME_ENV]: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    const outcome = await new Promise<'ready' | 'ended' | 'slow'>((resolve) => {
      const timer = setTimeout(() => resolve('slow'), readyMs);
      child.stdout!.on('data', (chunk: Buffer) => {
        output += chunk.toString();
        if (output.includes('Bulbboard is running.')) {
          clearTimeout(timer);
          resolve('ready');
        }
      });
      child.stderr!.on('data', (chunk: Buffer) => void (output += chunk.toString()));
      // 'close', not 'exit': by then all it printed has been read, the reason it ended included.
      child.on('close', () => {
        clearTimeout(timer);
        resolve('ended');
      });
    });
    if (outcome === 'ready') {
      const live = { child, env };
      liveServers.add(live);
      child.once('close', () => liveServers.delete(live));
      return { child, port, output: () => output, stop: () => stopChild(child) };
    }
    if (outcome === 'slow') {
      await stopChild(child, 1_000);
      throw new Error(`Bulbboard did not start within ${readyMs} ms:\n${output}`);
    }
    if (!/Port \d+ is already in use|already running on port/.test(output)) throw new Error(`Bulbboard exited with ${child.exitCode} before it was running:\n${output}`);
    lost.push(`port ${port}: ${output.trim().split('\n')[0]}`);
  }
  throw new Error(`Bulbboard lost the race for a free port ${tries} times:\n${lost.join('\n')}`);
}

/** The timers of code that takes a timer as a dependency (a time limit): none runs by itself, the test fires it. */
export function manualTimers() {
  const timers: Array<{ fn: () => void; ms: number; cancelled: boolean }> = [];
  return {
    timers,
    timer: (fn: () => void, ms: number): (() => void) => {
      const entry = { fn, ms, cancelled: false };
      timers.push(entry);
      return () => {
        entry.cancelled = true;
      };
    },
    /** Resolves once `n` timers have been set. */
    async armed(n: number): Promise<void> {
      await waitFor(() => timers.length >= n, `${n} timers set`);
    },
    /** Runs timer `n` unless it was cancelled. */
    fire(n: number): void {
      const entry = timers[n];
      if (entry && !entry.cancelled) entry.fn();
    },
  };
}

/** What a request sent by a SessionRelays process got back. */
export interface Relayed {
  status: number;
  body: string;
}

/**
 * Stand-ins for sessions' claude processes, for tests of the real server: one real process per session id
 * (test/session-relay.mjs), started the first time the id is named, so the server proves each session by its
 * own process (src/sessionProof.ts) and refuses a request one of them sends under another's id. The fake
 * `claude agents` lists a session with `pid(id)` and a `startedAt` no earlier than `startedAt(id)`: a
 * process younger than its session would be another one that got its pid. `close()` ends them all.
 */
export class SessionRelays {
  readonly #relays = new Map<string, { child: ChildProcess; at: number }>();
  #asked = 0;

  #relay(id: string): { child: ChildProcess; at: number } {
    let relay = this.#relays.get(id);
    if (!relay) {
      const child = fork(fileURLToPath(new URL('session-relay.mjs', import.meta.url)), [], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
      relay = { child, at: Date.now() };
      this.#relays.set(id, relay);
    }
    return relay;
  }

  /** The pid of the process that stands in for session `id`. */
  pid(id: string): number {
    return this.#relay(id).child.pid!;
  }

  /** When session `id` may say it started: once its process runs. */
  startedAt(id: string): number {
    return this.#relay(id).at;
  }

  /** The pid and start of session `id`, to spread into its entry in a fake `claude agents` list. */
  of(id: string): { pid: number; startedAt: number } {
    return { pid: this.pid(id), startedAt: this.startedAt(id) };
  }

  /**
   * A request with the CLI's headers sent by session `from`'s process, its JSON body parsed (a body that is not
   * JSON comes back as `{ text }`).
   */
  async json(from: string, to: { port: number; method: string; path: string; headers: Record<string, string>; body?: string; fresh?: boolean }): Promise<{ status: number; body: Record<string, unknown> }> {
    const { status, body } = await this.request(from, to);
    try {
      return { status, body: JSON.parse(body) as Record<string, unknown> };
    } catch {
      return { status, body: { text: body } };
    }
  }

  #ask<T>(id: string, message: Record<string, unknown>): Promise<T> {
    const { child } = this.#relay(id);
    const asked = ++this.#asked;
    return new Promise((resolve, reject) => {
      const on = (m: { id: number }) => {
        if (m.id !== asked) return;
        child.off('message', on);
        child.off('exit', gone);
        resolve(m as T);
      };
      const gone = () => reject(new Error(`the process for session ${id} ended`));
      child.on('message', on);
      child.once('exit', gone);
      child.send({ ...message, id: asked });
    });
  }

  /**
   * A request sent by session `id`'s process, as its CLI would send it: over the one connection the process
   * keeps (the server checks it once), or with `fresh` over a new one, as a new CLI process does.
   */
  request(id: string, to: { port: number; method: string; path: string; headers: Record<string, string>; body?: string; fresh?: boolean }): Promise<Relayed> {
    return this.#ask<Relayed>(id, { kind: 'http', ...to });
  }

  /** `count` requests at once, each on a new connection, from session `id`'s process; their statuses. */
  async flood(id: string, count: number, to: { port: number; method: string; path: string; headers: Record<string, string>; body?: string }): Promise<number[]> {
    return (await this.#ask<{ statuses: number[] }>(id, { kind: 'flood', count, ...to })).statuses;
  }

  /** A program run as a child of session `id`'s process, as its shell or a hook of it runs. */
  run(id: string, command: string, args: string[], env: Record<string, string>, stdin = ''): Promise<{ code: number | null; stdout: string; stderr: string }> {
    return this.#ask(id, { kind: 'run', command, args, env, stdin });
  }

  close(): void {
    for (const { child } of this.#relays.values()) child.kill('SIGKILL');
    this.#relays.clear();
  }
}

/**
 * Waits for the state itself: the real server has read Claude Code's session list once (`sources.sessions` in its
 * /api/state has an `updatedAt`), however long a busy machine takes to start it and run the fake claude; the test's
 * own time limit bounds it. A read that failed is waited through, as the server's poller tries again by itself (a
 * first read on a busy Mac can fail): each new error is said once, so when the limit ends the wait its output names
 * the last one (node:test's own message for a timed-out hook cannot carry it).
 */
export async function sessionsRead(state: () => Promise<unknown>, say: (line: string) => void = (line) => console.log(`# ${line}`)): Promise<void> {
  let last: string | null = null;
  for (;;) {
    const read = ((await state()) as { sources?: { sessions?: { updatedAt: number | null; error: string | null } } }).sources?.sessions;
    if (read?.updatedAt) return;
    if (read?.error && read.error !== last) {
      last = read.error;
      say(`the server could not read the sessions yet, and tries again: ${last}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** Waits for the state itself: tries `check` every 20 ms until it holds, and fails with `what` after `limitMs`. */
export async function waitFor(check: () => boolean, what: string, limitMs = 30_000): Promise<void> {
  const until = Date.now() + limitMs;
  while (!check()) {
    if (Date.now() > until) throw new Error(`gave up waiting for: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/**
 * Writes `data` to a child's stdin and closes it, for a command that may exit before it reads (a shell that cannot
 * find its program): the write then fails with EPIPE, which says nothing about the test. Any other error still throws.
 */
export function endStdin(child: ChildProcess, data: string): void {
  child.stdin?.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code !== 'EPIPE') throw error;
  });
  child.stdin?.end(data);
}

/** Whether a process `pid` still runs. */
export function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * A program for `node -e` that stands in for a hung command: it starts a child of its own (so the group has
 * two members), writes `<its pid> <the child's pid>` to `pidFile`, and waits. With `ignoreTerm` it also
 * ignores SIGTERM, so only SIGKILL ends it.
 */
export const hungProgram = (pidFile: string, ignoreTerm = false): string =>
  `const fs = require('node:fs');
   ${ignoreTerm ? "process.on('SIGTERM', () => {});" : ''}
   const g = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1 << 30)'], { stdio: 'ignore' });
   fs.writeFileSync(${JSON.stringify(pidFile)} + '.tmp', process.pid + ' ' + g.pid);
   fs.renameSync(${JSON.stringify(pidFile)} + '.tmp', ${JSON.stringify(pidFile)});
   setInterval(() => {}, 1 << 30);`;

/** The two pids a hungProgram wrote, once it has written them. */
export async function hungPids(pidFile: string): Promise<{ command: number; child: number }> {
  await waitFor(() => existsSync(pidFile), 'the hung command to start');
  const [command, child] = readFileSync(pidFile, 'utf8').split(' ').map(Number);
  return { command: command!, child: child! };
}
