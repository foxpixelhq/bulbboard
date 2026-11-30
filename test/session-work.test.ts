// What WorkReader finds in a session's files: its subagents' folder and its transcript.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { WorkReader } from '../src/sessionWork.ts';
import { TranscriptReader, projectFolder } from '../src/transcripts.ts';
import { scratch } from './helpers.ts';

const NOW = Date.parse('2026-11-16T06:00:00.000Z');
const line = (entry: Record<string, unknown>) => `${JSON.stringify(entry)}\n`;

function session(t: { after(fn: () => void): void }) {
  const dir = scratch(t, 'work-');
  const transcript = path.join(dir, 'abc.jsonl');
  const subagents = path.join(dir, 'abc', 'subagents');
  mkdirSync(subagents, { recursive: true });
  writeFileSync(transcript, '');
  const agent = (id: string, meta: Record<string, unknown>, started: string, outputs: number[], ageMs = 1000) => {
    writeFileSync(path.join(subagents, `agent-${id}.meta.json`), JSON.stringify({ isBuiltIn: true, toolUseId: `toolu_${id}`, ...meta }));
    const file = path.join(subagents, `agent-${id}.jsonl`);
    writeFileSync(
      file,
      line({ type: 'user', timestamp: started }) + outputs.map((n, i) => line({ type: 'assistant', message: { id: `m${i}`, usage: { output_tokens: n } } })).join(''),
    );
    const at = new Date(NOW - ageMs);
    utimesSync(file, at, at);
  };
  return { transcript, subagents, agent };
}

describe('WorkReader subagents', () => {
  it('lists a running subagent with its type, description, start and tokens, and leaves out a finished one', async (t) => {
    const s = session(t);
    s.agent('r1', { agentType: 'general-purpose', description: 'Fix the flaky test' }, '2026-11-16T05:30:00.000Z', [100, 250]);
    s.agent('f1', { agentType: 'Explore', description: 'Find callers', finished: true }, '2026-11-16T05:00:00.000Z', [10]);
    const work = await new WorkReader().read(s.transcript, NOW);
    assert.deepEqual(work.agents, [
      { id: 'r1', type: 'general-purpose', description: 'Fix the flaky test', startedAt: Date.parse('2026-11-16T05:30:00.000Z'), tokens: 350 },
    ]);
  });

  it('lists two running subagents', async (t) => {
    const s = session(t);
    s.agent('a', { agentType: 'general-purpose', description: 'one' }, '2026-11-16T05:30:00.000Z', [1]);
    s.agent('b', { agentType: 'Plan', description: 'two' }, '2026-11-16T05:40:00.000Z', [2]);
    const work = await new WorkReader().read(s.transcript, NOW);
    assert.deepEqual(work.agents.map((a) => a.id).sort(), ['a', 'b']);
  });

  it('drops a subagent that finishes between two reads, and counts the tokens it wrote since', async (t) => {
    const s = session(t);
    s.agent('r1', { agentType: 'general-purpose', description: 'x' }, '2026-11-16T05:30:00.000Z', [100]);
    const reader = new WorkReader();
    assert.equal((await reader.read(s.transcript, NOW)).agents[0]?.tokens, 100);
    appendFileSync(path.join(s.subagents, 'agent-r1.jsonl'), line({ type: 'assistant', message: { id: 'm9', usage: { output_tokens: 50 } } }));
    assert.equal((await reader.read(s.transcript, NOW)).agents[0]?.tokens, 150);
    writeFileSync(path.join(s.subagents, 'agent-r1.meta.json'), JSON.stringify({ agentType: 'general-purpose', description: 'x', finished: true }));
    assert.deepEqual((await reader.read(s.transcript, NOW)).agents, []);
  });

  it('does not count a subagent with no finished flag whose transcript has been quiet for hours (an older Claude Code, or a killed session)', async (t) => {
    const s = session(t);
    s.agent('old', { agentType: 'general-purpose', description: 'long gone' }, '2026-11-15T01:00:00.000Z', [5], 3 * 60 * 60 * 1000);
    assert.deepEqual((await new WorkReader().read(s.transcript, NOW)).agents, []);
  });

  it('finds nothing in a session without a subagents folder or a transcript', async (t) => {
    const dir = scratch(t, 'work-none-');
    assert.deepEqual(await new WorkReader().read(path.join(dir, 'none.jsonl'), NOW), { agents: [], shells: [] });
  });
});

describe('WorkReader shells', () => {
  const start = (id: string, command: string) =>
    line({ type: 'assistant', timestamp: '2026-11-16T05:00:00.000Z', message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command, run_in_background: true } }] } }) +
    line({ type: 'user', timestamp: '2026-11-16T05:00:01.000Z', message: { content: [{ type: 'tool_result', tool_use_id: id, content: `Command running in background with ID: task-${id}.` }] }, toolUseResult: { backgroundTaskId: `task-${id}` } });
  const ended = (id: string) =>
    line({ type: 'queue-operation', operation: 'enqueue', content: `<task-notification>\n<task-id>task-${id}</task-id>\n<tool-use-id>${id}</tool-use-id>\n<status>completed</status>\n</task-notification>` });

  it('lists a shell, then reads only what was appended: another shell starts and the first one ends', async (t) => {
    const s = session(t);
    const reader = new WorkReader();
    appendFileSync(s.transcript, start('toolu_1', 'npm run gate'));
    assert.deepEqual((await reader.read(s.transcript, NOW)).shells.map((x) => x.command), ['npm run gate']);
    appendFileSync(s.transcript, start('toolu_2', 'tail -f out.log') + ended('toolu_1'));
    assert.deepEqual((await reader.read(s.transcript, NOW)).shells.map((x) => x.command), ['tail -f out.log']);
  });

  it('starts again when the transcript got shorter (a new file under the same name)', async (t) => {
    const s = session(t);
    const reader = new WorkReader();
    appendFileSync(s.transcript, start('toolu_1', 'sleep 600') + start('toolu_2', 'sleep 700'));
    assert.equal((await reader.read(s.transcript, NOW)).shells.length, 2);
    writeFileSync(s.transcript, start('toolu_3', 'sleep 1'));
    assert.deepEqual((await reader.read(s.transcript, NOW)).shells.map((x) => x.command), ['sleep 1']);
  });
});

describe('TranscriptReader.work', () => {
  it('finds a session by its id and folder like read() does, and reads its subagents folder', async (t) => {
    const projects = scratch(t, 'work-projects-');
    const cwd = '/Users/x/app';
    const folder = path.join(projects, projectFolder(cwd));
    mkdirSync(path.join(folder, 'sess-1', 'subagents'), { recursive: true });
    writeFileSync(path.join(folder, 'sess-1.jsonl'), '');
    writeFileSync(path.join(folder, 'sess-1', 'subagents', 'agent-z.meta.json'), JSON.stringify({ agentType: 'Plan', description: 'Plan it' }));
    writeFileSync(path.join(folder, 'sess-1', 'subagents', 'agent-z.jsonl'), line({ type: 'user', timestamp: new Date().toISOString() }));
    const reader = new TranscriptReader(projects);
    assert.deepEqual((await reader.work('sess-1', cwd)).agents.map((a) => a.type), ['Plan']);
    assert.deepEqual(await reader.work('no-such-session', cwd), { agents: [], shells: [] });
  });
});
