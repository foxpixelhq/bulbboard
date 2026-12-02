// @ts-check
// The Bulbboard app group of the settings dialog, and what the Mac app asks the page to do.
//
// In the Mac app (mac/Bulbboard.swift) the page reaches the app through the script message handler
// "bulbboardApp": the app answers with its own settings (what Quit does) and registers itself as a
// login item. In a browser only the server's part of Start at login shows. The app asks the page in turn,
// from its menu bar (and from a click on a notification), through window.bulbboardIntent, or with ?app=open:<id>, ?app=orchestrator or
// ?app=restart in the address it loads when the window was closed; so a menu item takes the same path
// as the page's own button.

import { APP_HANDLER, APP_INTENT } from './brand.js';
import { fill, h } from './dom.js';
import { moreLink } from './settings.js';

/** @import { DashboardState } from '../src/state.ts' */

/**
 * An intent as the app sends it, checked before it runs (run below).
 * @typedef {{ kind?: unknown, id?: unknown } | null | undefined} Intent
 */
/**
 * The page's own ways to act, for the app's intents.
 * @typedef {{ act: (name: string, body: Record<string, unknown>, key: string) => unknown, restart: () => unknown, view: (name: string) => unknown }} Handlers
 */
/**
 * What the Mac app adds to the page's window: its script message handler, and the function its menu
 * bar calls with an intent.
 * @typedef {{ webkit?: { messageHandlers?: Record<string, { postMessage: (message: object) => Promise<unknown> } | undefined> } } & Record<string, unknown>} AppGlobals
 */
const appGlobals = /** @type {typeof globalThis & AppGlobals} */ (globalThis);

/** The app, when this page runs in it; null in a browser. */
function appBridge() {
  return appGlobals.webkit?.messageHandlers?.[APP_HANDLER] ?? null;
}

/**
 * The app's answer to a message; null in a browser, or when the app did not answer.
 * @param {object} message
 * @returns {Promise<any>} what mac/Bulbboard.swift answers, which nothing here types
 */
async function askApp(message) {
  const bridge = appBridge();
  if (!bridge) return null;
  try {
    return (await bridge.postMessage(message)) ?? null;
  } catch {
    return null;
  }
}

/** Whether this page runs in the Mac app (the setup guide then says the app is built already). */
export const inMacApp = () => appBridge() !== null;

/**
 * The app's folder window (NSOpenPanel): `{ outcome: 'chosen', path }` or `{ outcome: 'cancelled' }`. Null in a
 * browser, and from an app built before it had one: the server's window (folders.choose) stands in then.
 * @returns {Promise<{ outcome: 'chosen', path: string } | { outcome: 'cancelled' } | null>}
 */
export async function chooseFolderInApp() {
  const answer = await askApp({ kind: 'chooseFolder' });
  if (answer?.outcome === 'chosen' && typeof answer.path === 'string') return { outcome: 'chosen', path: answer.path };
  if (answer?.outcome === 'cancelled') return { outcome: 'cancelled' };
  return null;
}

const QUIT_CHOICES = [
  { value: 'ask', label: 'Ask each time' },
  { value: 'keep', label: 'Keep the server running in the background' },
  { value: 'stop', label: 'Stop everything' },
];

/**
 * What the app's login item needs from you, in words; null when it is as asked.
 * @param {{ ok?: boolean, message?: string, status?: string } | null} answer
 * @param {boolean} on
 */
function loginItemNote(answer, on) {
  if (!answer) return null;
  if (answer.ok === false) return answer.message ?? 'The app could not change its login item.';
  if (on && answer.status === 'requiresApproval') return 'macOS asks you to allow Bulbboard first: System Settings, General, Login Items.';
  if (on && answer.status === 'notFound') return 'macOS could not find the app to open at login: move Bulbboard.app to Applications, then turn this on again.';
  return null;
}

/**
 * The settings dialog's Bulbboard app group. `startAtLogin` is the state's (null where no login item
 * can be, as in the demo); `noStartAtLogin` says why it is null on this system, and then the switch shows
 * off and disabled with that reason. `send(action, body)` runs a server action and resolves with
 * { ok, message }. Each control takes effect when it changes; the dialog's Save is for the settings above it.
 * @param {{ startAtLogin: DashboardState['startAtLogin'] | null | undefined, noStartAtLogin?: string | null, send: (action: string, body: Record<string, unknown>) => Promise<{ ok: boolean, message?: string }> }} options
 */
