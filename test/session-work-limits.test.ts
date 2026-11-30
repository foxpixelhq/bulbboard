// The limits on what is read about a session's subagents and shells, and the text an agent wrote in them
// (asked for by a review, its SHOULD 1 to 5): nothing is read whole, text is
// scrubbed, cut and stripped of control characters where it is parsed, and the cheap edge cases hold.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ShellTracker, MAX_COMMAND, MAX_DESCRIPTION, MAX_TYPE, outputTokens, parseAgentMeta } from '../src/parsers/work.ts';
import { cleanText } from '../src/parsers/clean.ts';
import { CHUNK_BYTES, FIRST_SCAN_BYTES, META_BYTES, WorkReader } from '../src/sessionWork.ts';
import { MAX_BRANCH, branchOf } from '../src/worktreeBranch.ts';
import { scratch } from './helpers.ts';

const NOW = Date.parse('2026-11-16T09:00:00.000Z');
const line = (entry: Record<string, unknown>) => `${JSON.stringify(entry)}\n`;
const start = (id: string, command: string) =>
  line({ type: 'assistant', timestamp: '2026-11-16T08:00:00.000Z', message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command, run_in_background: true } }] } });
const result = (id: string) =>
  line({ type: 'user', timestamp: '2026-11-16T08:00:01.000Z', message: { content: [{ type: 'tool_result', tool_use_id: id, content: `Command running in background with ID: task-${id}.` }] }, toolUseResult: { backgroundTaskId: `task-${id}` } });
const note = (id: string, status: string) =>
  line({ type: 'queue-operation', operation: 'enqueue', content: `<task-notification>\n<task-id>task-${id}</task-id>\n<tool-use-id>${id}</tool-use-id>\n<status>${status}</status>\n</task-notification>` });

describe('cleanText', () => {
  it('replaces a secret by its marker, line breaks and escapes by spaces, and cuts to the limit with an ellipsis', () => {
    const token = `ghp_${'a1B2c3D4e5'.repeat(4)}`;
    assert.equal(cleanText(`deploy --token ${token}`, 100), 'deploy --token [redacted:github-token]');
    assert.equal(cleanText('one\ntwo\r\nthree\u001b[31mred\u0007‮gnp', 100), 'one two three [31mred gnp');
    const cut = cleanText('x'.repeat(500), 50);
    assert.equal(cut.length, 50);
    assert.ok(cut.endsWith('…'));
  });

  it('gives an empty string for what is not a string, and looks at no more than a few times the limit of a huge value', () => {
    assert.deepEqual([cleanText(undefined, 10), cleanText(42, 10), cleanText({}, 10)], ['', '', '']);
    assert.equal(cleanText('y'.repeat(50_000_000), 20).length, 20);
    // Only the first max * 4 characters are looked at: what follows them cannot show, even after the spaces before it are gone.
    assert.equal(cleanText(`${' '.repeat(100)}visible`, 10), '');
  });
});

describe('text the parser keeps', () => {
  it('masks a token in a shell command and cuts the command to MAX_COMMAND', () => {
    const token = `ghp_${'q9W8e7R6t5'.repeat(4)}`;
    const t = new ShellTracker();
    t.feed(start('toolu_A', `curl -H "Authorization: ${token}" https://x.test ${'z'.repeat(1000)}`) + result('toolu_A'));
    const command = t.shells[0]!.command;
    assert.ok(!command.includes(token), command);
    assert.ok(command.includes('[redacted:'), command);
    assert.ok(command.length <= MAX_COMMAND, String(command.length));
  });

  it('strips ESC and line breaks from a command, a description and a type, and cuts them', () => {
    const t = new ShellTracker();
    t.feed(start('toolu_A', 'echo a\u001b[2J\nrm -rf x') + result('toolu_A'));
    assert.equal(t.shells[0]!.command, 'echo a [2J rm -rf x');
    const meta = parseAgentMeta(JSON.stringify({ agentType: `Plan\u001b]0;pwned\u0007${'t'.repeat(500)}`, description: `a\nb\u001b[31m${'d'.repeat(900)}` }))!;
    assert.ok(!/[\u0000-\u001f]/.test(meta.type + meta.description));
    assert.ok(meta.type.length <= MAX_TYPE && meta.description.length <= MAX_DESCRIPTION, `${meta.type.length} ${meta.description.length}`);
  });

  it('gives no meta for a type that is empty once cleaned', () => {
    assert.equal(parseAgentMeta(JSON.stringify({ agentType: '\u001b\n', description: 'x' })), null);
  });
});

