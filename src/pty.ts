import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { whichIn } from './platform/index.ts';
import { claudeMissing } from './serverPath.ts';
import { childEnv } from './sessionEnv.ts';

/** The part of a node-pty terminal Bulbboard uses, so tests can pass a fake. */
export interface Pty {
  readonly pid: number;
  onData(listener: (data: string) => void): void;
  onExit(listener: (exit: { exitCode: number; signal?: number }) => void): void;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(signal?: string): void;
}

export type PtyFactory = (
  file: string,
  args: string[],
  options: { cwd: string; cols: number; rows: number; env?: Record<string, string> },
) => Pty;

/** What node-pty offers that Bulbboard uses. */
type NodePty = { spawn: typeof import('node-pty').spawn };

/** Loads node-pty. Replaceable only so a test can make it fail the way a missing native build does. */
const realLoader = (): NodePty => createRequire(import.meta.url)('node-pty') as NodePty;
let load = realLoader;
let loaded: { pty: NodePty } | { error: string } | null = null;

/** Tests: use another loader (or the real one again, with no argument) and forget what was loaded. */
export function setPtyLoader(loader?: () => NodePty): void {
  load = loader ?? realLoader;
  loaded = null;
}

/** The fix to try when node-pty does not load; the README says the same for Linux. */
export const PTY_LOAD_FIX = 'npm rebuild -g node-pty --foreground-scripts (without -g in a clone); on Linux it needs python3, make and g++';

/**
 * node-pty is loaded on the first terminal, not when the server starts: its native part can fail to load
 * (no compiler on Linux, install scripts blocked), and that must not stop the server. The cause is kept
 * (see ptyLoadError) for Health and for the terminal tabs. One attempt only; a rebuild needs a restart.
 */
function nodePtyOrCause(): NodePty | string {
  if (loaded === null) {
    try {
      loaded = { pty: load() };
    } catch (err) {
      loaded = { error: err instanceof Error ? err.message.split('\n')[0]! : String(err) };
    }
  }
  return 'pty' in loaded ? loaded.pty : `node-pty did not load (${loaded.error}). Try: ${PTY_LOAD_FIX}`;
}

/** Why node-pty cannot be used, in a sentence with the fix, or null when it loads. */
export function ptyLoadError(): string | null {
  const found = nodePtyOrCause();
  return typeof found === 'string' ? found : null;
}

/**
 * A spawn that failed for want of a right (EPERM, EACCES, posix_spawnp: spawn-helper cannot run) gets the fix.
 * posix_spawnp fails the same way when the program itself is not there: then that is said, with the PATH it
 * was looked for on, and not the spawn-helper hint.
 */
export function spawnFailure(err: unknown, file?: string, env: NodeJS.ProcessEnv = process.env): Error {
  const text = err instanceof Error ? err.message : String(err);
  if (!/EPERM|EACCES|posix_spawnp/i.test(text)) return err instanceof Error ? err : new Error(text);
  const missing = file === undefined ? null : notFound(file, env);
  if (missing) return new Error(`${text}: ${missing}`);
  return new Error(`${text} (node-pty's spawn-helper may not be executable: run "chmod +x" on it, or "sudo chmod +x" after a sudo install)`);
}

/**
 * Why `file` cannot be started from `env`, or null when it can be found: node-pty starts a program that is
 * not there without an error (the terminal just ends), so it is looked up first. claude gets the fix.
 */
export function notFound(file: string, env: NodeJS.ProcessEnv): string | null {
  if (path.isAbsolute(file) ? existsSync(file) : whichIn(env, file) !== null) return null;
  if (file === 'claude') return claudeMissing(env.PATH ?? '');
  return path.isAbsolute(file) ? `${file} was not found` : `${file} is not on the PATH of Bulbboard's server (${env.PATH ?? ''})`;
}

export const spawnPty: PtyFactory = (file, args, { cwd, cols, rows, env }) => {
  const nodePty = nodePtyOrCause();
  if (typeof nodePty === 'string') throw new Error(nodePty);
  const lookup = env ? { ...process.env, ...env } : process.env;
  const missing = notFound(file, lookup);
  if (missing) throw new Error(missing);
  let term: ReturnType<NodePty['spawn']>;
  try {
    term = nodePty.spawn(file, args, { name: 'xterm-256color', cwd, cols, rows, env: childEnv(process.env, env) });
  } catch (err) {
    throw spawnFailure(err, file, lookup);
  }
  return {
    get pid() {
      return term.pid;
    },
    onData: (listener) => void term.onData(listener),
    onExit: (listener) => void term.onExit(listener),
    write: (data) => term.write(data),
    resize: (c, r) => term.resize(c, r),
    kill: (signal) => term.kill(signal),
  };
};
