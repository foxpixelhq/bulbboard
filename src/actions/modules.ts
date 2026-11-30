// Modules (src/modules.ts, docs/modules.md): a module runs only after the person at the page approved its
// code, and reaches its own server only at an address the person allowed. A session can do neither: it
// could write a module and approve it itself, or let one reach any address.
import type { Action } from '../server.ts';
import type { ActionContext } from './context.ts';
import { refuse, respond } from './respond.ts';

export function moduleActions(ctx: ActionContext): Record<string, Action> {
  return {
    'modules.approve': {
      pageOnly: 'approve a module',
      run: async (body) => {
        const id = typeof body.id === 'string' ? body.id : '';
        const approved = await ctx.modules.approve(id, { manifest: body.manifest, code: body.code, server: body.server });
        if (!approved.ok) return refuse(approved.code === 'changed' ? 'busy' : approved.code, approved.message);
        // Its server part, if it has one, runs from now on; the one approved before is taken out first.
        const server = await ctx.moduleServer.load(id);
        if (server?.status === 'failed') return refuse('failed', `Approved ${approved.name}, but its server part failed: ${server.reason}`);
        return respond({ ok: true, message: `Approved ${approved.name}. It runs now and each time Bulbboard starts or the page loads, until its code changes.` });
      },
    },
    'modules.connect': {
      pageOnly: 'let a module reach an address',
      run: async (body) => {
        const id = typeof body.id === 'string' ? body.id : '';
        const allow = body.allow !== false;
        const done = await ctx.modules.consent(id, body.origin, allow);
        if (!done.ok) return refuse(done.code === 'changed' ? 'busy' : done.code, done.message);
        const origin = String(body.origin);
        return respond({ ok: true, message: allow ? `${done.name} may now reach ${origin}, through Bulbboard.` : `${done.name} may no longer reach ${origin}.` });
      },
    },
  };
}
