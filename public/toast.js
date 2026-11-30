// @ts-check
// The toast: the one note over the page, under the toolbar (#palette-toast). It carries what an action
// answered, for a while (toast), and the few notes that stay until they are answered: a page that could
// not draw (the exchange lamp is rose with it), and "Updated to 0.x" (stickyToast).
//
// One note shows at a time: a result first, because it answers what was just pressed; when it leaves the
// notes that stay come back, the most urgent first. A note with a button never times out; it goes with
// its button, its × (the person put it away) or the thing it says being over (clearSticky). A result that
// failed stays too, until its × (a failure is not read in 8 seconds); one that worked leaves by itself.
// The box is shown first and filled in the next frame: a live region that appears already full is skipped
// by some screen readers.

import { fill, h } from './dom.js';

/** How long a result shows. */
const RESULT_MS = 8000;
/** The notes that stay, most urgent first. */
const ORDER = ['page-error', 'updated'];

/**
 * @typedef {object} Note
 * @property {string} message
 * @property {'good' | 'bad' | null} [tone]
 * @property {Array<{ label: string, key: string, onClick: () => void }>} [actions]
 * @property {boolean} [assertive] Said at once, as an alert (a failure), not politely.
 * @property {() => void} [onAway] Called when the person puts it away with the x.
 */

const local = {
  /** The result on show, or null. */
  result: /** @type {Note | null} */ (null),
  timer: /** @type {ReturnType<typeof setTimeout> | null} */ (null),
  /** The notes that stay, by key; `away` keys the person put away with ×, which one that comes back unchanged does not undo. */
  sticky: /** @type {Map<string, Note>} */ (new Map()),
  away: /** @type {Map<string, string>} */ (new Map()),
  drawn: '',
};

const el = () => /** @type {HTMLElement} */ (document.getElementById('palette-toast'));

/**
 * What an action answered: shown for a while, then gone.
 * @param {{ ok: boolean, message?: string }} result
 */
export function toast(result) {
  local.result = { message: result.message ?? (result.ok ? 'Done.' : 'That did not work.'), tone: result.ok ? 'good' : 'bad' };
  if (local.timer) clearTimeout(local.timer);
  local.timer = null;
  if (result.ok) {
    local.timer = setTimeout(() => {
      local.timer = null;
      local.result = null;
      draw();
    }, RESULT_MS);
  }
  draw();
}

/** A result on show goes now (the palette opens over it). The notes that stay are not touched. */
export function clearResult() {
  if (local.timer) clearTimeout(local.timer);
  local.timer = null;
  local.result = null;
  draw();
}

/**
 * A note that stays until its button, its × or `clearSticky`. Said again with the same words, it is no new note:
 * not read out again, and not shown again after ×.
 * @param {string} key
 * @param {Note} note
 */
export function stickyToast(key, note) {
  if (local.away.get(key) === note.message) return;
  local.away.delete(key);
  local.sticky.set(key, note);
  draw();
}

/**
 * The thing the note says is over: it goes, and a later one with the same words shows again.
 * @param {string} key
 */
export function clearSticky(key) {
  local.away.delete(key);
  if (local.sticky.delete(key)) draw();
}

/** @param {string} key */
function putAway(key) {
  const note = local.sticky.get(key);
  if (note) local.away.set(key, note.message);
  local.sticky.delete(key);
  draw();
  note?.onAway?.();
}

function draw() {
  const box = el();
  const sticky = ORDER.find((k) => local.sticky.has(k));
  const key = local.result ? null : (sticky ?? null);
  const note = local.result ?? (key ? local.sticky.get(key) : null) ?? null;
  const dismiss = key ? () => putAway(key) : local.result?.tone === 'bad' ? clearResult : null;
  const signature = JSON.stringify([note, key]);
  if (signature === local.drawn) return;
  const focused = box.contains(document.activeElement) ? /** @type {HTMLElement} */ (document.activeElement).dataset.key : null;
  const appearing = box.hidden;
  local.drawn = signature;
  box.hidden = !note;
  if (!note) {
    fill(box, null);
    return;
  }
  const show = () => {
    if (local.drawn !== signature || box.hidden) return;
    box.setAttribute('role', note.assertive ? 'alert' : 'status');
    if (note.tone) box.dataset.tone = note.tone;
    else delete box.dataset.tone;
    fill(
      box,
      h('span', { class: 'toast-text' }, note.message),
      (note.actions ?? []).map((a) => h('button', { type: 'button', class: 'quiet-button', dataset: { key: a.key }, onclick: a.onClick }, a.label)),
      dismiss ? h('button', { type: 'button', class: 'quiet-button toast-close', dataset: { key: 'toast:close' }, 'aria-label': 'Dismiss', onclick: dismiss }, '×') : null,
    );
    if (focused) /** @type {HTMLElement | null} */ (box.querySelector(`[data-key="${CSS.escape(focused)}"]`))?.focus();
  };
  if (appearing) {
    // Empty and in place first; the words and the role arrive with the next frame.
    fill(box, null);
    requestAnimationFrame(show);
  } else show();
}
