// @ts-check
// The ⌘K palette's rules, without the page: how a query matches a line, which part of the line it
// lights, the groups in their fixed order (Calls for you, Go to, Actions, then one per module), and how the
// arrow keys move. app.js builds the items from the state and draws the dialog; names in the items come
// from disk and sessions, so they go in as text, never as markup (highlightParts gives text pieces).

/**
 * One line of the palette. `run` does it; with `confirm`, the first Enter only says that text and the
 * second runs it (Stop and the like).
 * @typedef {object} PaletteItem
 * @property {string} id Unique in the palette.
 * @property {string} label What it says, and what the query matches.
 * @property {string} [hint] The quieter words after it ("Repo · 2 workers").
 * @property {string} [lamp] A lamp state to show before it (a session, a call): drawn in one of the three looks (lamp in dom.js).
 * @property {string} [icon] The name of an icon to show before it.
 * @property {string} [confirm] Said after the first Enter, before the second runs it.
 * @property {() => void} run
 */

/**
 * A group of lines a module adds to the palette (step 5 of the redesign brings the first module).
 * @typedef {object} PaletteModuleGroup
 * @property {string} module The module's name; its group is called by `name`.
 * @property {string} name
 * @property {(state: any) => PaletteItem[]} items
 */

/** @typedef {{ start: number, end: number }} Range */
/** @typedef {{ item: PaletteItem, ranges: Range[] }} PaletteHit */
/** @typedef {{ id: string, label: string, module: string | null, hits: PaletteHit[] }} PaletteGroup */

/** How many Go to lines an empty query shows: a short list (the sections), not everything. */
export const SHORT_GO_TO = 8;
/** How many lines a group shows for a query; typing more narrows it. Calls for you shows every call. */
export const MAX_PER_GROUP = 12;

/**
 * The text in lower case, one UTF-16 unit for one, so an index in it is an index in `text`: a letter
 * whose lower case is longer (İ) stays as it is.
 * @param {string} text
 */
function lower(text) {
  let out = '';
  for (const unit of text) {
    const low = unit.toLowerCase();
    out += low.length === unit.length ? low : unit;
  }
  return out;
}

const WORD = /[\p{L}\p{N}]/u;

/** @param {string} text @param {number} at */
const startsWord = (text, at) => at === 0 || !WORD.test(text[at - 1] ?? '') || (WORD.test(text[at] ?? '') && /[a-z]/.test(text[at - 1] ?? '') && /[A-Z]/.test(text[at] ?? ''));

/**
 * Whether `query` matches `text`, and how well: every word of the query must be in the text, case aside.
 * A word that starts the text scores 0, one that starts a word in it 1, one inside a word 2; lower is
 * better, so prefixes come first. Null when a word is not there. An empty query matches with score 0.
 * @param {string} text
 * @param {string} query
 * @returns {{ score: number, ranges: Range[] } | null}
 */
export function matchText(text, query) {
  const words = lower(query).trim().split(/\s+/).filter(Boolean);
  const hay = lower(text);
  /** @type {Range[]} */
  const ranges = [];
  let score = 0;
  for (const word of words) {
    let at = -1;
    let inside = -1;
    for (let i = hay.indexOf(word); i !== -1; i = hay.indexOf(word, i + 1)) {
      if (startsWord(text, i)) {
        at = i;
        break;
      }
      if (inside === -1) inside = i;
    }
    if (at === -1 && inside === -1) return null;
    const start = at !== -1 ? at : inside;
    score += at === 0 ? 0 : at !== -1 ? 1 : 2;
    ranges.push({ start, end: start + word.length });
  }
  return { score, ranges: merge(ranges) };
}

/** @param {Range[]} ranges */
function merge(ranges) {
  /** @type {Range[]} */
  const out = [];
  for (const r of [...ranges].sort((a, b) => a.start - b.start)) {
    const last = out[out.length - 1];
    if (last && r.start <= last.end) last.end = Math.max(last.end, r.end);
    else out.push({ ...r });
  }
  return out;
}

/**
 * The text cut into pieces, the matched ones marked, for drawing with text nodes and <mark>.
 * @param {string} text
 * @param {Range[]} ranges
 * @returns {Array<{ text: string, mark: boolean }>}
 */
