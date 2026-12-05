// @ts-check
// Small DOM helpers shared by the page's modules. Every string goes in as text, never as HTML.

/**
 * What h and fill take as children: nodes and text, nested in arrays as deep as need be; null,
 * undefined and false are left out.
 * @typedef {Node | string | number | boolean | null | undefined | Child[]} Child
 */

/**
 * An element with its attributes and children. `class` is its class; `dataset` its data-* (null and
 * undefined left out); a function is a listener (onclick listens to click); true is an empty attribute;
 * null, undefined and false leave the attribute out.
 * @template {keyof HTMLElementTagNameMap} K
 * @param {K} tag
 * @param {Record<string, unknown>} [attrs]
 * @param {...Child} children
 * @returns {HTMLElementTagNameMap[K]}
 */
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') el.className = String(value);
    // dataset would store null as the string "null", so empty values are left out.
    else if (key === 'dataset') {
      for (const [name, v] of Object.entries(/** @type {Record<string, unknown>} */ (value))) if (v !== null && v !== undefined) el.dataset[name] = String(v);
    } else if (typeof value === 'function') el.addEventListener(key.replace(/^on/, ''), /** @type {EventListener} */ (value));
    else el.setAttribute(key, value === true ? '' : String(value));
  }
  // As unknown: TypeScript cannot flatten the nested Child type all the way down.
  for (const child of /** @type {unknown[]} */ (children).flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : String(child));
  }
  return el;
}

/**
 * replaceChildren that skips null, undefined and false instead of printing them.
 * @param {Element} el
 * @param {...Child} children
 */
export function fill(el, ...children) {
  el.replaceChildren(.../** @type {Array<Node | string>} */ (/** @type {unknown[]} */ (children).flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false)));
}

/**
 * The four looks every lamp of the page has, by what the person must do (docs/design-system.md, Lamps): Working (lit,
 * steady) when something works or runs, Calling (a ring around it, pulsing, the only look that moves) when they must
 * act, Fails (a full rose disc cut by a bar, still) for what failed and stays failed until fixed, and Quiet (unlit) for
 * everything else: idle, on hold, unknown, off, none. A word beside the lamp (`lampWord`, `markWord`) tells the quiet
 * ones apart; the look never does.
 * `warn` (something to look at) calls; `bad` (something failed) fails: it does not call for an answer now, and it
 * must never read as fine.
 * @param {LampState} state what the mark is in
 * @returns {LampLook}
 */
export function lampLook(state) {
  const known = SESSION_WORDS[state];
  if (known) return known.look;
  // A state the table does not know is a bug in the caller (checkJs is off, so the type does not catch it): the
  // lamp is drawn Quiet so the page still renders, and the console says which state it was, once.
  if (!reported.has(state)) {
    reported.add(state);
    console.error(`lamp: unknown state "${state}", drawn Quiet; add it to SESSION_WORDS in dom.js`);
  }
  return 'quiet';
}

/** The unknown states already reported, so the console says each once. @type {Set<string>} */
const reported = new Set();

/**
 * Every state a lamp can be in: a session's (as shownActivity in app.js gives it), a mark's (ok, warn, bad) and the
 * Now strip's own (quiet). SESSION_WORDS has one entry per member, and test/lamp-states.test.ts holds the two equal.
 * @typedef {'busy' | 'waiting' | 'idle' | 'others' | 'limited' | 'interrupted' | 'stopped' | 'unknown' | 'off' | 'ok' | 'warn' | 'bad' | 'quiet'} LampState
 */

/** The four looks. @typedef {'busy' | 'waiting' | 'failed' | 'quiet'} LampLook */

/**
 * Everything a state is, in one place: its `look` (one of the four), the short `word` beside a lamp (the look's own,
 * working or calling, or why it is quiet) and the `label`, the full one of a row, a card, a tab. The word is in
 * the label, except for others, whose word is "on hold" and whose label "Waiting on others" is the same thing.
 * The first ones are a session's; ok, warn and bad are the page's other marks', quiet the Now strip's.
 * @type {Record<LampState, { look: LampLook, word: string, label: string }>}
 */
