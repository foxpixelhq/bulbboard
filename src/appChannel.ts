// The way from the server to the Mac app, for notifications. osascript's displayNotification belongs to
// Script Editor, so macOS attributes a notification sent that way to it, and a click on it opens Script
// Editor's empty Open panel. With the Bulbboard app running, the server hands the notice to the app,
// which posts it as itself (UNUserNotificationCenter); a click then brings the app forward on the view
// the notice names.
//
// The channel is a Unix domain socket in the data folder (app.sock, made by the app, owner only): nothing
// listens on the network, and only a process of your own account can connect. One request is one line of
// JSON, and the app accepts nothing but this shape (mac/Bulbboard.swift, "Notice: begin"):
//
//   {"v":1,"title":"…","message":"…","path":"/?app=open:<id>"}\n
//
// `path` is optional and is a path of the local page, never a URL: the app opens the page it already
// runs on that view, and refuses any other value. The app answers one line, "ok" (it posted the notice)
// or "no <reason>" (it could not, and why: AppWhy below), and the server then falls back to osascript,
// whose notices carry Script Editor's icon. An older app answers a bare "no".
//
// A second request, version 2, asks where the app's notifications stand without sending one (STATUS_LINE,
// notificationsOf, which Platform.appNotifications asks); Health shows a tile when they are denied.
import { connect } from 'node:net';
import path from 'node:path';
import { appPaths } from './paths.ts';
import type { Notice } from './platform/types.ts';

/** The socket's file name in the data folder. */
export const APP_SOCKET = 'app.sock';

/** Where the app listens: sockaddr_un holds 103 characters of path on macOS, so a longer one cannot be used. */
export const appSocketPath = (env: NodeJS.ProcessEnv = process.env): string => path.join(appPaths(env).dir, APP_SOCKET);

/**
 * The paths a notice may carry, which the app opens in its own window: the page itself, a session's
 * terminal by its background id, the orchestrator, or the Inbox (Calls for you). The app checks the same pattern.
 */
export const NOTICE_PATH = /^\/(\?app=(open:[A-Za-z0-9_-]{1,80}|orchestrator|inbox))?$/;

/**
 * How long the server waits for the app's answer. The app answers "no" after a third of it
 * (noticeAnswerSeconds in mac/Bulbboard.swift) and drops the notice, so a notice the server then shows
 * through osascript is never also posted by the app (test/mac-notice.test.ts holds the two apart).
 */
export const SEND_TIMEOUT_MS = 3000;

/** The longest title or message the app takes, in characters. */
export const NOTICE_TEXT_MAX = 300;

/** The page path that opens a session: its background id, the orchestrator, or (no id) the Inbox. */
export function pathForSession(s: { orchestrator: boolean; id: string | null }): string {
  if (s.orchestrator) return '/?app=orchestrator';
  return s.id !== null && /^[A-Za-z0-9_-]{1,80}$/.test(s.id) ? `/?app=open:${s.id}` : '/?app=inbox';
}

/** The Calls for you view: where a notice about the pause or about a session without a terminal leads. */
export const INBOX_PATH = '/?app=inbox';

/** The request line for `notice`; text over the limit is cut, a path that is not a page path is left out. */
export function noticeLine(notice: Notice): string {
  const cut = (text: string) => (text.length > NOTICE_TEXT_MAX ? `${text.slice(0, NOTICE_TEXT_MAX - 1)}…` : text);
  const body: { v: 1; title: string; message: string; path?: string } = { v: 1, title: cut(notice.title), message: cut(notice.message) };
  if (notice.path !== undefined && NOTICE_PATH.test(notice.path)) body.path = notice.path;
  return `${JSON.stringify(body)}\n`;
}

/**
 * Why the app, which was running and listening, did not post a notice (the word after "no"):
 * `denied` macOS does not allow Bulbboard's notifications (System Settings › Notifications),
 * `undecided` macOS has not been asked, or the question was not answered yet,
 * `invalid` the line was not a notice the app accepts, `failed` macOS refused to add it,
 * `late` the app did not get to it in time, `refused` an older app that says "no" and not why.
 */
export type AppWhy = 'denied' | 'undecided' | 'invalid' | 'failed' | 'late' | 'refused';
const APP_WHY: readonly string[] = ['denied', 'undecided', 'invalid', 'failed', 'late'];

