// @ts-check
// Which needs the Inbox draws, as the page (public/app.js) and the visual checks (test/visual/check.ts) read them.
// Whether a need blocks is not decided here: the state gives each one its weight (needWeight in src/state.ts). This
// only says where a need is drawn, so the page and its check count the same rows.

/**
 * @typedef {{ kind: string, weight: 'blocking' | 'informational' }} Weighed
 */

/**
 * The needs that only point at something the page lists elsewhere: a session that waits in To decide and the call
 * slot, findings in Agent notes, an MCP server in Health. The Inbox draws no card for them. A kind that is not named here
 * is drawn, so a new informational need shows up as a notice by default instead of going missing. Guardrails are not
 * named: one that waits for the person's tap is one quiet line (a count), led to Needs your tap in Agent notes.
 */
const OWN_HOME = new Set(['waiting', 'findings', 'mcp']);

/** What counts in the Inbox and on its badge: the needs the state weighs as blocking. */
export const blockingNeeds = (/** @type {Weighed[]} */ needs) => needs.filter((n) => n.weight === 'blocking');

/** Under Needs you: the blockers, a session that waits left out (its question is in To decide). */
export const needsBand = (/** @type {Weighed[]} */ needs) => blockingNeeds(needs).filter((n) => n.kind !== 'waiting');

/** Under For your information: the informational needs that have no home of their own. */
export const noticeNeeds = (/** @type {Weighed[]} */ needs) => needs.filter((n) => n.weight === 'informational' && !OWN_HOME.has(n.kind));
