// @ts-check
// The guided tour: a short walkthrough that points at the real parts of the page, one card per step,
// each saying in a line or two what the part does and why. It starts once, after the setup guide on a
// first start (the server keeps "due" and "seen" in guide.json, src/guide.ts), and again from Settings.
//
// It is one modal <dialog> over the page, so the page behind it cannot be reached by keyboard or
// mouse, Esc closes it, and focus stays on the card. The card has Back, Next and Skip on every step
// (Back is disabled on the first); the arrow keys do the same. The part it points at gets a ring and
// the rest of the page is dimmed. A part that is not on screen (an empty list, a narrow screen) is not
// ringed: the card says what it will show. Nothing here animates except the ring's move, and not at
// all under prefers-reduced-motion. Every string goes in as text.

import { fill, h } from './dom.js';

/** Where the written-up list of everything Bulbboard can do lives (docs/features.md). */
export const FEATURES_URL = 'https://github.com/foxpixelhq/bulbboard/blob/main/docs/features.md';

/**
 * What a step reads from the page.
 * @typedef {object} TourState
 * @property {{ session: unknown } | null} [orchestrator]
 * @property {unknown[]} [repos]
 * @property {{ items?: unknown[] }} [tasks]
 * @property {{ items?: unknown[] }} [decisions]
 * @property {{ items?: unknown[] }} [ideas]
 * @property {unknown[]} [needsYou]
 * @property {{ items?: unknown[] }} [findings]
 * @property {{ items?: unknown[] }} [guardrails]
 * @property {{ items?: unknown[] }} [reviews]
 * @property {{ readAt: number | null } | null} [limits]
 */

/**
 * One step of the tour.
 * @typedef {object} Step
 * @property {string} id
 * @property {string} view The section it is on, opened first.
 * @property {string} target A CSS selector for the part it points at.
 * @property {string} title
 * @property {(keys: { palette: string }) => string} text What the part does and why, from the user's side.
 * @property {(state: TourState) => string | null} [empty] When the part has nothing to show yet: what it will show.
 * @property {boolean} [link] The step ends with the link to the feature list.
 */

