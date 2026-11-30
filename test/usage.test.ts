// What the transcripts in ~/.claude/projects say about agents, skills and slash commands: counted from
// fake transcripts in a scratch folder (nothing here reads the real ~/.claude), and cached per file.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { appendFile, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type UsageEntry, scanUsage } from '../src/usage.ts';

const DAY = 86_400_000;
const NOW = Date.parse('2026-11-13T12:00:00Z');
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();

const toolUse = (name: string, input: unknown, at: string, cwd: string) =>
  JSON.stringify({ type: 'assistant', cwd, timestamp: at, message: { role: 'assistant', content: [{ type: 'tool_use', id: `t-${at}-${Math.random()}`, name, input }] } });
const agent = (type: string | null, at: string, cwd = '/code/app') =>
  toolUse('Agent', type === null ? { description: 'd', prompt: 'p' } : { description: 'd', subagent_type: type, prompt: 'p' }, at, cwd);
const skill = (name: string, at: string, cwd = '/code/app') => toolUse('Skill', { skill: name }, at, cwd);
const slash = (name: string, at: string, cwd = '/code/app') =>
  JSON.stringify({ type: 'user', cwd, timestamp: at, message: { role: 'user', content: `<command-name>/${name}</command-name>\n<command-message>${name}</command-message>` } });

let root: string;
let n = 0;
let projects: string;
let cache: string;

before(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'bulbboard-usage-'));
});
after(() => rm(root, { recursive: true, force: true }));

/** A fresh projects folder and cache file for one test. */
async function fresh() {
  const dir = path.join(root, `t${n++}`);
  projects = path.join(dir, 'projects');
  cache = path.join(dir, 'cache', 'usage.json');
  await mkdir(path.join(projects, '-code-app'), { recursive: true });
  return dir;
}
const transcript = async (lines: string[], name = 's1.jsonl', folder = '-code-app') => {
  const file = path.join(projects, folder, name);
  await writeFile(file, lines.join('\n') + '\n');
  return file;
};
const scan = (now = NOW) => scanUsage({ projectsDir: projects, cacheFile: cache, now, days: 30 });
const find = (entries: UsageEntry[], kind: string, name: string, cwd = '/code/app') => entries.find((e) => e.kind === kind && e.name === name && e.cwd === cwd);

