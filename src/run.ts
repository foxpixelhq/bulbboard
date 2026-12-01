import { spawn } from 'node:child_process';
import { closeSync, openSync } from 'node:fs';
import { childEnv } from './sessionEnv.ts';

export interface RunOptions {
  cwd?: string;
  timeoutMs: number;
  env?: Record<string, string>;
  /** true: `env` is the whole environment of the child, not what is added to ours (src/sessionEnv.ts). */
  replaceEnv?: boolean;
}

export interface RunResult {
  /** null when the process was killed or could not start. */
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  /** Set when the binary could not be started at all (for example not on PATH). */
  spawnError: string | null;
  durationMs: number;
  /** stdout or stderr went over MAX_OUTPUT, and what came after was dropped: the text is not all of it. */
  truncated: boolean;
}

export type Runner = (command: string, args: string[], options: RunOptions) => Promise<RunResult>;

export const MAX_OUTPUT = 10 * 1024 * 1024;

/** Process groups still running, so shutdown can stop them (they are detached from ours). */
const live = new Set<number>();

export function stopAll(): void {
  for (const pid of live) {
    try {
      process.kill(-pid, 'SIGTERM');
    } catch {
      // Already gone.
    }
  }
}

/**
 * Runs a command without a shell and never rejects. The child gets its own process group,
 * so a timeout also stops whatever it spawned (npm starts several processes).
 */
export const run: Runner = (command, args, options) =>
  new Promise((resolve) => {
    const started = Date.now();
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let truncated = false;
    let spawnError: string | null = null;

    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.replaceEnv ? { ...options.env } : childEnv(process.env, options.env),
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });
    const pid = child.pid;
    if (pid) live.add(pid);
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      if (stdout.length < MAX_OUTPUT) stdout += chunk;
      else truncated = true;
    });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      if (stderr.length < MAX_OUTPUT) stderr += chunk;
      else truncated = true;
    });

    const killGroup = (signal: NodeJS.Signals) => {
      try {
        if (child.pid) process.kill(-child.pid, signal);
      } catch {
        // Already gone.
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup('SIGTERM');
      setTimeout(() => killGroup('SIGKILL'), 2000).unref();
    }, options.timeoutMs);

    child.on('error', (err) => {
      spawnError = err.message;
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (pid) live.delete(pid);
      resolve({ code, stdout, stderr, timedOut, spawnError, durationMs: Date.now() - started, truncated });
    });
  });

/** What runToFiles gives back: the output is in the files it was given. */
export interface FileRunResult {
  code: number | null;
  timedOut: boolean;
  spawnError: string | null;
  durationMs: number;
}

/**
 * Runs a command without a shell, its output written straight to two files (never through a pipe), in a
 * process group of its own: at the time limit the whole group gets SIGTERM, then SIGKILL, so nothing it
 * started outlives it. Never rejects. For runs a script bounds by hand, such as an eval's `claude -p` turn.
 */
export function runToFiles(command: string, args: string[], options: { cwd?: string; env: NodeJS.ProcessEnv; timeoutMs: number; stdout: string; stderr: string }): Promise<FileRunResult> {
  return new Promise((resolve) => {
    const started = Date.now();
    const out = openSync(options.stdout, 'w');
    const err = openSync(options.stderr, 'w');
    let timedOut = false;
    let spawnError: string | null = null;
    const child = spawn(command, args, { cwd: options.cwd, env: options.env, stdio: ['ignore', out, err], detached: true });
    closeSync(out);
    closeSync(err);
    const pid = child.pid;
    if (pid) live.add(pid);
    const killGroup = (signal: NodeJS.Signals) => {
      try {
        if (pid) process.kill(-pid, signal);
      } catch {
        // Already gone.
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup('SIGTERM');
      setTimeout(() => killGroup('SIGKILL'), 2000).unref();
    }, options.timeoutMs);
    const done = (code: number | null) => {
      clearTimeout(timer);
      if (pid) live.delete(pid);
      // What the command started may still run after it ended by itself: the group goes with it.
      killGroup('SIGTERM');
      resolve({ code, timedOut, spawnError, durationMs: Date.now() - started });
    };
    child.on('error', (e) => {
      spawnError = e.message;
      if (pid === undefined) done(null);
    });
    child.on('exit', (code) => done(code));
  });
}

/** A long-running child that Bulbboard stops itself: no timeout, no output kept. */
export interface Daemon {
  readonly pid: number | null;
  /** Settles once, when the process has exited or could not start. */
  readonly exited: Promise<{ code: number | null; spawnError: string | null }>;
  stop(): void;
}

export type DaemonSpawner = (command: string, args: string[]) => Daemon;

/**
 * Starts a process that runs until stop() (or until it ends by itself), without a shell. `run` waits
 * for its command to finish, so a process meant to keep running needs this handle instead.
 */
export const spawnDaemon: DaemonSpawner = (command, args) => {
  const child = spawn(command, args, { env: childEnv(process.env), stdio: 'ignore' });
  let spawnError: string | null = null;
  const exited = new Promise<{ code: number | null; spawnError: string | null }>((resolve) => {
    child.on('error', (err) => {
      spawnError = err.message;
      // A process that never started emits no exit.
      if (child.pid === undefined) resolve({ code: null, spawnError });
    });
    child.on('exit', (code) => resolve({ code, spawnError }));
  });
  return {
    pid: child.pid ?? null,
    exited,
    stop: () => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    },
  };
};

/** One line explaining why a command did not succeed, for the dashboard. */
export function describeFailure(label: string, result: RunResult, timeoutMs: number): string {
  if (result.spawnError) return `${label} could not start: ${result.spawnError}`;
  if (result.timedOut) return `${label} did not finish within ${Math.round(timeoutMs / 1000)} s`;
  const detail = firstLine(result.stderr) ?? firstLine(result.stdout);
  return `${label} exited with code ${result.code}${detail ? `: ${detail}` : ''}`;
}

function firstLine(text: string): string | null {
  const line = text.split('\n').find((l) => l.trim() !== '');
  return line ? line.trim().slice(0, 300) : null;
}

/** Maps over items with at most `limit` running at once. */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}
