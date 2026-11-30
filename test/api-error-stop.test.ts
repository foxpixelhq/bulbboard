import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SessionControl } from '../src/control.ts';
import { keepsAwake } from '../src/keepAwake.ts';
import type { Runner } from '../src/run.ts';
import { sessionView } from '../src/state.ts';
import { type ApiErrorStop, apiErrorStop, latestReply, limitHit } from '../src/transcripts.ts';
import { background, fakePtys, result } from './helpers.ts';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

// What Claude Code 2.1.322 wrote when the Mac went to sleep in the middle of a background worker's
// turn: the transcript ends on a synthetic reply (`isApiErrorMessage`, `error: "server_error"`,
// `apiError: "computer_slept"`), the screen shows the error above the empty input prompt, and
// `claude agents` reports the session as `status: "idle"`, `state: "blocked"`.
const SLEPT: ApiErrorStop = {
  text: 'API Error: Your computer went to sleep mid-response. The response above may be incomplete.',
  error: 'server_error',
  at: Date.parse('2026-11-11T12:21:17.775Z'),
};
const userLine = (content: string, extra: Record<string, unknown> = {}) =>
  `${JSON.stringify({ type: 'user', isSidechain: false, timestamp: '2026-11-11T12:30:00.000Z', ...extra, message: { role: 'user', content } })}\n`;

describe('apiErrorStop', () => {
  it('reads the API error a transcript ends on', () => {
    const text = fixture('transcript.api-error.synthetic.jsonl');
    assert.deepEqual(apiErrorStop(text), SLEPT);
    assert.equal(limitHit(text), null, 'it is not the plan limit');
    assert.equal(latestReply(text)?.model, 'claude-opus-5-5', 'the context reading still comes from the last real reply');
  });

  it('is over once a newer message follows; the plan limit, a normal turn and a subagent error are not it', () => {
    const text = fixture('transcript.api-error.synthetic.jsonl');
    assert.equal(apiErrorStop(text + userLine('continue')), null);
    assert.equal(apiErrorStop(fixture('transcript.limit-hit.synthetic.jsonl')), null, 'the plan limit has its own reading');
    assert.equal(apiErrorStop(fixture('transcript.synthetic.jsonl')), null, 'a turn that ended normally');
    const error = JSON.parse(text.trim().split('\n').at(-3)!);
    assert.equal(error.isApiErrorMessage, true);
    assert.equal(apiErrorStop(`${fixture('transcript.synthetic.jsonl')}${JSON.stringify({ ...error, isSidechain: true })}\n`), null);
  });
});

describe('sessionView of a session whose turn ended on an API error', () => {
  const blocked = background({ status: 'idle', state: 'blocked', activity: 'waiting' });
  const context = { model: 'claude-opus-5-5', effort: 'xhigh', tokens: 201_751, at: 1 };

  it('is interrupted, not waiting for you, and does not keep the Mac awake', () => {
    const view = sessionView(blocked, { context, limit: null, apiError: SLEPT }, null);
    assert.equal(view.activity, 'interrupted');
    assert.deepEqual(view.apiError, SLEPT);
    assert.equal(view.fresh, false);
    assert.equal(view.keepsAwake, false, 'it does nothing until someone sends it a message');
    const first = sessionView(blocked, { context: null, limit: null, apiError: SLEPT }, null);
    assert.deepEqual([first.activity, first.fresh], ['interrupted', false], 'an error on the first turn is not "ready for a task"');
  });

  it('leaves an open dialog and a running turn as they were', () => {
    const dialog = sessionView({ ...blocked, status: 'waiting' }, { context, limit: null, apiError: SLEPT }, null);
    assert.deepEqual([dialog.activity, dialog.apiError], ['waiting', null], 'Claude Code says a dialog is open');
    const working = sessionView(background({ status: 'busy', state: 'working', activity: 'busy' }), { context, limit: null, apiError: SLEPT }, null);
    assert.deepEqual([working.activity, working.apiError], ['busy', null]);
    assert.equal(keepsAwake(working), true);
  });
});

describe('send to a session stopped on an API error', () => {
  const interrupted = background({ id: 'aaaaaaaa', name: 'worker', status: 'idle', state: 'blocked', activity: 'interrupted' });

  /** `screen` is what `claude logs` prints, or null when it fails. */
  function control(screen: string | null) {
    const calls: string[][] = [];
    const run: Runner = async (command, args) => {
      calls.push([command, ...args]);
      return screen === null ? result({ code: 1, stderr: 'no such session' }) : result({ stdout: screen });
    };
    const ptys = fakePtys((pty) => pty.emit('❯ '));
    const c = new SessionControl({
      run,
      spawnPty: ptys.spawn,
      home: '/home/dev',
      timeoutMs: 1000,
      maxBackground: () => 4,
      sessions: () => [interrupted],
      isReserved: () => false,
      afterChange: () => {},
      typingTiming: { settleMs: 20, attachLimitMs: 500, finishLimitMs: 300 },
    });
    return { control: c, calls, spawned: ptys.spawned };
  }

  it('sends once the screen shows the error above the empty input prompt', async () => {
    const { control: c, calls, spawned } = control(fixture('claude-logs.api-error.synthetic.txt'));
    assert.deepEqual(await c.send('aaaaaaaa', 'continue'), { ok: true, message: 'Sent to worker.', id: 'aaaaaaaa' });
    assert.deepEqual(calls[0], ['claude', 'logs', 'aaaaaaaa'], 'the screen is read first');
    assert.deepEqual(spawned[0]?.writes, ['\x1b[200~continue\x1b[201~', '\r']);
  });

  it('refuses while a permission prompt or a question shows', async () => {
    for (const screen of ['claude-logs.permission.synthetic.txt', 'claude-logs.question.synthetic.txt']) {
      const { control: c, spawned } = control(fixture(screen));
      const refused = await c.send('aaaaaaaa', 'yes');
      assert.equal(!refused.ok && refused.code, 'busy', screen);
      assert.match(!refused.ok ? refused.message : '', /^worker shows a question or a permission prompt\. Answer it in its terminal\.$/, screen);
      assert.equal(spawned.length, 0, `${screen}: text typed there would answer it`);
    }
  });

  it('refuses when it cannot read the screen', async () => {
    const { control: c, spawned } = control(null);
    const refused = await c.send('aaaaaaaa', 'continue');
    assert.equal(!refused.ok && refused.code, 'busy');
    assert.match(!refused.ok ? refused.message : '', /^worker stopped on an API error, and its input prompt is not on the screen\./);
    assert.equal(spawned.length, 0);
  });
});
