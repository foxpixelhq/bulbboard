// Handing the orchestrator off to a fresh session (src/handoff.ts): the person asks for it on the page,
// and the orchestrator says it is ready from its own session, through `bulbboard handoff --ready`.
import type { Action } from '../server.ts';
import type { ActionContext } from './context.ts';
import { respond } from './respond.ts';

export function handoffActions(ctx: ActionContext): Record<string, Action> {
  const { handoff } = ctx;
  return {
    /** Hand off the orchestrator: the same ask as past the line, now or as soon as it is idle. */
    'orchestrator.handoff': {
      pageOnly: 'hand off the orchestrator',
      run: async () => respond(await handoff.request()),
    },
    /**
     * `bulbboard handoff --ready "<summary>"`: only the running orchestrator, from its own session (the
     * caller's session id), and Handoff.ready checks that. It starts a fresh orchestrator, then stops the caller.
     */
    'orchestrator.ready': {
      run: async (body, caller) => respond(await handoff.ready(caller.fromPage ? null : caller.sessionId, body.summary)),
    },
  };
}
