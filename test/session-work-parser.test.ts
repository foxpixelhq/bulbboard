// What a session runs besides its own turn: subagents and background shells (src/parsers/work.ts).
// The shapes below are the ones recorded in Claude Code 2.1.325 transcripts and in
// ~/.claude/projects/<folder>/<session id>/subagents/agent-<id>.meta.json; the names and commands are made up.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ShellTracker, agentStartedAt, outputTokens, parseAgentMeta, shortCommand, workWords } from '../src/parsers/work.ts';

const line = (entry: Record<string, unknown>) => `${JSON.stringify(entry)}\n`;

const startShell = (toolUseId: string, command: string, at: string, extra: Record<string, unknown> = {}) =>
  line({
    type: 'assistant',
    timestamp: at,
    message: { content: [{ type: 'tool_use', id: toolUseId, name: 'Bash', input: { command, run_in_background: true } }] },
    ...extra,
  });
const shellStarted = (toolUseId: string, taskId: string, at: string) =>
  line({
    type: 'user',
    timestamp: at,
    message: {
      content: [{ type: 'tool_result', tool_use_id: toolUseId, content: `Command running in background with ID: ${taskId}. Output is being written to: /private/tmp/x/tasks/${taskId}.output.` }],
    },
    toolUseResult: { stdout: '', stderr: '', backgroundTaskId: taskId },
  });
const notified = (toolUseId: string, taskId: string, status: string) =>
  line({
    type: 'queue-operation',
    operation: 'enqueue',
    timestamp: '2026-11-16T05:00:00.000Z',
    content: `<task-notification>\n<task-id>${taskId}</task-id>\n<tool-use-id>${toolUseId}</tool-use-id>\n<output-file>/private/tmp/x/tasks/${taskId}.output</output-file>\n<status>${status}</status>\n<summary>Background command finished</summary>\n</task-notification>`,
  });

describe('parseAgentMeta', () => {
  it('reads the type, the description and that the subagent finished', () => {
    const meta = parseAgentMeta(
      JSON.stringify({ agentType: 'general-purpose', isBuiltIn: true, description: 'QA review', toolUseId: 'toolu_1', spawnDepth: 1, requestShape: 'background', finished: true }),
    );
    assert.deepEqual(meta, { type: 'general-purpose', description: 'QA review', toolUseId: 'toolu_1', finished: true });
  });

  it('has no finished flag while the subagent runs, and in older versions', () => {
    const meta = parseAgentMeta(JSON.stringify({ agentType: 'Explore', description: 'Find callers', toolUseId: 'toolu_2' }));
    assert.equal(meta?.finished, null);
  });

  it('gives null for text that is not a meta file', () => {
    assert.equal(parseAgentMeta('not json'), null);
    assert.equal(parseAgentMeta('[]'), null);
    assert.equal(parseAgentMeta(JSON.stringify({ description: 'no type' })), null);
  });
});

