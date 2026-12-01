// What the server says about itself in server.log: a line with a time and the part that spoke, a cap on the
// file's size, and the reason a crash leaves behind. The log is stdout and stderr of the process, which the
// login item (launchd, systemd) appends to a file; the 80-odd console calls in the code write to it as they are.
import { copyFile, stat, truncate } from 'node:fs/promises';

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
    await truncate(file, 0);
    return size;
  } catch {
    return null;
  }
}

/** Why something was thrown or rejected: the stack of an Error, else its text. */
export function describeReason(reason: unknown): string {
  if (reason instanceof Error) return reason.stack ?? `${reason.name}: ${reason.message}`;
  return typeof reason === 'string' ? reason : (JSON.stringify(reason) ?? String(reason));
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
