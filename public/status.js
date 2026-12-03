// @ts-check
// The status screen: one layer over the whole page that says, in one short sentence, what Bulbboard
// is doing while the page cannot show the board: starting, reading the first sessions, an update's
// steps, not running, a page without its link, or an error and its cause.
//
// Any module puts a state up with showStatus({ kind, title, detail, actions, help }) and takes it down
// with hideStatus(kind). When several are up, the most important shows (KINDS, first wins), so an
// update's "Restarting…" is not covered by the poll's "Offline". The connection states come from
// what the page's poll reports: statusConnected, statusFailed and statusPollMs. A server that does not answer for
// a few seconds is no reason to cover the page: that shows on the exchange lamp (updates.js asks
// statusReconnecting); the screen takes over only once Bulbboard is not running (OFFLINE_AFTER_MS).
//
// It is a modal <dialog>: above the other dialogs, the page under it inert, focus kept inside and given
// back when it closes. While Bulbboard works (starting, reading, an update) an exchange
// shows that something is going on: a metro map of the largest capitals over the world, drawn as the
// bulbboard.com hero draws it, behind the title, with calls running along its lines through one exchange
// (exchange.js), and the "…" of the title blinks. While Bulbboard is not running the
// same map shows dimmed, its lines dashed and nobody calling: it is stopped, so it costs nothing. While
// nothing else works (the page without its link, an error) a board of small lamps does, in the lamps' looks
// (styles.css): Quiet, unlit, for the page without its link; Calling, rose with a ring, pulsing, for an error, as
// on the page Bulbboard sends when it cannot read its files (src/icloud.ts). The title is its word. The exchange
// and the pulse animate transform and opacity alone, so the compositor runs them without the main thread, and a
// closed dialog (display: none) runs none; the exchange's calls stop with it. Calm (calm.js) does not stop the
// exchange, a hidden page does. With reduced motion each holds one still picture, and the words say it.

import { fill, h, lamp } from './dom.js';
import { createExchange } from './exchange.js';

/** @import { LampState } from './dom.js' */
/** @import { DashboardState } from '../src/state.ts' */

/** @typedef {'error' | 'link' | 'update' | 'offline' | 'reading' | 'starting'} Kind */
/** A button of the screen. @typedef {{ label: string, onClick: () => void, primary?: boolean }} StatusAction */
/**
 * A state of the screen, as showStatus takes it. `retry` adds "Check now" and the countdown, `fromPoll` marks an
 * error the next answer of the poll takes down.
 * @typedef {{ kind: Kind, title: string, detail?: string | Node | Node[], tone?: 'bad', actions?: StatusAction[], help?: { href: string, label: string }, steps?: { at: number, count: number }, retry?: boolean, fromPoll?: boolean }} StatusSpec
 */
/** What the poll got instead of an answer: a refused token, an answer with an error (`status`), or no answer. @typedef {{ message?: string, status?: number }} PollError */

/**
 * Most important first: the screen shows the first kind that is up.
 * @type {Kind[]}
 */
const KINDS = ['error', 'link', 'update', 'offline', 'reading', 'starting'];
/**
 * What each kind shows: the exchange while Bulbboard works (live); the same exchange dimmed, its lines
 * dashed and no calls, while it is not running (off); else the board, its lamps Quiet while nothing runs
 * (the page without its link), Calling, rose with a ring, for an error.
 * @type {Partial<Record<Kind, string>>}
 */
const MOOD = { offline: 'off', link: 'quiet', error: 'alert' };
/**
 * The state of every lamp of the board in a mood that shows it (drawBoard): the look follows from it (lampLook in dom.js).
 * @type {Record<string, LampState>}
 */
const BOARD_STATE = { quiet: 'quiet', alert: 'waiting' };

/** What the screen says while Bulbboard works, as an operator did while she patched a line through; the detail line under it says what is happening in plain words. */
export const WAIT_TITLE = 'One moment, please…';

