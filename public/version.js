// @ts-check
// Which Bulbboard this page is, and which one answers on its port. The server reads its code once,
// at start, and the page files from disk at each request; after a pull the page can be newer than the
// server. When the two then do not get on (the server cannot prove itself the way this page asks), the
// status screen says the server is older, instead of calling it a stranger.
//
// The page knows its build from the meta the server wrote into it (src/server.ts, withBuild); a server
// older than that writes none. The server tells its own at /api/version, which needs no token. Neither
// is a proof: the page still sends the token only to a server that proves it holds it (handshake.js).
// Plain functions, so the tests run them in Node too.

import { showStatus } from './status.js';
import { compare, serverOlderThanPage } from './build-order.js';

export { serverOlderThanPage };

/** Without an answer in this long, the server's build is not known. */
const TIMEOUT_MS = 5000;
const VERSION = /^\d+\.\d+\.\d+$/;
const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const UPDATING = 'https://github.com/foxpixelhq/bulbboard/blob/main/docs/updates.md';

/** @typedef {{ version: string, commit: string | null }} Build A version, and the commit when it is known. */

/**
 * The build of this page's files, { version, commit }; null when the server that sent it wrote none.
 * @param {Pick<Document, 'querySelector'> | undefined} [doc] the page (none in Node, where the tests run)
 * @returns {Build | null}
 */
export function pageBuild(doc = globalThis.document) {
  const content = doc?.querySelector('meta[name="bulbboard-build"]')?.getAttribute('content') ?? '';
  const [version = '', commit = ''] = content.split(' ');
  return VERSION.test(version) ? { version, commit: COMMIT.test(commit) ? commit : null } : null;
}

/**
 * The build the server at `origin` says it runs; null when it says none (no /api/version, or no answer).
 * @param {string} origin
 * @param {typeof fetch} [fetchImpl]
 * @returns {Promise<Build | null>}
 */
export async function serverBuild(origin, fetchImpl = globalThis.fetch) {
  try {
    const res = await fetchImpl(`${new URL(origin).origin}/api/version`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    const body = await res.json();
    if (!res.ok || !VERSION.test(body?.version)) return null;
    return { version: body.version, commit: COMMIT.test(body.commit ?? '') ? body.commit : null };
  } catch {
    return null;
  }
}

/** @type {(b: Build) => string} */
export const label = (b) => (b.commit ? `${b.version} (${b.commit.slice(0, 7)})` : b.version);

/**
 * Whether the server this page could not get on with is another build than the page: { page, server,
 * older } with both builds (server null when it is too old to say), or null when the builds do not
 * explain it (the same build, or nothing known), and it stays a stranger.
 * @param {Build | null} page
 * @param {string} origin
 * @param {typeof fetch} [fetchImpl]
 * @returns {Promise<{ page: Build | null, server: Build | null, older: boolean } | null>}
 */
export async function otherBuild(page, origin, fetchImpl = globalThis.fetch) {
  const server = await serverBuild(origin, fetchImpl);
  // No build in this page: the server that sent it is from before builds were told, so older than it.
  if (!page) return server ? null : { page: null, server: null, older: true };
  if (!server || (server.version === page.version && server.commit === page.commit)) return null;
  return { page, server, older: compare(server.version, page.version) <= 0 };
}

/**
 * After the server failed to prove itself: when it runs another build than this page, the status screen
 * says so and how to restart it, and this returns true. The page still sends it no token.
 * @param {string} [origin]
 * @returns {Promise<boolean>}
 */
export async function explainOtherBuild(origin = location.origin) {
  const other = await otherBuild(pageBuild(), origin);
  if (!other) return false;
  const { port } = new URL(origin);
  const running = other.server ? `Bulbboard ${label(other.server)}` : 'a Bulbboard from before this page';
  const page = other.page ? ` (${label(other.page)})` : '';
  showStatus({
    kind: 'error',
    title: other.older ? 'Bulbboard is older than this page' : 'Bulbboard runs another version than this page',
    detail:
      `This page comes from the files on disk${page}, and port ${port} runs ${running}, which cannot prove itself the way this page asks. ` +
      'Restart Bulbboard to run the files on disk: press Ctrl+C where `npm start` runs and start it again, or quit the Mac app and open it again; ' +
      'the login item restarts with `launchctl kickstart -k gui/$(id -u)/com.bulbboard.server`. Until it proves itself, the page sends it no token.',
    help: { href: UPDATING, label: 'About updates' },
    fromPoll: true,
  });
  return true;
}