export const SESSION_WORDS = {
  busy: { look: 'busy', word: 'working', label: 'Working' },
  waiting: { look: 'waiting', word: 'calling', label: 'Calling (waiting for you)' },
  idle: { look: 'quiet', word: 'idle', label: 'Idle' },
  others: { look: 'quiet', word: 'on hold', label: 'Waiting on others' },
  limited: { look: 'quiet', word: 'plan limit', label: 'At the plan limit' },
  interrupted: { look: 'quiet', word: 'API error', label: 'Stopped on an API error' },
  stopped: { look: 'quiet', word: 'stopped', label: 'Stopped' },
  unknown: { look: 'quiet', word: 'unknown', label: 'Unknown' },
  off: { look: 'quiet', word: 'no session', label: 'No session' },
  ok: { look: 'quiet', word: 'ok', label: 'Ok' },
  warn: { look: 'waiting', word: 'needs you', label: 'Needs you' },
  bad: { look: 'failed', word: 'failed', label: 'Failed' },
  quiet: { look: 'quiet', word: 'quiet', label: 'Quiet' },
};

/** The short word beside a lamp (SESSION_WORDS). @param {LampState} activity */
export const lampWord = (activity) => SESSION_WORDS[activity]?.word ?? activity;

/** The full word of a state, or the state itself when it has none (SESSION_WORDS). @param {LampState} activity */
export const stateLabel = (activity) => SESSION_WORDS[activity]?.label ?? activity;

/**
 * A lamp: its look in `data-state` (styles.css draws three) and the state behind it in `data-activity`, which the
 * tests and the word beside it read. Every lamp of the page is drawn by this, a session's and any other mark's.
 * @param {LampState} state
 * @param {string} [extraClass]
 */
export function lamp(state, extraClass = '') {
  return h('span', { class: `lamp ${extraClass}`.trim(), dataset: { state: lampLook(state), activity: state }, 'aria-hidden': 'true' });
}

/**
 * The word beside a mark's lamp where its row has no word of its own saying the state: the state's short word
 * (SESSION_WORDS), or `text` where the mark has a better one (done, to do, up to date).
 * @param {LampState} state
 * @param {string} [text]
 */
export function markWord(state, text) {
  return h('span', { class: 'mark-word', dataset: { state } }, ' ', text ?? lampWord(state));
}

/**
 * A name's parts, each kept whole, so a long name breaks only after a colon: plugin:, github:, github. A part longer
 * than its box still wraps at the box's edge.
 * @param {string} name
 */
export const nameParts = (name) => name.split(/(?<=:)/);

/**
 * A tile (docs/design-system.md, Tile): one item with a state, its lamp, its name with the mark word, one sentence and
 * at most one button, in one of two weights. `needs` is filled and stands forward (the top of a view, an item that
 * fails); `calm` has no fill and a quieter sentence (every other item of a section). `tone` is its left edge: warn
 * (needs you), bad (fails), ok (works) or off. What the tile holds under its sentence (`details`) and its button
 * (`foot`) are given whole; the foot stands at the tile's foot, so the buttons of a row share a line.
 * @param {{ tone: 'warn' | 'bad' | 'ok' | 'off', weight: 'needs' | 'calm', lamp: LampState, name: string, word?: string | null, wordState?: LampState, text?: string | null, tip?: string | null, details?: Child, foot?: Child, key?: string }} item
 */
