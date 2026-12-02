// @ts-check
// The exchange lamp: the version beside Settings, which says in one lamp, one count and one word whether
// Bulbboard itself wants a look (exchange-lamp.js), the panel it opens with the buttons (Restart to update,
// Rebuild the app, Reload, Restart to apply a setting, the update, the page error), and under Settings,
// Updates the same panel as the update window. The server checks origin and runs the update
// (src/updates.ts, docs/updates.md); this module shows it and follows an update through the restart: it
// reconnects, waits for the tabs and reloads the page. While an update runs, the status screen (status.js)
// shows its step over the whole page.
//
// The server also says when the files on disk are newer than what it runs (src/build.ts): the panel then
// offers Restart to update, which this module follows the same way. Work stays in Calls for you; what
// Bulbboard is about itself is here, and what an action answered is a toast (toast.js). On a clone past its
// release the version counts the commits since (0.2.0 + 53).

import { openDisclosure } from './disclosure.js';
import { moreLink } from './settings.js';
import { clock, fill, h, lamp, plural, time } from './dom.js';
import { hideStatus, onStatusChange, showStatus, statusReconnecting } from './status.js';
import { label, pageBuild, serverBuild, serverOlderThanPage } from './version.js';
import { isSecurity, lampName, lampOf, securityWord } from './exchange-lamp.js';
import { clearSticky, stickyToast } from './toast.js';

/** @import { Child } from './dom.js' */
/** @import { Build } from './version.js' */
/** @import { UpdateView, UpdateProgress, UpdatedNotice, UpdatePhase } from '../src/updates.ts' */
/** @import { BuildView } from '../src/build.ts' */

/**
 * A step of an update as the page follows it: the server's (`running` and `failed` are not followed here: a Homebrew or npm
 * update runs in a terminal tab) and the page's own, `reconnecting`, `restoring` and `done`.
 * @typedef {Exclude<UpdatePhase, 'running' | 'failed'> | 'reconnecting' | 'restoring' | 'done'} Phase
 */
/**
 * An update to follow (follow): the server it started on, the version, the step, and since when the server is gone.
 * @typedef {{ startedAt: number, to: string, phase: Phase, restart: boolean, installs: boolean, before: number | null, offlineSince: number | null, progress: UpdateProgress | null, reloading: boolean, reloadProblem: string | null }} Watch
 */
/** What an action answered, as `send` shapes it; `from` says which button of the panel it belongs under. @typedef {{ ok: boolean, message: string, updating?: boolean, terminal?: { id: string }, code?: string, from?: string }} Answer */
/** The page's call of the server (app.js, api). @typedef {(path: string, init?: { method?: string, body?: string }) => Promise<{ ok: boolean, body: any }>} Api */
/** Why law research is off and the page action that checks again (app.js, lawOff). @typedef {{ title: string, detail: string, action: { name: string, label: string } | null }} LawOff */
/** A button of a row of the panel (descButton). @typedef {{ label: string, key: string, run: () => unknown, disabled?: boolean, primary?: boolean }} Button */
/** A row of the panel (rowsOf). @typedef {{ id: string, title: string, detail: string, tone?: 'bad' | null, note?: string | null, noteKey?: string, link?: { href: string, label: string, key: string } | null, button?: Button | null }} Row */

/**
 * What the page shows for each step, in order. `restoring` and `reconnecting` are the page's own.
 * @type {Array<[Phase, string]>}
 */
const STEPS = [
  ['saving-tabs', 'Saving tabs'],
  ['switching', 'Updating files'],
  ['installing', 'Installing dependencies'],
  ['restarting', 'Restarting'],
  ['reconnecting', 'Reconnecting'],
  ['restoring', 'Restoring tabs'],
];
/** @type {Record<Phase, string>} */
const CHIP = {
  'saving-tabs': 'Updating…',
  switching: 'Updating…',
  installing: 'Updating…',
  restarting: 'Restarting…',
  'restart-needed': 'Restart needed',
  reconnecting: 'Reconnecting…',
  restoring: 'Restoring tabs…',
  done: 'Reloading…',
};
/**
 * The step in one short sentence, for the status screen.
 * @type {Record<Phase, (w: Watch) => string>}
 */
const SCREEN = {
  'saving-tabs': (w) => (w.restart ? 'Restarting…' : `Updating to ${w.to}…`),
  switching: (w) => `Updating to ${w.to}…`,
  installing: (w) => `Updating to ${w.to}…`,
  restarting: () => 'Restarting…',
  'restart-needed': () => 'Restart Bulbboard to finish',
  reconnecting: () => 'Reconnecting…',
  restoring: () => 'Restoring tabs…',
  done: () => 'Reloading…',
};
/**
 * Server phases that mean an update is under way, so a page opened during one follows it too.
 * @type {UpdatePhase[]}
 */
const UNDER_WAY = ['saving-tabs', 'switching', 'installing', 'restarting', 'restart-needed'];
/** After this long without an answer, the panel says where to look and how to go back. */
const STUCK_MS = 90_000;
/** How to restart a server the page cannot restart. */
const BY_HAND = 'press Ctrl+C where npm start runs and start it again, or quit the Mac app and open it again';

/**
 * @type {{
 *   view: UpdateView | null,
 *   api: Api,
 *   pollSoon: () => void,
 *   showTerminal: (opened: { id: string }) => void,
 *   reload: () => Promise<unknown>,
 *   watch: Watch | null,
 *   pending: 'apply' | 'check' | 'restart' | 'app' | 'law-check' | null,
 *   flash: Answer | null,
 *   later: Phase | null,
 *   mounts: Map<HTMLElement, boolean>,
 *   drawn: WeakMap<HTMLElement, string>,
 *   appAsked: boolean,
 *   panelOpen: boolean,
 *   chipDrawn: string,
 *   panelDrawn: string,
 *   pageError: string | null,
 *   restartLabels: string[],
 *   lawOff: LawOff | null,
 *   startedAt: number | null,
 *   olderThan: Build | null,
 *   newerThan: Build | null,
 *   ageCheckedFor: string | null,
 *   ageCheck: Promise<void> | null,
 *   restartAsked: boolean,
 *   noticeShown: Set<string>,
 * }}
 */
const local = {
  /** The server's UpdateView from the last poll. */
  view: null,
  // Set by initUpdates, before the first poll; until then a call fails as a server that does not answer.
  api: () => Promise.reject(new Error('updates are not started')),
  pollSoon: () => {},
  /** Shows the terminal tab an update opened (app.js): a Homebrew or npm update runs in one. */
  showTerminal: () => {},
  /** Reloads the page signed in, once the new server proved it holds the token (app.js, reloadSignedIn). */
  reload: async () => location.reload(),
  /** The update being followed: the server it started on, the version, the step, and since when the server is gone. */
  watch: null,
  /** "apply", "check", "restart" or "app" while the request runs. */
  pending: null,
  /** The answer to the last Check now or Update, when there is nothing else to show for it. */
  flash: null,
  /** The step whose status screen was put away (Later, Show details); it shows again at the next step. */
  later: null,
  /** Where the panel is drawn (the dialog's body, Settings), each with whether it is the dialog. */
  mounts: new Map(),
  drawn: new WeakMap(),
  /** Whether this page asked for the Mac app build the panel shows. */
  appAsked: false,
  /** The exchange panel is open; what the lamp and the panel were drawn from. */
  panelOpen: false,
  chipDrawn: '',
  panelDrawn: '',
  /** What the page could not draw (app.js), or null: a rose lamp and a toast that stays. */
  pageError: null,
  /** The settings that apply after a restart, by their labels (state.settings). */
  restartLabels: [],
  /** Law research is off (state.lawResearch, when its sandbox check did not pass): the reason and the page action that checks again, or null. */
  lawOff: null,
  /** The start of the server the last state came from, to notice a restart nobody on this page asked for. */
  startedAt: null,
  /** The build the server runs, once it restarted on files other than this page's (and the page was not reloaded for it). */
  olderThan: null,
  /** The build the server runs when it is older than this page (the page came from newer files than its code): a restart mends it, a reload cannot. */
  newerThan: null,
  /** The page error checkPageAge last looked into, so the same error is looked into once. */
  ageCheckedFor: null,
  /** The look at the server's build that runs now, shared by whoever asks meanwhile (checkPageAge). */
  ageCheck: null,
  /** The server refused Restart to update because it would cut something off: the button now says Restart anyway. */
  restartAsked: false,
  /** Versions whose "Updated to" toast this page showed. */
  noticeShown: new Set(),
};

