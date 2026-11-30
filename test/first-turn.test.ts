// A background session before its first turn. Seen once: `bulbboard wait` on a worker started
// seconds before with a task exited 0 "idle"; right after, `sessions` showed it working with no context
// yet, still setting up (its SessionStart hooks, its worktree). Claude Code calls a session idle until
// the task it was started with is submitted, and that worker had no transcript yet: Claude Code writes
// one with the first message.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { keepsAwake } from '../src/keepAwake.ts';
import { FIRST_TURN_MS, sessionView } from '../src/state.ts';
import { NO_READING } from '../src/transcripts.ts';
import { background } from './helpers.ts';

describe('sessionView of a background session before its first turn', () => {
  const now = 1_800_000_000_000;
  const context = { model: 'claude-opus-5-5', effort: 'high', tokens: 40_000, at: now - 1_000 };
  // As `claude agents` lists it seconds after `claude --bg -- <task>`: idle, no turn running yet.
  const justStarted = background({ status: 'idle', state: 'idle', activity: 'idle', startedAt: now - 5_000 });

  it('is working while it has no transcript yet: its task has not even been submitted', () => {
    const view = sessionView(justStarted, NO_READING, null, null, null, null, now);
    assert.equal(view.activity, 'busy');
    assert.equal(keepsAwake(view), true);
  });

  it('is idle once it has replied, and when it has had no transcript for longer than a start takes', () => {
    assert.equal(sessionView(justStarted, { ...NO_READING, context }, null, null, null, null, now).activity, 'idle');
    const old = background({ status: 'idle', state: 'idle', activity: 'idle', startedAt: now - FIRST_TURN_MS - 1 });
    assert.equal(sessionView(old, NO_READING, null, null, null, null, now).activity, 'idle', 'not working forever when its transcript cannot be found');
  });

  it('leaves a session without a task, a stopped one and one in another terminal as they are', () => {
    const fresh = sessionView(background({ status: 'idle', state: 'blocked', activity: 'waiting', startedAt: now - 5_000 }), NO_READING, null, null, null, null, now);
    assert.deepEqual([fresh.activity, fresh.fresh], ['waiting', true], 'started without a task: ready for one');
    const stopped = background({ status: 'done', state: 'done', activity: 'stopped', live: false, pid: null, startedAt: now - 5_000 });
    assert.equal(sessionView(stopped, NO_READING, null, null, null, null, now).activity, 'stopped');
    const own = background({ kind: 'interactive', id: null, state: null, startedAt: now - 5_000 });
    assert.equal(sessionView(own, NO_READING, null, null, null, null, now).activity, 'idle');
  });
});
