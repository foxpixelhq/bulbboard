// @ts-check
// Which of two builds is older. Pure, with no imports, so the tests run it in Node (version.js draws on the page).

/** @typedef {{ version: string, commit: string | null }} Build A version, and the commit when it is known. */

/** @type {(v: string) => number[]} */
const parts = (v) => v.split('.').map(Number);
/** @type {(a: string, b: string) => number} */
export const compare = (a, b) => {
  const [[x0 = 0, x1 = 0, x2 = 0], [y0 = 0, y1 = 0, y2 = 0]] = [parts(a), parts(b)];
  return x0 - y0 || x1 - y1 || x2 - y2;
};
/**
 * Whether the server runs older code than the page came from: the files on disk moved on under it, which a reload
 * cannot mend (the server sends the same page again) and a restart does. A lower version says so. The same version on
 * another commit does not say which is newer, and the page cannot order commits: the server can, in the build it
 * sends with its state (`build`, src/build.ts): the disk is newer than what runs (`staleSince`, `newer`), the page
 * is the build on disk and the server is the build that runs.
 * @param {Build} page
 * @param {Build} server
 * @param {{ staleSince?: number | null, newer?: boolean | null, running?: Build, disk?: Build } | null | undefined} [build] UpdateView.build
 */
export function serverOlderThanPage(page, server, build) {
  const byVersion = compare(server.version, page.version);
  if (byVersion !== 0) return byVersion < 0;
  if (!page.commit || !server.commit || page.commit === server.commit) return false;
  return build?.staleSince != null && build.newer === true && build.disk?.commit === page.commit && build.running?.commit === server.commit;
}

