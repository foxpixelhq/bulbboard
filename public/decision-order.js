// @ts-check
// The decision register's age-out, as the page and the demo read it: the same rule as src/decisions.ts
// (`recency`, `agedOut`), with the numbers the server sends (state.decisions.recentKept and waitingKept).
// The page cannot import the server's TypeScript, so test/decision-order.test.ts runs both on the same
// registers and fails when they disagree.

/**
 * @typedef {{ id: string, createdAt: number, confirmedAt: number | null, restoredAt: number | null }} Ranked
 */

/** How new a decision counts for the age-out: when it was decided (created, or confirmed on the page), or restored. */
export const decisionRecency = (/** @type {Ranked} */ d) => Math.max(d.confirmedAt ?? d.createdAt, d.restoredAt ?? 0);

/** Newest first by recency; a higher id wins a tie. */
export const newestFirst = (/** @type {Ranked} */ a, /** @type {Ranked} */ b) =>
  decisionRecency(b) - decisionRecency(a) || Number(b.id.slice(1)) - Number(a.id.slice(1));

/**
 * Which of these unpinned decisions in force move to history so that `recentKept` stay, oldest first: waiting
 * ones past the newest `waitingKept` waiting go first, then the oldest of the rest.
 * @template {Ranked} T
 * @param {readonly T[]} recent
 * @param {{ recentKept: number, waitingKept: number }} bounds
 * @returns {T[]}
 */
export function agedOut(recent, { recentKept, waitingKept }) {
  const ranked = [...recent].sort(newestFirst);
  const over = ranked.length - recentKept;
  if (over <= 0) return [];
  const first = ranked.filter((d) => d.confirmedAt === null).slice(waitingKept).reverse();
  const rest = ranked.filter((d) => !first.includes(d)).reverse();
  return [...first, ...rest].slice(0, over).sort((a, b) => newestFirst(b, a));
}
