import { appendFileSync } from 'node:fs';
import path from 'node:path';
import { pathForSession } from './appChannel.ts';
import { ENV_PREFIX } from './brand.ts';
import type { Activity, SessionKind } from './parsers/agents.ts';
import { NOTIFY_ENV } from './platform/darwin.ts';
import { platformFor } from './platform/index.ts';
import type { Notice, NotifyExec, PlatformDeps, Sent } from './platform/types.ts';

export type { Notice } from './platform/types.ts';

export type NotifyLevel = 'waiting' | 'all' | 'off';

export interface Watched {
  sessionId: string;
  name: string;
  kind: SessionKind;
  activity: Activity;
  live: boolean;
  /** Started without a task and has not replied yet: it waits for its first request, not on a prompt. */
  fresh: boolean;
  where: string;
  /** The page path a click on its notification opens (src/appChannel.ts, pathForSession). */
  path?: string;
}

/** What ActivityWatch reads of a session: its names as the page shows them, and the view a click on its notification opens. */
export function watchedOf(
  s: { sessionId: string; id: string | null; kind: SessionKind; activity: Activity; live: boolean; fresh: boolean },
  names: { orchestrator: boolean; name: string; where: string },
): Watched {
  return {
    sessionId: s.sessionId,
    name: names.name,
    kind: s.kind,
    activity: s.activity,
    live: s.live,
    fresh: s.fresh,
    where: names.where,
    // Its terminal (a background session), the orchestrator, or Calls for you for one that has no terminal of its own.
    path: pathForSession({ orchestrator: names.orchestrator, id: s.kind === 'background' ? s.id : null }),
  };
}

/**
 * Turns session readings into notifications: a session that starts waiting for you and, at level
 * "all", a background session that finished. The first reading only sets the baseline, so a restart
 * does not repeat old news. "Finished" needs two idle readings in a row, because one idle reading can
 * fall between two turns.
 */
export class ActivityWatch {
  #last: Map<string, Activity> | null = null;
  #maybeDone = new Set<string>();

  changes(sessions: Watched[], level: NotifyLevel): Notice[] {
    const before = this.#last;
    const live = sessions.filter((s) => s.live);
    this.#last = new Map(live.map((s) => [s.sessionId, s.activity]));
    const maybeDone = this.#maybeDone;
    this.#maybeDone = new Set();
    if (!before || level === 'off') return [];

    const notices: Notice[] = [];
    for (const s of live) {
      const was = before.get(s.sessionId);
      if (s.activity === 'waiting' && was !== 'waiting' && !s.fresh) {
        notices.push({ title: `${s.name}: Calling (waiting for you)`, message: s.where, ...(s.path ? { path: s.path } : {}), plain: { title: 'Calling: a session is waiting for you', message: 'Bulbboard' } });
      }
      if (level !== 'all' || s.kind !== 'background' || s.activity !== 'idle') continue;
      if (was === 'busy') this.#maybeDone.add(s.sessionId);
      else if (was === 'idle' && maybeDone.has(s.sessionId)) {
        notices.push({ title: `${s.name} finished`, message: s.where, ...(s.path ? { path: s.path } : {}), plain: { title: 'A session finished', message: 'Bulbboard' } });
      }
    }
    return notices;
  }
}

/**
 * The log line for a notice that went out through Script Editor (its icon, not Bulbboard's) because the Mac
 * app was running and declined it: once per reason, not for every notice, and again when the reason changes
 * or the app posts one in between. Null when there is nothing new to say.
 */
export class DeclinedNote {
  #last: string | null = null;

  line(sent: Sent): string | null {
    const declined = sent.sent ? (sent.declined ?? null) : null;
    if (declined === this.#last) return null;
    this.#last = declined;
    return declined
      ? `Notifications: the Bulbboard app is running but did not post one (${declined}), so it went out through Script Editor, with its icon. Settings › You › Notifications, Send a test, says what to do.`
      : null;
  }
}

/**
 * Whether Health's tile for the Mac app's notifications should be read again now: when the app ran and said why it
 * did not post a notice (a denial, or that macOS has not been asked), not at the next poll.
 */
export const appStateChanged = (sent: Sent): boolean => sent.sent &&sent.declined !== undefined;

export { NOTIFY_ENV, READ_NOTICE } from './platform/darwin.ts';
export type { NotifyExec, Sent } from './platform/types.ts';

/** The test harness sets this to 1 for every server it starts (startBulbboard in test/helpers.ts): a test home. */
export const TEST_HOME_ENV = `${ENV_PREFIX}TEST_HOME`;

/** Whether this server was started by the tests, which never reach the person's Notification Center or the Mac app. */
export const isTestHome = (env: NodeJS.ProcessEnv = process.env): boolean => env[TEST_HOME_ENV] === '1';

/** Where a test home's server writes the notices it would have shown, one JSON line each, in its data folder. */
export const NOTICE_LOG = 'notifications.log';

/**
 * The platform of a test home: a notice that would go out through osascript or notify-send goes to NOTICE_LOG in
 * `dir` instead, so a test can read what the server tried to show. A server whose test left it running (a worker ended,
 * the run was cut off) then cannot post made-up notices to the person's own Mac. (Those programs are run by absolute path,
 * so a stub on PATH would not stop them. The Mac app's socket lies in the server's own data folder, so a test home's
 * never reaches the person's app.)
 */
export function testHomeDeps(dir: string): Pick<PlatformDeps, 'notifyExec'> {
  return {
    notifyExec: (file, args, { env }) => {
      const line = { file, title: env[NOTIFY_ENV.title] ?? null, message: env[NOTIFY_ENV.message] ?? null, ...(file === '/usr/bin/osascript' ? {} : { args }) };
      try {
        // The text of a notice is the person's (session names, folders): the log is the owner's alone, as the data folder's other files.
        appendFileSync(path.join(dir, NOTICE_LOG), `${JSON.stringify(line)}\n`, { mode: 0o600 });
      } catch {
        // The folder is gone (the test ended): there is nothing to show it to.
      }
    },
  };
}

/**
 * Shows a notification through the platform layer (src/platform/): on macOS through osascript, with the
 * text in its environment, never in its arguments. Resolves with whether it went out, and why not.
 */
export function showNotification(notice: Notice, exec?: NotifyExec, platform: NodeJS.Platform = process.platform): Promise<Sent> {
  // A caller that passes its own exec (a test) never reaches a running Mac app through its socket either.
  return platformFor(platform, exec ? { notifyExec: exec, appNotice: async () => false } : {}).notify(notice);
}