/** @type {Step[]} */
export const STEPS = [
  {
    id: 'needs-you',
    view: 'repos',
    target: '#now-call',
    title: 'Calls for you',
    text: () => 'This strip is on every view. When a session stops to ask you something, it is calling: the call shows here with an Answer button, the oldest first.',
    empty: () => (document.getElementById('now-call')?.dataset.state === 'call' ? null : 'Right now there are no calls for you, so it says so. The first time a session asks you something, it shows here.'),
  },
  {
    id: 'lamps',
    view: 'repos',
    // The board of lamps; with no repo found it is hidden, and Repos' empty view (its board, empty) stands for it.
    target: '#overview:not([hidden]) #board, #repo-list .empty-view',
    title: 'Repos and their lamps',
    text: () =>
      'Every git repo in your folders gets a lamp: gold is a session at work, a pulsing rose lamp is one calling for you, and unlit is quiet. “What the lamps mean” above lists them all.',
    empty: (s) => (s.repos?.length ? null : 'No repos yet. Bulbboard lists the git repos under the folders you chose in Settings, and each one gets a lamp here.'),
  },
  {
    id: 'orchestrator',
    view: 'repos',
    target: '#orchestrator',
    title: 'Give work to the orchestrator',
    text: ({ palette }) =>
      `The orchestrator is a Claude Code session in a terminal: you give it a request, and it splits it into tasks, starts a worker for each and reports back. To start one worker yourself, open a repo and press Start a worker, or press ${palette}.`,
    empty: (s) => (s.orchestrator?.session ? null : 'It is not running yet. Start it here, and it opens in a terminal.'),
  },
  {
    id: 'tasks',
    view: 'tasks',
    target: '#task-board',
    title: 'The task board',
    text: () => 'One plan for every repo: To do, In progress and Done, a tile each, whose title opens the details and whose grip drags it on. New task adds one of your own.',
    empty: (s) => ((s.tasks?.items?.length ?? 0) > 0 ? null : 'There are no tasks yet. To do, In progress and Done fill in as work starts.'),
  },
  {
    id: 'roadmap',
    view: 'roadmap',
    target: '#idea-board',
    title: 'The roadmap',
    text: () => 'Feature and business ideas for later, apart from Tasks, on the same tiles, details and drag; drag one onto the Plan to make it a task. Both boards have a repo filter.',
    empty: (s) => ((s.ideas?.items?.length ?? 0) > 0 ? null : 'There are no ideas yet. New idea adds one, and the orchestrator writes down the ones you voice for later.'),
  },
  {
    id: 'decisions',
    view: 'decisions',
    target: '#view-decisions .view-head',
    title: 'Decisions to confirm',
    text: () =>
      'Your standing orders, such as “up to 4 workers at a time”, which the orchestrator gets back after a compaction and at a handoff. Open questions, on top, is what waits for you: one written down from your own typed words is in force at once; any other is “not confirmed” until you press Confirm.',
    empty: (s) => ((s.decisions?.items?.length ?? 0) > 0 ? null : 'No decisions yet. One shows here when the orchestrator writes down a standing order from you.'),
  },
  {
    id: 'inbox',
    view: 'inbox',
    target: '#view-inbox',
    title: 'Inbox',
    text: () => 'Needs you holds what only you can move, such as a folder macOS refused or the plan pause. For your information, quieter, is what nothing waits on.',
    empty: (s) => ((s.needsYou?.length ?? 0) > 0 ? null : 'The Inbox is empty now. What needs you will list here as it comes.'),
  },
  {
    id: 'notes',
    view: 'notes',
    target: '.notes',
    title: 'Agent notes',
    text: () => 'What the agents keep for themselves, read-only, one line each: the findings they park, the guardrails they write and the reviews they ask for. Nothing waits for you here except Approve on a guardrail that is not in force yet.',
    empty: (s) => ((s.findings?.items?.length ?? 0) + (s.guardrails?.items?.length ?? 0) + (s.reviews?.items?.length ?? 0) > 0 ? null : 'There are no notes yet. They list here as agents park findings, write guardrails and ask for reviews.'),
  },
  {
    id: 'limits',
    view: 'activity',
    target: '#usage-detail',
    title: 'Plan limits and tokens',
    text: () =>
      'Your 5-hour and weekly plan usage: at the pause lines you set in Settings, one for the 5-hour window and one for the week, Bulbboard stops starting new sessions. Tokens per day and per repo are below.',
    empty: (s) => (s.limits?.readAt === null ? 'No reading yet. Usage shows here after a session replies.' : null),
  },
  {
    id: 'health',
    view: 'health',
    target: '#view-health .view-head',
    title: 'Health',
    text: () => 'A short checklist, one sentence and one lamp each: a working one is lit, a problem calls, what is off is quiet. It covers tools (MCP servers), folder trust, setup, Keep awake and whether Claude Code changed something Bulbboard reads.',
  },
  {
    id: 'agents',
    view: 'agents',
    target: '#view-agents .view-head',
    title: 'Agents and skills',
    text: () => 'Every agent and skill Claude Code can use, with how often each was used in each repo in the last 30 days. It shows what you have and what you actually use.',
  },
  {
    id: 'settings',
    view: 'repos',
    target: '#open-settings',
    title: 'Settings, and where to read more',
    text: () => 'Settings is a list of folded sections, most important first: Limits is open, and Keep awake is in Health, not here. It also starts this tour and the setup guide again; everything Bulbboard can do is written up in one list.',
    link: true,
  },
];

/**
 * What the tour needs from the page.
 * @typedef {object} Deps
 * @property {() => string} view The section shown now.
 * @property {(view: string) => void} showView Opens a section.
 * @property {() => TourState | null} state What the page last read.
 * @property {() => string} paletteKey The key that opens the palette, in words ("⌘K").
 * @property {() => unknown} closed Said when the tour was closed, however it was: the page keeps that it was seen.
 */

const PHONE = '(max-width: 760px)';
/** The gap between the ringed part and the card, and the card and the screen's edge. */
const GAP = 14;
const EDGE = 16;
const RING = 6;

/** @type {Deps | null} */
let deps = null;
/** @type {{ at: number, startView: string, opener: Element | null, ring: HTMLElement, card: HTMLElement } | null} */
let open = null;
/** The step being drawn; a later request to move wins over one still waiting for its view. */
let drawing = 0;

const dialog = () => /** @type {HTMLDialogElement} */ (document.getElementById('tour'));

/** @param {Deps} d */
export function initTour(d) {
  deps = d;
  const el = dialog();
  // Esc is the dialog's cancel: closed here, so the tour is counted as seen and focus goes back.
  el.addEventListener('cancel', (event) => {
    event.preventDefault();
    closeTour();
  });
  el.addEventListener('keydown', onKey);
  window.addEventListener('resize', place);
  // Capture: the page scrolls inside a container on some widths.
  window.addEventListener('scroll', place, true);
}

