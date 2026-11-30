// A decision register shaped like a real one that filled up: 119 decisions numbered from 1 and next 120, 50 in
// force (28 confirmed on the page, 22 by a quote of the person's words, none pinned) and 69 retired (24
// replaced, 45 retired by hand), written before pins, reasons and batches existed, so those fields are
// missing. Only the shape is real: every text, quote and repo here is made up.
import type { Decision } from '../src/decisions.ts';

/**
 * One token per decision, d1 first: `r` when retired, then how it was confirmed: `p` on the page, `q` by
 * its quote, `u` not confirmed.
 */
const SHAPE = (
  'rp p p p p rp p rp rp rp rp ru ru ru ru rp rp p p p p rp p p p rp p p rp rq q q rq rq rq p p q rp rp q q rp q rq q ru rq ru ru rp p rp rq p p rq rq rq rq ' +
  'q rq rq rq rq rq rq rq q rp rq rq rq rq rp rp rp rq rq rp q q rq p q rq rq rq rq rq q rq rq q rp q q ru rp rq q rq q rp q p rq q q p p p p p ru p p rq q'
).split(' ');

const DAY = 24 * 3_600_000;
const START = Date.UTC(2026, 10, 14, 12);
const TOPICS = ['workers at a time', 'reviews before a release', 'screenshots in the report', 'tests per branch', 'the release notes', 'the phone layout', 'merges to main', 'heavy test runs'];

/** The register as it lies on disk: the fields of a file from before pins, reasons and batches. */
export function liveShapedFile(): { next: number; items: Array<Record<string, unknown>> } {
  const items: Array<Record<string, unknown>> = SHAPE.map((token, i) => {
    const n = i + 1;
    const retired = token.startsWith('r');
    const how = token.slice(-1);
    const createdAt = START + Math.round((i * 5 * DAY) / SHAPE.length);
    const quoted = how === 'q' || (how === 'p' && n % 3 === 0);
    return {
      id: `d${n}`,
      text: `Rule ${n} about ${TOPICS[n % TOPICS.length]}`,
      // A quote that says the same as the text is in force as it is; one in five says it in other words.
      quote: quoted ? (n % 5 === 0 ? `something else about ${TOPICS[n % TOPICS.length]} (${n})` : `Rule ${n} about ${TOPICS[n % TOPICS.length]}.`) : null,
      repo: n % 4 === 0 ? 'example-app' : null,
      by: 'the orchestrator',
      createdAt,
      editedAt: null,
      retiredAt: retired ? createdAt + 3_600_000 : null,
      confirmedAt: how === 'u' ? null : n % 2 === 0 ? createdAt : createdAt + 60_000,
      confirmedBy: how === 'q' ? 'quote' : how === 'p' ? 'page' : null,
      quoteAt: how === 'q' ? createdAt - 60_000 : null,
      replaces: null,
      replacedBy: null,
    };
  });
  // 24 of the retired ones were replaced, each by a later decision in force.
  const retired = items.filter((d) => d.retiredAt !== null);
  const inForce = items.filter((d) => d.retiredAt === null);
  for (let k = 0; k < 24; k++) {
    const old = retired[k]!;
    const by = inForce.find((d) => Number(String(d.id).slice(1)) > Number(String(old.id).slice(1)) && d.replaces === null)!;
    old.replacedBy = by.id;
    by.replaces = old.id;
  }
  return { next: SHAPE.length + 1, items };
}

/** The same register as the server sends it to the page: every field there, read as the store reads an old file. */
export function liveShapedDecisions(): Decision[] {
  return liveShapedFile().items.map((d) => ({
    ...(d as unknown as Decision),
    pinned: false,
    confirmedBatch: null,
    retiredReason: d.retiredAt === null ? null : d.replacedBy ? 'replaced' : 'manual',
    retiredBatch: null,
    restoredAt: null,
  }));
}

/** The shape the analysis assumed: the same register with most in force not confirmed (the quote-proven ones stay). */
export function mostlyUnconfirmedDecisions(): Decision[] {
  return liveShapedDecisions().map((d) => (d.retiredAt === null && d.confirmedBy === 'page' ? { ...d, confirmedAt: null, confirmedBy: null } : d));
}
