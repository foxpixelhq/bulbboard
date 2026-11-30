// What the server answers for an action's result (src/actions/respond.ts): the body the page and the
// CLI read, and its HTTP status.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { refuse, respond } from '../src/actions/respond.ts';

describe('respond', () => {
  it('puts a success’s data next to ok and message, as the page reads it, and sends no data field', () => {
    const answer = respond({ ok: true, message: '2 repos.', data: { path: '/code', repos: 2, risk: null } });
    assert.deepEqual(answer, { status: 200, body: { ok: true, message: '2 repos.', path: '/code', repos: 2, risk: null } });
    assert.deepEqual(Object.keys(answer.body as object), ['ok', 'message', 'path', 'repos', 'risk'], 'in the order it had before data');
  });

  it('sends a success without data as it is', () => {
    assert.deepEqual(respond({ ok: true, message: 'Updating to 1.2.0.', updating: true }), { status: 200, body: { ok: true, message: 'Updating to 1.2.0.', updating: true } });
  });

  it('answers a refusal with the status for its code, and a kept session with its reason', () => {
    assert.deepEqual(refuse('not-found', 'No such terminal.'), { status: 404, body: { ok: false, code: 'not-found', message: 'No such terminal.' } });
    assert.equal(refuse('failed', 'x').status, 502);
    assert.equal(refuse('invalid', 'x').status, 400);
    assert.equal(refuse('forbidden', 'x').status, 403);
    const kept = { ok: false, code: 'kept', message: 'Kept w: Unpushed.', reason: 'Unpushed.' } as const;
    assert.deepEqual(respond(kept), { status: 409, body: kept });
  });
});
