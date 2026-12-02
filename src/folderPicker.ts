// The system's folder window for Add folder when the page runs in a browser: the server runs on the same Mac, so
// it asks macOS through osascript's `choose folder` (the Mac app has its own, NSOpenPanel in mac/Bulbboard.swift).
// Typing the path stays the fallback, and the page offers it whenever this window cannot open.
import type { RunResult } from './run.ts';

/** What came of the folder window: a folder, a cancel, or a reason it could not open (no osascript, not allowed, too slow). */
export type FolderPick = { kind: 'chosen'; path: string } | { kind: 'cancelled' } | { kind: 'blocked'; reason: string };

/** How long the window may stay open before the server stops waiting for it. */
export const PICK_TIMEOUT_MS = 10 * 60_000;

/** macOS's own osascript, by its absolute path: nothing on PATH stands in for it. */
export const OSASCRIPT = '/usr/bin/osascript';

/** osascript's arguments: the window comes to the front, and the answer is the folder's POSIX path. */
export const PICK_ARGS = [
  '-e', 'activate',
  '-e', 'set chosen to choose folder with prompt "Choose a folder that holds your git repos"',
  '-e', 'return POSIX path of chosen',
];

/** The person closed the window with Cancel (AppleScript error -128, "User canceled"). */
const CANCELLED = /\(-128\)|User cancell?ed/i;

/** Reads osascript's answer. A path without its trailing slash; anything that is neither a path nor a cancel is blocked. */
export function folderPickOf(result: Pick<RunResult, 'code' | 'stdout' | 'stderr' | 'timedOut' | 'spawnError'>): FolderPick {
  if (result.spawnError) return { kind: 'blocked', reason: `osascript could not start: ${result.spawnError}` };
  if (result.timedOut) return { kind: 'blocked', reason: 'The folder window stayed open too long and was given up.' };
  const said = result.stdout.trim();
  if (result.code === 0 && said.startsWith('/')) return { kind: 'chosen', path: said.length > 1 ? said.replace(/\/+$/, '') : said };
  if (CANCELLED.test(result.stderr)) return { kind: 'cancelled' };
  const why = result.stderr.trim().split('\n').pop() ?? '';
  return { kind: 'blocked', reason: why ? `macOS did not open the folder window: ${why}` : 'macOS did not open the folder window.' };
}

/** Opens the folder window on macOS and waits for it; elsewhere there is none here yet, so the path is typed. */
export async function pickFolder(
  os: NodeJS.Platform,
  run: (command: string, args: string[], options: { timeoutMs: number }) => Promise<RunResult>,
): Promise<FolderPick> {
  if (os !== 'darwin') return { kind: 'blocked', reason: 'There is no folder window here yet.' };
  return folderPickOf(await run(OSASCRIPT, PICK_ARGS, { timeoutMs: PICK_TIMEOUT_MS }));
}
