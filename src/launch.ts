import { randomBytes } from 'node:crypto';
import { readFile, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { NOTIFICATIONS_PANE, NO_FULL_DISK_ACCESS, PRIVACY_PANES, type PrivacyPane } from './macAccess.ts';
import { isRecord } from './parsers/errors.ts';
import { platformFor } from './platform/index.ts';
import { type OwnerDeps, listenerOwner, lsofPath, ownerDeps } from './platform/listenerOwner.ts';
import { type Runner, describeFailure, run } from './run.ts';
import { writeAtomically } from './store.ts';

const QUERY_TIMEOUT_MS = 10_000;

/**
 * Opens the page in your browser without the token in any process's arguments, which other accounts on
 * this machine can read with ps. The link goes into a redirect page, open.html in Bulbboard's folder,
 * mode 600 like the token file beside it, and the platform's opener (src/platform/) is given only that
 * file. The browser lands on the same /#token=… link the terminal prints, so the page signs in as it
 * always has. Returns why it failed, or null.
 */
export async function openPage(url: string, dir: string, runner: Runner = run, os: NodeJS.Platform = process.platform): Promise<string | null> {
  const file = path.resolve(dir, OPEN_FILE);
  try {
    // The link lands on /?open=<mark>#token=…: the mark (not secret) tells the server that the page loaded
    // through this very file, which is when forgetOpenFile removes it.
    const [address = '', ...fragment] = url.split('#');
    const mark = `open=${randomBytes(16).toString('hex')}`;
    const marked = `${address}${address.includes('?') ? '&' : '?'}${mark}`;
    await writeAtomically(file, redirectPage(fragment.length > 0 ? `${marked}#${fragment.join('#')}` : marked));
  } catch (err) {
    return `Could not write ${file}: ${err instanceof Error ? err.message : String(err)}`;
  }
  return platformFor(os, { run: runner }).openFile(file);
}

/** The redirect page in Bulbboard's folder; it holds a link with the token, so it lives only as long as the load needs it. */
const OPEN_FILE = 'open.html';
/**
 * How long open.html may wait for a browser that never loaded the page (closed at once, no browser
 * set). Long enough for a slow start of a browser on a busy Mac; the file is private (600) meanwhile.
 */
export const OPEN_FILE_MAX_AGE_MS = 5 * 60_000;

/**
 * Removes open.html once it is not needed: when `via` is the mark of the load that came through it (the
 * server saw /?open=<mark>), or, for any other call, when it is older than OPEN_FILE_MAX_AGE_MS. A load
 * with another mark or none (a reloaded tab) leaves a younger file for the browser that has not read it
 * yet, which is what keeps a slow start working. Only this one file in `dir` is ever touched.
 */
export async function forgetOpenFile(dir: string, via: string | null, now: number = Date.now()): Promise<void> {
  const file = path.resolve(dir, OPEN_FILE);
  try {
    if (via !== null && (await readFile(file, 'utf8')).includes(`open=${via}`)) {
      await rm(file, { force: true });
      return;
    }
    if (now - (await stat(file)).mtimeMs > OPEN_FILE_MAX_AGE_MS) await rm(file, { force: true });
  } catch {
    // Already gone, or not ours to read: nothing to remove.
  }
}

const HTML_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/** A file the browser opens and leaves at once for `url`. */
function redirectPage(url: string): string {
  const href = url.replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]!);
  return [
    '<!doctype html>',
    '<meta charset="utf-8">',
    '<meta name="referrer" content="no-referrer">',
    `<meta http-equiv="refresh" content="0; url=${href}">`,
    '<title>Bulbboard</title>',
    `<p><a href="${href}">Open Bulbboard</a></p>`,
    '',
  ].join('\n');
}

/**
 * Whether to open the page in the browser: always with --open, and on a first start from a terminal.
 * The Mac app and the login item start the server with no terminal; the app shows the page itself.
 */
/**
 * Opens System Settings at Files and Folders. Only the pane's name comes in; the URL is the fixed one
 * in PRIVACY_PANES, so nothing from a request, and no token, reaches argv. Any other name, Full Disk
 * Access among them, opens nothing (NO_FULL_DISK_ACCESS says why).
 */
export async function openSettingsPane(pane: PrivacyPane, runner: Runner = run): Promise<string | null> {
  if (!Object.hasOwn(PRIVACY_PANES, pane)) return `Bulbboard only opens Files and Folders. ${NO_FULL_DISK_ACCESS}`;
  return openPane(PRIVACY_PANES[pane], runner);
}

/** Opens System Settings at Notifications, by the fixed address in NOTIFICATIONS_PANE; null when it opened, else why not. */
export const openNotificationsPane = (runner: Runner = run): Promise<string | null> => openPane(NOTIFICATIONS_PANE, runner);

