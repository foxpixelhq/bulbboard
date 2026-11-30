// @ts-check
// The page's sections in one registry: Repos, Tasks, Inbox, Activity and Health register here from
// app.js, and other code (a section of its own, a module) registers the same way, at any time:
//
//   import { sections } from './sections.js';
//   sections.register({ id: 'agents', name: 'Agents', render: (el, state) => { ... } });
//
// The page draws its navigation, its addresses (#/agents, and ?view=agents in the demo), its keys and
// the section's place from this list, and redraws them when it changes. Nothing here touches the DOM.

/**
 * What a section shows next to its name: a number, or a dot in a tone. `label` is read out with the name.
 * @typedef {{ n: number, tone: string | null, label: string }} SectionCount
 */

/**
 * A section of the page.
 * @typedef {object} Section
 * @property {string} id Its address, #/<id>: lowercase letters, digits and dashes.
 * @property {string} name What the navigation calls it.
 * @property {string | null} key The key that opens it (outside fields and terminals), or none.
 * @property {'count' | 'dot' | null} badge How its count shows: a number, a dot, or nothing.
 * @property {number} order Where it stands: the page's own sections are 10 to 50, others 100 unless they say.
 * @property {string | null} module The module it comes with, or none for the page's own.
 * @property {(state: any) => SectionCount | null} count What to show next to its name, from the state.
 * @property {boolean} placeholder A stand-in that a section of the same id (a module's) replaces; it comes back when that section is taken out. Only the Team slot is one.
 * @property {(el: HTMLElement, state: any) => void} render Draws it into `el` on every new state; drawing only what changed is its own job.
 */

/** Addresses the page keeps for itself: the phone's terminals, the setup guide, the link's token. */
const KEPT = new Set(['terminal', 'setup', 'token']);
/** Old addresses that still work, and the section each now names: Board is Repos since 0.18. */
/** @type {Readonly<Record<string, string>>} */
export const ALIASES = Object.freeze({ board: 'repos' });
const ID = /^[a-z][a-z0-9-]*$/;
const BADGES = [null, 'count', 'dot'];
const DEFAULT_ORDER = 100;

/**
 * The address asked for: #/<id> in the hash, or ?view=<id> in the demo when the hash names none.
 * @param {string} hash
 * @param {string} [search]
 * @param {boolean} [demo]
 * @returns {string | null}
 */
export function askedRoute(hash, search = '', demo = false) {
  const route = /^#\/([\w-]+)/.exec(hash)?.[1] ?? (demo ? new URLSearchParams(search).get('view') : null);
  return route ? (ALIASES[route] ?? route) : null;
}

/**
 * A section with every field filled in, or an error that says what is wrong with it.
 * @param {Partial<Section>} s
 * @param {Section[]} taken
 * @returns {Readonly<Section>}
 */
function checked(s, taken) {
  const fail = (/** @type {string} */ why) => {
    throw new TypeError(`Section ${JSON.stringify(s?.id)}: ${why}`);
  };
  if (typeof s?.id !== 'string' || !ID.test(s.id)) fail('the id must be lowercase letters, digits and dashes, starting with a letter');
  const id = /** @type {string} */ (s.id);
  if (KEPT.has(id) || id in ALIASES) fail(`the id ${id} is kept for the page itself`);
  if (taken.some((t) => t.id === id && t.placeholder === (s.placeholder === true))) fail('a section with this id is already registered');
  if (typeof s.name !== 'string' || s.name.trim() === '') fail('it needs a name');
  const key = s.key ?? null;
  if (key !== null && (typeof key !== 'string' || [...key].length !== 1)) fail('its key must be one character');
  const holder = key === null ? null : taken.find((t) => t.key === key);
  if (holder) fail(`the key ${key} already opens ${holder.id}`);
  const badge = s.badge ?? null;
  if (!BADGES.includes(badge)) fail('its badge is count, dot or none');
  if (s.count !== undefined && typeof s.count !== 'function') fail('count must be a function of the state');
  if (typeof s.render !== 'function') fail('it needs a render function');
  const order = s.order ?? DEFAULT_ORDER;
  if (typeof order !== 'number' || !Number.isFinite(order)) fail('its order must be a number');
  const module = s.module ?? null;
  if (module !== null && (typeof module !== 'string' || module === '')) fail('its module must be a name, or left out');
  return Object.freeze({
    id,
    name: /** @type {string} */ (s.name),
    key,
    badge,
    order,
    module,
    placeholder: s.placeholder === true,
    count: s.count ?? (() => null),
    render: /** @type {Section['render']} */ (s.render),
  });
}

/** A registry of its own; the page uses the one below (`sections`), tests make their own. */
export function createSections() {
  /** @type {Readonly<Section>[]} In the order they came; list() sorts. */
  const all = [];
  /** @type {Map<string, Readonly<Section>>} The placeholder a section of the same id stands in for, until that one goes. */
  const shadowed = new Map();
  /** @type {Set<() => void>} */
  const listeners = new Set();
  const changed = () => {
    for (const listener of [...listeners]) listener();
  };

  return {
    /**
     * Adds a section; the page shows it at once. Returns what takes it out again.
     * @param {Partial<Section>} section
     * @returns {() => void}
     */
    register(section) {
      const s = checked(section, [...all, ...shadowed.values()]);
      const held = all.find((t) => t.id === s.id);
      if (held && s.placeholder) {
        // A section of that id is already there: the placeholder waits behind it.
        shadowed.set(s.id, s);
      } else {
        if (held) {
          all.splice(all.indexOf(held), 1);
          shadowed.set(s.id, held);
        }
        all.push(s);
        changed();
      }
      return () => {
        const at = all.indexOf(s);
        if (at === -1) {
          if (shadowed.get(s.id) === s) shadowed.delete(s.id);
          return;
        }
        all.splice(at, 1);
        const back = shadowed.get(s.id);
        if (back) {
          shadowed.delete(s.id);
          all.push(back);
        }
        changed();
      };
    },
    /** Every section, by order, and those of one order in the order they came. */
    list() {
      return all.map((s, i) => ({ s, i })).sort((a, b) => a.s.order - b.s.order || a.i - b.i).map(({ s }) => s);
    },
    /** @param {string} id */
    get(id) {
      return all.find((s) => s.id === id) ?? null;
    },
    /** @param {string} key */
    byKey(key) {
      return all.find((s) => s.key === key) ?? null;
    },
    /**
     * The registered section the address names, or null.
     * @param {string} hash
     * @param {string} [search]
     * @param {boolean} [demo]
     */
    route(hash, search = '', demo = false) {
      const id = askedRoute(hash, search, demo);
      return id !== null && all.some((s) => s.id === id) ? id : null;
    },
    /**
     * Calls `listener` after each change to the list. Returns what stops it.
     * @param {() => void} listener
     */
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** The page's registry. */
export const sections = createSections();
