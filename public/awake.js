// @ts-check
// Keep awake: the toolbar button that says whether the computer may sleep, its dialog with the three
// choices, and the Health panel that says what the holder (caffeinate on a Mac, systemd-inhibit on Linux)
// can and cannot hold off. The choice is the
// keepAwake setting, so the dialog and the Settings dialog change the same value.

import { fill, h, lamp, plural, tile } from './dom.js';
import { awakeLine, healthLamp } from './health.js';

/** @import { LampState } from './dom.js' */
/** @import { KeepAwakeMode, KeepAwakeStatus } from '../src/keepAwake.ts' */
/** @import { SettingsReport, SpecView } from '../src/settings.ts' */
/** @import { DashboardState } from '../src/state.ts' */

/** Saves a change of settings; the answer says whether it worked and, when it did not, why. @typedef {(values: Record<string, unknown>) => Promise<{ ok?: boolean, message?: string }>} Save */

/** @type {Record<KeepAwakeMode, string>} */
const LABEL = { off: 'Sleep allowed', 'while-working': 'Awake: while working', always: 'Awake: on' };
/**
 * At phone width the toolbar has room for one word.
 * @type {Record<KeepAwakeMode, string>}
 */
const SHORT = { off: 'Sleep', 'while-working': 'Awake', always: 'Awake' };
const CAFFEINATE_WORDS = {
  tool: 'caffeinate',
  machine: 'the Mac',
  title: 'Keep the Mac awake',
  explain: 'Bulbboard runs macOS’s caffeinate so the Mac does not fall asleep in the middle of a session’s reply; the display can still turn off.',
  caveat:
    'caffeinate -i -s holds off idle sleep, and system sleep while the Mac is on AC power: on battery, -s does nothing. ' +
    'Neither stops a MacBook from sleeping when its lid closes, unless it is on power with an external display connected.',
  more: 'Why a MacBook may sleep anyway',
};

/**
 * The page's own elements (index.html always has them), named by id. A missing one is a bug of the page, which throws
 * where it is used, as it always did.
 * @param {string} id
 */
const element = (id) => /** @type {HTMLElement} */ (document.getElementById(id));

/** @param {string} id */
const dialogOf = (id) => /** @type {HTMLDialogElement} */ (document.getElementById(id));

/**
 * The words for the holder the server runs (status.tool, from the platform layer): caffeinate keeps
 * its Mac text, anything else (systemd-inhibit on Linux, or the name of "nothing") a neutral one.
 * A status without a tool is a server from before this field: caffeinate.
 * @param {string | undefined} tool
 */
export function awakeWords(tool) {
  if (!tool || tool === 'caffeinate') return CAFFEINATE_WORDS;
  return {
    tool,
    machine: 'this computer',
    title: 'Keep the computer awake',
    explain: `Bulbboard runs ${tool} so this computer does not fall asleep in the middle of a session’s reply; the display can still turn off.`,
    caveat: `${tool} holds off sleep and idle suspend while Keep awake is on. A laptop may still sleep when its lid closes, depending on the system’s settings.`,
    more: 'Why a laptop may sleep anyway',
  };
}

/**
 * The latest state, so the dialog opens on what the page shows now, not on what it showed when drawn.
 * @type {{ report: SettingsReport | null, status: KeepAwakeStatus | null, holders: string[], working: number, save: Save | null, saving: boolean }}
 */
const latest = { report: null, status: null, holders: [], working: 0, save: null, saving: false };

/** @param {number} ts */
const clock = (ts) => new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

/**
 * The live sessions the Mac is held awake for, by name. The server decides which (keepsAwake on each
 * session, from one rule in src/keepAwake.ts); the page only reads it.
 * @param {DashboardState} state
 * @returns {string[]}
 */
export function awakeHolders(state) {
  const orchestrator = state.orchestrator.session;
  const sessions = [...state.repos.flatMap((r) => r.sessions), ...state.outsideSessions, ...(orchestrator ? [orchestrator] : [])];
  return sessions.filter((s) => s.live && s.keepsAwake).map((s) => (s === orchestrator ? 'the orchestrator' : (s.name ?? s.sessionId.slice(0, 8))));
}

/**
 * Up to three names, then how many more.
 * @param {string[]} list
 */
function names(list) {
  if (list.length <= 3) return new Intl.ListFormat('en', { type: 'conjunction' }).format(list);
  return `${list.slice(0, 3).join(', ')} and ${plural(list.length - 3, 'more', 'more')}`;
}