/**
 * The page's own elements (index.html always has them), named by id. A missing one is a bug of the page, which throws
 * where it is used, as it always did.
 * @param {string} id
 */
const $ = (id) => /** @type {HTMLElement} */ (document.getElementById(id));

/** @param {string} id */
const dialogOf = (id) => /** @type {HTMLDialogElement} */ ($(id));

/** What has the focus now, if it is an element. */
const active = () => /** @type {HTMLElement | null} */ (document.activeElement);

/**
 * Once, before the first poll: the page's call of the server, its poll sooner, its reload (signed in again) and its
 * terminal tab.
 * @param {{ api: Api, pollSoon: () => void, reload?: () => Promise<unknown>, showTerminal?: (opened: { id: string }) => void }} options
 */
export function initUpdates({ api, pollSoon, reload, showTerminal }) {
  local.api = api;
  local.pollSoon = pollSoon;
  if (reload) local.reload = reload;
  if (showTerminal) local.showTerminal = showTerminal;
  $('version-chip').addEventListener('click', () => setPanel(!local.panelOpen, { focus: local.panelOpen }));
  $('exchange-close').addEventListener('click', () => setPanel(false, { focus: true }));
  // A non-modal panel: Esc closes it from anywhere (not over a modal dialog, which has its own Esc) and the lamp gets focus back.
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !local.panelOpen || event.defaultPrevented || document.querySelector('dialog:modal')) return;
    event.preventDefault();
    setPanel(false, { focus: true });
  });
  // A press anywhere else puts it away; focus stays where the person put it.
  document.addEventListener('pointerdown', (event) => {
    if (local.panelOpen && event.target instanceof Element && !event.target.closest('#exchange-panel, #version-chip')) setPanel(false);
  });
  addEventListener('resize', () => local.panelOpen && placePanel());
  // The lamp says Reconnecting… when the poll misses (status.js), and goes quiet when it answers again.
  // The lamp says a short reconnect; the status screen (drawScreen) is not redrawn by a miss of the poll.
  onStatusChange(() => {
    drawChip();
    drawPanel();
  });
}

/**
 * What the page could not draw, or null once it can again: a rose lamp, its row in the panel and a toast that stays.
 * @param {string | null | undefined} message
 */
export function updatesPageError(message) {
  local.pageError = message ?? null;
  // A page that cannot draw may simply be newer than its server: the line then says so and offers the restart (checkPageAge).
  // Once for each distinct error: the poll reports the same one again and again while it lasts.
  if (local.pageError === null) local.ageCheckedFor = null;
  else if (local.pageError !== local.ageCheckedFor) {
    local.ageCheckedFor = local.pageError;
    void checkPageAge();
  }
  showPageError();
  draw();
}

/** The toast of the page error, in the words that fit: a page that disagrees with its server, or one that could not draw. */
function showPageError() {
  if (local.pageError === null) return clearSticky('page-error');
  const words = pageErrorWords(local.pageError);
  stickyToast('page-error', {
    message: words.toast,
    tone: 'bad',
    assertive: true,
    actions: words.button ? [{ label: words.button.label, key: words.button.key, onClick: words.button.run }] : [],
  });
}

/**
 * What a page that could not draw says, for its toast and for its row in the panel: the words and the Reload, written once.
 * @param {string} message
 * @returns {{ title: string, detail: string, toast: string, button: Button | null }}
 */
function pageErrorWords(message) {
  const skew = skewWords();
  if (skew) return { ...skew, toast: `${skew.title}. ${skew.detail}` };
  const lead = 'The page could not draw what Bulbboard sent';
  const tail = 'Bulbboard itself answered. Reload the page; if this stays, the browser console has the details.';
  return {
    title: lead,
    detail: `${message}. ${tail}`,
    toast: `${lead} (${message}). ${tail}`,
    button: { label: 'Reload', key: 'error:reload', run: () => void reloadPage() },
  };
}

/**
 * Every second while an update is under way, so each step shows; otherwise the page's own pace.
 * @param {number} normal
 */
export function updatesPollMs(normal) {
  return local.watch && local.watch.phase !== 'restart-needed' ? 1000 : normal;
}

/**
 * Each state the server sends, and the labels of the settings that wait for a restart.
 * @param {UpdateView | null | undefined} view
 * @param {{ restartLabels?: string[], lawOff?: LawOff | null }} [options]
 */
export function syncUpdates(view, { restartLabels = [], lawOff = null } = {}) {
  local.view = view ?? null;
  // What a restart would cut off is gone: the next Restart goes at once, with no second click.
  if (!view?.restartCuts?.length && local.restartAsked) {
    local.restartAsked = false;
    if (local.flash?.from === 'restart') local.flash = null;
  }
  local.restartLabels = restartLabels;
  local.lawOff = lawOff;
  const progress = view?.progress ?? null;
  if (!local.watch && view && progress && UNDER_WAY.includes(progress.phase)) {
    local.watch = follow(view, progress.to, /** @type {Phase} */ (progress.phase), progress.restart === true);
    local.watch.progress = progress;
  }
  if (view?.startedAt != null) {
    // A restart this page did not follow (Ctrl+C and npm start, the Mac app reopened): is this page still the same build?
    if (local.startedAt !== null && view.startedAt !== local.startedAt && !local.watch) void checkPageAge();
    // The first state of this page: it may come from files newer than the server it reached (an old server, another install).
    if (local.startedAt === null && !local.watch) void checkPageAge();
    local.startedAt = view.startedAt;
  }
  if (view?.updated && !local.watch) showUpdated(view.updated);
  const w = local.watch;
  if (w && view) {
    w.offlineSince = null;
    if (view.startedAt !== w.startedAt) {
      // A new server: the restart is done once it has reattached the saved tabs.
      w.phase = view.tabsRestored ? 'done' : 'restoring';
      if (view.tabsRestored && !w.reloading) {
        w.reloading = true;
        w.reloadProblem = null;
        // Only once the new server proved it holds the token; otherwise the page stays and says why,
        // and the next poll that gets through tries again.
        setTimeout(() => {
          local.reload().catch((err) => {
            w.reloading = false;
            w.reloadProblem = err.message;
            draw();
          });
        }, 700);
      }
    } else if (progress?.phase === 'failed' && progress.at !== w.before) {
      // The failure shows from view.progress, under the dialog's buttons.
      local.watch = null;
    } else if (progress && progress.at !== w.before) {
      // Only the steps of an update on a clone get here (a Homebrew or npm update, `running`, is not followed).
      w.phase = /** @type {Phase} */ (progress.phase);
      w.progress = progress;
    }
  }
  draw();
}

/**
 * "Updated to X.Y.Z" after a Homebrew or npm update, once: a toast that stays until What changed or x, which
 * says that and offers the sections of the new package's own CHANGELOG.md (openUpdated). The server is told
 * when it has been looked at, so a reload or a restart does not show it again until then.
 * @param {UpdatedNotice} notice
 */
function showUpdated(notice) {
  if (!$('updated-dialog') || local.noticeShown.has(notice.version)) return;
  local.noticeShown.add(notice.version);
  stickyToast('updated', {
    message: `Updated to ${notice.version}`,
    tone: 'good',
    actions: [{ label: 'What changed', key: 'updated:open', onClick: () => openUpdated(notice) }],
    onAway: () => void send('updates.noticeSeen', { version: notice.version }),
  });
}

