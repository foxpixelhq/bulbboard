// The anchor for the orchestrator (src/anchor.ts): `bulbboard anchor`, and the SessionStart hook that runs
// it. Read-only, but it holds the person's own words and standing orders, so a worker session is refused;
// the orchestrator and the page may ask; a call that names no session is refused too (a worker can leave its id out).
import type { Action } from '../server.ts';
import { anchorFor } from '../briefing.ts';
import { type ActionContext, helpers, text } from './context.ts';
import { refuse, respond } from './respond.ts';

export function anchorActions(ctx: ActionContext): Record<string, Action> {
  const { briefing, settings } = ctx;
  const { taskAuthor, notYet } = helpers(ctx);
  return {
    /** `sessionId`: the orchestrator session the hook runs for, to find its transcript. */
    'anchor.get': {
      run: async (body, caller) => {
        const by = taskAuthor(caller);
        // A session just started may not be in the list yet, or its check did not finish; the hook asks again.
        if (!by) return notYet(caller);
        const only = `Only the orchestrator and ${settings.operator()} read the anchor`;
        // A call that names no session is refused as well: a worker can run the CLI without its session id, so that
        // would be the way round the check. The hook sends the session id Claude Code gives it.
        if (caller.claim !== null && caller.sessionId === null) {
          return refuse('forbidden', `${only}; this call names a session it does not come from (Bulbboard checks the process that sends it).`);
        }
        if (by.kind === 'cli') return refuse('forbidden', `${only}, and the orchestrator names its session; a call from outside any session is refused.`);
        if (by.kind === 'session') return refuse('forbidden', `${only}, not a worker.`);
        const anchor = await anchorFor(briefing, text(body.sessionId));
        return respond({ ok: true, message: 'Anchor.', data: { text: anchor } });
      },
    },
  };
}
