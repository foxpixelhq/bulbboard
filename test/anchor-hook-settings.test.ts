// The hook Bulbboard passes to the orchestrator (src/anchorHook.ts) and the action that serves it
// (src/actions/anchor.ts): its shape, that only the orchestrator's folder gets it, how it is recognised, and
// that the action refuses when it cannot tell who asks. No file is written anywhere: the hook goes in with
// --settings, so ~/.claude/settings.json is never opened.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { HOOK_SOURCES, HOOK_TIMEOUT_S, anchorHookCommand, anchorHookSettings, hasAnchorHook, sessionSettingsFor } from '../src/anchorHook.ts';
import { anchorActions } from '../src/actions/anchor.ts';
import type { ActionContext } from '../src/actions/context.ts';

describe('the anchor hook settings', () => {
  it('has one SessionStart entry per source, each running anchor --hook with a time limit and a success exit', () => {
    const { hooks } = anchorHookSettings('/usr/local/bin/node', '/opt/sb/bin/bulbboard.mjs');
    assert.deepEqual(hooks.SessionStart.map((e) => e.matcher), ['compact', 'startup', 'resume']);
    assert.deepEqual(HOOK_SOURCES, ['compact', 'startup', 'resume']);
    for (const entry of hooks.SessionStart) {
      assert.deepEqual(entry.hooks, [{ type: 'command', command: "'/usr/local/bin/node' '/opt/sb/bin/bulbboard.mjs' anchor --hook || true", timeout: HOOK_TIMEOUT_S }]);
    }
  });

  it('quotes a path with a space or a quote as one word, so nothing in it runs', () => {
    assert.equal(anchorHookCommand('/n o/node', "/it's/bulbboard.mjs;rm -rf ~"), `'/n o/node' '/it'\\''s/bulbboard.mjs;rm -rf ~' anchor --hook || true`);
  });

  it('is given to the orchestrator’s folder only', () => {
    const orchestrator = '/home/dev/.config/bulbboard/orchestrator';
    assert.deepEqual(sessionSettingsFor(orchestrator, orchestrator, 'node', '/x'), anchorHookSettings('node', '/x'));
    for (const cwd of ['/code/app', `${orchestrator}/sub`, '/home/dev/.config/bulbboard/reviews/r1', '']) assert.equal(sessionSettingsFor(cwd, orchestrator, 'node', '/x'), undefined, cwd);
  });

  it('recognises the hook only when every source has it, within the time limit, running anchor --hook', () => {
    const full = anchorHookSettings('node', '/x');
    assert.deepEqual(hasAnchorHook(full), { ok: true, missing: [], command: "'node' '/x' anchor --hook || true" });
    assert.deepEqual(hasAnchorHook({}).missing, ['compact', 'startup', 'resume']);
    assert.deepEqual(hasAnchorHook(null).missing, ['compact', 'startup', 'resume']);
    // Someone else's SessionStart hook is not ours.
    for (const command of ['echo hello', 'echo x', 'bulbboard anchor']) {
      const other = { hooks: { SessionStart: HOOK_SOURCES.map((matcher) => ({ matcher, hooks: [{ type: 'command', command, timeout: 5 }] })) } };
      assert.equal(hasAnchorHook(other).ok, false, command);
    }
    // A hook that waits longer than Bulbboard's limit would hold the session back.
    const slow = { hooks: { SessionStart: full.hooks.SessionStart.map((e) => ({ ...e, hooks: e.hooks.map((h) => ({ ...h, timeout: HOOK_TIMEOUT_S + 1 })) })) } };
    assert.equal(hasAnchorHook(slow).ok, false);
    const noCompact = { hooks: { SessionStart: full.hooks.SessionStart.filter((e) => e.matcher !== 'compact') } };
    assert.deepEqual(hasAnchorHook(noCompact).missing, ['compact']);
  });
});

describe('anchor.get when Bulbboard cannot tell who asks', () => {
  const ctx = (sessions: () => unknown) =>
    ({
      briefing: {},
      settings: { operator: () => 'Ada' },
      sessions,
      repos: () => [],
      isOrchestrator: () => false,
    }) as unknown as ActionContext;
  const get = (c: ActionContext) => anchorActions(c)['anchor.get']!.run({}, { sessionId: 'some-session', fromPage: false } as never);

  it('refuses while the session list is not read yet, because the caller may be a worker', async () => {
    const answer = await get(ctx(() => null));
    assert.equal(answer.status, 409, JSON.stringify(answer.body));
    assert.match(JSON.stringify(answer.body), /has not read the sessions yet/);
  });

  it('refuses a session that is not the orchestrator', async () => {
    const answer = await get(ctx(() => [{ sessionId: 'some-session', name: 'w1' }]));
    assert.equal(answer.status, 403);
  });
});