/**
 * What changed, as a window: the changelog sections of the new package (text from a file in the package, so
 * only ever text nodes, never markup) and the link to the release page.
 * @param {UpdatedNotice} notice
 */
function openUpdated(notice) {
  const dialog = dialogOf('updated-dialog');
  clearSticky('updated');
  void send('updates.noticeSeen', { version: notice.version });
  fill(
    dialog,
    h(
      'header',
      { class: 'settings-head' },
      h('h2', { id: 'updated-title' }, `Updated to ${notice.version}`),
      h('small', {}, `From ${notice.from}. What changed, from the changelog of the version that now runs.`),
    ),
    h(
      'div',
      { class: 'update-panel' },
      notice.notes.length
        ? h(
            'div',
            { class: 'update-notes' },
            notice.notes.map((section) =>
              h(
                'section',
                {},
                h('h4', {}, section.version, section.date ? h('small', {}, ` · ${section.date}`) : null),
                section.groups.map((group) => [h('h5', {}, group.name), h('ul', {}, group.items.map((item) => h('li', {}, item)))]),
              ),
            ),
          )
        : h('p', { class: 'update-line' }, `The changelog lists nothing between ${notice.from} and ${notice.version}.`),
      h(
        'div',
        { class: 'update-actions' },
        notice.url
          ? h('a', { class: 'quiet-button', href: notice.url, target: '_blank', rel: 'noopener noreferrer', dataset: { key: 'updated:release' } }, 'Full release notes')
          : null,
        h('button', { type: 'button', class: 'action-button', dataset: { key: 'updated:close' }, onclick: () => dialog.close() }, 'Close'),
      ),
    ),
  );
  dialog.showModal();
  /** @type {HTMLElement | null} */ (dialog.querySelector('[data-key="updated:close"]'))?.focus();
}

/** Whether a field of the page holds text somebody typed (the terminals' own input is not one). */
const hasDraft = () =>
  [.../** @type {NodeListOf<HTMLInputElement | HTMLTextAreaElement>} */ (document.querySelectorAll('textarea, input:not([type="checkbox"], [type="radio"], [type="button"], [type="submit"], [type="hidden"])'))].some(
    (el) => !el.closest('.xterm') && el.value.trim() !== '',
  );

/** Without a key, click, touch or wheel for this long, nobody is in the middle of something on the page. */
const IDLE_MS = 60_000;
let lastUse = performance.now();
for (const type of ['pointerdown', 'keydown', 'wheel', 'touchstart']) addEventListener(type, () => (lastUse = performance.now()), { capture: true, passive: true });

/**
 * When the server runs another build than the files this page came from (after a restart this page did not follow,
 * and when the page could not draw): a server newer than the page makes the page reload itself only where it cannot
 * cost anyone anything: hidden, or untouched for a minute with no text typed in a field. Otherwise the lamp says
 * Bulbboard was updated and the panel offers Reload. A server older than the page (the files changed under it, or
 * it came back on older ones) cannot be mended by a reload: the panel says so and offers Restart.
 */
function checkPageAge() {
  local.ageCheck ??= lookAtPageAge().finally(() => {
    local.ageCheck = null;
  });
  return local.ageCheck;
}

async function lookAtPageAge() {
  const page = pageBuild();
  if (!page) return;
  const server = await serverBuild(location.origin);
  const had = local.newerThan !== null || local.olderThan !== null;
  local.newerThan = null;
  if (!server || (server.version === page.version && server.commit === page.commit)) {
    local.olderThan = null;
    if (had) {
      showPageError();
      draw();
    }
    return;
  }
  // The server is older than this page: it started before the files changed. Reloading brings the same page again; only a restart helps.
  if (serverOlderThanPage(page, server, local.view?.build)) {
    local.olderThan = null;
    local.newerThan = server;
    showPageError();
    draw();
    return;
  }
  const quiet = document.hidden || (performance.now() - lastUse >= IDLE_MS && !hasDraft());
  if (quiet) {
    try {
      await local.reload();
      return;
    } catch {
      // Not signed in yet for the reload (the new server has not proved itself): the panel offers it.
    }
  }
  local.olderThan = server;
  draw();
}

/** The reload the panel (and the page error's toast) offers; a failure shows under its row. */
async function reloadPage() {
  try {
    await local.reload();
  } catch (err) {
    local.flash = { from: 'reload', ok: false, message: /** @type {Error} */ (err).message };
    draw();
  }
}

/**
 * An update to follow, from the server it starts on, or a restart on the files on disk (`restart`).
 * `before` is the progress left from an earlier try.
 * @param {UpdateView} view
 * @param {string} to
 * @param {Phase} phase
 * @param {boolean} [restart]
 * @returns {Watch}
 */
function follow(view, to, phase, restart = false) {
  return {
    startedAt: view.startedAt,
    to,
    phase,
    restart,
    installs: !restart && Boolean(view.latest?.lockChanged),
    before: view.progress?.at ?? null,
    offlineSince: null,
    progress: null,
    reloading: false,
    /** Why the page did not reload after the restart, or null. */
    reloadProblem: null,
  };
}

/** The poll got no answer. True when an update explains it, so the page raises no alarm. */
export function updatesOffline() {
  const w = local.watch;
  if (!w) return false;
  w.offlineSince ??= Date.now();
  if (w.phase !== 'done') w.phase = 'reconnecting';
  draw();
  return true;
}

/** Settings, Updates: the same panel as the dialog. */
export function updatesSection() {
  const body = h('div', { class: 'update-panel' });
  local.mounts.set(body, false);
  const section = h('div', { class: 'settings-updates' }, body, h('p', { class: 'quiet' }, h('span', { dataset: { help: '' } }, 'Updates come from release tags or the npm registry, and wait for your yes.'), ' ', moreLink('Updates')));
  draw();
  return section;
}

/** The update window, from the panel's Update… (the panel gives way to it): versions, what changes, Update to, Check now. */
function openDialog() {
  const dialog = dialogOf('update-dialog');
  setPanel(false);
  const body = h('div', { class: 'update-panel' });
  local.flash = null;
  fill(
    dialog,
    h(
      'header',
      { class: 'settings-head' },
      h('h2', { id: 'update-title' }, 'Bulbboard version'),
      local.view?.origin ? h('small', {}, 'Releases from ', h('code', {}, local.view.origin), ', tags on main only.') : null,
      local.view?.source === 'registry'
        ? local.view.install.kind === 'homebrew'
          ? h('small', {}, "The newest version comes from Homebrew's tap (", h('code', {}, 'foxpixelhq/homebrew-tap'), ') and ', h('code', {}, 'registry.npmjs.org'), '.')
          : h('small', {}, 'The newest version comes from ', h('code', {}, 'registry.npmjs.org'), '.')
        : null,
    ),
    body,
  );
  local.mounts.set(body, true);
  draw();
  dialog.showModal();
  /** @type {HTMLElement | null} */ (dialog.querySelector('.update-actions .action-button') ?? dialog.querySelector('.update-actions button'))?.focus();
  // Closed, focus goes back to the lamp, not to the panel's button that is gone.
  dialog.addEventListener('close', () => requestAnimationFrame(() => $('version-chip').focus()), { once: true });
}

/** @param {string} version */
async function apply(version) {
  local.pending = 'apply';
  local.flash = null;
  draw();
  const result = await send('updates.apply', { version });
  local.pending = null;
  if (result.ok && result.updating) {
    local.watch = follow(/** @type {UpdateView} */ (local.view), version, 'saving-tabs');
  } else {
    local.flash = result;
    // Homebrew and npm: the update runs in a terminal tab. Show it, out of the dialog's way.
    if (result.ok && result.terminal) {
      local.showTerminal(result.terminal);
      const dialog = dialogOf('update-dialog');
      if (dialog.open) dialog.close();
    }
  }
  draw();
  local.pollSoon();
}