export const tourOpen = () => open !== null;

/**
 * Starts the tour on its first step. A tour already open stays where it is.
 * @param {{ from?: string }} [options] `from`: the section to return to when it closes (default: the one shown now).
 */
export function startTour({ from } = {}) {
  if (!deps || open) return;
  const el = dialog();
  const startView = from ?? deps.view();
  const ring = h('div', { class: 'tour-spot', 'aria-hidden': 'true' });
  const card = h('div', { class: 'tour-card' });
  fill(el, ring, card);
  open = { at: 0, startView: startView === 'setup' ? 'repos' : startView, opener: document.activeElement, ring, card };
  if (!el.open) el.showModal();
  document.documentElement.dataset.tour = 'on';
  void go(0);
}

/** Closes the tour, however it ended, and tells the page it was seen. */
export function closeTour() {
  if (!deps || !open) return;
  const { opener, startView } = open;
  open = null;
  drawing++;
  const el = dialog();
  if (el.open) el.close();
  fill(el);
  delete document.documentElement.dataset.tour;
  if (deps.view() !== startView) deps.showView(startView);
  if (opener instanceof HTMLElement && opener.isConnected && opener.checkVisibility()) opener.focus();
  void deps.closed();
}

/** @param {KeyboardEvent} event */
function onKey(event) {
  if (!open || event.altKey || event.ctrlKey || event.metaKey) return;
  if (event.key === 'Tab') return trapFocus(event);
  if (event.key === 'ArrowRight') move(1);
  else if (event.key === 'ArrowLeft') move(-1);
  else return;
  event.preventDefault();
}

/**
 * Tab goes round the card's own buttons and link, in either direction. A modal dialog keeps focus off the
 * page behind it, but a browser may still send it on to its own controls at the ends; this does not let it.
 * @param {KeyboardEvent} event
 */
function trapFocus(event) {
  if (!open) return;
  const stops = /** @type {HTMLElement[]} */ ([...open.card.querySelectorAll('button:not(:disabled), a[href]')]);
  const first = stops[0];
  const last = stops[stops.length - 1];
  if (!first || !last) return;
  const active = document.activeElement;
  const heading = open.card.querySelector('h2');
  if (event.shiftKey && (active === first || active === heading)) last.focus();
  else if (!event.shiftKey && active === last) first.focus();
  else return;
  event.preventDefault();
}

/** @param {number} by */
function move(by) {
  if (!open) return;
  const at = open.at + by;
  if (at < 0) return;
  if (at >= STEPS.length) return closeTour();
  void go(at);
}

/**
 * The section first, then the card and the ring: what a step points at exists only once its section is shown.
 * @param {number} at
 */
async function go(at) {
  if (!deps || !open) return;
  const mine = ++drawing;
  open.at = at;
  const step = /** @type {Step} */ (STEPS[at]);
  if (deps.view() !== step.view) {
    const arrived = new Promise((resolve) => {
      window.addEventListener('hashchange', () => resolve(null), { once: true });
      // A browser that never says (a hidden tab): the card is drawn anyway.
      setTimeout(() => resolve(null), 300);
    });
    deps.showView(step.view);
    await arrived;
    // The section draws on the same turn as the hash change; one frame more for what it fills in.
    await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
  }
  if (mine !== drawing || !open) return;
  draw(step, at);
}

/** @param {Step} step @param {number} at */
function draw(step, at) {
  if (!deps || !open) return;
  const { card } = open;
  const state = deps.state() ?? {};
  const empty = step.empty?.(state) ?? null;
  const last = at === STEPS.length - 1;
  const spoken = step.text({ palette: deps.paletteKey() });
  fill(
    card,
    h('p', { class: 'tour-count', id: 'tour-count' }, `Step ${at + 1} of ${STEPS.length}`),
    h('h2', { class: 'tour-title', id: 'tour-title', tabindex: '-1' }, step.title),
    h('p', { class: 'tour-text', id: 'tour-text' }, spoken),
    empty ? h('p', { class: 'tour-empty', id: 'tour-empty' }, empty) : null,
    step.link ? h('p', { class: 'tour-more' }, h('a', { class: 'doc-link', href: FEATURES_URL, target: '_blank', rel: 'noreferrer' }, 'What Bulbboard can do')) : null,
    h(
      'div',
      { class: 'tour-actions' },
      h('button', { type: 'button', class: 'quiet-button', dataset: { tour: 'back' }, disabled: at === 0, onclick: () => move(-1) }, 'Back'),
      h('button', { type: 'button', class: 'action-button', dataset: { tour: 'next' }, onclick: () => move(1) }, last ? 'Done' : 'Next'),
      h('button', { type: 'button', class: 'quiet-button tour-skip', dataset: { tour: 'skip' }, onclick: () => closeTour() }, 'Skip tour'),
    ),
    h('p', { class: 'tour-keys', 'aria-hidden': 'true' }, '← → move · Esc closes'),
  );
  const el = dialog();
  el.setAttribute('aria-describedby', ['tour-count', 'tour-text', empty ? 'tour-empty' : ''].filter(Boolean).join(' '));
  el.setAttribute('aria-labelledby', 'tour-title');
  const target = targetOf(step);
  if (target) reveal(target);
  layout();
  card.querySelector('h2')?.focus();
}

