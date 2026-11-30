// Claude Code's folder trust, granted from the page only (src/trust.ts, docs/security-model.md "Folder trust").
import type { Action } from '../server.ts';
import type { ActionContext } from './context.ts';
import { refuse, respond } from './respond.ts';

/** How many folders one click may trust: the page's Trust all sends the untrusted ones it lists. */
const MAX_FOLDERS = 200;

export function trustActions(ctx: ActionContext): Record<string, Action> {
  const { trust, settings } = ctx;
  return {
    /**
     * Trusts folders for Claude Code: projects[<folder>].hasTrustDialogAccepted in ~/.claude.json. Trust
     * lets that folder's .claude settings, hooks and MCP servers run without Claude Code asking, so only
     * the person at the page may give it: never the CLI, a worker or the orchestrator (pageOnly), and
     * never a request that carries a session id, which the page does not send. Only folders the page
     * lists can be named, and the entry written is worked out from the folder on disk.
     */
    'trust.grant': {
      pageOnly: 'trust a folder for Claude Code',
      run: async (body, caller) => {
        if (caller.claim !== null) {
          return refuse('forbidden', `Only ${settings.operator()} can trust a folder for Claude Code, from the Bulbboard page, not from a session.`);
        }
        const folders = Array.isArray(body.folders) ? body.folders : typeof body.folder === 'string' ? [body.folder] : null;
        if (!folders || folders.length === 0 || folders.length > MAX_FOLDERS || !folders.every((f) => typeof f === 'string' && f.startsWith('/') && f.length < 4096)) {
          return refuse('invalid', 'Expected {"folder": "<full path>"} or {"folders": ["<full path>", …]}.');
        }
        const granted = await trust.grant([...new Set(folders as string[])]);
        if (!granted.ok) return refuse(granted.code, granted.message);
        console.log(`[trust] ${settings.operator()} trusted ${granted.trusted.length ? granted.trusted.join(', ') : 'nothing new'} for Claude Code, from the page.`);
        return respond({ ok: true, message: granted.message, data: { trusted: granted.trusted } });
      },
    },
  };
}
