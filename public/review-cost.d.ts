// Types of review-cost.js for src/review.ts and the tests, which import it. Not served (the server sends
// plain .js, .css, .svg and .woff2 names) and not copied into the demo (scripts/build-demo.ts).
export const CHALLENGE_FACTOR: number;
export function costNote(
  seats: Array<{ model: string }>,
  depth: string,
  usage?: { fiveHourUsed: number | null; pauseAt: number } | null,
  challenge?: boolean,
  weeklyOnly?: boolean,
): string | null;
export function formCostNote(
  draft: { preset: string; seats: number | string; what: string; model: string; depth: string; challenge: boolean },
  catalog: { roles: Array<{ id: string; defaultModel?: string | null }>; presets: Array<{ id: string; roles: string[] }> } | null | undefined,
  plan?: { weeklyOnly?: boolean; usage?: { fiveHourUsed: number | null; pauseAt: number } | null },
): string | null;