/** No answer for this long after the last one, and the page says Bulbboard is not running. */
const OFFLINE_AFTER_MS = 5_000;
/** How often the page asks while there is no answer: often at first (a restart), calmly later. */
const RETRY_FAST_MS = 2_000;
const RETRY_SLOW_MS = 5_000;
const RETRY_FAST_FOR_MS = 30_000;
/** The first read of the sessions holds the screen this long at most; the summary line says it after that. */
const READING_MAX_MS = 15_000;

/** The board: columns of lamps; narrow screens show fewer columns (styles.css, nth-child). */
const COLUMNS = 24;
const ROWS = 7;

/**
 * The page without its token: a reload, since the token lives only in the page's memory (app.js,
 * readToken), or a token Bulbboard refused. Nothing is wrong, so it is no alarm.
 * @type {StatusSpec}
 */
export const NEEDS_LINK = {
  kind: 'link',
  title: 'Open Bulbboard again',
  detail: [
    h('p', {}, 'This page keeps its key only while it is open, so after a reload it needs the link again. Any of these opens it:'),
    h(
      'ul',
      {},
      h('li', {}, h('code', {}, 'bulbboard open'), ' in a terminal'),
      h('li', {}, 'the link ', h('code', {}, 'npm start'), ' printed (', h('code', {}, 'bulbboard url'), ' prints it again)'),
      h('li', {}, 'in the Bulbboard app on your Mac, View, Reload'),
    ),
  ],
};

/**
 * This page rotated the token (Settings › Help › Rotate the token, app.js tokenRotatedHere). The server did not send
 * the new token, so the page's link is out of date like every other; nothing is wrong, so no alarm.
 * @type {StatusSpec}
 */
export const ROTATED_HERE = {
  kind: 'link',
  title: 'The token was rotated',
  detail: [
    h('p', {}, 'Every page and terminal that was open is disconnected, this one too, and every earlier link is refused. This page’s link is out of date: open Bulbboard again with the new one.'),
    h(
      'ul',
      {},
      h('li', {}, h('code', {}, 'bulbboard open'), ' in a terminal'),
      h('li', {}, 'the Bulbboard app on your Mac loads the new link by itself within a few seconds'),
    ),
  ],
};

/**
 * Why the page sent no token (handshake.js), as a title; app.js says the rest (failureText).
 * @type {Record<string, string>}
 */
const REFUSED = {
  impostor: 'Bulbboard did not prove it is yours',
  host: 'Open Bulbboard at 127.0.0.1',
  unsupported: 'This browser cannot check Bulbboard',
};
const SECURITY_HELP = { href: 'https://github.com/foxpixelhq/bulbboard/blob/main/docs/security-model.md#where-the-lines-are', label: 'Why the page checks' };

/**
 * @type {{
 *   requests: Map<Kind, StatusSpec>,
 *   retry: () => void,
 *   drawn: string | null,
 *   boardMood: string | null,
 *   ticker: ReturnType<typeof setInterval> | null,
 *   exchange: ReturnType<typeof createExchange> | null,
 *   conn: { answered: boolean, failedSince: number | null, nextAt: number | null, readingSince: number | null, reconnecting: boolean },
 *   listeners: Array<() => void>,
 * }}
 */
const local = {
  /** What is up, by kind. */
  requests: new Map(),
  /** The poll again, soon. */
  retry: () => {},
  /** What the screen shows, so an unchanged state is not drawn again (and not read out again). */
  drawn: null,
  /** The mood the board of lamps is drawn for (drawBoard), so it is drawn again only when the mood changes. */
  boardMood: null,
  ticker: null,
  /** The exchange (exchange.js): runs while the screen says Bulbboard works. */
  exchange: null,
  conn: {
    /** The page had an answer once. */
    answered: false,
    /** Since when the server gives no answer; null while it answers. */
    failedSince: null,
    /** When the page asks next while there is no answer. */
    nextAt: null,
    /** Since when the server has not read the sessions yet. */
    readingSince: null,
    /** No answer for less than OFFLINE_AFTER_MS after one: the exchange lamp says so, the screen does not. */
    reconnecting: false,
  },
  /** Called when the connection state changes (updates.js redraws the lamp). */
  listeners: [],
};

