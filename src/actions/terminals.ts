// Actions on the page's terminals: the orchestrator's, a background session's, claude in a folder.
import { mkdir } from 'node:fs/promises';
import { orchestratorStart, prepareWorkspace } from '../orchestrator.ts';
import type { Action } from '../server.ts';
import { type ActionContext, helpers } from './context.ts';
import { refuse, respond } from './respond.ts';

export function terminalActions(ctx: ActionContext): Record<string, Action> {
  const { control, terminals, paths, brief, orchestrator, handoffNote } = ctx;
  const { findRepo, findBackground, openTerminal } = helpers(ctx);
  return {
    /** Starts the orchestrator if needed (or wakes it), then opens its terminal. */
    'orchestrator.open': {
      pageOnly: 'open the orchestrator',
      run: async () => {
        await prepareWorkspace(paths.orchestrator, brief());
        const existing = orchestrator();
        let id = existing?.live ? existing.id : null;
        if (!id) {
          // A new orchestrator after one that is gone (it died, or was stopped): Bulbboard writes what it knows
          // for it to read first; its anchor names the file. A failure to write it does not stop the start.
          if (existing) await handoffNote();
          // A stopped orchestrator that never replied has no conversation to resume: start a new one.
          const started = existing?.id && existing.context
            ? await control.wake(existing.id)
            : await control.start(orchestratorStart(paths.orchestrator, null));
          if (!started.ok) return respond(started);
          id = started.id ?? null;
        }
        if (!id) return refuse('failed', 'The orchestrator started but printed no id.');
        return openTerminal({ kind: 'attach', target: id, label: 'Orchestrator' });
      },
    },
    'terminals.open': {
      pageOnly: 'open terminals',
      run: async (body) => {
        if (body.kind === 'attach') {
          const session = findBackground(body);
          if (!session?.id) return refuse('not-found', 'No background session has that id.');
          return openTerminal({ kind: 'attach', target: session.id, label: session.name ?? session.id });
        }
        if (body.kind === 'auth') return openTerminal({ kind: 'auth', label: 'Sign in to Claude Code' });
        // The update tab belongs to the updater (src/updates.ts), which fixes its command; no request opens one.
        if (body.kind === 'update') return refuse('invalid', 'An update tab opens only from Update in the Updates panel.');
        if (body.kind === 'claude' && body.repo === 'orchestrator') {
          return openTerminal({ kind: 'claude', cwd: paths.orchestrator, label: 'Orchestrator folder (claude)' });
        }
        // Where every review session runs: opened once to accept Claude Code's trust prompt.
        if (body.kind === 'claude' && body.repo === 'reviews') {
          await mkdir(paths.reviews, { recursive: true, mode: 0o700 });
          return openTerminal({ kind: 'claude', cwd: paths.reviews, label: 'Reviews folder (claude)' });
        }
        if (body.kind === 'claude') {
          const found = findRepo(body.repo);
          if ('error' in found) return found.error;
          return openTerminal({ kind: 'claude', cwd: found.repo.path, label: `${found.repo.name} (claude)` });
        }
        return refuse('invalid', 'kind must be "attach" or "claude".');
      },
    },
    'terminals.close': {
      pageOnly: 'close terminals',
      run: async (body) => (terminals.close(String(body.id ?? '')) ? respond({ ok: true, message: 'Closed.' }) : refuse('not-found', 'No such terminal.')),
    },
    /** Got it on the Calls for you entry that says tabs.json could not be read. */
    'tabs.dismissUnreadable': {
      pageOnly: 'dismiss the note about the saved tabs',
      run: async () => {
        ctx.dismissTabRecovery();
        return respond({ ok: true, message: 'Dismissed.' });
      },
    },
  };
}