describe('ShellTracker', () => {
  it('counts a background shell from its start until its notification says it ended', () => {
    const t = new ShellTracker();
    t.feed(startShell('toolu_A', 'npm test -- --watch', '2026-11-16T04:00:00.000Z') + shellStarted('toolu_A', 'bz1', '2026-11-16T04:00:01.000Z'));
    assert.deepEqual(
      t.shells.map((s) => [s.taskId, s.command, s.startedAt]),
      [['bz1', 'npm test -- --watch', Date.parse('2026-11-16T04:00:00.000Z')]],
    );
    t.feed(notified('toolu_A', 'bz1', 'completed'));
    assert.deepEqual(t.shells, []);
  });

  it('keeps two running shells apart: one ending leaves the other', () => {
    const t = new ShellTracker();
    t.feed(startShell('toolu_A', 'sleep 600', '2026-11-16T04:00:00.000Z') + shellStarted('toolu_A', 'bz1', '2026-11-16T04:00:01.000Z'));
    t.feed(startShell('toolu_B', 'tail -f log', '2026-11-16T04:01:00.000Z') + shellStarted('toolu_B', 'bz2', '2026-11-16T04:01:01.000Z'));
    assert.equal(t.shells.length, 2);
    t.feed(notified('toolu_A', 'bz1', 'killed'));
    assert.deepEqual(t.shells.map((s) => s.command), ['tail -f log']);
  });

  it('ignores a foreground Bash call, a start Claude Code refused, and a subagent shell', () => {
    const t = new ShellTracker();
    t.feed(line({ type: 'assistant', timestamp: '2026-11-16T04:00:00.000Z', message: { content: [{ type: 'tool_use', id: 'toolu_F', name: 'Bash', input: { command: 'ls' } }] } }));
    t.feed(startShell('toolu_R', 'rm -rf x', '2026-11-16T04:00:00.000Z'));
    t.feed(line({ type: 'user', timestamp: '2026-11-16T04:00:01.000Z', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_R', content: 'Permission denied', is_error: true }] } }));
    t.feed(startShell('toolu_S', 'sleep 9', '2026-11-16T04:00:00.000Z', { isSidechain: true }) + shellStarted('toolu_S', 'bz9', '2026-11-16T04:00:01.000Z'));
    assert.deepEqual(t.shells, []);
  });

  it('reads a line that arrives in two chunks', () => {
    const t = new ShellTracker();
    const text = startShell('toolu_A', 'make watch', '2026-11-16T04:00:00.000Z') + shellStarted('toolu_A', 'bz1', '2026-11-16T04:00:01.000Z');
    const cut = text.indexOf('tool_result') + 5;
    t.feed(text.slice(0, cut));
    assert.deepEqual(t.shells, []);
    t.feed(text.slice(cut));
    assert.equal(t.shells.length, 1);
  });

  it('keeps a shell when the notification is about another task', () => {
    const t = new ShellTracker();
    t.feed(startShell('toolu_A', 'sleep 600', '2026-11-16T04:00:00.000Z') + shellStarted('toolu_A', 'bz1', '2026-11-16T04:00:01.000Z'));
    t.feed(notified('toolu_Z', 'bzz', 'completed'));
    assert.equal(t.shells.length, 1);
  });
});

describe('outputTokens', () => {
  const reply = (id: string, out: number) => line({ type: 'assistant', message: { id, usage: { input_tokens: 5, cache_read_input_tokens: 900, output_tokens: out } } });

  it('adds up what each reply wrote once, though a reply is logged once per content block', () => {
    const text = reply('msg_1', 100) + reply('msg_1', 100) + reply('msg_2', 40) + line({ type: 'user', message: { content: 'hi' } });
    assert.equal(outputTokens(text), 140);
  });
});

describe('agentStartedAt', () => {
  it('is the time of the first line of the subagent transcript', () => {
    const text = line({ type: 'user', timestamp: '2026-11-16T04:10:00.000Z' }) + line({ type: 'assistant', timestamp: '2026-11-16T04:11:00.000Z' });
    assert.equal(agentStartedAt(text), Date.parse('2026-11-16T04:10:00.000Z'));
    assert.equal(agentStartedAt('garbage'), null);
  });
});

describe('shortCommand', () => {
  it('collapses a multi-line command into one line and shortens it', () => {
    assert.equal(shortCommand('cd /x &&\n  npm   test'), 'cd /x && npm test');
    const long = shortCommand(`echo ${'a'.repeat(200)}`, 40);
    assert.equal(long.length, 40);
    assert.ok(long.endsWith('…'));
  });
});

describe('workWords', () => {
  it('says "2 agents · 1 shell", and nothing when nothing runs', () => {
    assert.equal(workWords({ agents: [1, 2].map(() => ({}) as never), shells: [{} as never] }), '2 agents · 1 shell');
    assert.equal(workWords({ agents: [{} as never], shells: [] }), '1 agent');
    assert.equal(workWords({ agents: [], shells: [{} as never, {} as never] }), '2 shells');
    assert.equal(workWords({ agents: [], shells: [] }), '');
  });
});
