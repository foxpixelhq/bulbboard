// @ts-check
// Agent notes: what the agents keep for themselves (findings they park, guardrails they write, the reviews
// they ask for), drawn read-only on a page of its own. This file holds what that page decides, so the page and its
// tests read the same rules: which notes show under which repo, what stays out of the global view, how a guardrail says
// where it came from. Nothing here touches the DOM.
//
// The repo vocabulary is the repo filter's (public/board.js, the one Tasks and the Roadmap have): REPO_ALL for every
// repo, REPO_NONE for the notes that are in no repo, else a repo's path. The page draws the filter with that file's
// fillRepoFilter; this file only answers it, with the same inRepo.
import { REPO_ALL, inRepo } from './board.js';

/** @typedef {{ name: string, path: string }} Repo */
/** @typedef {{ repo: string | null, status?: string }} FindingLike */
/** @typedef {{ repo: string | null, count: number }} Kept */
/** @typedef {{ repo: string | null, promoted: boolean, approved: boolean, retiredAt: number | null }} GuardrailLike */

/**
 * The repo a note names (a name, or a path, or none) as the filter reads it. A name no scanned repo has is its own repo,
 * so its notes still show under it.
 * @param {string | null | undefined} ref
 * @param {Repo[]} repos
 * @returns {Repo | null}
 */
export function repoOf(ref, repos) {
  if (!ref) return null;
  return repos.find((r) => r.path === ref || r.name === ref) ?? { name: ref, path: ref };
}

/**
 * The findings a view lists, and how many it keeps back. A finding of a local type (security) is not in the state
 * at all (src/findings.ts): the server sends only how many are open in each repo (`kept`). The view of every repo
 * says that number, and under one repo the page reads those findings whole (findings.read with the repo), so a
 * global view can only count them.
 * @template {FindingLike} F
 * @param {F[]} findings the open findings the state carries
 * @param {Kept[]} kept the open local findings, counted per repo
 * @param {Repo[]} repos
 * @param {string} shown
 * @returns {{ listed: F[], kept: number }}
 */
export function findingsIn(findings, kept, repos, shown) {
  const listed = findings.filter((f) => inRepo({ repo: repoOf(f.repo, repos) }, shown));
  return { listed, kept: shown === REPO_ALL ? kept.reduce((sum, k) => sum + k.count, 0) : 0 };
}

/**
 * The guardrails a view lists. A global one reaches every session, so every view has it; a repo's own show under
 * that repo (and in the view of every repo).
 * @template {GuardrailLike} G
 * @param {G[]} guardrails
 * @param {Repo[]} repos
 * @param {string} shown
 * @returns {{ global: G[], own: G[] }}
 */
export function guardrailsIn(guardrails, repos, shown) {
  const global = (/** @type {G} */ l) => !l.repo || l.promoted;
  return {
    global: guardrails.filter(global),
    own: guardrails.filter((l) => !global(l) && inRepo({ repo: repoOf(l.repo, repos) }, shown)),
  };
}

/**
 * The repo a review is about: a branch or a range names its repo (a path), a subject its repo (a name) or none, a folder none.
 * @param {{ target?: { kind: string, repo?: string | null } }} review
 * @param {Repo[]} repos
 */
export function reviewRepo(review, repos) {
  const t = review.target;
  return t && t.kind !== 'path' ? repoOf(t.repo, repos) : null;
}

/**
 * The repos the notes are in, as the filter wants its items: one `{ repo }` per note.
 * @param {{ findings: FindingLike[], kept: Kept[], guardrails: GuardrailLike[], reviews: Array<{ target?: { kind: string, repo?: string | null } }>, repos: Repo[] }} notes
 * @returns {Array<{ repo: Repo | null }>}
 */
export function filterItems({ findings, kept, guardrails, reviews, repos }) {
  return [
    ...findings.map((f) => ({ repo: repoOf(f.repo, repos) })),
    // A repo with only a security finding open is still a repo to choose: that is where it is read.
    ...kept.map((k) => ({ repo: repoOf(k.repo, repos) })),
    // A global guardrail is in no repo of its own: it does not put "No repo" in the filter.
    ...guardrails.filter((l) => l.repo && !l.promoted).map((l) => ({ repo: repoOf(l.repo, repos) })),
    ...reviews.map((r) => ({ repo: reviewRepo(r, repos) })),
  ];
}

// ---------- the tabs of the view, and what waits for the person ----------

/** The tabs of Agent notes, in order: the view opens on the first. */
export const NOTES_TABS = /** @type {const} */ ([
  ['waiting', 'Waiting for you'],
  ['findings', 'Findings'],
  ['guardrails', 'Guardrails'],
  ['reviews', 'Reviews'],
  ['analyses', 'Analyses'],
]);

/** @typedef {{ id: string, kind?: string, status: string, seenAt: number | null, result: { must: number } | null, target?: { kind: string, repo?: string | null } }} ReviewLike */

/** An analysis (a council's, or a legal research) advises; it has its own tab and never waits for an answer. */
export const isAnalysis = (/** @type {{ kind?: string }} */ r) => r.kind === 'analysis' || r.kind === 'legal';