/**
 * Restart to update, from the panel, the dialog or the palette: the server saves the tabs and restarts on the
 * files on disk, and the page follows it as it follows an update's restart.
 */
export async function restartToUpdate() {
  if (local.pending !== null || local.watch) return;
  // A restart ends a terminal that runs something and a session start that has not answered (src/restartBlockers.ts):
  // the server refuses it with `blocked` and says what, in its own words; Restart anyway is the click that goes ahead.
  const force = local.restartAsked;
  local.pending = 'restart';
  local.flash = null;
  draw();
  const result = await send('updates.restart', force ? { force: true } : {});
  local.pending = null;
  local.restartAsked = result.code === 'blocked';
  if (local.restartAsked) setPanel(true);
  if (result.ok && result.updating) local.watch = follow(/** @type {UpdateView} */ (local.view), local.view?.build ? local.view.build.disk.label : '', 'saving-tabs', true);
  else local.flash = { ...result, from: 'restart' };
  draw();
  local.pollSoon();
}

/**
 * Rebuild the app, from the panel: the server builds ~/Applications/Bulbboard.app from this install's source
 * (what `bulbboard app` does) and the panel follows it through the view (appBuild).
 */
export async function rebuildApp() {
  if (local.pending !== null) return;
  local.pending = 'app';
  local.appAsked = true;
  local.flash = null;
  draw();
  const result = await send('updates.rebuildApp', {});
  local.pending = null;
  if (!result.ok) local.flash = { ...result, from: 'app' };
  draw();
  local.pollSoon();
}

/**
 * What runs and what is on disk, in words (their labels, src/updates.ts buildLabel: "0.2.0 + 53 commits"); with the commits when the two labels read the same.
 * @param {BuildView['running']} running
 * @param {BuildView['disk']} disk
 * @returns {[string, string]}
 */
function pair(running, disk) {
  const [a, b] = [running.label, disk.label];
  if (a !== b || !running.commit || !disk.commit) return [a, b];
  return [`${a} (${running.commit.slice(0, 7)})`, `${b} (${disk.commit.slice(0, 7)})`];
}

/**
 * The title and the button for a disk that is newer than what runs, or differs from it (another branch).
 * @param {{ newer: boolean | null }} build
 */
export function staleWords({ newer }) {
  return newer === false
    ? { title: 'Bulbboard on disk differs from the one running', button: 'Restart to run it' }
    : { title: 'Bulbboard on disk is newer than the one running', button: 'Restart to update' };
}

/**
 * The line under the title: both builds, and what to do when the page cannot restart the server.
 * @param {BuildView['running']} running
 * @param {BuildView['disk']} disk
 * @param {boolean | null} loginItem
 */
export function staleDetail(running, disk, loginItem) {
  const [a, b] = pair(running, disk);
  return `Running ${a}, on disk ${b}.${loginItem === false ? ` Bulbboard does not run as the login item here: to restart it, ${BY_HAND}.` : ''}`;
}

/**
 * What the restart by itself (UpdateView.autoRestart, Settings > Updates) adds to that line: that it comes and what it
 * waits for, or that it does not come for a build that did not start the last time. Empty when it does not apply.
 * @param {UpdateView['autoRestart'] | null | undefined} auto
 */
export function autoWords(auto) {
  if (auto?.failed?.onDisk) {
    return `Bulbboard did not start on ${auto.failed.label} when it restarted onto it by itself at ${clock(auto.failed.at)}, so it does not do that again: Restart to update tries it once more.`;
  }
  if (!auto?.armed) return '';
  const waiting = auto.waiting.length ? ` Waiting: ${auto.waiting.join('; ')}.` : '';
  return `It restarts onto it by itself once the files have not changed for a minute and nothing would be cut off; Settings, Updates switches that off.${waiting}`;
}

/**
 * What the panel says about the files on disk, or null. The server says when the disk differs from what it runs; a server too
 * old for that sends no build, and wrote none into this page either, so this page is from newer files.
 * @param {UpdateView | null | undefined} v
 * @returns {{ title: string, button: string, since: number | null, detail: string, auto: string, canRestart: boolean } | null}
 */
function staleOf(v) {
  if (!v) return null;
  const b = v.build;
  if (b?.staleSince != null) {
    const auto = autoWords(v.autoRestart);
    return { ...staleWords(b), since: b.staleSince, detail: `${staleDetail(b.running, b.disk, v.loginItem)}${auto ? ` ${auto}` : ''}`, auto, canRestart: v.loginItem !== false };
  }
  if (!('build' in v) && !pageBuild()) {
    return {
      ...staleWords({ newer: true }),
      since: null,
      detail: `This page comes from the files on disk, and the server that runs is too old to restart from here. To restart it, ${BY_HAND}; the login item restarts with \`launchctl kickstart -k gui/$(id -u)/com.bulbboard.server\`.`,
      auto: '',
      canRestart: false,
    };
  }
  return null;
}

async function check() {
  local.pending = 'check';
  local.flash = null;
  draw();
  local.flash = await send('updates.check', {});
  local.pending = null;
  draw();
  local.pollSoon();
}

/** Check again on the law-research row: the page action of Health's tile; its answer shows under the rows, and the next state says whether research is on. */
async function checkLawAgain() {
  if (local.pending !== null || !local.lawOff?.action) return;
  local.pending = 'law-check';
  local.flash = null;
  draw();
  local.flash = { ...(await send(local.lawOff.action.name, {})), from: 'law-check' };  local.pending = null;
  draw();
  local.pollSoon();
}

/**
 * @param {string} action
 * @param {Record<string, unknown>} body
 * @returns {Promise<Answer>}
 */
async function send(action, body) {
  try {
    const { ok, body: data } = await local.api(`/api/actions/${action}`, { method: 'POST', body: JSON.stringify(body) });
    return { ...data, ok: ok && data.ok !== false, message: data.message ?? (ok ? 'Done.' : 'That did not work.') };
  } catch (err) {
    return { ok: false, message: /** @type {Error} */ (err).message === 'token' ? 'The token was refused. Open the link from the terminal again.' : 'The server did not answer.' };
  }
}

// ---------- drawing ----------

const stuck = () => Boolean(local.watch?.offlineSince && Date.now() - local.watch.offlineSince > STUCK_MS);

/**
 * Restart to update while the panel offers it (the files on disk are newer and this page can restart the
 * server), for the ⌘K palette: what the panel says, or null. Not while an update or a restart runs.
 */
export function restartOffer() {
  if (local.watch || local.pending) return null;
  const stale = staleOf(local.view);
  return stale?.canRestart ? stale : null;
}

function draw() {
  drawChip();
  drawScreen();
  drawPanel();
  const key = JSON.stringify([local.view, local.watch && { ...local.watch, stuck: stuck() }, local.pending, local.flash, local.newerThan, local.restartAsked]);
  for (const [mount, dialog] of local.mounts) {
    if (!mount.isConnected && local.drawn.has(mount)) {
      local.mounts.delete(mount);
      continue;
    }
    if (local.drawn.get(mount) === key) continue;
    local.drawn.set(mount, key);
    // A redraw replaces the buttons; focus goes back to the same one.
    const focused = mount.contains(document.activeElement) ? active()?.dataset.key : null;
    fill(mount, panel(local.view, dialog));
    if (focused) /** @type {HTMLElement | null} */ (mount.querySelector(`[data-key="${focused}"]`))?.focus();
  }
}

/**
 * The version this server runs, with the commits since its release: 0.2.0 + 53 commits (src/updates.ts, buildLabel); the version alone where nobody watches the build.
 * @param {UpdateView} v
 */