export function appSection({ startAtLogin, noStartAtLogin = null, send }) {
  const inApp = appBridge() !== null;
  if (!startAtLogin && !inApp && !noStartAtLogin) return null;
  const status = h('p', { class: 'settings-status', role: 'status' });
  /** @type {(text: string, tone?: string) => void} */
  const say = (text, tone) => {
    status.textContent = text;
    if (tone) status.dataset.tone = tone;
    else delete status.dataset.tone;
  };

  const login = h('input', { type: 'checkbox', id: 'setting-startAtLogin', checked: Boolean(startAtLogin?.on), disabled: !startAtLogin });
  login.addEventListener('change', async () => {
    const on = login.checked;
    login.disabled = true;
    say('Saving…');
    const server = await send('login.set', { on });
    const note = server.ok ? loginItemNote(await askApp({ kind: 'loginItem', on }), on) : null;
    login.disabled = false;
    if (!server.ok) {
      login.checked = !on;
      say(server.message ?? 'That did not work.', 'bad');
      return;
    }
    // The switch now set both halves, so the offer for the app's half alone is done with.
    alsoApp.remove();
    say([server.message, note].filter(Boolean).join(' '), note ? 'bad' : 'ok');
  });

  // A systemd user unit on Linux (src/platform/linux.ts), a LaunchAgent on macOS; the file's path is in docs/settings.md.
  const manager = startAtLogin?.file.endsWith('.service') ? 'systemd' : 'launchd';
  const loginHelp =
    !startAtLogin && noStartAtLogin
      ? h('small', { class: 'setting-unavailable' }, noStartAtLogin)
      : h(
          'small',
          {},
          h('span', { dataset: { help: '' } }, `Starts the server at login, kept running by ${manager}; applies at your next login.`),
          ' ',
          moreLink('Bulbboard app'),
        );

  // The server may start at login already (npm run setup wrote its LaunchAgent) while the app does not:
  // the switch shows on, so the app's half is offered on its own.
  const alsoApp = h('p', { class: 'setting-offer', hidden: true });
  /** @type {HTMLSelectElement | null} */
  let quit = null;
  if (inApp) {
    const select = h(
      'select',
      { id: 'setting-quitApp', disabled: true },
      QUIT_CHOICES.map((c) => h('option', { value: c.value }, c.label)),
    );
    quit = select;
    select.addEventListener('change', async () => {
      const answer = await askApp({ kind: 'quit', value: select.value });
      say(answer?.ok ? 'Saved in the app.' : 'The app did not take it.', answer?.ok ? 'ok' : 'bad');
    });
    void askApp({ kind: 'prefs' }).then((prefs) => {
      if (QUIT_CHOICES.some((c) => c.value === prefs?.quit)) select.value = prefs.quit;
      select.disabled = !prefs;
      if (!startAtLogin?.on || !['notRegistered', 'notFound'].includes(prefs?.loginItem)) return;
      const offer = h('button', { type: 'button', class: 'quiet-button', dataset: { key: 'app-login-item' } }, 'Open the app at login too');
      offer.addEventListener('click', async () => {
        offer.disabled = true;
        const answer = await askApp({ kind: 'loginItem', on: true });
        const note = loginItemNote(answer, true) ?? (answer ? null : 'The app did not answer.');
        if (note) {
          offer.disabled = false;
          say(note, 'bad');
          return;
        }
        alsoApp.remove();
        say('The app opens at login too, on the menu bar.', 'ok');
      });
      fill(alsoApp, 'The server starts at login; this app does not yet. ', offer);
      alsoApp.hidden = false;
    });
  }

  return h(
    'div',
    { class: 'settings-app' },
    h('div', { class: 'setting setting-check' }, h('label', { for: 'setting-startAtLogin' }, login, ' Start at login'), loginHelp, alsoApp),
    quit
      ? h(
          'div',
          { class: 'setting' },
          h('label', { for: 'setting-quitApp' }, 'When you quit the app'),
          quit,
          h('small', {}, h('span', { dataset: { help: '' } }, 'Quit asks whether to stop the server too; background sessions keep running either way.'), ' ', moreLink('Bulbboard app')),
        )
      : null,
    status,
  );
}

// ---------- what the app asks of the page ----------

/** @type {Intent[]} */
const queued = [];
/** @type {Handlers | null} */
let handlers = null;
let ready = false;

/**
 * An intent from the address the app loaded: ?app=open:<background id>, ?app=orchestrator, ?app=inbox or ?app=restart.
 * A parameter of its own: ?open=<repo> is the demo's.
 * @param {string} search
 * @returns {Intent}
 */
function fromAddress(search) {
  const value = new URLSearchParams(search).get('app') ?? '';
  if (value === 'restart') return { kind: 'restart' };
  if (value === 'orchestrator') return { kind: 'orchestrator' };
  if (value === 'inbox') return { kind: 'inbox' };
  const id = /^open:([\w-]{1,80})$/.exec(value)?.[1];
  return id ? { kind: 'session', id } : null;
}

/**
 * Runs an intent once the page has its first state (initAppIntents has set the handlers by then).
 * @param {Intent} intent
 */
function run(intent) {
  if (intent?.kind === 'restart') handlers?.restart();
  else if (intent?.kind === 'orchestrator') handlers?.act('orchestrator.open', {}, 'app:open');
  // A click on a notification that needs you but has no terminal of its own (a pause, a session of another terminal).
  else if (intent?.kind === 'inbox') handlers?.view('inbox');
  else if (intent?.kind === 'session' && typeof intent.id === 'string' && /^[\w-]{1,80}$/.test(intent.id)) {
    handlers?.act('terminals.open', { kind: 'attach', id: intent.id }, 'app:open');
  }
}

/**
 * Listens for the app: window.bulbboardIntent(intent) and the intent in the address, which is taken
 * out of it so a reload does not run it again. Intents wait for the page's first state (appReady).
 * `act(name, body, key)` and `restart()` are the page's own.
 * @param {Handlers} page
 */
export function initAppIntents(page) {
  handlers = page;
  const intent = fromAddress(location.search);
  if (intent) {
    queued.push(intent);
    const url = new URL(location.href);
    url.searchParams.delete('app');
    history.replaceState(history.state, '', `${url.pathname}${url.search}${url.hash}`);
  }
  /** @param {Intent} next */
  const take = (next) => {
    queued.push(next);
    if (ready) for (const item of queued.splice(0)) run(item);
  };
  appGlobals[APP_INTENT] = take;
}

/** The page has its first state: what the app asked for runs now. */
export function appReady() {
  ready = true;
  for (const item of queued.splice(0)) run(item);
}