/** What the app answered: true (it posted the notice), the reason it did not, or false (no app, no answer in time). */
export type AppAnswer = boolean | AppWhy;

/** The answer line of the app as an AppAnswer; a word that is not one of ours is a plain refusal. */
export function parseAnswer(answer: string): AppAnswer {
  const text = answer.trim();
  if (text === 'ok') return true;
  if (text !== 'no' && !text.startsWith('no ')) return false;
  const why = text.slice(2).trim();
  return APP_WHY.includes(why) ? (why as AppWhy) : 'refused';
}

/**
 * Hands `line` to the app listening on `socket` and resolves with what it answered: that it posted the
 * notice, why it did not, or false for everything else: no app (no socket, nobody behind it), no answer
 * within `timeoutMs`. Never rejects.
 */
export function askApp(socket: string, line: string, timeoutMs = SEND_TIMEOUT_MS): Promise<AppAnswer> {
  return new Promise((resolve) => {
    let answer = '';
    let done = false;
    const finish = (result: AppAnswer) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      client.destroy();
      resolve(result);
    };
    const client = connect(socket);
    const timer = setTimeout(() => finish(false), timeoutMs);
    client.setEncoding('utf8');
    client.on('connect', () => client.write(line));
    client.on('data', (chunk: string) => {
      answer += chunk;
      if (answer.includes('\n')) finish(parseAnswer(answer));
    });
    client.on('end', () => finish(answer === '' ? false : parseAnswer(answer)));
    client.on('error', () => finish(false));
  });
}

/**
 * The request that asks the app how macOS stands on its notifications, without sending one (version 2 of the
 * line; the app never asks macOS for the permission because of it). It answers in the words of a notice:
 * "ok" (allowed), "no denied", "no undecided". An older app does not know version 2 and answers "no invalid",
 * or a bare "no" (mac/Bulbboard.swift, parseRequest).
 */
export const STATUS_LINE = `${JSON.stringify({ v: 2, ask: 'notifications' })}\n`;

/**
 * Where the Bulbboard app's notifications stand, as Health knows it. A state of the app, which is why it is a type of
 * its own next to AppWhy: AppWhy says why one notice was not posted (and has `invalid`, `failed`, `late`, `refused`,
 * which are no state), this says what macOS allows. The two share the transport (AppAnswer, askApp, parseAnswer) and
 * notificationsOf maps one to the other.
 * `none` no app running (no socket, nobody behind it, no answer in time), `unknown` an app that does not say (an older one,
 * or one that answered with something else than a state), `allowed`, `undecided` macOS has not been asked, `denied`.
 * Only `denied` is a tile (src/healthTile.ts, appNotificationsTile): macOS asks about `undecided` itself.
 */
export type AppNotifications = 'none' | 'unknown' | 'allowed' | 'undecided' | 'denied';

/**
 * The state an app's answer to STATUS_LINE (or to a notice: true and the reason it was not posted) stands for.
 * An older app's answer is `unknown`, never `denied`.
 */
export function notificationsOf(answer: AppAnswer): AppNotifications {
  if (answer === true) return 'allowed';
  if (answer === false) return 'none';
  return answer === 'denied' || answer === 'undecided' ? answer : 'unknown';
}

/** What Health keeps of the polls: the state it shows, and whether a `denied` is being held over one answer that did not say. */
export interface NotificationsSeen {
  state: AppNotifications;
  held: boolean;
}

/**
 * The state after one more answer. An app that answers late or without a state (`unknown`) right after a `denied` keeps
 * the denial for that one poll, so the tile and the Health lamp's count do not flicker on a slow answer; a second
 * `unknown` in a row, and every other answer (an app that closed is `none`), is taken as it is.
 */
export function seenAfter(previous: NotificationsSeen | null, answer: AppNotifications): NotificationsSeen {
  if (answer === 'unknown' && previous?.state === 'denied' && !previous.held) return { state: 'denied', held: true };
  return { state: answer, held: false };
}

/** Whether the app posted the notice: askApp, without the reason. */
export async function sendToApp(socket: string, line: string, timeoutMs = SEND_TIMEOUT_MS): Promise<boolean> {
  return (await askApp(socket, line, timeoutMs)) === true;
}