/**
 * The page's own elements (index.html always has them), named by id. A missing one is a bug of the page, which throws
 * where it is used, as it always did.
 * @param {string} id
 */
const $ = (id) => /** @type {HTMLElement} */ (document.getElementById(id));

/** The screen itself: a modal <dialog>. */
const screenEl = () => /** @type {HTMLDialogElement} */ ($('status-screen'));

/** What has the focus now, if it is an element. */
const active = () => /** @type {HTMLElement | null} */ (document.activeElement);

/**
 * Once, before the first poll. `retry` asks the server again soon.
 * @param {{ retry: () => void }} options
 */
export function initStatus({ retry }) {
  local.retry = retry;
  const screen = screenEl();
  // A new board each time the page opens; the frozen clock of the screenshots gives the same one.
  local.exchange = createExchange($('status-exchange'), { seed: Date.now() % 2 ** 32 });
  matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', () => local.exchange?.refresh());
  $('status-message').setAttribute('autofocus', '');
  // Nothing on the screen is for Escape to dismiss; it goes when the state does.
  screen.addEventListener('cancel', (event) => event.preventDefault());
  // A browser may still close it (Escape pressed twice): it comes back while its state is up.
  screen.addEventListener('close', () => requestAnimationFrame(draw));
  // Back at the page while Bulbboard is away: ask at once instead of at the next try.
  window.addEventListener('focus', wake);
  document.addEventListener('visibilitychange', () => document.hidden || wake());
  local.requests.set('starting', { kind: 'starting', title: WAIT_TITLE, detail: 'Starting Bulbboard…' });
  draw();
  // From here on the screen fades in and out; the first paint shows it at once.
  screen.classList.add('is-ready');
}

/**
 * Puts a state up: `kind` (one of KINDS), `title` (one short sentence), and optionally `detail` (one
 * line: text, where `code` in backticks shows as code, or nodes), `tone` ('bad' for the detail),
 * `actions` ([{ label, onClick, primary }]), `help` ({ href, label }, opens in the browser) and
 * `steps` ({ at, count }: a row of lamps for a sequence, such as an update's).
 * @param {StatusSpec} spec
 */
export function showStatus(spec) {
  if (!KINDS.includes(spec.kind)) throw new Error(`No status kind ${spec.kind}`);
  local.requests.set(spec.kind, spec);
  draw();
}

/** @param {Kind} kind */
export function hideStatus(kind) {
  if (local.requests.delete(kind)) draw();
}

/**
 * Calls `fn` when the poll's connection state changes: an answer, or a first miss.
 * @param {() => void} fn
 */
export function onStatusChange(fn) {
  local.listeners.push(fn);
}

/** True while the server has not answered for a few seconds after it did: the lamp says it, the screen not yet. */
export function statusReconnecting() {
  return local.conn.reconnecting;
}

/** The kind the screen shows, or null when it is closed. */
export function statusShown() {
  return screenEl().open ? (top()?.kind ?? null) : null;
}

/**
 * The poll got the state: the connection states go, and the first read of the sessions shows.
 * @param {DashboardState | null | undefined} state
 */
export function statusConnected(state) {
  const { conn } = local;
  conn.answered = true;
  conn.failedSince = null;
  conn.nextAt = null;
  conn.reconnecting = false;
  for (const kind of /** @type {Kind[]} */ (['starting', 'offline', 'link'])) local.requests.delete(kind);
  if (local.requests.get('error')?.fromPoll) local.requests.delete('error');
  const sessions = state?.sources?.sessions;
  const reading = Boolean(sessions && sessions.updatedAt === null && !sessions.error);
  const readingSince = reading ? (conn.readingSince ?? Date.now()) : null;
  conn.readingSince = readingSince;
  if (readingSince !== null && Date.now() - readingSince < READING_MAX_MS) {
    local.requests.set('reading', { kind: 'reading', title: WAIT_TITLE, detail: 'Reading your sessions…' });
  } else {
    local.requests.delete('reading');
  }
  draw();
  for (const fn of local.listeners) fn();
}