/** `open` on one of the fixed pane addresses (macAccess.ts): null when it opened, else why not. The address is never built from a request. */
async function openPane(address: string, runner: Runner): Promise<string | null> {
  const result = await runner('/usr/bin/open', [address], { timeoutMs: QUERY_TIMEOUT_MS });
  return result.code === 0 ? null : describeFailure('open', result, QUERY_TIMEOUT_MS);
}

/** The lsof that tells who listens on the port (src/platform/listenerOwner.ts). */
export { lsofPath } from './platform/listenerOwner.ts';

export function shouldOpen(options: { argv: string[]; firstStart: boolean; terminal: boolean }): boolean {
  return options.argv.includes('--open') || (options.firstStart && options.terminal);
}

/**
 * What to do when a Bulbboard of yours already holds the port; its link is printed either way. From
 * a terminal a person ran it, so that is success. Without one it is the login item, which launchd
 * restarts only after a failed exit: exit 1, so it comes back once the port is free (the Mac app quits).
 */
export function whenAlreadyRunning(options: { argv: string[]; terminal: boolean }): { exitCode: 0 | 1; open: boolean } {
  return { exitCode: options.terminal ? 0 : 1, open: options.argv.includes('--open') };
}

/** How listenerProblem starts when no process of yours holds the port: Bulbboard is not running. */
export const NOTHING_LISTENS = 'Nothing of yours listens';

/**
 * What listenerProblem takes besides the port: the operating system, and on Linux the token for the
 * proof when lsof, ss and /proc cannot tell. Left out, the real machine's (tests pass fakes).
 */
export type ListenerOptions = Partial<Omit<OwnerDeps, 'run' | 'timeoutMs' | 'pauseMs' | 'lsof'>>;

/**
 * Why the token must not go to the port, or null when a process of yours listens on 127.0.0.1 there,
 * where the probe connects (not ::1 or *, which may sit beside another one). The token keeps out other
 * users, so one of theirs holding the port must not be sent it. On a Mac lsof tells (it lists theirs
 * only to root, and the uid settles it then); on Linux lsof, ss, /proc or the listener's proof that it
 * holds the token (src/platform/listenerOwner.ts). When that cannot be told, the answer is no as well,
 * with the reason. An lsof that did not finish (a Mac under heavy load) is asked once more after
 * `pauseMs`; only an answer counts.
 */
export async function listenerProblem(
  port: number,
  run: Runner,
  timeoutMs: number,
  pauseMs = 2_000,
  lsofCommand: string | null = lsofPath(),
  options: ListenerOptions = {},
): Promise<string | null> {
  const answer = await listenerOwner(port, ownerDeps(run, timeoutMs, { ...options, pauseMs, lsof: lsofCommand }));
  if (answer.owner === 'mine') return null;
  if (answer.owner === 'unknown') return answer.problem;
  return `${NOTHING_LISTENS} on 127.0.0.1:${port} (is Bulbboard running?), so the token was not sent there.`;
}

/**
 * listenerProblem for a client that sends the token many times, such as one bulbboard command: lsof
 * runs once and its answer holds until forget(), so a command with several calls pays for one check.
 * A client that keeps going (bulbboard wait) forgets before each round, since Bulbboard may have
 * stopped and something else taken the port in between.
 */
export function listenerGuard(
  port: number,
  run: Runner,
  timeoutMs: number,
  options: ListenerOptions = {},
): { problem: () => Promise<string | null>; forget: () => void } {
  let answer: Promise<string | null> | null = null;
  return {
    problem: () => (answer ??= listenerProblem(port, run, timeoutMs, undefined, undefined, options)),
    forget: () => {
      answer = null;
    },
  };
}

/** Whether a process of yours listens on 127.0.0.1 at the port (see listenerProblem). */
export async function ownListener(port: number, run: Runner, timeoutMs: number, options: ListenerOptions = {}, pauseMs?: number): Promise<boolean> {
  return (await listenerProblem(port, run, timeoutMs, pauseMs, undefined, options)) === null;
}

/**
 * Whether a Bulbboard that takes this token answers on the port: a listener of yours whose
 * /api/sessions returns a session list. (The Mac app asks the same way, in mac/Bulbboard.swift.)
 * Anything else there, a Bulbboard with another token, or another user's process counts as no.
 * `ownerTimeoutMs` is for the lsof of who listens, which takes seconds on a Mac under heavy load, and
 * `ownerPauseMs` the pause before its one retry (listenerProblem's default without it); `timeoutMs` for the request.
 */
export async function bulbboardAnswers(
  port: number,
  token: string,
  options: { run: Runner; timeoutMs: number; ownerTimeoutMs: number; ownerPauseMs?: number },
): Promise<boolean> {
  if (!(await ownListener(port, options.run, options.ownerTimeoutMs, { token: () => token }, options.ownerPauseMs))) return false;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/sessions`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(options.timeoutMs),
    });
    if (res.status !== 200) return false;
    const body: unknown = await res.json();
    return isRecord(body) && Array.isArray(body.sessions);
  } catch {
    return false;
  }
}
