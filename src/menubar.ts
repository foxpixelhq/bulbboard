// What the Mac app shows on the menu bar, and what it asks when you quit it. The app asks for this
// (GET /api/menubar) every few seconds and only draws it, so the rules live here, next to the page's,
// and are tested with the rest. The lamp follows the page's three looks, session by session as the page shows
// it (shownActivity in public/app.js, then lampLook in public/dom.js): calling (waiting for you) outranks working;
// a session that never had a task is idle, and one that works but waits on another session is "on hold", both
// quiet; the summary says the word, in the tooltip and as the first line of the menu.
import type { SessionView } from './state.ts';

/** waiting: someone waits for you (Calling); busy: sessions work (Working); quiet: nothing for you and nothing at work. */
export type MenuBarLamp = 'waiting' | 'busy' | 'quiet';

/** A session waiting for you, as the menu lists it. */
export interface MenuBarSession {
  name: string;
  /** Its repo, "orchestrator", or its folder. */
  where: string;
  /** Background id: the page can open its terminal. Null for one started in another terminal. */
  id: string | null;
  sessionId: string;
  orchestrator: boolean;
}

export interface MenuBarView {
  lamp: MenuBarLamp;
  /** Live sessions in a turn now, the orchestrator included, whatever the lamp shows: what quitting leaves running. */
  working: number;
  /** The first MAX_LISTED sessions waiting for you. */
  waiting: MenuBarSession[];
  waitingCount: number;
  /** Beside the lamp: how many wait for you, else how many show Working (not on hold); empty when neither. */
  badge: string;
  /** The lamp's tooltip and accessibility label. */
  summary: string;
  /** The files on disk differ from what runs: the menu offers what the page's bar offers. */
  update: { label: string; detail: string; canRestart: boolean } | null;
  /** For quitQuestion: terminal tabs that end with the server, and whether it starts at the next login. */
  endingTabs: number;
  startsAtLogin: boolean;
}

export interface MenuBarInput {
  /** Null before the first session list. */
  sessions: SessionView[] | null;
  isOrchestrator: (s: SessionView) => boolean;
  repoOf: (s: SessionView) => string | null;
  /** Build labels (src/updates.ts, buildLabel) while the disk differs from what runs; null otherwise. `restartsItself`: the server restarts onto it by itself (UpdateView.autoRestart.armed). */
  stale: { running: string; disk: string; newer: boolean | null; restartsItself: boolean } | null;
  /** This server runs as the login item, so it can restart itself; null before the first check. */
  loginItem: boolean | null;
  /** The LaunchAgent is installed: the server starts at your next login. */
  startsAtLogin: boolean;
  /** Open terminal tabs that end with the server: a new claude, a sign-in (attach tabs only detach). */
  endingTabs: number;
}

export const MAX_LISTED = 8;

const sessions = (n: number) => `${n} session${n === 1 ? '' : 's'}`;

export function menuBarView(input: MenuBarInput): MenuBarView {
  const live = (input.sessions ?? []).filter((s) => s.live);
  const working = live.filter((s) => s.activity === 'busy').length;
  // The page shows a working session that waits on another one as "on hold", a quiet lamp (shownActivity).
  const lit = live.filter((s) => s.activity === 'busy' && !s.waitingOn).length;
  const waiting = live
    // A worker that waits on the orchestrator is no call for you (src/workerAsks.ts).
    .filter((s) => s.activity === 'waiting' && !s.fresh && !(s.asked && s.askedTo === 'orchestrator'))
    .map((s): MenuBarSession => {
      const orchestrator = input.isOrchestrator(s);
      return {
        name: orchestrator ? 'Orchestrator' : (s.name ?? s.sessionId.slice(0, 8)),
        where: orchestrator ? 'orchestrator' : (input.repoOf(s) ?? s.cwd),
        id: s.kind === 'background' ? s.id : null,
        sessionId: s.sessionId,
        orchestrator,
      };
    });
  const lamp: MenuBarLamp = waiting.length ? 'waiting' : lit ? 'busy' : 'quiet';
  const summary =
    input.sessions === null
      ? 'reading sessions'
      : waiting.length
        ? [`${sessions(waiting.length)} calling (waiting for you)`, lit ? `${lit} working` : ''].filter(Boolean).join(', ')
        : lit
          ? `${sessions(lit)} working`
          : live.length
            ? `quiet: ${sessions(live.length)}, none working`
            : 'quiet: no sessions running';
  return {
    lamp,
    working,
    waiting: waiting.slice(0, MAX_LISTED),
    waitingCount: waiting.length,
    badge: waiting.length ? String(waiting.length) : lit ? String(lit) : '',
    summary: `Bulbboard: ${summary}`,
    update: updateEntry(input),
    endingTabs: input.endingTabs,
    startsAtLogin: input.startsAtLogin,
  };
}

/** The same words as the page's bar (public/updates.js, staleWords and staleDetail). */
function updateEntry({ stale, loginItem }: MenuBarInput): MenuBarView['update'] {
  if (!stale) return null;
  const canRestart = loginItem !== false;
  return {
    label: stale.newer === false ? 'Restart to run the files on disk' : 'Restart to update',
    detail: `Running ${stale.running}, on disk ${stale.disk}.${canRestart ? '' : ' Bulbboard runs here not as the login item: restart it yourself.'}${stale.restartsItself ? ' Bulbboard restarts onto it by itself once nothing would be cut off.' : ''}`,
    canRestart,
  };
}

export interface QuitQuestion {
  title: string;
  detail: string;
  /** Stops the server; background sessions keep running. */
  stop: string;
  /** Quits only the app. */
  keep: string;
}

/**
 * What the app asks when you quit it while the server runs. Background sessions belong to Claude Code
 * and keep running either way; the question is only whether the server stops too. Shorter when no
 * session works.
 */
export function quitQuestion(view: MenuBarView): QuitQuestion {
  const tabs = view.endingTabs
    ? ` Stopping it also ends what runs in ${view.endingTabs === 1 ? '1 terminal tab' : `${view.endingTabs} terminal tabs`} not attached to a background session.`
    : '';
  const login = view.startsAtLogin ? ' It starts again at your next login.' : '';
  const answers = { stop: 'Stop everything', keep: 'Keep running in background' };
  if (view.working === 0) {
    return { title: 'Quit Bulbboard?', detail: `Stop the Bulbboard server too?${tabs}${login}`, ...answers };
  }
  return {
    title: `${sessions(view.working)} ${view.working === 1 ? 'is' : 'are'} working in the background and will keep working`,
    detail:
      'They belong to Claude Code, not to Bulbboard. Stop the Bulbboard server too? ' +
      `Without it there is no page and no notifications until you open Bulbboard again.${tabs}${login}`,
    ...answers,
  };
}