describe('ShellTracker edge cases', () => {
  it('keeps a shell whose notification has a status that does not end it', () => {
    const t = new ShellTracker();
    t.feed(start('toolu_A', 'sleep 600') + result('toolu_A') + note('toolu_A', 'running'));
    assert.equal(t.shells.length, 1);
  });

  it('does not start a shell whose notification was read before its result', () => {
    const t = new ShellTracker();
    t.feed(start('toolu_A', 'sleep 1') + note('toolu_A', 'completed') + result('toolu_A'));
    assert.deepEqual(t.shells, []);
  });

  it('is not slowed by a long line of notification tags, and ignores a transcript line over the limit', () => {
    const t = new ShellTracker();
    t.feed(start('toolu_A', 'sleep 600') + result('toolu_A'));
    const started = Date.now();
    t.feed(`<task-notification>${'<tool-use-id>x</tool-use-id>'.repeat(40_000)}\n`);
    assert.ok(Date.now() - started < 2000, `took ${Date.now() - started} ms`);
    assert.equal(t.shells.length, 1);
    // A start entry of 2 MB is not parsed, so it starts no shell; the same entry of a normal size does.
    t.feed(start('toolu_big', 'x'.repeat(2 * 1024 * 1024)) + result('toolu_big'));
    assert.deepEqual(t.shells.map((s) => s.toolUseId), ['toolu_A']);
    t.feed(start('toolu_small', 'x'.repeat(2000)) + result('toolu_small'));
    assert.deepEqual(t.shells.map((s) => s.toolUseId), ['toolu_A', 'toolu_small']);
  });

  it('reads a notification\'s ids and status only within 8 KB of its start', () => {
    const t = new ShellTracker();
    t.feed(start('toolu_A', 'sleep 600') + result('toolu_A'));
    t.feed(`<task-notification>${'p'.repeat(9000)}<tool-use-id>toolu_A</tool-use-id><status>completed</status>\n`);
    assert.equal(t.shells.length, 1, 'a status far from the start of the notification is not read');
    t.feed(`<task-notification><tool-use-id>toolu_A</tool-use-id><status>completed</status>\n`);
    assert.deepEqual(t.shells, []);
  });

  it('does not count tokens of a usage line over the limit', () => {
    const big = `${JSON.stringify({ type: 'assistant', message: { id: 'm1', usage: { output_tokens: 7 } }, pad: 'p'.repeat(2 * 1024 * 1024) })}\n`;
    assert.equal(outputTokens(big), 0);
  });
});

function session(t: { after(fn: () => void): void }) {
  const dir = scratch(t, 'limits-');
  const transcript = path.join(dir, 's.jsonl');
  const subagents = path.join(dir, 's', 'subagents');
  mkdirSync(subagents, { recursive: true });
  writeFileSync(transcript, '');
  const agentFile = (id: string, ageMs = 1000) => {
    const file = path.join(subagents, `agent-${id}.jsonl`);
    const at = new Date(NOW - ageMs);
    return { file, touch: () => utimesSync(file, at, at), meta: path.join(subagents, `agent-${id}.meta.json`) };
  };
  return { dir, transcript, subagents, agentFile };
}
const metaOf = (extra: Record<string, unknown> = {}) => JSON.stringify({ agentType: 'general-purpose', description: 'work', toolUseId: 'toolu_x', ...extra });

