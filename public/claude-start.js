// @ts-check
// Why Claude Code cannot be started, in one form: the server's sessions error (src/sources/claude.ts) is built
// here and the page's short line (public/app.js) is cut from it here, so the two cannot drift. A plain module
// with no imports, so the page loads it as it is and the server imports it.

/** How the sessions error starts when `claude` itself cannot be run (not on the PATH, or not executable). */
export const CANNOT_START = 'Claude Code cannot be started: ';

/**
 * The sessions error: the spawn error, then the advice after the first ". ". A spawn error from Node
 * ("spawn claude ENOENT") holds no ". ", so that is where the page cuts.
 * @param {string} spawnError
 * @param {string} advice
 */
export function cannotStart(spawnError, advice) {
  return `${CANNOT_START}${spawnError.replace(/\.$/, '')}. ${advice}`;
}

/**
 * "Claude Code cannot be started: spawn claude ENOENT, retrying": the error without its advice, which Health
 * shows; null for any other error.
 * @param {string | null | undefined} error
 */
export function cannotStartShort(error) {
  if (!error?.startsWith(CANNOT_START)) return null;
  const end = error.indexOf('. ', CANNOT_START.length);
  return `${end < 0 ? error.replace(/\.$/, '') : error.slice(0, end)}, retrying`;
}