/**
 * The poll failed. A refused token needs the link; a server that could not prove it holds the token
 * gets none, and `why` (app.js, failureText) says so; an answer with an error says it; no answer at
 * all is "Reconnecting…" on the exchange lamp (still "Starting…" on the screen before the first answer) and, after
 * a few seconds, not running, on the screen.
 * @param {PollError | null | undefined} err
 * @param {string | null} [why]
 */
export function statusFailed(err, why = null) {
  failed(err, why);
  for (const fn of local.listeners) fn();
}

/**
 * @param {PollError | null | undefined} err
 * @param {string | null} why
 */
function failed(err, why) {
  local.conn.reconnecting = false;
  if (err?.message === 'token') return showStatus(NEEDS_LINK);
  if (why) {
    showStatus({ kind: 'error', title: REFUSED[err?.message ?? ''] ?? 'The page sent Bulbboard no token', detail: why, help: SECURITY_HELP, fromPoll: true });
    return;
  }
  if (typeof err?.status === 'number') {
    showStatus({
      kind: 'error',
      title: 'Bulbboard answered with an error',
      detail: `${err.message}. The page asks again by itself.`,
      fromPoll: true,
    });
    return;
  }
  const { conn } = local;
  conn.failedSince ??= Date.now();
  local.requests.delete('reading');
  if (Date.now() - conn.failedSince >= OFFLINE_AFTER_MS) {
    local.requests.delete('starting');
    local.requests.set('offline', {
      kind: 'offline',
      title: 'Bulbboard isn’t running',
      detail: 'Run `npm start` in its folder or open the Bulbboard app; as the login item it starts again by itself.',
      retry: true,
    });
  } else if (conn.answered) {
    conn.reconnecting = true;
  }
  draw();
}

/**
 * How long until the next poll: `delay` while the server answers, the retry pace while it does not.
 * @param {number} delay
 */
export function statusPollMs(delay) {
  const { conn } = local;
  if (conn.failedSince === null) return delay;
  const wait = Date.now() - conn.failedSince < RETRY_FAST_FOR_MS ? RETRY_FAST_MS : RETRY_SLOW_MS;
  conn.nextAt = Date.now() + wait;
  drawRetry();
  return wait;
}

function wake() {
  if (local.conn.failedSince !== null) checkNow();
}

function checkNow() {
  local.conn.nextAt = Date.now();
  drawRetry();
  local.retry();
}

// ---------- drawing ----------

/** @returns {StatusSpec | null} */
function top() {
  for (const kind of KINDS) {
    const spec = local.requests.get(kind);
    if (spec) return spec;
  }
  return null;
}

function stopTicker() {
  if (local.ticker !== null) clearInterval(local.ticker);
  local.ticker = null;
}