/** A finished review not yet marked as read (the server's toDecide, src/review.ts). */
export const reviewToRead = (/** @type {ReviewLike} */ r) => r.seenAt === null && (r.status === 'done' || r.status === 'failed' || r.status === 'stopped');

/** A review that has a MUST open: finished, not read, with at least one MUST. It waits for the person until handed on or read. */
export const openMust = (/** @type {ReviewLike} */ r) => !isAnalysis(r) && r.seenAt === null && r.status === 'done' && (r.result?.must ?? 0) > 0;

/**
 * What Mark N as read marks: the finished reviews (or analyses) not read yet, except those with an open MUST. Those stay
 * until the person hands them on or marks them read themselves.
 * @template {ReviewLike} R
 * @param {R[]} list one tab's reviews
 * @returns {R[]}
 */
export const markableReviews = (list) => list.filter((r) => reviewToRead(r) && !openMust(r));

/**
 * What waits for the person, in the repos given: the guardrails to approve and the reviews with an open MUST.
 * @template {ReviewLike} R
 * @template {{ approved: boolean, autoActive?: boolean, retiredAt: number | null }} G
 * @param {G[]} guardrails
 * @param {R[]} reviews
 * @returns {{ guardrails: G[], reviews: R[], total: number }}
 */
export function waitingFor(guardrails, reviews) {
  const g = guardrails.filter((l) => !l.approved && !l.autoActive && l.retiredAt === null);
  const r = reviews.filter(openMust);
  return { guardrails: g, reviews: r, total: g.length + r.length };
}

/**
 * The lede of the view: what waits, in words. Nothing waiting: no lede (a lede of zeros leaves with the empty view).
 * @param {{ guardrails: unknown[], reviews: unknown[], total: number }} waiting
 * @returns {string | null}
 */
export function waitingLede(waiting) {
  if (waiting.total === 0) return null;
  const n = (/** @type {number} */ count, /** @type {string} */ one, /** @type {string} */ many) => `${count} ${count === 1 ? one : many}`;
  const parts = [waiting.guardrails.length ? n(waiting.guardrails.length, 'guardrail to approve', 'guardrails to approve') : null, waiting.reviews.length ? n(waiting.reviews.length, 'review with an open MUST', 'reviews with an open MUST') : null].filter(Boolean);
  return `${waiting.total} ${waiting.total === 1 ? 'waits' : 'wait'} for you: ${parts.join(', ')}.`;
}

/** Over this many rows a group shows its newest few and Show all N (the board's showAllButton). */
export const GROUP_OVER = 12;
export const GROUP_NEWEST = 8;

/**
 * The rows a group shows: all of them up to GROUP_OVER, else the newest GROUP_NEWEST unless the group is expanded. A row that is
 * chosen or open is never hidden.
 * @template T
 * @param {T[]} rows newest first
 * @param {boolean} expanded
 * @param {(row: T) => boolean} [keep] rows that stay whatever the group says (the chosen, the open one)
 * @returns {T[]}
 */
export function groupRows(rows, expanded, keep = () => false) {
  if (expanded || rows.length <= GROUP_OVER) return rows;
  return rows.filter((row, i) => i < GROUP_NEWEST || keep(row));
}

/**
 * Select all's state over the rows of a group.
 * @param {number} chosen how many are chosen
 * @param {number} total how many can be
 * @returns {'none' | 'some' | 'all'}
 */
export const selectState = (chosen, total) => (chosen === 0 || total === 0 ? 'none' : chosen >= total ? 'all' : 'some');

/**
 * The tab a note belongs to, from its key (`finding:<file>`, `guardrail:<id>`, `review:<id>`; `review:new` is the review form).
 * @param {string} key
 * @param {Array<{ id: string, kind?: string }>} reviews
 * @returns {typeof NOTES_TABS[number][0]}
 */
export function tabOfKey(key, reviews) {
  if (key.startsWith('finding:')) return 'findings';
  if (key.startsWith('guardrail:')) return 'guardrails';
  const review = reviews.find((r) => `review:${r.id}` === key);
  return review && isAnalysis(review) ? 'analyses' : 'reviews';
}

/**
 * Where a guardrail came from, as one line: who wrote it and when, who promoted it. `by` is a session's name or the
 * person's; a guardrail from before Bulbboard kept it has none. `when` says a time ("3 days ago").
 * @param {{ by: string | null, promoted: boolean, promotedBy?: string | null, repo: string | null }} l
 * @param {string} when
 */
export function guardrailProvenance(l, when) {
  const wrote = `Written by ${l.by ?? 'a session'}, ${when}`;
  return l.promoted && l.repo ? `${wrote}; made global by ${l.promotedBy ?? 'a session'}` : wrote;
}

/**
 * What a guardrail's recurrence count says, as the evidence of whether it works: how many times a session proposed
 * a rule like it again, since it was written.
 * @param {number} recurred
 */
export function recurrenceNote(recurred) {
  return recurred > 0 ? `Came back ${recurred} time${recurred === 1 ? '' : 's'}` : 'Has not come back';
}
