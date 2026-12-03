// @ts-check
// The loading screen of the Mac app (mac/Bulbboard.swift): the status screen of index.html on its own, with
// nothing behind it. The app shows it from the package's own files while Bulbboard's server starts, and when
// it is not running or could not start; no network and no server are needed, and the page takes over as soon
// as the server answers. status.js draws it, so the map, the title's dots, reduced motion and the screen
// reader's words are the page's own.
//
// The app says what to show in the address (?kind=…&title=…&detail=…) and, while this screen is up, through
// window.bulbboardLoading.say(…), which changes the words without drawing the map again.

import { WAIT_TITLE, hideStatus, initStatus, showStatus } from './status.js';
/** @typedef {'starting' | 'offline' | 'error'} Kind */
/** What the app says: `title` is the WAIT_TITLE while it is left out of a starting screen. @typedef {{ kind?: string, title?: string, detail?: string }} Say */

/** @type {Kind[]} */
const KINDS = ['starting', 'offline', 'error'];

/**
 * Puts the words up: the one state of the three that `say.kind` names (starting when it names none), and none of the others.
 * @param {Say} say
 */
function sayNow(say) {
  const kind = /** @type {Kind} */ (KINDS.find((k) => k === say.kind) ?? 'starting');
  for (const other of KINDS) if (other !== kind) hideStatus(other);
  const starting = kind === 'starting';
  showStatus({ kind, title: say.title || (starting ? WAIT_TITLE : 'Bulbboard stopped'), detail: say.detail || (starting ? 'Starting Bulbboard…' : '') });
}

initStatus({ retry: () => {} });
const query = new URLSearchParams(location.search);
if (query.has('kind')) sayNow({ kind: query.get('kind') ?? undefined, title: query.get('title') ?? undefined, detail: query.get('detail') ?? undefined });

Object.defineProperty(window, 'bulbboardLoading', { value: Object.freeze({ say: sayNow }) });
