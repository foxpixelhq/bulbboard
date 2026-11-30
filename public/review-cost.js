// @ts-check
// What a council costs, in one place: the warning the server puts in a review's notes (src/review.ts
// costNote) and the one the review form shows before it starts both come from here, so a fable seat weighs
// the same on the page as on the server. A plain module with no imports, so the page loads it as it is and
// src/review.ts imports it.

/** One measured council: six opus seats used about 40% of a 5-hour window, so about 7% per seat at medium depth. */
const OPUS_SEAT_PERCENT = 40 / 6;
/** A fable seat costs about 2.5 times an opus seat. */
const FABLE_SEAT_WEIGHT = 2.5;
/** @type {Record<string, number>} */
const DEPTH_FACTOR = { low: 0.5, medium: 1, high: 1.5, max: 2.5 };
/**
 * A council with a challenge round, when every seat is challenged: a challenged seat starts again but
 * reads its report, the challenge and the files they cite, not the whole change. An estimate, not a
 * measurement (docs/council.md, Cost).
 */
export const CHALLENGE_FACTOR = 1.25;

/** The seats in opus seats: a fable seat is about 2.5 times one, so two of them are gated like five opus seats. */
function seatWeight(/** @type {Array<{ model: string }>} */ seats) {
  return seats.filter((s) => s.model === 'opus').length + seats.filter((s) => s.model === 'fable').length * FABLE_SEAT_WEIGHT;
}

/**
 * A multiple of one measured council in words, for "expect this one to use … one measured council uses":
 * less than half, about half (0.4 to 0.6), about as much (rounds to 1), else "about N times", to one decimal
 * below 2 and a whole number from 2 up.
 */
function multipleWords(/** @type {number} */ multiple) {
  if (multiple < 0.4) return 'less than half of what';
  if (multiple <= 0.6) return 'about half of what';
  const rounded = multiple < 2 ? Math.round(multiple * 10) / 10 : Math.round(multiple);
  return rounded === 1 ? 'about as much as' : `about ${rounded} times what`;
}

/**
 * A warning before a council that will use a large share of plan usage: three or more opus seats, or
 * six or more seats on any model. Null when there is nothing to warn about.
 *
 * `usage.fiveHourUsed` is the 5-hour window's use now; a plan with no 5-hour window (`weeklyOnly`) has
 * only the weekly limit, so the note names that, gives the cost as a multiple of one measured council of six
 * opus seats, and does not mention a 5-hour window at all.
 *
 * @param {Array<{ model: string }>} seats
 * @param {string} depth
 * @param {{ fiveHourUsed: number | null; pauseAt: number } | null} [usage]
 * @param {boolean} [challenge]
 * @param {boolean} [weeklyOnly]
 * @returns {string | null}
 */
export function costNote(seats, depth, usage = null, challenge = false, weeklyOnly = false) {
  const opus = seats.filter((s) => s.model === 'opus').length;
  const fable = seats.filter((s) => s.model === 'fable').length;
  const weight = seatWeight(seats);
  if (weight < 3 && seats.length < 6) return null;
  if (weight < 3) return `A large council: ${seats.length} seats, each reading the whole change. Fewer seats or a lower depth costs less.`;
  // The challenge round at its worst, every seat challenged: the gate stays where it was, the share does not undercount.
  const share = Math.round(weight * OPUS_SEAT_PERCENT * (DEPTH_FACTOR[depth] ?? 1) * (challenge ? CHALLENGE_FACTOR : 1));
  const which = [opus ? `${opus} seats on opus` : '', fable ? (opus ? `${fable} on fable` : `${fable} seats on fable`) : ''].filter(Boolean).join(' and ');
  const seatsNote = `Cost: ${which}${fable ? ' (a fable seat costs about 2.5 times an opus one)' : ''}.`;
  const at = `at ${depth} depth${challenge ? ', with the challenge round' : ''}`;
  // Without a 5-hour window the measured share of one cannot be quoted: give the cost as a multiple of the measured council, and name no window.
  const multiple = (weight * (DEPTH_FACTOR[depth] ?? 1) * (challenge ? CHALLENGE_FACTOR : 1)) / 6;
  let note = weeklyOnly
    ? `${seatsNote} This plan has only the weekly limit: expect this one to use ${multipleWords(multiple)} one measured council of six opus seats uses, ${at}.`
    : `${seatsNote} One measured council of six opus seats used about 40% of a 5-hour window, so expect very roughly ${share}% of yours ${at}.`;
  if (!weeklyOnly && usage?.fiveHourUsed !== null && usage?.fiveHourUsed !== undefined && usage.pauseAt > 0 && usage.fiveHourUsed + share >= usage.pauseAt) {
    note += ` The 5-hour window is at ${Math.round(usage.fiveHourUsed)}% now, so this may reach the pause line at ${usage.pauseAt}%.`;
  }
  return note;
}

/**
 * The warning costNote gives for what the review form says, from the seats it would start: the preset's
 * first N roles, each on its own model when the model is "each role's own". Auto is decided by the
 * target, so the costlier of the presets it may pick counts. Null when there is nothing to warn about.
 *
 * @param {{ preset: string; seats: number | string; what: string; model: string; depth: string; challenge: boolean }} draft
 * @param {{ roles: Array<{ id: string; defaultModel?: string | null }>; presets: Array<{ id: string; roles: string[] }> } | null | undefined} catalog
 * @param {{ weeklyOnly?: boolean; usage?: { fiveHourUsed: number | null; pauseAt: number } | null }} [plan]
 * @returns {string | null}
 */
export function formCostNote(draft, catalog, plan = {}) {
  const count = Number(draft.seats);
  const roles = new Map((catalog?.roles ?? []).map((r) => [r.id, r]));
  const candidates = draft.preset === 'auto' ? ['code', draft.what === 'path' ? 'text' : 'docs'] : [draft.preset];
  /** @type {{ seats: Array<{ model: string }>; weight: number } | null} */
  let worst = null;
  for (const id of candidates) {
    const preset = catalog?.presets.find((p) => p.id === id);
    const chosen = preset ? preset.roles.slice(0, count) : Array.from({ length: count }, () => null);
    const seats = chosen.map((role) => ({ model: draft.model === 'role' ? ((role && roles.get(role)?.defaultModel) ?? 'sonnet') : draft.model }));
    const weight = seatWeight(seats);
    if (!worst || weight > worst.weight || (weight === worst.weight && seats.length > worst.seats.length)) worst = { seats, weight };
  }
  return worst ? costNote(worst.seats, draft.depth, plan.usage ?? null, draft.challenge, plan.weeklyOnly === true) : null;
}
