// The page at the end of `bulbboard setup`: once the server the login item started answers, setup opens it
// the way `bulbboard open` does (bin/bulbboard.mjs), so the first visit, with the setup guide and the tour,
// follows the install by itself. `bulbboard open` is printed either way.

import { readFile } from 'node:fs/promises';
import { setTimeout as sleepFor } from 'node:timers/promises';
import { bulbboardAnswers, openPage } from './launch.ts';
import { appPaths } from './paths.ts';
import { type Runner, run as realRun } from './run.ts';
import { SettingsStore } from './settings.ts';
import { TIMING } from './timing.ts';

/** How long setup waits for the server it started to answer: a first start on a busy Mac takes seconds. */
export const SETUP_OPEN_WAIT_MS = 30_000;
/** The pause between two asks. */
export const SETUP_OPEN_PAUSE_MS = 1_000;

/**
 * Whether setup opens the page at its end: only for a person at a terminal (never in a script, a session's
 * Bash tool or Homebrew's test, where stdout is no terminal), only after it made its changes (`applied`: not
 * a dry run, a no or "Nothing to change"), not after --remove, and only when it started the server (the login item).
 */
export function opensPage(o: { stdoutTerminal: boolean; remove: boolean; applied: boolean; login: boolean }): boolean {
  return o.stdoutTerminal && !o.remove && o.applied && o.login;
}

/** The server and the browser, as setup sees them; tests pass fakes. */
export interface PageOpener {
  /** Whether a Bulbboard of yours answers with the token (launch.ts bulbboardAnswers), asked within `withinMs`. */
  answers(withinMs: number): Promise<boolean>;
  /** Opens the page as `bulbboard open` does; why it failed, or null. */
  open(): Promise<string | null>;
}

/** How long setup asks the server, how often, its clock and how it pauses (tests pass a clock of their own). */
export interface OpenWait {
  waitMs?: number;
  pauseMs?: number;
  /** A monotonic clock in ms: a change of the wall clock does not move the deadline. */
  now?: () => number;
  sleep?: (ms: number) => Promise<unknown>;
}

/** `promise`, or `fallback` once `ms` passed, whichever comes first; the timer is cleared either way, so it holds nothing open. */
async function within<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), Math.max(0, ms));
  });
  try {
    return await Promise.race([promise, late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Asks until the server answers, then opens the page; ends at a deadline `waitMs` from now on a monotonic clock,
 * however long one ask takes (an lsof on a busy Mac can take seconds): each ask gets what is left and is cut off
 * at the deadline. Returns the line setup prints. A server that never answered gets no page: the browser would
 * show an error where the guide should be.
 */
export async function openWhenAnswering(
  opener: PageOpener,
  { waitMs = SETUP_OPEN_WAIT_MS, pauseMs = SETUP_OPEN_PAUSE_MS, now = () => performance.now(), sleep = (ms: number) => sleepFor(ms) }: OpenWait = {},
): Promise<string> {
  const end = now() + waitMs;
  const left = () => end - now();
  while (left() > 0) {
    if (await within(opener.answers(left()), left(), false)) {
      const problem = await opener.open();
      return problem ? `Could not open the page: ${problem}` : 'Opened the page in your browser.';
    }
    if (left() > 0) await sleep(Math.min(pauseMs, left()));
  }
  return `The server did not answer within ${Math.round(waitMs / 1000)} s, so the page was not opened; once it runs, the command above opens it.`;
}

/** The real server and browser for the data folder of `env`: its port and token, read again on each ask (the first start writes the token). */
export function pageOpener(env: NodeJS.ProcessEnv, run: Runner = realRun): PageOpener {
  const paths = appPaths(env);
  const token = async () => (await readFile(paths.token, 'utf8').catch(() => '')).trim();
  const port = async () => (await SettingsStore.load(paths.settings, env)).get('port');
  return {
    async answers(withinMs) {
      const t = await token();
      if (!t) return false;
      // A third each for the lsof of who listens, its one retry (at once, no pause) and the request, so a slow
      // lsof ends within what is left of setup's wait instead of its own 15 s, twice.
      const third = Math.max(1, Math.floor(withinMs / 3));
      return bulbboardAnswers(await port(), t, {
        run,
        timeoutMs: Math.min(TIMING.timeout.probeMs, third),
        ownerTimeoutMs: Math.min(TIMING.timeout.portOwnerMs, third),
        ownerPauseMs: 0,
      });
    },
    async open() {
      return openPage(`http://127.0.0.1:${await port()}/#token=${await token()}`, paths.dir, run);
    },
  };
}