function draw() {
  const screen = screenEl();
  const spec = top();
  if (!spec) {
    local.exchange?.stop();
    stopTicker();
    local.drawn = null;
    if (screen.open) screen.close();
    document.documentElement.classList.remove('status-open');
    // close() gives focus back to what had it before; when that was nothing, focus would stay on the
    // screen while it fades out.
    if (screen.contains(document.activeElement)) active()?.blur();
    return;
  }
  const key = JSON.stringify(spec, (_, v) => (v instanceof Node ? v.textContent : typeof v === 'function' ? undefined : v));
  if (key !== local.drawn) {
    local.drawn = key;
    // A redraw replaces the buttons; focus goes back to the same one.
    const focused = screen.contains(document.activeElement) ? active()?.dataset.key : null;
    screen.dataset.kind = spec.kind;
    const mood = MOOD[spec.kind] ?? 'live';
    screen.dataset.mood = mood;
    drawBoard($('status-lights'), mood);
    if (mood === 'live') local.exchange?.start();
    else local.exchange?.stop();
    setTitle($('status-title'), spec.title);
    const detail = $('status-detail');
    fill(detail, typeof spec.detail === 'string' ? inline(spec.detail) : spec.detail);
    detail.hidden = !spec.detail;
    if (spec.tone) detail.dataset.tone = spec.tone;
    else delete detail.dataset.tone;
    const steps = $('status-steps');
    const plan = spec.steps;
    steps.hidden = !plan;
    fill(
      steps,
      plan ? [Array.from({ length: plan.count }, (_, i) => stepLamp(i, plan.at)), h('span', { class: 'status-step-word' }, `Step ${Math.min(plan.at + 1, plan.count)} of ${plan.count}`)] : null,
    );
    fill(
      $('status-actions'),
      spec.retry ? button({ label: 'Check now', onClick: checkNow }) : null,
      (spec.actions ?? []).map(button),
      spec.help ? h('a', { class: 'quiet-button', href: spec.help.href, target: '_blank', rel: 'noreferrer', dataset: { key: 'help' } }, spec.help.label) : null,
    );
    if (focused) /** @type {HTMLElement | null} */ (screen.querySelector(`[data-key="${CSS.escape(focused)}"]`))?.focus();
  }
  if (spec.retry) local.ticker ??= setInterval(drawRetry, 1000);
  else stopTicker();
  drawRetry();
  if (!screen.matches(':modal')) {
    // The page starts with the screen open but not modal (index.html): it becomes modal here.
    if (screen.open) screen.close();
    screen.showModal();
  }
  // A class on <html>, set here, instead of html:has(.status-screen:modal): that rule made every change of the page re-check <html>.
  document.documentElement.classList.add('status-open');
}

/** While Bulbboard is away: when the page asks next. Outside the live region, so it is not read out every second. */
function drawRetry() {
  const el = $('status-retry');
  const show = Boolean(top()?.retry);
  el.hidden = !show;
  if (!show) return;
  const left = local.conn.nextAt === null ? 0 : Math.ceil((local.conn.nextAt - Date.now()) / 1000);
  el.textContent = left > 0 ? `Checking again in ${left} s` : 'Checking…';
}

/** @param {StatusAction} action */
function button({ label, onClick, primary }) {
  return h('button', { type: 'button', class: primary ? 'action-button' : 'quiet-button', dataset: { key: label }, onclick: onClick }, label);
}

/**
 * The step under way is Working, lit; the done ones and the rest are Quiet (the lamps' three looks), and "Step 2 of 4" is the word beside them.
 * @param {number} i
 * @param {number} at
 */
function stepLamp(i, at) {
  return lamp(i === at ? 'busy' : i < at ? 'idle' : 'off', 'small');
}

/**
 * `code` in a line, the only markup a detail uses.
 * @param {string} text
 */
function inline(text) {
  return text.split('`').map((part, i) => (i % 2 ? h('code', {}, part) : part));
}

/**
 * The title; a "…" at its end is its own span, which blinks (styles.css) while the screen is up. The
 * text is the same words, so a screen reader and the tests read it whole.
 * @param {HTMLElement} el
 * @param {string} title
 */
function setTitle(el, title) {
  if (title.endsWith('…')) fill(el, title.slice(0, -1), h('span', { class: 'status-dots' }, '…'));
  else fill(el, title);
}

/**
 * Columns of small lamps, drawn by lamp() like every other lamp of the page, in the look the screen's mood says:
 * unlit while Bulbboard is not running (quiet), rose with a ring, pulsing, on an error (alert). The exchange shows
 * in the other moods and the board is hidden, so it is drawn only for these two, and again when the mood changes.
 * Nothing sweeps: only a call moves.
 * @param {HTMLElement} board
 * @param {string} mood
 */
function drawBoard(board, mood) {
  const state = BOARD_STATE[mood];
  if (!state) return;
  if (local.boardMood === mood) return;
  local.boardMood = mood;
  fill(
    board,
    Array.from({ length: COLUMNS }, () => h('span', { class: 'status-column' }, Array.from({ length: ROWS }, () => lamp(state, 'small')))),
  );
}