/**
 * How many live sessions work now: the ones the lamp calls Working. The holders are more (a session on hold or at the
 * plan limit keeps the Mac awake too, and is Quiet), so the lamp reads this and not them.
 * @param {DashboardState} state
 */
export function awakeWorking(state) {
  const orchestrator = state.orchestrator.session;
  const sessions = [...state.repos.flatMap((r) => r.sessions), ...state.outsideSessions, ...(orchestrator ? [orchestrator] : [])];
  return sessions.filter((s) => s.live && s.activity === 'busy' && !s.waitingOn).length;
}

/**
 * Whether the holder (caffeinate, systemd-inhibit) runs now, and why, in one sentence. Its lamp is Working only while a
 * session works now (`working`); the tool running with none at work (for as long as Bulbboard runs, or the minutes
 * after the last one) is Quiet, and the sentence says it runs.
 * @param {KeepAwakeStatus} status
 * @param {string[]} holders
 * @param {number} [working] sessions at work now (awakeWorking)
 * @returns {{ lamp: LampState, tone: 'ok' | 'bad' | null, text: string }}
 */
export function awakeNow(status, holders, working = 0) {
  const { tool, machine } = awakeWords(status.tool);
  if (status.problem) return { lamp: 'warn', tone: 'bad', text: status.problem };
  if (status.mode === 'off') return { lamp: 'off', tone: null, text: `${tool} is not running: ${machine} sleeps as usual.` };
  if (!status.running) {
    return { lamp: 'off', tone: null, text: `${tool} is not running now: no session is working, waiting on others or at the plan limit.` };
  }
  const since = status.since ? ` since ${clock(status.since)}` : '';
  const lit = working > 0 ? 'busy' : 'idle';
  if (status.mode === 'always') return { lamp: lit, tone: 'ok', text: `${tool} is running${since}, for as long as Bulbboard runs.` };
  if (status.stopsAt) {
    return { lamp: 'idle', tone: 'ok', text: `${tool} is running${since}. No session works now, so it stops at ${clock(status.stopsAt)} unless one starts.` };
  }
  return { lamp: lit, tone: 'ok', text: `${tool} is running${since}${holders.length ? ` for ${names(holders)}` : ''}.` };
}

/**
 * Draws the toolbar button and the Health panel, and keeps an open dialog up to date.
 * @param {DashboardState} state
 * @param {Save} save
 */
export function renderAwake(state, save) {
  const holders = awakeHolders(state);
  Object.assign(latest, { report: state.settings, status: state.keepAwake, holders, working: awakeWorking(state), save });
  const status = state.keepAwake;
  const working = awakeWorking(state);
  const now = awakeNow(status, holders, working);
  const words = awakeWords(status.tool);

  fill(
    element('awake'),
    h(
      'button',
      {
        type: 'button',
        class: 'quiet-button awake-button',
        'aria-haspopup': 'dialog',
        title: now.text,
        dataset: { key: 'awake-open' },
        onclick: () => openAwake('awake-open'),
      },
      lamp(now.lamp, 'small'),
      h('span', { class: 'awake-label' }, LABEL[status.mode]),
      h('span', { class: 'awake-short', 'aria-hidden': 'true' }, SHORT[status.mode]),
      h('span', { class: 'visually-hidden' }, status.running ? `, ${words.tool} running` : `, ${words.tool} not running`),
    ),
  );

  // One tile, as every item of Health: Sleep, what the holder does now, and Change keep awake…; what caffeinate cannot
  // hold off is in docs/health.md (the dialog's link). Held off is lit gold (it works), allowed is unlit, a problem calls.
  const line = awakeLine(status, working);
  fill(
    element('awake-health'),
    h(
      'div',
      { class: 'tiles even calm' },
      tile({
        tone: line.lamp === 'ok' ? 'ok' : line.lamp === 'warn' ? 'warn' : 'off',
        weight: line.lamp === 'warn' ? 'needs' : 'calm',
        lamp: healthLamp(line.lamp),
        name: 'Sleep',
        word: line.word,
        text: line.text,
        tip: line.detail ?? words.caveat,
        key: 'awake-tile',
        foot: h('button', { type: 'button', class: 'quiet-button', 'aria-haspopup': 'dialog', dataset: { key: 'awake-change' }, onclick: () => openAwake('awake-change') }, 'Change keep awake…'),
      }),
    ),
  );

  syncDialog();
}

/** @param {ReturnType<typeof awakeNow>} now */
function nowLine(now) {
  return h('p', { class: 'awake-now', dataset: { tone: now.tone } }, lamp(now.lamp, 'small'), h('span', {}, now.text));
}