const runningLabel = (v) => v.build?.running.label ?? v.current;

/** A page's Update window is open: its state poll says so, and the server's restart by itself waits (src/restartBlockers.ts). */
export const updateWindowOpen = () => /** @type {HTMLDialogElement | null} */ (document.getElementById('update-dialog'))?.open === true;

/**
 * What the panel lists, most urgent first: Bulbboard's own business, each with what it says and its button. Nothing while an update runs: the progress says it.
 * @returns {Row[]}
 */
function rowsOf() {
  const v = local.view;
  /** @type {Row[]} */
  const rows = [];
  const skew = skewWords();
  if (local.pageError !== null) {
    const words = pageErrorWords(local.pageError);
    rows.push({ id: 'page-error', tone: 'bad', title: words.title, detail: words.detail, note: skew ? restartFailed() : reloadFailed(), button: words.button });
  } else if (skew && !local.watch) {
    // Not a page error yet (the state still draws), but the page and its server are not the same build.
    rows.push({ id: 'newer-page', tone: 'bad', title: skew.title, detail: skew.detail, note: restartFailed(), button: skew.button });
  }
  if (!v || local.watch) return rows;
  const older = olderPage();
  if (older) rows.push({ id: 'older-page', title: older.title, detail: older.detail, note: reloadFailed(), button: { label: older.button, key: 'older:reload', run: () => void reloadPage() } });
  // The one line above already offers the restart: not a second row for the same.
  const stale = skew ? null : staleOf(v);
  if (stale) {
    const failed = restartFailed();
    rows.push({
      id: 'stale',
      title: stale.since ? `${stale.title} (since ${clock(stale.since)})` : stale.title,
      detail: stale.detail,
      note: failed,
      button: stale.canRestart ? restartButton(stale.button, 'stale:restart') : null,
    });
  }
  // The first server after a restart by itself that did not start says so once; while that build is on disk the stale row says it.
  const failedStart = v.autoRestart?.warn && v.autoRestart.failed && !v.autoRestart.failed.onDisk ? v.autoRestart.failed : null;
  if (failedStart) {
    rows.push({
      id: 'auto-restart-failed',
      tone: 'bad',
      title: `Bulbboard did not start on ${failedStart.label}`,
      detail: `It restarted onto ${failedStart.label} by itself at ${clock(failedStart.at)}, and that build did not start; it runs ${runningLabel(v)} now. It does not restart onto ${failedStart.label} by itself again.`,
      note: null,
      button: null,
    });
  }
  if (local.restartLabels.length) {
    rows.push({
      id: 'restart-setting',
      title: `Restart Bulbboard to apply ${local.restartLabels.length === 1 ? 'a setting' : 'settings'}`,
      detail: `${local.restartLabels.join(', ')}.${v.loginItem === false ? ` Bulbboard does not run as the login item here: to restart it, ${BY_HAND}.` : ''}`,
      note: restartFailed(),
      button: v.loginItem === false ? null : restartButton('Restart', 'setting:restart'),
    });
  }
  if (local.lawOff) {
    const off = local.lawOff;
    rows.push({
      id: 'law-research',
      title: off.title,
      detail: off.detail,
      button: off.action ? { label: local.pending === 'law-check' ? 'Checking…' : off.action.label, key: 'law:check', run: checkLawAgain, disabled: local.pending !== null } : null,
    });
  }
  const app = appRow(v);
  if (app) rows.push(app);
  if (v.latest) {
    const security = isSecurity(v.latest);
    const registry = v.latest.source === 'registry';
    // Only the fixed words and the release's own GitHub link are drawn: never the text of the manifest's field.
    const link = security && registry ? releaseLink(v.latest) : null;
    rows.push({
      id: 'update',
      tone: security ? 'bad' : null,
      title: security ? `${v.latest.version} is a security update` : `${v.latest.version} is available`,
      detail: [
        security ? (registry ? 'It includes a security fix.' : 'Its changelog lists a security fix.') : null,
        // A manifest that says nothing usable (an older release, or a damaged answer) is not a claim that there is no fix.
        securityWord(v.latest) === 'unknown' ? 'Whether it fixes a security problem is not known here: read its release notes.' : null,
        v.install && v.install.kind !== 'clone' && v.how?.label ? `${v.how.label}.` : null,
      ]
        .filter(Boolean)
        .join(' '),
      link: link ? { href: link, label: 'Release notes', key: 'exchange:release' } : null,
      button: { label: 'Update…', key: 'update:open', run: openDialog, primary: false },
    });
  }
  return rows;
}

/**
 * A button that restarts the server (Restart to update, Restart for a setting): its words follow the restart under way.
 * @param {string} label
 * @param {string} key
 * @returns {Button}
 */
const restartButton = (label, key) => ({ label: local.pending === 'restart' ? 'Restarting…' : local.restartAsked ? 'Restart anyway' : label, key, run: restartToUpdate, disabled: local.pending !== null });

/**
 * A button of a descriptor ({ label, key, run, disabled, primary }): the panel's rows and the Update window draw theirs with it.
 * @param {Button} b
 */
const descButton = (b) =>
  h('button', { type: 'button', class: b.primary === false ? 'quiet-button' : 'action-button', dataset: { key: b.key }, disabled: b.disabled, onclick: b.run }, b.label);

/**
 * Check now, in the panel and in the Update window: off while a check runs.
 * @param {UpdateView} v
 */
const checkButton = (v) =>
  h('button', { type: 'button', class: 'quiet-button', dataset: { key: 'update:check' }, disabled: local.pending !== null || v.checking, onclick: check }, local.pending === 'check' || v.checking ? 'Checking…' : 'Check now');

const reloadFailed = () => (local.flash?.from === 'reload' && !local.flash.ok ? local.flash.message : null);

/**
 * The Mac app: it was built from older code than this install has (the server compares the source stamped into its
 * Info.plist with mac/Bulbboard.swift), a build runs, or one this page started just ended.
 * @param {UpdateView} v
 * @returns {Row | null}
 */
function appRow(v) {
  const building = v.appBuild?.running === true || local.pending === 'app';
  const last = v.appBuild?.result ?? null;
  const failed = last && !last.ok ? last.message : local.flash?.from === 'app' && !local.flash.ok ? local.flash.message : null;
  const built = local.appAsked && last?.ok === true && !v.appStale && !building;
  if (!(v.appStale === true || building || built)) return null;
  return {
    id: 'app',
    title: built ? 'The Bulbboard app was rebuilt' : building ? 'Building the Bulbboard app…' : 'The Bulbboard app is older than this version',
    detail: built
      ? 'Quit the app and open it again to use the new one.'
      : 'It takes about 20 seconds with the Swift compiler of the command line tools; nothing is downloaded. Quit the app and open it again afterwards.',
    note: failed,
    noteKey: 'app:failed',
    button: built ? null : { label: building ? 'Building…' : 'Rebuild the app', key: 'app:rebuild', run: rebuildApp, disabled: building || local.pending !== null },
  };
}

/**
 * What a page says when the server runs older code than the page came from: one line with the two builds and the
 * Restart, in place of "could not draw" and a Reload that would bring the same page from the same server. Null while
 * the two do not disagree that way.
 * @returns {{ title: string, detail: string, button: Button | null } | null}
 */
function skewWords() {
  const server = local.newerThan;
  const page = pageBuild();
  if (!server || !page) return null;
  const byHand = local.view?.loginItem === false;
  return {
    title: 'This page is newer than the Bulbboard that serves it',
    detail: `This page comes from ${label(page)}, and Bulbboard still runs ${label(server)}, so the page cannot draw what Bulbboard sends.${byHand ? ` Bulbboard does not run as the login item here: to restart it, ${BY_HAND}.` : ' Restart Bulbboard to run the files on disk.'}`,
    button: byHand ? null : restartButton('Restart Bulbboard', 'newer:restart'),
  };
}

