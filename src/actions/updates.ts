// Updating Bulbboard (docs/updates.md): check, update, restart.
import type { Action } from '../server.ts';
import type { ActionContext } from './context.ts';
import { respond } from './respond.ts';

export function updateActions(ctx: ActionContext): Record<string, Action> {
  const { updater } = ctx;
  return {
    /** Fetches tags from origin (at most once a minute) and says whether a newer version is out. */
    'updates.check': { run: async () => respond(await updater.checkNow()) },
    /** Moves this clone to the newest release and restarts; it runs code from origin, so only the page may. */
    'updates.apply': { pageOnly: 'update Bulbboard', run: async (body) => respond(await updater.apply(body.version)) },
    /** Restart to update: the files on disk are newer than what runs, so the server restarts on them. */
    'updates.restart': { pageOnly: 'restart Bulbboard', run: async (body) => respond(await updater.restart({ force: body.force === true })) },
    /** "Rebuild the app": builds ~/Applications/Bulbboard.app from this install's mac/Bulbboard.swift, what `bulbboard app` does. It runs a script of the install, so only the page may. */
    'updates.rebuildApp': { pageOnly: 'rebuild the Mac app', run: async () => respond(updater.rebuildApp()) },
    /** The page showed what a Homebrew or npm update brought: it is not shown again. */
    'updates.noticeSeen': { pageOnly: 'dismiss the update notes', run: async (body) => respond(await updater.noticeSeen(body.version)) },
  };
}
