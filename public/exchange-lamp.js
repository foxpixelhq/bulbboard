// @ts-check
// What the exchange lamp says: the version chip in the toolbar, which is Bulbboard's own lamp. It is a small lamp
// of the component (lamp() in dom.js, docs/lamps.md) and has no looks of its own: it speaks the board's three
// (gold Working while an update or a reconnect is under way; rose Calling, with its ring, only for a failure or a
// security release; an unlit Quiet face in its ring for everything else, a plain update or a to-do included, which
// waits for you but nothing must be done now). Its words and its count go with the lamp, so a state is never told
// by colour alone. Pure: updates.js draws it, and the tests read it without a browser.

/**
 * What the server says of the release's security: `yes`, `no` or `unknown` (Release.security in src/updates.ts: a
 * clone from the Security group of the changelog sections it carries, a Homebrew or npm install from the registry's
 * bulbboard.lastSecurityFix). Anything else the page was sent is `unknown`; the page never reads a version or text
 * of the manifest.
 * @param {{ security?: unknown } | null | undefined} latest
 * @returns {'yes' | 'no' | 'unknown'}
 */
export function securityWord(latest) {
  const security = latest?.security;
  return security === 'yes' || security === 'no' ? security : 'unknown';
}

/**
 * A release is marked security (the rose lamp, the word Security) only when the server says yes.
 * @param {{ security?: unknown } | null | undefined} latest
 */
export function isSecurity(latest) {
  return securityWord(latest) === 'yes';
}

/**
 * @typedef {'quiet' | 'update' | 'todo' | 'security' | 'updating' | 'reconnecting' | 'failed'} LampKind
 * @typedef {{
 *   label: string,
 *   rows: string[],
 *   security: boolean,
 *   step: string | null,
 *   failed: string | null,
 *   reconnecting: boolean,
 * }} LampInput
 *   `label`: the build that runs (0.76.0, or 0.76.0 + 9 commits in a clone); `rows`: the ids of what the panel lists; `step`: the word of an update or
 *   restart under way; `failed`: the word of something that failed (the page could not draw, the page did not reload).
 */

/**
 * The state the chip's lamp is drawn in (lamp in dom.js): a failure and a security release call for you, so `bad` is
 * drawn Calling here, not in the still Fails look a broken item of Health has.
 * @param {'idle' | 'busy' | 'bad'} state lampOf's
 */
export const chipLamp = (state) => (state === 'bad' ? 'warn' : state);

/**
 * The lamp for what the panel holds, in three of the looks (chipLamp): only a failure and a security release call
 * (bad); an update or a reconnect at work is working, and steady (busy); everything else is quiet (idle), a plain
 * update or a to-do included: it waits for you, but nothing must be done now. Most urgent first. `text`, `word` and
 * `count` are what the chip says beside it: the version, why it is quiet (up to date, update, to do) and how many things
 * the panel holds, or the word itself (Not reloaded, Reconnecting…, Security).
 * @param {LampInput} i
 * @returns {{ kind: LampKind, state: 'idle' | 'busy' | 'bad', text: string, word: string, count: number }}
 */
export function lampOf(i) {
  const count = i.rows.length;
  if (i.failed) return { kind: 'failed', state: 'bad', text: i.failed, word: '', count: 0 };
  if (i.step) return { kind: 'updating', state: 'busy', text: i.step, word: '', count: 0 };
  if (i.reconnecting) return { kind: 'reconnecting', state: 'busy', text: 'Reconnecting…', word: '', count: 0 };
  if (i.security) return { kind: 'security', state: 'bad', text: 'Security', word: '', count };
  if (count === 0) return { kind: 'quiet', state: 'idle', text: `v${i.label}`, word: 'up to date', count: 0 };
  return { kind: count === 1 && i.rows[0] === 'update' ? 'update' : 'todo', state: 'idle', text: `v${i.label}`, word: count === 1 && i.rows[0] === 'update' ? 'update' : 'to do', count };
}

/**
 * The button's name: it starts with all of what the chip shows, the word and the count in the order it is drawn
 * (label in name, WCAG 2.5.3: axe checks that the visible text is contained whole), then the count in words, then
 * what is behind it.
 * @param {{ text: string, word: string, count: number }} lamp
 * @param {string} what
 * @param {(n: number, one: string, many?: string) => string} plural
 */
export function lampName(lamp, what, plural) {
  const shown = [lamp.text, lamp.word || null, lamp.count || null].filter((x) => x !== null).join(' ');
  const things = lamp.count ? ` ${plural(lamp.count, 'thing')} to look at.` : '';
  return `${shown}.${things} ${what}`;
}