/** The answer of a Restart that did not start, to show under its row. */
const restartFailed = () => (local.flash?.from === 'restart' && !local.flash.ok ? local.flash.message : null);

/** The row for a page older than the server that restarted under it, or null. */
function olderPage() {
  const server = local.olderThan;
  const page = pageBuild();
  if (!server || !page) return null;
  return {
    title: 'Bulbboard was updated',
    button: 'Reload',
    detail: `Bulbboard restarted on ${label(server)}, and this page was loaded from ${label(page)}. Reload to run the same version; what you typed stays until you do.`,
  };
}

/**
 * The lamp. What it says (exchange-lamp.js) comes from the rows the panel lists, the step of an update under way, the
 * page that did not reload or could not draw, and a poll that missed; its name starts with what it shows (WCAG 2.5.3).
 */
function drawChip() {
  const chip = $('version-chip');
  const v = local.view;
  // A page error before the server's first view still calls: the lamp shows it, without a version.
  chip.hidden = !v && local.pageError === null;
  if (chip.hidden) return;
  const w = local.watch;
  const phase = w?.phase;
  const rows = rowsOf();
  const l = lampOf({
    // The build label: the release, and the commits on top of it in a clone ("0.96.4 + 9 commits"). Under 620 px the text is hidden.
    label: v ? runningLabel(v) : '',
    rows: rows.map((r) => r.id),
    security: v ? isSecurity(v.latest) : false,
    step: w && phase ? (w.restart && phase === 'saving-tabs' ? CHIP.restarting : CHIP[phase]) : null,
    failed: w?.reloadProblem ? 'Not reloaded' : local.pageError !== null ? 'Page error' : null,
    reconnecting: statusReconnecting(),
  });
  const ahead = v?.build?.running.ahead;
  let what = v ? `Bulbboard v${runningLabel(v)}` : 'Bulbboard';
  if (ahead) what += ', not released yet';
  if (rows.length) what += `. ${rows.map((r) => r.title).join('; ')}`;
  const name = lampName(l, what, plural);
  const key = JSON.stringify([l, name]);
  if (key === local.chipDrawn) return;
  local.chipDrawn = key;
  chip.dataset.kind = l.kind;
  chip.dataset.state = l.state;
  chip.title = name;
  chip.setAttribute('aria-label', name);
  // A space between each: the visible text reads "v1.0.0 + 3 to do 4", which is what the name starts with.
  fill(chip, lamp(l.state, 'small'), h('span', { class: 'chip-text' }, l.text), l.word ? [' ', h('span', { class: 'chip-word' }, l.word)] : null, l.count ? ' ' : null, l.count ? h('span', { class: 'chip-count' }, String(l.count)) : null);
}

// ---------- the panel ----------

/**
 * Opens or closes the panel. Open: focus goes to its heading, and Esc, the lamp, its Close or a press elsewhere
 * close it. Closed by Esc, the lamp or Close, focus goes back to the lamp.
 * @param {boolean} open
 * @param {{ focus?: boolean }} [options]
 */
function setPanel(open, { focus = false } = {}) {
  const panel = $('exchange-panel');
  if (local.panelOpen === open && panel.hidden === !open) return;
  local.panelOpen = open;
  panel.hidden = !open;
  $('version-chip').setAttribute('aria-expanded', String(open));
  if (open) {
    placePanel();
    drawPanel();
    $('exchange-title').focus({ preventScroll: true });
  } else if (focus) {
    $('version-chip').focus();
  }
}

/** Beside the lamp on a wide page (under it in the toolbar, next to it in the rail); a sheet over the bottom bar on a phone (styles.css). */
function placePanel() {
  const panel = $('exchange-panel');
  for (const name of ['--ex-top', '--ex-right', '--ex-bottom', '--ex-left']) panel.style.removeProperty(name);
  if (matchMedia('(max-width: 760px)').matches) return;
  const at = $('version-chip').getBoundingClientRect();
  if (at.left < innerWidth / 3) {
    // In the rail on the left: to its right, its bottom level with the lamp's.
    panel.style.setProperty('--ex-left', `${Math.round(at.right + 12)}px`);
    panel.style.setProperty('--ex-bottom', `${Math.max(12, Math.round(innerHeight - at.bottom))}px`);
  } else {
    panel.style.setProperty('--ex-top', `${Math.round(at.bottom + 8)}px`);
    panel.style.setProperty('--ex-right', `${Math.max(12, Math.round(innerWidth - at.right))}px`);
  }
}

function drawPanel() {
  if (!local.panelOpen) return;
  const body = $('exchange-body');
  const key = JSON.stringify([local.view, local.watch && { ...local.watch, stuck: stuck() }, local.pending, local.flash, local.pageError, local.restartLabels, local.lawOff, local.olderThan, local.newerThan, local.restartAsked, local.appAsked]);
  if (key === local.panelDrawn && body.childNodes.length) return;
  local.panelDrawn = key;
  // A redraw replaces the buttons; focus goes back to the same one.
  const focused = body.contains(document.activeElement) ? active()?.dataset.key : null;
  fill(body, exchangeBody(local.view));
  if (focused) /** @type {HTMLElement | null} */ (body.querySelector(`[data-key="${focused}"]`))?.focus();
}

/**
 * Running, newest and when it was checked, in one line.
 * @param {UpdateView} v
 */
function versionsLine(v) {
  // No "this is the newest" over a row that says the disk holds a newer build, or this page is newer than its server: that row says what is newer.
  const newerOnDisk = v.build?.staleSince != null || local.newerThan !== null;
  const newestWord = v.latest ? `newest ${v.latest.version}` : v.problem || v.fetchProblem ? 'newest unknown' : v.fetchedAt ? (newerOnDisk ? null : 'this is the newest') : 'not checked yet';
  return [`Running ${runningLabel(v)}`, newestWord, v.fetchedAt ? `checked ${clock(v.fetchedAt)}` : null].filter(Boolean).join(' · ');
}

/** @param {UpdateView | null} v */
function exchangeBody(v) {
  if (!v) return h('p', { class: 'update-line' }, 'Waiting for the server…');
  const w = local.watch;
  const rows = rowsOf();
  return [
    h('p', { class: 'update-line', dataset: { key: 'exchange:versions' } }, versionsLine(v)),
    w ? progressPanel(w) : null,
    rows.length
      ? h(
          'ul',
          { class: 'exchange-rows' },
          rows.map((r) =>
            h(
              'li',
              { class: 'exchange-row', dataset: { row: r.id, tone: r.tone ?? null } },
              h(
                'div',
                { class: 'exchange-text' },
                h('strong', {}, r.title),
                r.detail ? h('p', {}, inline(r.detail)) : null,
                r.link ? h('p', {}, h('a', { class: 'link-button', href: r.link.href, target: '_blank', rel: 'noopener noreferrer', dataset: { key: r.link.key } }, r.link.label)) : null,
                r.note ? h('p', { class: 'exchange-note', dataset: { key: r.noteKey ?? null, tone: 'bad' }, role: 'status' }, r.note) : null,
              ),
              r.button ? descButton(r.button) : null,
            ),
          ),
        )
      : w
        ? null
        : h('p', { class: 'update-line', dataset: { key: 'exchange:none' } }, 'Nothing to do.'),
    // What Check now answered (the answers of Restart, Reload and Rebuild show under their rows).
    local.flash && !['restart', 'reload', 'app'].includes(local.flash.from ?? '') ? h('p', { class: 'update-note', dataset: { tone: local.flash.ok ? 'ok' : 'bad' }, role: 'status' }, local.flash.message) : null,
    h(
      'p',
      { class: 'exchange-links' },
      v.problem || w ? null : checkButton(v),
      h('button', { type: 'button', class: 'quiet-button', dataset: { key: 'exchange:settings' }, onclick: openUpdatesInSettings }, 'Updates in Settings'),
      h('a', { class: 'quiet-button', href: '#/health', dataset: { key: 'exchange:health' }, onclick: () => setPanel(false) }, 'Health'),
    ),
  ];
}

