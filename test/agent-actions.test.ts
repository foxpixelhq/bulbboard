// agents.matrix: the one action the page and the CLI read the agent and skill matrices through.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ActionContext } from '../src/actions/context.ts';
import { agentActions } from '../src/actions/agents.ts';
import type { AgentMatrixResult, MatrixRow } from '../src/agentMatrix.ts';
import { HiddenAgentNames } from '../src/hiddenAgents.ts';
import { scratch } from './helpers.ts';
import path from 'node:path';

const result: AgentMatrixResult = {
  agents: { kind: 'agents', columns: [{ id: 'orchestrator', label: 'Orchestrator', kind: 'orchestrator' }], rows: [] },
  skills: { kind: 'skills', columns: [{ id: 'orchestrator', label: 'Orchestrator', kind: 'orchestrator' }], rows: [] },
  scan: { files: 3, filesRead: 1, bytesRead: 100, windowDays: 30, ms: 5 },
};
const caller = { fromPage: false, sessionId: 'abc', claim: { id: 'abc', proof: 'proved' as const, why: null } };
const page = { fromPage: true, sessionId: null, claim: null };
const names = () => HiddenAgentNames.load(path.join(scratch(null, 'agent-actions'), 'hidden-agents.json'));
const defined = { sources: [{}] } as unknown as MatrixRow;
const row = (name: string, o: Partial<MatrixRow> = {}) => ({ name, sources: [], ...o }) as unknown as MatrixRow;
/** A matrix with names from history (no definition), one defined agent, and a defined skill. */
const withRows = (): AgentMatrixResult => ({
  ...result,
  agents: { ...result.agents, rows: [row('seat-a'), row('seat-b'), { ...defined, name: 'mine' } as MatrixRow, row('qa:scout')] },
  skills: { ...result.skills, rows: [row('old-skill'), { ...defined, name: 'park' } as MatrixRow] },
});

describe('agents.matrix', () => {
  it('answers both matrices and how the scan went, and may be taken by sessions through the CLI', async () => {
    const actions = agentActions({ agentMatrix: async () => result, hiddenAgentNames: await names() } as unknown as ActionContext);
    assert.equal(actions['agents.matrix']!.pageOnly, undefined);
    const answer = await actions['agents.matrix']!.run({}, caller);
    assert.equal(answer.status, 200);
    assert.deepEqual(answer.body, { ok: true, message: 'Read.', ...result, hidden: { agents: [], skills: [] } });
  });

  it('refuses with the reason when the matrices cannot be read, without a stack trace or a path', async () => {
    const actions = agentActions({
      agentMatrix: async () => {
        throw new Error('EACCES: permission denied, open /Users/x/.claude/projects/a.jsonl');
      },
      hiddenAgentNames: await names(),
    } as unknown as ActionContext);
    const answer = await actions['agents.matrix']!.run({}, caller);
    assert.equal(answer.status, 502);
    assert.equal((answer.body as { ok: boolean }).ok, false);
    assert.match((answer.body as { message: string }).message, /^Could not read agents and skills/);
    assert.ok(!(answer.body as { message: string }).message.includes('/Users/x'));
  });
});

describe('agents.hide and agents.unhide', () => {
  async function setup() {
    const hiddenAgentNames = await names();
    const actions = agentActions({ agentMatrix: async () => withRows(), hiddenAgentNames } as unknown as ActionContext);
    return { actions, hiddenAgentNames };
  }

  it('may be taken by the page only, never by a session', async () => {
    const { actions } = await setup();
    assert.equal(typeof actions['agents.hide']!.pageOnly, 'string');
    assert.equal(typeof actions['agents.unhide']!.pageOnly, 'string');
  });

  it('hides one name that has no definition, and answers with what is hidden now', async () => {
    const { actions, hiddenAgentNames } = await setup();
    const answer = await actions['agents.hide']!.run({ kind: 'agents', name: 'seat-a' }, page);
    assert.equal(answer.status, 200);
    assert.deepEqual((answer.body as { hidden: unknown }).hidden, { agents: ['seat-a'], skills: [] });
    assert.deepEqual(hiddenAgentNames.list().agents, ['seat-a']);
  });

  it('hides the names it is given in one go, and refuses the whole list when one of them has a definition', async () => {
    const { actions, hiddenAgentNames } = await setup();
    const answer = await actions['agents.hide']!.run({ kind: 'agents', names: ['seat-a', 'seat-b', 'seat-a'] }, page);
    assert.equal(answer.status, 200);
    assert.deepEqual(hiddenAgentNames.list(), { agents: ['seat-a', 'seat-b'], skills: [] });
    const mixed = await actions['agents.hide']!.run({ kind: 'agents', names: ['qa:scout', 'mine'] }, page);
    assert.equal(mixed.status, 403);
    assert.deepEqual(hiddenAgentNames.list().agents, ['seat-a', 'seat-b'], 'qa:scout was not hidden either');
    const noneLeft = await actions['agents.hide']!.run({ kind: 'agents', names: [] }, page);
    assert.equal(noneLeft.status, 400, 'an empty list is no request');
  });

  it('refuses a name that has a definition (the server decides, not the page), or that no row has', async () => {
    const { actions, hiddenAgentNames } = await setup();
    const defd = await actions['agents.hide']!.run({ kind: 'agents', name: 'mine' }, page);
    assert.equal(defd.status, 403);
    assert.match((defd.body as { message: string }).message, /defined|definition/i);
    const unknown = await actions['agents.hide']!.run({ kind: 'agents', name: 'nobody' }, page);
    assert.equal(unknown.status, 404);
    const wrongKind = await actions['agents.hide']!.run({ kind: 'skills', name: 'seat-a' }, page);
    assert.equal(wrongKind.status, 404, 'a name is looked up in its own kind');
    const badKind = await actions['agents.hide']!.run({ kind: 'plugins', name: 'seat-a' }, page);
    assert.equal(badKind.status, 400);
    const noName = await actions['agents.hide']!.run({ kind: 'agents' }, page);
    assert.equal(noName.status, 400);
    const tooMany = await actions['agents.hide']!.run({ kind: 'agents', names: Array.from({ length: 501 }, (_, i) => `n${i}`) }, page);
    assert.equal(tooMany.status, 400, 'more than the store holds');
    assert.deepEqual(hiddenAgentNames.list(), { agents: [], skills: [] }, 'nothing was hidden');
  });

  it('shows one name again, or every name of the kind', async () => {
    const { actions, hiddenAgentNames } = await setup();
    await actions['agents.hide']!.run({ kind: 'agents', names: ['qa:scout', 'seat-a', 'seat-b'] }, page);
    await actions['agents.hide']!.run({ kind: 'skills', name: 'old-skill' }, page);
    const one = await actions['agents.unhide']!.run({ kind: 'agents', name: 'seat-a' }, page);
    assert.equal(one.status, 200);
    assert.deepEqual(hiddenAgentNames.list().agents, ['qa:scout', 'seat-b']);
    const all = await actions['agents.unhide']!.run({ kind: 'agents' }, page);
    assert.equal(all.status, 200);
    assert.deepEqual(hiddenAgentNames.list(), { agents: [], skills: ['old-skill'] });
    const none = await actions['agents.unhide']!.run({ kind: 'agents', name: 'seat-a' }, page);
    assert.equal(none.status, 404, 'a name that is not hidden');
  });
});
