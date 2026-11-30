// @ts-check
// Settings › Help › Link leaked? Rotate the token: rotate the token from the page, as `bulbboard token rotate` does from a
// terminal. One code path on the server (POST /api/token/rotate, src/server.ts) for both, in two steps:
// the page asks for a confirmation ticket when it shows its confirmation, and sends it with Rotate now.
// The answer never holds the new token, so a page on a leaked link that rotates does not get it either:
// this page then says its link is out of date (app.js, tokenRotatedHere), and a new link comes from
// `bulbboard open` or the Mac app, which loads its window again by itself.

import { h } from './dom.js';
import { moreLink } from './settings.js';

/**
 * @typedef {(path: string, init?: { method?: string, body?: string }) => Promise<{ ok: boolean, body: any }>} Api
 */

/**
 * The rotate control that Settings › Help opens. `api` is the page's (it sends the token through the gate);
 * `onRotated` runs once the server rotated, to sign this page out. `demo`: the demo page, which has no
 * token to rotate.
 * @param {{ api: Api, onRotated: () => void, demo?: boolean }} options
 */
export function tokenSection({ api, onRotated, demo = false }) {
  const status = h('p', { class: 'settings-status token-status', role: 'status' });
  /** @type {(text: string, tone?: string) => void} */
  const say = (text, tone) => {
    status.textContent = text;
    if (tone) status.dataset.tone = tone;
    else delete status.dataset.tone;
  };
  /** The ticket of the confirmation shown now; null while none is. */
  /** @type {string | null} */
  let ticket = null;

  const start = h('button', { type: 'button', class: 'quiet-button token-rotate', disabled: demo }, 'Rotate the page token…');
  const confirmNow = h('button', { type: 'button', class: 'quiet-button token-rotate-confirm', dataset: { kind: 'danger' } }, 'Rotate now');
  const cancel = h('button', { type: 'button', class: 'quiet-button token-rotate-cancel' }, 'Cancel');
  const confirm = h(
    'div',
    {
      class: 'confirm token-confirm',
      hidden: true,
      role: 'group',
      'aria-label': 'Confirm the rotation',
      // Escape cancels the confirmation, not the whole dialog.
      onkeydown: (/** @type {KeyboardEvent} */ event) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        close();
      },
    },
    h('p', {}, h('span', { dataset: { help: '' } }, 'Every open page and terminal is disconnected, this one too, and earlier links stop working.')),
    h('div', { class: 'button-row' }, confirmNow, cancel),
  );

  const close = () => {
    ticket = null;
    confirm.hidden = true;
    start.hidden = false;
    start.focus();
  };

  /** One request; what failed is said in the group, and null comes back. */
  /** @type {(path: string, body: Record<string, unknown>) => Promise<any>} */
  const send = async (path, body) => {
    try {
      const { ok, body: answer } = await api(path, { method: 'POST', body: JSON.stringify(body) });
      if (ok && answer?.ok !== false) return answer ?? {};
      // The ticket ran out (two minutes) or another confirmation replaced it: nothing was rotated.
      if (answer?.code === 'not-confirmed') say('The confirmation ran out or was replaced, so nothing was rotated. Start again with Rotate the page token.', 'bad');
      else say(answer?.message ?? answer?.error ?? 'That did not work.', 'bad');
    } catch (err) {
      say(err instanceof Error && err.message === 'token' ? 'The token was refused: this page’s link is out of date already.' : 'Bulbboard did not answer. Check whether the token changed before you try again.', 'bad');
    }
    return null;
  };

  start.addEventListener('click', async () => {
    start.disabled = true;
    say('');
    const answer = await send('/api/token/rotate/ticket', {});
    start.disabled = false;
    if (!answer) return;
    if (typeof answer.ticket !== 'string') {
      say('Bulbboard gave no confirmation, so nothing was rotated.', 'bad');
      return;
    }
    ticket = answer.ticket;
    start.hidden = true;
    confirm.hidden = false;
    cancel.focus();
  });

  cancel.addEventListener('click', () => {
    close();
    say('Not rotated.');
  });

  confirmNow.addEventListener('click', async () => {
    if (ticket === null) return;
    confirmNow.disabled = true;
    cancel.disabled = true;
    say('Rotating…');
    const answer = await send('/api/token/rotate', { ticket });
    confirmNow.disabled = false;
    cancel.disabled = false;
    if (!answer) {
      close();
      return;
    }
    ticket = null;
    say('Rotated.', 'ok');
    onRotated();
  });

  return h(
    'div',
    { class: 'settings-token' },
    h('p', {}, h('span', { dataset: { help: '' } }, 'Rotate the token if the page’s link leaked; every open page and terminal is disconnected.'), ' ', moreLink('Page token')),
    demo ? h('p', { class: 'quiet' }, 'The demo has no token to rotate.') : null,
    h('div', { class: 'button-row' }, start),
    confirm,
    status,
  );
}