export function tile({ tone, weight, lamp: state, name, word = null, wordState, text = null, tip = null, details = null, foot = null, key }) {
  return h(
    'article',
    { class: 'tile', dataset: { tone, weight, key } },
    lamp(state, 'small'),
    h(
      'div',
      {},
      h('strong', {}, nameParts(name).map((part, i) => [i ? h('wbr') : null, part]), word ? markWord(wordState ?? state, word) : null),
      text ? h('p', { dataset: { healthText: '' }, title: tip }, text) : null,
      details,
      foot ? h('div', { class: 'tile-foot' }, foot) : null,
    ),
  );
}

/** @param {number | null | undefined} ts */
export function ago(ts) {
  if (!ts) return 'never';
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (s < 5) return 'just now';
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(ts).toLocaleDateString();
}

/** @param {number | null | undefined} ts */
export function time(ts) {
  return h('time', { dataset: { ts: ts ?? '' }, datetime: ts ? new Date(ts).toISOString() : null }, ago(ts));
}

/**
 * @param {number} n
 * @param {string} one
 * @param {string} [many]
 */
export function plural(n, one, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

/**
 * A clock time for a moment today (15:02), the moment in full on another day.
 * @param {number} ts
 */
export function clock(ts) {
  const at = new Date(ts);
  return at.toDateString() === new Date().toDateString() ? at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : fullTime(ts);
}

/**
 * A moment spelled out in full, the same wherever the page names one: weekday, date and clock time.
 * @param {number} ts
 */
export function fullTime(ts) {
  return new Date(ts).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
}

/**
 * When a plan window resets. `short` sits beside its meter: a clock time for the 5-hour window, day
 * and month for the week (a date, not a weekday: right after a weekly reset the next one falls on
 * today's weekday). `full` is for the tooltip and Activity. Null when the time is unknown or already
 * past, so a stale reading never shows a time that has gone by.
 * @param {string} name the window: fiveHour or sevenDay
 * @param {number | null | undefined} resetsAt
 * @param {number} [now]
 * @returns {{ short: string, full: string } | null}
 */
export function resetTimes(name, resetsAt, now = Date.now()) {
  if (typeof resetsAt !== 'number' || !Number.isFinite(resetsAt) || resetsAt <= now) return null;
  const at = new Date(resetsAt);
  const short = name === 'fiveHour' ? at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : at.toLocaleDateString([], { day: 'numeric', month: 'short' });
  return { short, full: fullTime(resetsAt) };
}

/**
 * A model id as people say it: claude-opus-5-5 is "Opus 5.5", claude-sonnet-4-5-20250929 "Sonnet 4.5",
 * claude-3-5-haiku-20241022 "Haiku 3.5", and [1m] adds "1M". Anything else keeps its id without "claude-".
 * @param {string} id
 */
export function modelName(id) {
  /** @type {(family: string, major: string, minor: string | undefined) => string} */
  const name = (family, major, minor) => `${family.charAt(0).toUpperCase()}${family.slice(1)} ${major}${minor ? `.${minor}` : ''}`;
  const wide = /\[1m\]$/i.test(id) ? ' 1M' : '';
  const bare = id.replace(/\[1m\]$/i, '').replace(/-\d{8}$/, '');
  const current = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?$/.exec(bare);
  // The groups that are not optional are there whenever the pattern matched.
  if (current) return `${name(current[1] ?? '', current[2] ?? '', current[3])}${wide}`;
  const older = /^claude-(\d+)(?:-(\d))?-([a-z]+)$/.exec(bare);
  if (older) return `${name(older[3] ?? '', older[1] ?? '', older[2])}${wide}`;
  return `${bare.replace(/^claude-/, '')}${wide}`;
}

/**
 * An effort level as Repos and Activity write it: "xhigh" is "xhigh effort".
 * @param {string} effort
 */
export function effortName(effort) {
  return `${effort} effort`;
}

/**
 * How a session runs, in one wording for every view: a background session of Bulbboard, or one in
 * a terminal of its own.
 * @param {string | undefined} kind
 */
export function sessionKind(kind) {
  return kind === 'background' ? 'Background session' : 'In another terminal';
}