describe('WorkReader limits', () => {
  it('does not read a meta file over META_BYTES', async (t) => {
    const s = session(t);
    const a = s.agentFile('big');
    writeFileSync(a.file, line({ type: 'user', timestamp: '2026-11-16T08:30:00.000Z' }));
    a.touch();
    writeFileSync(a.meta, metaOf({ description: 'd'.repeat(META_BYTES) }));
    assert.deepEqual((await new WorkReader().read(s.transcript, NOW)).agents, []);
    writeFileSync(a.meta, metaOf());
    assert.equal((await new WorkReader().read(s.transcript, NOW)).agents.length, 1);
  });

  it('reads the tokens of a transcript longer than FIRST_SCAN_BYTES from its last FIRST_SCAN_BYTES, in chunks', async (t) => {
    const s = session(t);
    const a = s.agentFile('long');
    const reply = (id: string, n: number) => line({ type: 'assistant', message: { id, usage: { output_tokens: n } } });
    const filler = `${'f'.repeat(1023)}\n`.repeat(Math.ceil((FIRST_SCAN_BYTES + CHUNK_BYTES) / 1024));
    writeFileSync(a.file, line({ type: 'user', timestamp: '2026-11-16T08:00:00.000Z' }) + reply('old', 5000) + filler + reply('new1', 40) + reply('new2', 2));
    a.touch();
    writeFileSync(a.meta, metaOf());
    const started = Date.now();
    const [agent] = (await new WorkReader().read(s.transcript, NOW)).agents;
    assert.equal(agent?.tokens, 42, 'the reply before the last FIRST_SCAN_BYTES is not counted');
    assert.equal(agent?.startedAt, Date.parse('2026-11-16T08:00:00.000Z'), 'the start comes from the head of the file');
    assert.ok(Date.now() - started < 5000);
  });

  it('reads a shell started within the last FIRST_SCAN_BYTES of a longer transcript, and not one before them', async (t) => {
    const s = session(t);
    const filler = `${'f'.repeat(1023)}\n`.repeat(Math.ceil(FIRST_SCAN_BYTES / 1024) + 64);
    writeFileSync(s.transcript, start('toolu_old', 'sleep 1') + result('toolu_old') + filler + start('toolu_new', 'sleep 2') + result('toolu_new'));
    assert.deepEqual((await new WorkReader().read(s.transcript, NOW)).shells.map((x) => x.command), ['sleep 2']);
  });

  it('keeps a multibyte character cut by the end of a chunk whole', async (t) => {
    const s = session(t);
    const entry = start('toolu_A', 'echo 😀😀😀');
    const inLine = Buffer.from(entry).indexOf(Buffer.from('😀'));
    const filler = `${'x'.repeat(CHUNK_BYTES - 3 - inLine)}\n`;
    writeFileSync(s.transcript, filler + entry + result('toolu_A'));
    assert.equal(Buffer.from(filler + entry).indexOf(Buffer.from('😀')), CHUNK_BYTES - 2, 'the first emoji starts 2 bytes before the chunk ends');
    assert.deepEqual((await new WorkReader().read(s.transcript, NOW)).shells.map((x) => x.command), ['echo 😀😀😀']);
  });

  it('does not follow a link: a symlinked subagent transcript, subagents folder or main transcript finds nothing', async (t) => {
    const s = session(t);
    const real = path.join(s.dir, 'real.jsonl');
    writeFileSync(real, line({ type: 'user', timestamp: '2026-11-16T08:30:00.000Z' }));
    const a = s.agentFile('link');
    symlinkSync(real, a.file);
    writeFileSync(a.meta, metaOf());
    assert.deepEqual((await new WorkReader().read(s.transcript, NOW)).agents, []);

    const other = scratch(t, 'limits-other-');
    mkdirSync(path.join(other, 'subagents'));
    writeFileSync(path.join(other, 'subagents', 'agent-z.meta.json'), metaOf());
    writeFileSync(path.join(other, 'subagents', 'agent-z.jsonl'), line({ type: 'user', timestamp: new Date(NOW).toISOString() }));
    const linkedDir = scratch(t, 'limits-linked-');
    const linkedTranscript = path.join(linkedDir, 's.jsonl');
    writeFileSync(linkedTranscript, '');
    mkdirSync(path.join(linkedDir, 's'));
    symlinkSync(path.join(other, 'subagents'), path.join(linkedDir, 's', 'subagents'));
    assert.deepEqual((await new WorkReader().read(linkedTranscript, NOW)).agents, [], 'a subagents folder that is a link');

    const shells = session(t);
    const realTranscript = path.join(shells.dir, 'real-transcript.jsonl');
    writeFileSync(realTranscript, start('toolu_A', 'sleep 9') + result('toolu_A'));
    const linkedMain = path.join(shells.dir, 'linked.jsonl');
    symlinkSync(realTranscript, linkedMain);
    assert.deepEqual((await new WorkReader().read(linkedMain, NOW)).shells, []);
  });
});

