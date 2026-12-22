// What the server says about itself in server.log: a line with a time and the part that spoke, a cap on the
// file's size, and the reason a crash leaves behind. The log is stdout and stderr of the process, which the
// login item (launchd, systemd) appends to a file; the 80-odd console calls in the code write to it as they are.
import { chmod, copyFile, stat, truncate } from 'node:fs/promises';

/** One line for server.log: the time (UTC), the part that spoke and what it says. */
export function logLine(scope: string, message: string, now: Date = new Date()): string {
  return `${now.toISOString()} [${scope}] ${message}`;
}

/** Writes a line to server.log (stdout). */
export function log(scope: string, message: string): void {
  console.log(logLine(scope, message));
}

/** The server.log size at which a start keeps the old log aside and starts a new one. */
export const LOG_CAP_BYTES = 5 * 1024 * 1024;

/**
 * At start: a log over `cap` bytes is copied to `<file>.1` (the one before this replaces the one before that) and
 * emptied in place. In place, because the login item holds the file open for append, so a renamed file would go
 * on growing under its new name. Never throws: a log that cannot be trimmed is only a bigger log. Returns the
 * size it had when it was trimmed, or null when it was left alone.
 */
export async function trimLog(file: string, cap: number = LOG_CAP_BYTES): Promise<number | null> {
  try {
    const { size } = await stat(file);
    if (size <= cap) return null;
    await copyFile(file, `${file}.1`);
    // As private as the log (src/store.ts keepPrivate): a log the login item made may be 644, and so may a copy kept before.
    await chmod(`${file}.1`, 0o600);
    await truncate(file, 0);
    return size;
  } catch {
    return null;
  }
}

/** How often a running server looks at the size of its log again. */
export const LOG_CHECK_MS = 6 * 60 * 60 * 1000;

/**
 * trimLog on a timer, for a server that runs for weeks: `onTrim` is told the size each time the log was trimmed.
 * The timer never keeps the process alive. Returns what stops it, and `settled`, the look that runs now (for tests:
 * a look is a few file-system calls, so it may end long after the tick that started it).
 */
export function keepLogTrimmed(file: string, everyMs: number, onTrim: (size: number) => void, cap: number = LOG_CAP_BYTES): { stop: () => void; settled: () => Promise<void> } {
  let looking: Promise<void> = Promise.resolve();
  const timer = setInterval(() => {
    looking = trimLog(file, cap).then((size) => void (size !== null && onTrim(size)));
  }, everyMs);
  timer.unref();
  return { stop: () => clearInterval(timer), settled: () => looking };
}

/**
 * Why something was thrown or rejected: the stack of an Error. Anything else is named by its type and a short summary,
 * never by its values: a rejection can carry a token, and the log is kept for two generations.
 */
export function describeReason(reason: unknown): string {
  if (reason instanceof Error) return reason.stack ?? `${reason.name}: ${reason.message}`;
  if (typeof reason === 'string') return reason.length > 200 ? `${reason.slice(0, 200)}… (${reason.length} characters)` : reason;
  if (reason === null || reason === undefined) return String(reason);
  if (Array.isArray(reason)) return `array of ${reason.length}`;
  if (typeof reason === 'object') {
    const keys = Object.keys(reason);
    return `object with keys ${keys.length > 8 ? `${keys.slice(0, 8).join(', ')}, … (${keys.length} keys)` : keys.join(', ')}`;
  }
  return typeof reason === 'number' || typeof reason === 'boolean' || typeof reason === 'bigint' ? `${typeof reason} ${String(reason)}` : typeof reason;
}

/**
 * An error nothing caught ends the server, as Node does by default, but with its reason and a time in server.log
 * first (Node prints a stack with neither a time nor anything that tells it from the lines around it). Exit code 1.
 */
export function installCrashHandlers(
  target: { on: (event: 'unhandledRejection' | 'uncaughtException', listener: (reason: unknown) => void) => unknown } = process,
  exit: (code: number) => void = (code) => process.exit(code),
  write: (line: string) => void = (line) => console.error(line),
): void {
  const crash = (what: string) => (reason: unknown) => {
    write(logLine('crash', `${what}: ${describeReason(reason)}`));
    exit(1);
  };
  target.on('unhandledRejection', crash('unhandled rejection'));
  target.on('uncaughtException', crash('uncaught exception'));
}
