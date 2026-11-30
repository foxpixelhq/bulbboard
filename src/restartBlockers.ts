// What a restart of this server would cut off, so a restart nobody asked for (after brew or npm upgraded
// Bulbboard outside the page, onto a newer build on disk) waits until it costs nothing. A restart ends the server's
// child processes (src/main.ts shutdown: terminals.closeAll, stopAll), and these are the ones it cannot give back:
//  - a terminal tab that runs something of its own (`claude` for a trust prompt, `claude auth login`):
//    killed, and not saved with the tabs (saveTabs keeps only attach tabs). An attach tab is no loss: it only
//    views a background session, which the Claude daemon keeps running, and the tab is reattached after the restart.
//  - a session start that has not answered yet (`claude --bg` is mid-flight; SessionControl counts it).
//  - a queued start marked as starting: it would only be tried again after UNCERTAIN_MS.
// And what a restart would land in the middle of, in the folder Bulbboard runs from:
//  - a heavy run there (the release gate's tests, a build): the files may move again when it ends. A heavy run in another
//    folder (a worktree, another repo) does not wait for this server, so it does not hold the restart up.
//  - `npm run release` there: it moves HEAD and makes the tag, and the restart should come after it, onto the release.
//  - for the restart Bulbboard makes by itself only, the Update window open on the page: someone is reading what an
//    update changes, and a person who clicks Restart has already decided.
// Not here: the page's own unsent text. A restart does not touch the page; the page reloads itself only when
// nothing is typed in it (public/updates.js, checkPageAge).
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { TerminalInfo } from './terminals.ts';

export interface RestartState {
  terminals: TerminalInfo[];
  /** Session starts that have not answered yet (SessionControl.startsInFlight). */
  startsInFlight: number;
  /** Names of queued starts that are being started (StartQueue.startingNames). */
  queueStarting: string[];
  /** The commands of the heavy runs in the folder Bulbboard runs from (src/heavyRun.ts, heavyRunsNow). */
  heavyRuns: string[];
  /** `npm run release` runs in that folder (releaseRunning). */
  releasing: boolean;
  /** A page has the Update window open (its last state poll said so); only for the restart by itself. */
  updateWindowOpen: boolean;
}

export function restartBlockers({ terminals, startsInFlight, queueStarting, heavyRuns, releasing, updateWindowOpen }: RestartState): string[] {
  const reasons: string[] = [];
  for (const t of terminals) {
    if (t.exited || t.kind === 'attach') continue;
    reasons.push(`the terminal "${t.label}" is still running`);
  }
  if (startsInFlight > 0) reasons.push(startsInFlight === 1 ? 'a session is starting' : `${startsInFlight} sessions are starting`);
  for (const name of queueStarting) reasons.push(`the queued start ${name} is starting`);
  for (const command of heavyRuns) reasons.push(`the heavy run ${command} is running in this folder`);
  if (releasing) reasons.push('a release (npm run release) is being made in this folder');
  if (updateWindowOpen) reasons.push('the Update window is open on the page');
  return reasons;
}

/**
 * `cwd` is the folder Bulbboard runs from (any of `roots`: the path it was started with and its real path) or a folder
 * inside it, but not a worktree kept in it under .claude/worktrees: a heavy run there tests another branch.
 */
export function inRunFolder(cwd: string, roots: string[]): boolean {
  return roots.some((root) => {
    const rel = path.relative(root, cwd);
    if (rel === '') return true;
    if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return false;
    const [first, second] = rel.split(path.sep);
    return !(first === '.claude' && second === 'worktrees');
  });
}

/** What `npm run release` leaves in the clone's git folder while it runs (scripts/release.ts): its process id. */
export const RELEASE_MARK = 'bulbboard-release.json';

/** Marks a release as running in `gitDir` and gives back what removes the mark. A folder it cannot write to marks nothing: the release goes on. */
export function markRelease(gitDir: string, pid = process.pid): () => void {
  const file = path.join(gitDir, RELEASE_MARK);
  try {
    writeFileSync(file, `${JSON.stringify({ pid })}\n`, { mode: 0o600 });
  } catch {
    return () => {};
  }
  return () => rmSync(file, { force: true });
}

/** A release is running in `gitDir`: its mark is there and the process that wrote it lives. A mark of a process that is gone counts for nothing. */
export function releaseRunning(gitDir: string, alive: (pid: number) => boolean): boolean {
  try {
    const mark: unknown = JSON.parse(readFileSync(path.join(gitDir, RELEASE_MARK), 'utf8'));
    const pid = typeof mark === 'object' && mark !== null ? (mark as { pid?: unknown }).pid : null;
    return typeof pid === 'number' && Number.isInteger(pid) && pid > 0 && alive(pid);
  } catch {
    return false;
  }
}
