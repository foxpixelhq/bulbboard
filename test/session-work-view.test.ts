// What GET /api/sessions says about a session's subagents and shells, and how the CLI shows it.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { apiSession, sessionView } from '../src/state.ts';
import { NO_READING } from '../src/transcripts.ts';
import { background } from './helpers.ts';

const work = {
  agents: [
    { id: 'a1', type: 'general-purpose', description: 'Fix the flaky test', startedAt: 1_000, tokens: 364_600 },
    { id: 'a2', type: 'Explore', description: 'Find callers', startedAt: 2_000, tokens: 1_200 },
  ],
  shells: [{ taskId: 'bz1', toolUseId: 'toolu_1', command: `npm run gate && echo ${'x'.repeat(200)}`, startedAt: 3_000 }],
};

describe('apiSession work', () => {
  const view = { ...sessionView(background({ activity: 'busy' }), NO_READING, null), work };

  it('carries the counts and each subagent and shell, a long command shortened', () => {
    const api = apiSession(view, { name: 'worker', repo: 'app' });
    assert.equal(api.agents, 2);
    assert.equal(api.shells, 1);
    assert.equal(api.workWords, '2 agents · 1 shell');
    assert.deepEqual(api.work?.agents[0], { id: 'a1', type: 'general-purpose', description: 'Fix the flaky test', startedAt: 1_000, tokens: 364_600 });
    assert.ok(api.work!.shells[0]!.command.length <= 60, api.work!.shells[0]!.command);
    assert.ok(api.work!.shells[0]!.command.endsWith('…'));
  });

  it('says zero, and carries no detail, for a session that runs none', () => {
    const api = apiSession(sessionView(background({ activity: 'busy' }), NO_READING, null), { name: 'worker', repo: 'app' });
    assert.deepEqual([api.agents, api.shells, api.work, api.workWords], [0, 0, null, '']);
  });
});