/** Settings, scrolled to Updates: the same buttons as the panel, for good. */
function openUpdatesInSettings() {
  setPanel(false);
  $('open-settings').click();
  const section = /** @type {HTMLElement | null} */ ($('settings-dialog').querySelector('[data-section="updates"]'));
  openDisclosure(section);
  section?.scrollIntoView({ block: 'nearest' });
}

/**
 * @param {UpdateView | null} v
 * @param {boolean} dialog whether it is drawn in the Update window, which has a Close
 */
function panel(v, dialog) {
  if (!v) return h('p', { class: 'update-line' }, 'Waiting for the server…');
  const w = local.watch;
  const latest = v.latest;
  const failed = !w && v.progress?.phase === 'failed' ? v.progress : null;
  const stale = w ? null : staleOf(v);
  const disk = v.build?.staleSince != null ? v.build : null;
  // A Homebrew or npm install (the update tab): the server says what Update runs and whether it may.
  const pkg = v.install && v.install.kind !== 'clone' ? v : null;
  const button = !latest || w ? false : !pkg || pkg.install.kind === 'homebrew' || pkg.install.kind === 'npm';
  return [
    h(
      'dl',
      { class: 'update-versions' },
      h('div', {}, h('dt', {}, 'Running'), h('dd', {}, runningLabel(v))),
      disk
        ? h('div', {}, h('dt', {}, 'On disk'), h('dd', { dataset: { tone: 'new' } }, `${pair(disk.running, disk.disk)[1]}${disk.newer ? ', newer' : ''}`))
        : null,
      h('div', {}, h('dt', {}, 'Newest'), h('dd', { dataset: { tone: v.latest ? 'new' : null } }, newest(v))),
    ),
    pkg ? installLine(pkg) : null,
    checkLine(v),
    v.refusal ? h('p', { class: 'update-note', dataset: { tone: 'warn' } }, v.refusal) : null,
    v.restartPending
      ? h(
          'p',
          { class: 'update-note', dataset: { tone: 'warn', key: 'update:restart-pending' }, role: 'status' },
          `Bulbboard was updated outside this page and restarts by itself as soon as that costs nothing. Waiting: ${v.restartPending.join('; ')}.`,
        )
      : null,
    stale && !disk ? h('p', { class: 'update-note', dataset: { tone: 'warn' } }, inline(stale.detail)) : null,
    stale?.auto && disk ? h('p', { class: 'update-note', dataset: { key: 'update:auto-restart' }, role: 'status' }, stale.auto) : null,
    w ? progressPanel(w) : null,
    !w && latest ? (latest.source === 'registry' ? packageChanges(v, latest) : whatChanges(v, latest)) : null,
    !w && pkg && v.progress?.phase === 'running' ? h('p', { class: 'update-note', dataset: { tone: 'ok' }, role: 'status' }, v.progress.message) : null,
    !w && !v.latest && v.build?.running.ahead ? unreleasedNotes(v.build) : null,
    failed ? h('p', { class: 'update-note', dataset: { tone: 'bad' }, role: 'status' }, failed.message) : null,
    local.flash ? h('p', { class: 'update-note', dataset: { tone: local.flash.ok ? 'ok' : 'bad' }, role: 'status' }, local.flash.message) : null,
    h(
      'div',
      { class: 'update-actions' },
      button && latest
        ? h(
            'button',
            {
              type: 'button',
              class: 'action-button',
              dataset: { key: 'update:apply' },
              // The server refuses a release whose engines.node does not fit this Node, and a Homebrew or npm update
              // it may not run (no write access to npm's prefix, an update already running); the button says so first.
              disabled: local.pending !== null || (latest.node !== null && latest.node?.ok !== true) || (pkg && (!pkg.how.canApply || v.progress?.phase === 'running')),
              onclick: () => apply(latest.version),
            },
            local.pending === 'apply' ? 'Starting…' : `Update to ${latest.version}`,
          )
        : null,
      stale?.canRestart ? descButton(restartButton(stale.button, 'update:restart')) : null,
      !w && !v.problem ? checkButton(v) : null,
      dialog ? h('button', { type: 'button', class: 'quiet-button', dataset: { key: 'update:close' }, onclick: () => dialogOf('update-dialog').close() }, 'Close') : null,
    ),
  ];
}

/** @param {UpdateView} v */
function newest(v) {
  if (v.latest) return `${v.latest.version} is available`;
  // A failed fetch may have missed a release, so the last good one is not claimed as the newest.
  if (v.problem || v.fetchProblem) return 'unknown';
  return v.fetchedAt ? `${v.current}, this one` : 'not checked yet';
}

/**
 * When origin (or the npm registry) was last asked, in one quiet line; no network is not an error.
 * @param {UpdateView} v
 */
function checkLine(v) {
  const registry = v.source === 'registry';
  /** @type {Child[]} */
  let parts;
  if (v.problem) parts = [v.problem];
  else if (v.checking) parts = [!registry ? 'Checking origin…' : v.install.kind === 'homebrew' ? "Checking Homebrew's tap…" : 'Checking the npm registry…'];
  else if (v.fetchProblem) {
    parts = [
      `Could not reach ${v.asks ?? (registry ? 'registry.npmjs.org' : 'origin')} to check (${v.fetchProblem}). `,
      v.fetchedAt ? ['The last check that worked was ', time(v.fetchedAt), '.'] : 'It will try again later.',
    ];
  } else if (v.fetchedAt) parts = ['Checked ', time(v.fetchedAt), '. Bulbboard looks again every few hours.'];
  else parts = ['Not checked yet.'];
  return h('p', { class: 'update-line' }, parts);
}

/**
 * On a clone past its release: how many commits, and CHANGELOG.md's Unreleased as this server started with it.
 * @param {BuildView} build
 */
function unreleasedNotes({ running, unreleased }) {
  const groups = unreleased?.groups.filter((g) => g.items.length) ?? [];
  return [
    h('h3', { class: 'update-title' }, `Not released yet: ${plural(running.ahead ?? 0, 'commit')} since ${running.version}`),
    groups.length
      ? h(
          'div',
          { class: 'update-notes' },
          h('section', {}, groups.map((group) => [h('h5', {}, group.name), h('ul', {}, group.items.map((item) => h('li', {}, inline(item))))])),
        )
      : h('p', { class: 'update-line' }, 'CHANGELOG.md lists nothing under Unreleased.'),
  ];
}

/**
 * @param {UpdateView} v
 * @param {NonNullable<UpdateView['latest']>} latest
 */
function whatChanges(v, latest) {
  return [
    h('h3', { class: 'update-title' }, latest.notes.length > 1 ? `What changed since ${v.current}` : `What ${latest.version} changes`),
    latest.notes.length
      ? h(
          'div',
          { class: 'update-notes' },
          latest.notes.map((section) =>
            h(
              'section',
              {},
              h('h4', {}, section.version, section.date ? h('small', {}, ` · ${section.date}`) : null),
              section.groups.map((group) => [h('h5', {}, group.name), h('ul', {}, group.items.map((item) => h('li', {}, inline(item))))]),
            ),
          ),
        )
      : h('p', { class: 'update-line' }, `The changelog of ${latest.version} lists nothing since ${v.current}.`),
    h(
      'ul',
      { class: 'update-facts' },
      h('li', {}, 'Background sessions keep running during the update. Terminal tabs close while Bulbboard restarts and open again after it.'),
      v.loginItem
        ? h('li', {}, 'Bulbboard restarts by itself (it runs as the login item), and this page reloads.')
        : h('li', {}, 'Bulbboard does not run as the login item here, so you restart it yourself once the files are updated.'),
      latest.lockChanged ? h('li', {}, 'Its dependencies change, so ', h('code', {}, 'npm ci'), ' runs first; that takes a minute or so.') : null,
      latest.macChanged
        ? h('li', { dataset: { tone: 'warn' } }, 'This version changes the Mac app, and the update does not replace it: rebuild it afterwards with ', h('code', {}, 'bulbboard app'), ' (or Rebuild the app, which this page then offers).')
        : null,
      latest.node && latest.node.ok !== true
        ? h(
            'li',
            { dataset: { tone: 'warn' } },
            latest.node.ok === false
              ? `It needs Node ${latest.node.range}, and Bulbboard runs on another Node. Update Node and restart Bulbboard first.`
              : `It asks for Node ${latest.node.range}, which Bulbboard cannot check. Update by hand.`,
          )
        : null,
    ),
  ];
}