describe('WorkReader does not read again what cannot have changed', () => {
  it('does not open the meta file of a quiet subagent, however often it is polled, until its transcript is written to', async (t) => {
    const s = session(t);
    const a = s.agentFile('quiet', 3 * 60 * 60 * 1000);
    writeFileSync(a.file, line({ type: 'user', timestamp: '2026-11-16T05:00:00.000Z' }));
    a.touch();
    writeFileSync(a.meta, metaOf());
    const reader = new WorkReader();
    for (let i = 0; i < 3; i++) assert.deepEqual((await reader.read(s.transcript, NOW)).agents, []);
    assert.equal(reader.metaReads, 0);
    // Written to a moment ago, it runs again: its meta file is read, once per poll.
    const fresh = s.agentFile('quiet', 1000);
    fresh.touch();
    assert.equal((await reader.read(s.transcript, NOW)).agents.length, 1);
    assert.equal(reader.metaReads, 1);
  });

  it('does not open the meta file of a finished subagent again, and a link is not opened at all', async (t) => {
    const s = session(t);
    const a = s.agentFile('done');
    writeFileSync(a.file, line({ type: 'user', timestamp: '2026-11-16T08:30:00.000Z' }));
    a.touch();
    writeFileSync(a.meta, metaOf({ finished: true }));
    const reader = new WorkReader();
    assert.deepEqual((await reader.read(s.transcript, NOW)).agents, []);
    assert.equal(reader.metaReads, 1);
    writeFileSync(a.meta, metaOf());
    assert.deepEqual((await reader.read(s.transcript, NOW)).agents, [], 'a finished subagent stays finished');
    assert.equal(reader.metaReads, 1, 'its meta file was not opened a second time');
  });
});

describe('branchOf limits', () => {
  it('cuts a very long branch name and strips control characters from it', async (t) => {
    const dir = scratch(t, 'branch-long-');
    mkdirSync(path.join(dir, '.git'));
    writeFileSync(path.join(dir, '.git', 'HEAD'), `ref: refs/heads/${'b'.repeat(500)}\n`);
    const long = (await branchOf(dir))!;
    assert.ok(long.length <= MAX_BRANCH && long.endsWith('…'), long);
    writeFileSync(path.join(dir, '.git', 'HEAD'), 'ref: refs/heads/feat\u001b[31m/x\n');
    assert.equal(await branchOf(dir), 'feat [31m/x');
  });

  it('does not follow a gitdir pointer to a folder that is not git\'s own', async (t) => {
    const dir = scratch(t, 'branch-pointer-');
    const elsewhere = path.join(dir, 'elsewhere');
    mkdirSync(elsewhere);
    writeFileSync(path.join(elsewhere, 'HEAD'), 'ref: refs/heads/secret-looking\n');
    const tree = path.join(dir, 'tree');
    mkdirSync(tree);
    writeFileSync(path.join(tree, '.git'), `gitdir: ${elsewhere}\n`);
    assert.equal(await branchOf(tree), null);
  });
});