export function highlightParts(text, ranges) {
  /** @type {Array<{ text: string, mark: boolean }>} */
  const parts = [];
  let at = 0;
  for (const { start, end } of merge(ranges)) {
    if (start > at) parts.push({ text: text.slice(at, start), mark: false });
    if (end > start) parts.push({ text: text.slice(start, end), mark: true });
    at = Math.max(at, end);
  }
  if (at < text.length) parts.push({ text: text.slice(at), mark: false });
  return parts;
}

/**
 * The groups to show for `query`, in their fixed order, each only when it has a line. An empty query
 * shows Calls for you and a short Go to list; Actions and modules wait for a word. Calls for you keeps its order
 * (the oldest call first); the others put the best matches first, ties in the order they came.
 * @param {{ needs: PaletteItem[], goTo: PaletteItem[], actions: PaletteItem[], modules?: Array<{ module: string, name: string, items: PaletteItem[] }> }} sources
 * @param {string} query
 * @returns {PaletteGroup[]}
 */
export function paletteResults(sources, query) {
  const blank = query.trim() === '';
  /** @param {PaletteItem[]} items @param {boolean} keepOrder @param {number} max */
  const hits = (items, keepOrder, max) => {
    const found = items
      .map((item, i) => ({ item, i, m: matchText(item.label, query) }))
      .filter((x) => x.m !== null)
      .sort((a, b) => (keepOrder ? 0 : (a.m?.score ?? 0) - (b.m?.score ?? 0)) || a.i - b.i);
    return found.slice(0, max).map((x) => ({ item: x.item, ranges: x.m?.ranges ?? [] }));
  };
  /** @type {PaletteGroup[]} */
  const groups = [
    { id: 'needs', label: 'Calls for you', module: null, hits: hits(sources.needs, true, Infinity) },
    { id: 'goto', label: 'Go to', module: null, hits: hits(sources.goTo, false, blank ? SHORT_GO_TO : MAX_PER_GROUP) },
  ];
  if (!blank) {
    groups.push({ id: 'actions', label: 'Actions', module: null, hits: hits(sources.actions, false, MAX_PER_GROUP) });
    for (const m of sources.modules ?? []) groups.push({ id: `module:${m.module}`, label: m.name, module: m.module, hits: hits(m.items, false, MAX_PER_GROUP) });
  }
  return groups.filter((g) => g.hits.length > 0);
}

/**
 * Where the selection goes on a key: ArrowDown and ArrowUp move one (round from the end to the start),
 * Home and End go to the first and the last. Null for another key.
 * @param {string} key
 * @param {number} at the selected line, -1 for none
 * @param {number} count lines shown
 * @returns {number | null}
 */
export function moveSelection(key, at, count) {
  if (count === 0) return key in { ArrowDown: 1, ArrowUp: 1, Home: 1, End: 1 } ? -1 : null;
  switch (key) {
    case 'ArrowDown':
      return at < 0 ? 0 : (at + 1) % count;
    case 'ArrowUp':
      return at <= 0 ? count - 1 : at - 1;
    case 'Home':
      return 0;
    case 'End':
      return count - 1;
    default:
      return null;
  }
}

/** A registry of the palette's module groups; the page uses the one below, tests make their own. */
export function createPaletteModules() {
  /** @type {PaletteModuleGroup[]} */
  const all = [];
  /** @type {Set<() => void>} */
  const listeners = new Set();
  return {
    /**
     * Adds a module's group, shown after Actions in the order they came. Returns what takes it out.
     * @param {PaletteModuleGroup} group
     */
    register(group) {
      if (typeof group?.module !== 'string' || group.module === '') throw new TypeError('A palette group needs its module’s name.');
      if (typeof group.name !== 'string' || group.name.trim() === '') throw new TypeError(`The palette group of ${group.module} needs a name.`);
      if (typeof group.items !== 'function') throw new TypeError(`The palette group of ${group.module} needs an items function.`);
      if (all.some((g) => g.module === group.module)) throw new TypeError(`The module ${group.module} already has a palette group.`);
      all.push(group);
      for (const l of [...listeners]) l();
      return () => {
        const at = all.indexOf(group);
        if (at !== -1) all.splice(at, 1);
        for (const l of [...listeners]) l();
      };
    },
    /** Every module group, in the order they came. */
    list() {
      return [...all];
    },
    /** @param {() => void} listener */
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** The page's module groups: none yet. A module registers its group here (step 5). */
export const paletteModules = createPaletteModules();