/**
 * The steps this update goes through, and the index of the one under way (all done: their count).
 * @param {Watch} w
 */
function stepsOf(w) {
  // A restart switches no files and installs nothing.
  const steps = STEPS.filter(([id]) => (w.restart ? id !== 'switching' && id !== 'installing' : id !== 'installing' || w.installs || w.phase === 'installing'));
  const phase = w.phase === 'restart-needed' ? 'restarting' : w.phase;
  return { steps, at: phase === 'done' ? steps.length : steps.findIndex(([id]) => id === phase) };
}

/**
 * What happens in the step, in a line; null for a server step that sent no words of its own.
 * @param {Watch} w
 */
function stepLine(w) {
  if (w.phase === 'done') return `Bulbboard ${w.to} is running. Reloading the page…`;
  if (w.phase === 'reconnecting') return 'Waiting for Bulbboard to start again. Background sessions keep running.';
  if (w.phase === 'restoring') return 'Bulbboard is back and reopens the terminal tabs.';
  return w.progress?.message ?? null;
}

/**
 * The status screen while an update runs: the step, its line, and the steps as lamps. A restart left to
 * you can wait (Later), and an update that has not come back offers the dialog with the way back.
 */
function drawScreen() {
  const w = local.watch;
  if (!w || local.later === w.phase) return hideStatus('update');
  const { steps, at } = stepsOf(w);
  const problem = w.reloadProblem ? `Bulbboard ${w.to} is running, but this page did not reload. ${w.reloadProblem}` : null;
  const putAway = (/** @type {boolean} */ open) => () => {
    local.later = w.phase;
    draw();
    if (open) openDialog();
  };
  showStatus({
    kind: 'update',
    title: problem ? 'This page did not reload' : SCREEN[w.phase](w),
    detail: problem ?? (stuck() ? 'Bulbboard has not come back in 90 seconds. Its log is `~/.config/bulbboard/server.log`.' : (stepLine(w) ?? undefined)),
    tone: problem || stuck() ? 'bad' : undefined,
    steps: { at, count: steps.length },
    actions:
      w.phase === 'restart-needed'
        ? [{ label: 'Later', onClick: putAway(false) }]
        : stuck() || problem
          ? [{ label: 'Show details', onClick: putAway(true) }]
          : [],
  });
}

/** @param {Watch} w */
function progressPanel(w) {
  const { steps, at } = stepsOf(w);
  const message = stepLine(w) ?? (w.phase === 'restart-needed' ? null : `Updating to ${w.to}.`);
  return h(
    'div',
    { class: 'update-progress', 'aria-live': 'polite' },
    h(
      'ol',
      { class: 'update-steps' },
      steps.map(([id, label], i) =>
        h('li', { dataset: { state: i < at ? 'done' : i === at ? (w.phase === 'restart-needed' ? 'wait' : 'now') : 'next' } }, label),
      ),
    ),
    message && !w.reloadProblem ? h('p', { class: 'update-line' }, message) : null,
    w.reloadProblem
      ? h('p', { class: 'update-note', dataset: { tone: 'bad' }, role: 'status' }, `Bulbboard ${w.to} is running, but this page did not reload. ${w.reloadProblem}`)
      : null,
    stuck()
      ? h(
          'p',
          { class: 'update-note', dataset: { tone: 'bad' } },
          'Bulbboard has not come back in 90 seconds. Its log is ',
          h('code', {}, '~/.config/bulbboard/server.log'),
          '.',
          w.progress?.undo ? [` To go back to ${w.progress.from}, run `, h('code', {}, 'npm run rollback'), ' in the clone, or: ', h('code', {}, w.progress.undo)] : null,
        )
      : null,
  );
}

/** The commands the server names in its sentences (the update, the way back, sudo) as code. */
const COMMAND = /((?:sudo )?npm i(?:nstall)? -g bulbboard@\d+\.\d+\.\d+(?: --no-fund --no-audit)?|(?:brew update && )?brew upgrade foxpixelhq\/tap\/bulbboard)/;
/** @param {string} text */
function withCommands(text) {
  return text.split(COMMAND).map((part, i) => (i % 2 ? h('code', {}, part) : part));
}

/**
 * "Installed by Homebrew (/opt/homebrew)": how this copy got here, and so what Update does (4.3).
 * @param {UpdateView} v
 */
function installLine(v) {
  const { how } = v;
  return h('p', { class: 'update-line', dataset: { key: 'update:install' } }, how.label ? `${how.label}${how.prefix ? ` (${how.prefix})` : ''}.` : null);
}

/**
 * The release's page on GitHub, or null. The address comes from this package's own package.json (src/updates.ts,
 * never from the manifest); the page still takes only GitHub's https.
 * @param {{ url?: unknown }} latest
 */
function releaseLink(latest) {
  return typeof latest.url === 'string' && latest.url.startsWith('https://github.com/') ? latest.url : null;
}

/**
 * A Homebrew, npm, npx or unknown install: no changelog here, the link to the release, and what Update does.
 * @param {UpdateView} v
 * @param {NonNullable<UpdateView['latest']>} latest
 */
function packageChanges(v, latest) {
  const { how } = v;
  const link = releaseLink(latest);
  const claude = latest.claudeCode;
  return [
    h('h3', { class: 'update-title' }, `What ${latest.version} changes`),
    link
      ? h('p', { class: 'update-line' }, h('a', { class: 'link-button', href: link, target: '_blank', rel: 'noopener noreferrer', dataset: { key: 'update:release' } }, `Release notes for ${latest.version} on GitHub`), '.')
      : h('p', { class: 'update-line' }, `Release notes for ${latest.version} are on the project's GitHub releases page.`),
    h(
      'ul',
      { class: 'update-facts' },
      how.command ? h('li', {}, 'Update runs ', h('code', {}, how.command), ' in a terminal tab: you see its output and can stop it with Ctrl+C.') : null,
      how.command ? h('li', {}, 'Background sessions keep running. Terminal tabs close while Bulbboard restarts and open again after it.') : null,
      how.command && v.loginItem
        ? h('li', {}, 'When the command finishes, Bulbboard restarts by itself (it runs as the login item), and this page reloads.')
        : null,
      how.command && v.loginItem === false
        ? h('li', {}, 'Bulbboard does not run as the login item here, so you restart it yourself once the command has finished: ', h('code', {}, 'bulbboard serve'), '.')
        : null,
      claude?.older === true
        ? h('li', { dataset: { tone: 'warn' } }, `${latest.version} asks for Claude Code ${claude.needs} or newer, and yours is ${claude.installed}. Update it with `, h('code', {}, 'claude update'), '.')
        : null,
      how.blocked ? h('li', { dataset: { tone: 'warn' } }, withCommands(how.blocked)) : null,
      how.rollback ? h('li', {}, 'Going back: ', withCommands(how.rollback)) : null,
    ),
  ];
}

/**
 * `code` in changelog text, the only Markdown it uses.
 * @param {string} text
 */
function inline(text) {
  return text.split('`').map((part, i) => (i % 2 ? h('code', {}, part) : part));
}
