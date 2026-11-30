import type { ActionResult } from '../control.ts';
import type { ActionResponse } from '../server.ts';

/** A refusal's code, and the HTTP status the server answers it with. */
export const STATUS: Record<Exclude<ActionResult, { ok: true }>['code'], number> = {
  invalid: 400,
  forbidden: 403,
  'not-found': 404,
  kept: 409,
  limit: 409,
  untrusted: 409,
  busy: 409,
  blocked: 409,
  paused: 409,
  failed: 502,
};

/**
 * An action's result as the server's answer. A success's `data` goes into the body next to `ok` and
 * `message` (the page reads `folders`, not `data.folders`); `data` itself is not sent.
 */
export function respond(result: ActionResult): ActionResponse {
  if (!result.ok) return { status: STATUS[result.code], body: result };
  const { data, ...rest } = result;
  return { status: 200, body: data ? { ...rest, ...data } : result };
}

/** A refusal with its message. `kept` is not one: it carries the reason too (SessionControl.remove). */
export const refuse = (code: Exclude<ActionResult, { ok: true } | { code: 'kept' }>['code'], message: string): ActionResponse => respond({ ok: false, code, message });