describe('scanUsage', () => {
  it('counts agent, skill and slash command uses by name with the last time each was used', async () => {
    await fresh();
    await transcript([agent('Explore', ago(5)), agent('Explore', ago(2)), agent('qa:code-scout', ago(3)), skill('bulbboard-park-finding', ago(4)), slash('loop', ago(1))]);
    const { entries } = await scan();
    assert.equal(find(entries, 'agent', 'Explore')?.count, 2);
    assert.equal(find(entries, 'agent', 'Explore')?.last, Date.parse(ago(2)));
    assert.equal(find(entries, 'agent', 'qa:code-scout')?.count, 1);
    assert.equal(find(entries, 'skill', 'bulbboard-park-finding')?.count, 1);
    assert.equal(find(entries, 'command', 'loop')?.count, 1);
  });

  it('counts the Task tool as the Agent tool, and a call without subagent_type as general-purpose', async () => {
    await fresh();
    await transcript([toolUse('Task', { subagent_type: 'Plan', prompt: 'p' }, ago(1), '/code/app'), agent(null, ago(1))]);
    const { entries } = await scan();
    assert.equal(find(entries, 'agent', 'Plan')?.count, 1);
    assert.equal(find(entries, 'agent', 'general-purpose')?.count, 1);
  });

  it('leaves out uses older than the window, and files nobody wrote to inside it', async () => {
    await fresh();
    await transcript([agent('Explore', ago(31)), agent('Explore', ago(29))]);
    const old = await transcript([agent('Plan', ago(40))], 'old.jsonl');
    await utimes(old, new Date(NOW - 40 * DAY), new Date(NOW - 40 * DAY));
    const { entries, files } = await scan();
    assert.equal(find(entries, 'agent', 'Explore')?.count, 1);
    assert.equal(find(entries, 'agent', 'Plan'), undefined);
    assert.equal(files, 1, 'a transcript last written 40 days ago is not even opened');
  });

  it('counts only real tool calls and commands, not the same words quoted inside other text', async () => {
    await fresh();
    const quoted = JSON.stringify({
      type: 'user',
      cwd: '/code/app',
      timestamp: ago(1),
      message: { role: 'user', content: [{ type: 'tool_result', content: `{"type":"tool_use","name":"Agent","input":{"subagent_type":"Explore"}} and <command-name>/loop</command-name>` }] },
    });
    const pasted = JSON.stringify({ type: 'user', cwd: '/code/app', timestamp: ago(1), message: { role: 'user', content: 'please explain <command-name>/loop</command-name> in the docs' } });
    await transcript([quoted, pasted]);
    const { entries } = await scan();
    assert.deepEqual(entries, []);
  });

  it('keeps the cwd of each call, so one transcript can count in two folders', async () => {
    await fresh();
    await transcript([agent('Explore', ago(1), '/code/app'), agent('Explore', ago(1), '/code/app/.claude/worktrees/x'), agent('Explore', ago(1), '/code/other')]);
    const { entries } = await scan();
    assert.equal(find(entries, 'agent', 'Explore', '/code/app')?.count, 1);
    assert.equal(find(entries, 'agent', 'Explore', '/code/app/.claude/worktrees/x')?.count, 1);
    assert.equal(find(entries, 'agent', 'Explore', '/code/other')?.count, 1);
  });

  it('skips lines that are not JSON and names that are not text, and keeps names short and plain', async () => {
    await fresh();
    const long = 'x'.repeat(300);
    await transcript([
      '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Agent","input":{"subagent_type":"Ex',
      agent('Bad\u0007Name', ago(1)),
      toolUse('Agent', { subagent_type: 42 }, ago(1), '/code/app'),
      agent(long, ago(1)),
      agent('Explore', ago(1)),
    ]);
    const { entries } = await scan();
    assert.equal(find(entries, 'agent', 'Explore')?.count, 1);
    assert.ok(entries.every((e) => e.name.length <= 100 && !/[\x00-\x1f]/.test(e.name)));
  });

  it('reads nothing a second time while the file is the same size and age', async () => {
    await fresh();
    await transcript([agent('Explore', ago(1))]);
    const first = await scan();
    assert.ok(first.bytesRead > 0);
    const second = await scan();
    assert.equal(second.bytesRead, 0);
    assert.equal(second.filesRead, 0);
    assert.equal(find(second.entries, 'agent', 'Explore')?.count, 1);
  });

  it('reads only what was added to a transcript that grew', async () => {
    await fresh();
    const file = await transcript([agent('Explore', ago(2)), 'x'.repeat(5000)]);
    const first = await scan();
    await appendFile(file, agent('Explore', ago(1)) + '\n');
    const second = await scan();
    assert.ok(second.bytesRead < first.bytesRead / 2, `read ${second.bytesRead} of ${first.bytesRead} bytes again`);
    assert.equal(find(second.entries, 'agent', 'Explore')?.count, 2);
  });

  it('does not count a half-written last line, and counts it once it is complete', async () => {
    await fresh();
    const file = await transcript([agent('Explore', ago(2))]);
    const half = agent('Plan', ago(1));
    await appendFile(file, half.slice(0, 60));
    assert.equal(find((await scan()).entries, 'agent', 'Plan'), undefined);
    await appendFile(file, half.slice(60) + '\n');
    const done = await scan();
    assert.equal(find(done.entries, 'agent', 'Plan')?.count, 1);
    assert.equal(find(done.entries, 'agent', 'Explore')?.count, 1);
  });

  it('reads a file again from the start when it was replaced by a different one of greater size', async () => {
    await fresh();
    const file = await transcript([agent('Explore', ago(2))]);
    await scan();
    await writeFile(file, [agent('Plan', ago(2)), agent('Plan', ago(2)), agent('Plan', ago(1))].join('\n') + '\n');
    const { entries } = await scan();
    assert.equal(find(entries, 'agent', 'Explore'), undefined);
    assert.equal(find(entries, 'agent', 'Plan')?.count, 3);
  });

  it('moves the window with the clock without reading again: a use ages out of the 30 days', async () => {
    await fresh();
    await transcript([agent('Explore', ago(29)), agent('Explore', ago(1))]);
    assert.equal(find((await scan()).entries, 'agent', 'Explore')?.count, 2);
    const later = await scan(NOW + 3 * DAY);
    assert.equal(later.bytesRead, 0);
    assert.equal(find(later.entries, 'agent', 'Explore')?.count, 1);
  });

  it('survives a cache file that is damaged or from another version, by reading everything again', async () => {
    await fresh();
    await transcript([agent('Explore', ago(1))]);
    await scan();
    await writeFile(cache, '{"version":999,"files":{}}');
    assert.equal(find((await scan()).entries, 'agent', 'Explore')?.count, 1);
    await writeFile(cache, 'not json');
    assert.equal(find((await scan()).entries, 'agent', 'Explore')?.count, 1);
  });

  it('stores only names, counts and times in the cache, never the text of a transcript', async () => {
    await fresh();
    await transcript([toolUse('Agent', { subagent_type: 'Explore', prompt: 'SECRET-PROMPT-TEXT' }, ago(1), '/code/app')]);
    await scan();
    assert.ok(!(await readFile(cache, 'utf8')).includes('SECRET-PROMPT-TEXT'));
  });

  it('forgets cache entries of transcripts that are gone', async () => {
    await fresh();
    const file = await transcript([agent('Explore', ago(1))]);
    await scan();
    await rm(file);
    const { entries } = await scan();
    assert.deepEqual(entries, []);
    assert.ok(!(await readFile(cache, 'utf8')).includes('s1.jsonl'));
  });

  it('answers with nothing when there is no projects folder', async () => {
    await fresh();
    const result = await scanUsage({ projectsDir: path.join(root, 'missing'), cacheFile: cache, now: NOW, days: 30 });
    assert.deepEqual(result.entries, []);
    assert.equal(result.files, 0);
  });
});