/**
 * The part a step points at, when it is on the screen at all.
 * @param {Step} step
 */
function targetOf(step) {
  const el = document.querySelector(step.target);
  if (!(el instanceof HTMLElement) || !el.checkVisibility()) return null;
  const box = el.getBoundingClientRect();
  return box.width > 0 && box.height > 0 ? el : null;
}

/**
 * Brings the part into view, once per step and not on every redraw. On a phone the card is a sheet along
 * the bottom, so the part goes to the top, under the toolbar, in the room above the sheet (the page has
 * room below it while the tour is open, styles.css). Never smooth: instant is no motion to respect.
 * @param {HTMLElement} target
 */
function reveal(target) {
  const phone = matchMedia(PHONE).matches;
  // On a phone the toolbar and the Now strip stick to the top: a part in them is always in view, and
  // what is below them goes under the lowest one, not behind it.
  const bars = ['toolbar', 'now'].map((id) => document.getElementById(id)).filter((el) => el && getComputedStyle(el).position === 'sticky');
  if (phone && bars.some((bar) => bar?.contains(target))) return;
  target.scrollIntoView({ block: phone ? 'start' : 'center', inline: 'nearest', behavior: 'auto' });
  if (!phone) return;
  const covered = Math.max(0, ...bars.map((bar) => bar?.getBoundingClientRect().bottom ?? 0));
  window.scrollBy({ top: target.getBoundingClientRect().top - covered - EDGE / 2, behavior: 'auto' });
}

let placing = false;
/** After a resize or a scroll: the ring and the card are put right on the next frame, once however many events came. */
function place() {
  if (!open || placing) return;
  placing = true;
  requestAnimationFrame(() => {
    placing = false;
    layout();
  });
}

/** Puts the ring round the target and the card beside it. */
function layout() {
  if (!open) return;
  const { ring, card } = open;
  const step = /** @type {Step} */ (STEPS[open.at]);
  const target = targetOf(step);
  const phone = matchMedia(PHONE).matches;
  const width = document.documentElement.clientWidth;
  const height = window.innerHeight;
  const box = target?.getBoundingClientRect() ?? null;
  if (!box) {
    // Nothing on the screen to point at: no ring, and the card in the middle of a dimmed page.
    ring.hidden = true;
    card.style.cssText = '';
    card.dataset.at = 'center';
    return;
  }
  // A part taller than the screen is ringed as far as the screen shows it.
  const top = Math.max(box.top - RING, 4);
  const bottom = Math.min(box.bottom + RING, height - 4);
  const left = Math.max(box.left - RING, 4);
  const right = Math.min(box.right + RING, width - 4);
  ring.hidden = false;
  Object.assign(ring.style, { top: `${top}px`, left: `${left}px`, width: `${right - left}px`, height: `${bottom - top}px` });
  if (phone) {
    card.style.cssText = '';
    card.dataset.at = 'sheet';
    return;
  }
  card.dataset.at = 'near';
  const cardBox = card.getBoundingClientRect();
  const fitsBelow = bottom + GAP + cardBox.height <= height - EDGE;
  const fitsAbove = top - GAP - cardBox.height >= EDGE;
  let y;
  if (fitsBelow) y = bottom + GAP;
  else if (fitsAbove) y = top - GAP - cardBox.height;
  else y = height - EDGE - cardBox.height;
  const x = Math.min(Math.max(left, EDGE), Math.max(EDGE, width - cardBox.width - EDGE));
  card.style.top = `${Math.max(EDGE, y)}px`;
  card.style.left = `${x}px`;
}