/**
 * The dialog: the three choices of the keepAwake setting, saved as soon as one is picked.
 * @param {string} openerKey
 */
function openAwake(openerKey) {
  const { report, status } = latest;
  if (!report || !status) return;
  const words = awakeWords(status.tool);
  const dialog = dialogOf('awake-dialog');
  const spec = /** @type {Extract<SpecView, { kind: 'choice' }>} */ (report.specs.find((s) => s.key === 'keepAwake'));
  const result = h('p', { class: 'settings-status', role: 'status' });
  const choose = chooser(result);
  dialog.dataset.mode = report.values.keepAwake;
  const onHealth = document.body.dataset.view === 'health';

  fill(
    dialog,
    h('header', { class: 'settings-head' }, h('h2', { id: 'awake-title' }, words.title), h('p', { id: 'awake-explain', class: 'awake-explain' }, words.explain)),
    h(
      'form',
      { method: 'dialog', class: 'settings-form awake-form', onsubmit: (/** @type {Event} */ event) => event.preventDefault() },
      h(
        'fieldset',
        {},
        h('legend', { class: 'visually-hidden' }, spec.label),
        spec.options.map((option) =>
          h(
            'label',
            { class: 'awake-option' },
            h('input', { type: 'radio', name: 'keepAwake', value: option.value, checked: option.value === report.values.keepAwake, onchange: () => choose(option.value) }),
            h('span', {}, option.label),
          ),
        ),
      ),
      h('div', { class: 'awake-live', 'aria-live': 'polite' }, nowLine(awakeNow(status, latest.holders, latest.working))),
      onHealth ? null : h('a', { href: '#/health', class: 'awake-more', onclick: () => toHealth(dialog) }, words.more),
      h('div', { class: 'settings-actions' }, result, h('button', { type: 'button', class: 'quiet-button', onclick: () => dialog.close() }, 'Close')),
    ),
  );
  dialog.setAttribute('aria-describedby', 'awake-explain');
  // The opener may have been drawn again while the dialog was open, so focus goes back by its key.
  dialog.onclose = () => /** @type {HTMLElement | null} */ (document.querySelector(`[data-key="${openerKey}"]`))?.focus();
  dialog.showModal();
  /** @type {HTMLElement | null} */ (dialog.querySelector('input:checked'))?.focus();
}

/**
 * The link follows to Health; once the page has switched views, the Keep awake panel is scrolled to.
 * @param {HTMLDialogElement} dialog
 */
function toHealth(dialog) {
  dialog.onclose = null;
  dialog.close();
  addEventListener('hashchange', () => requestAnimationFrame(() => document.getElementById('awake-panel')?.scrollIntoView({ block: 'start' })), { once: true });
}

/**
 * Saves one choice at a time: arrow keys move through the radios and pick each in turn, so only the
 * last one picked while a save runs is sent after it.
 * @param {HTMLElement} result
 */
function chooser(result) {
  /** @type {string | null} */
  let wanted = null;
  return async (/** @type {string} */ mode) => {
    wanted = mode;
    if (latest.saving) return;
    latest.saving = true;
    while (wanted !== null) {
      const next = wanted;
      wanted = null;
      result.textContent = 'Saving…';
      delete result.dataset.tone;
      // renderAwake sets save before any dialog can open.
      const answer = await /** @type {Save} */ (latest.save)({ keepAwake: next });
      if (wanted !== null) continue;
      result.textContent = answer.message ?? (answer.ok ? 'Saved.' : 'That did not work.');
      result.dataset.tone = answer.ok ? 'ok' : 'bad';
    }
    latest.saving = false;
  };
}

/** An open dialog follows the server: its status line, and the choice when it changed elsewhere (not mid-save). */
function syncDialog() {
  const dialog = dialogOf('awake-dialog');
  const { report, status } = latest;
  if (!report || !status || !dialog.open || !dialog.querySelector('.awake-form')) return;
  fill(/** @type {Element} */ (dialog.querySelector('.awake-live')), nowLine(awakeNow(status, latest.holders, latest.working)));
  if (!latest.saving && report.values.keepAwake !== dialog.dataset.mode) {
    dialog.dataset.mode = report.values.keepAwake;
    const radio = /** @type {HTMLInputElement | null} */ (dialog.querySelector(`input[value="${CSS.escape(report.values.keepAwake)}"]`));
    if (radio) radio.checked = true;
  }
}
