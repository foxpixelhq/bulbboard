// What the transcript readers do at their edges. Each case closes a gap that
// scripts/mutation-check.ts found next to test/api-error-stop.test.ts and test/limit-hit.test.ts.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { TranscriptReader, apiErrorStop, latestCwd, latestReply, limitHit, projectFolder } from '../src/transcripts.ts';
import { scratch } from './helpers.ts';

const line = (entry: Record<string, unknown>) => `${JSON.stringify(entry)}\n`;
const reply = (extra: Record<string, unknown> = {}) =>
  line({
    type: 'assistant',
    timestamp: '2026-11-11T10:00:00.000Z',
    message: { model: 'claude-opus-5-5', usage: { input_tokens: 10, cache_read_input_tokens: 200, cache_creation_input_tokens: 3000 } },
    ...extra,
  });
const limitReply = (text: string | null) =>
  line({
    type: 'assistant',
    isApiErrorMessage: true,
    error: 'rate_limit',
    timestamp: '2026-11-11T10:00:00.000Z',
    message: { content: text === null ? [] : [{ type: 'text', text }] },
  });

describe('latestReply', () => {
  it('counts input, cache reads and cache writes, and skips a side chain after the main reply', () => {
    const text = reply() + reply({ isSidechain: true, message: { model: 'claude-haiku-5-5', usage: { input_tokens: 1 } } });
    const reading = latestReply(text);
    assert.equal(reading?.tokens, 3210);
    assert.equal(reading?.model, 'claude-opus-5-5');
  });
});

describe('limitHit and apiErrorStop', () => {
  it('cuts a long message at 200 characters and gives an empty one a text of its own', () => {
    assert.equal(limitHit(limitReply('x'.repeat(300)))?.text.length, 200);
    assert.equal(limitHit(limitReply(null))?.text, 'You hit the plan limit');
  });

  it('reports no API error when the last message is an ordinary reply', () => {
    const text = line({ type: 'assistant', isApiErrorMessage: true, error: 'server_error', message: { content: 'API Error' } }) + reply();
    assert.equal(apiErrorStop(text), null, 'a later reply means the session moved on');
  });
});

describe('projectFolder', () => {
  it('turns every character that is not a letter or digit into a dash', () => {
    assert.equal(projectFolder('/Users/ada/my_project 2.0'), '-Users-ada-my-project-2-0');
  });
});

describe('TranscriptReader', () => {
  const home = () => scratch(null, 'transcripts');

  it('finds a transcript in another project folder than the one its cwd names', async () => {
    const dir = home();
    mkdirSync(path.join(dir, 'some-other-folder'));
    writeFileSync(path.join(dir, 'some-other-folder', 'sid-1.jsonl'), reply());
    const reading = await new TranscriptReader(dir).read('sid-1', '/where/it/does/not/live');
    assert.equal(reading.context?.tokens, 3210);
  });

  it('reads the file again when only its size changed', async () => {
    const dir = home();
    const folder = path.join(dir, projectFolder('/work/api'));
    mkdirSync(folder);
    const file = path.join(folder, 'sid-2.jsonl');
    writeFileSync(file, reply());
    // Whole seconds, so the same time is written back exactly: a Date keeps only milliseconds of what the disk stores.
    utimesSync(file, 1_700_000_000, 1_700_000_000);
    const reader = new TranscriptReader(dir);
    assert.equal((await reader.read('sid-2', '/work/api')).context?.tokens, 3210);
    appendFileSync(file, reply({ message: { model: 'claude-opus-5-5', usage: { input_tokens: 77 } } }));
    utimesSync(file, 1_700_000_000, 1_700_000_000);
    assert.equal((await reader.read('sid-2', '/work/api')).context?.tokens, 77, 'a new reply with the same mtime is still read');
  });

  // A worker's hours of tool results (images among them) can leave no reply in the last 512 KB; the conversation is
  // still there, so wake and model (hasConversation) must find it: one reading of a 10 MB transcript, as a worker had.
  it('finds the latest reply further up than the last 512 KB, and none in a transcript that holds none', async () => {
    const filler = (kb: number) => line({ type: 'user', message: { content: 'ż'.repeat(500 * kb) } }); // 1 KB a line, two bytes a letter
    const image = line({ type: 'user', message: { content: [{ type: 'tool_result', content: 'A'.repeat(3 * 1024 * 1024) }] } });
    const older = reply({ message: { model: 'claude-opus-5-5', usage: { input_tokens: 5 } } });
    const newer = reply({ message: { model: 'claude-opus-5-5', usage: { input_tokens: 77 } } });
    const cases: Array<[string, string, number | undefined]> = [
      ['a reply, then 700 KB of lines', reply() + filler(1).repeat(700), 3210],
      ['two replies far up: the later one', older + newer + filler(1).repeat(700), 77],
      ['a reply, then a 3 MB line and more lines: one line fills several chunks', reply() + image + filler(1).repeat(600), 3210],
      ['a reply, then 3 MB of one line, nothing after it', reply() + image, 3210],
      ['a reply as the very first line of a long file', newer + filler(1).repeat(1300), 77],
      ['no reply at all', filler(1).repeat(700) + image, undefined],
    ];
    for (const [name, text, tokens] of cases) {
      const dir = home();
      const folder = path.join(dir, projectFolder('/work/big'));
      mkdirSync(folder);
      writeFileSync(path.join(folder, 'sid-3.jsonl'), text);
      const reading = await new TranscriptReader(dir).read('sid-3', '/work/big');
      assert.equal(reading.context?.tokens, tokens, name);
    }
  });

  it('keeps that reply while the file grows past the tail, and takes a newer one as soon as it is written', async () => {
    const dir = home();
    const folder = path.join(dir, projectFolder('/work/grows'));
    mkdirSync(folder);
    const file = path.join(folder, 'sid-4.jsonl');
    const filler = line({ type: 'user', message: { content: 'x'.repeat(1000) } });
    writeFileSync(file, reply() + filler.repeat(700));
    const reader = new TranscriptReader(dir);
    assert.equal((await reader.read('sid-4', '/work/grows')).context?.tokens, 3210);
    // More than a whole tail since the last read: the lines between were never read, so the reader looks up again.
    appendFileSync(file, filler.repeat(1200));
    assert.equal((await reader.read('sid-4', '/work/grows')).context?.tokens, 3210, 'nothing replied since');
    appendFileSync(file, filler.repeat(10));
    assert.equal((await reader.read('sid-4', '/work/grows')).context?.tokens, 3210, 'a small growth reuses what it found');
    appendFileSync(file, reply({ message: { model: 'claude-opus-5-5', usage: { input_tokens: 9 } } }) + filler.repeat(5));
    assert.equal((await reader.read('sid-4', '/work/grows')).context?.tokens, 9, 'a reply in the tail wins');
    // A reply written in the stretch between two reads, then more than a tail of lines after it: it is still the latest.
    appendFileSync(file, reply({ message: { model: 'claude-opus-5-5', usage: { input_tokens: 4 } } }) + filler.repeat(1200));
    assert.equal((await reader.read('sid-4', '/work/grows')).context?.tokens, 4, 'a reply in the unread stretch is found');
  });

  it('reads the folder a session worked in from the last cwd its lines carry', async () => {
    const dir = home();
    const folder = path.join(dir, projectFolder('/work/app'));
    mkdirSync(folder);
    const wt = '/work/app/.claude/worktrees/probe';
    writeFileSync(path.join(folder, 'sid-5.jsonl'), line({ type: 'user', cwd: '/work/app', message: { content: 'go' } }) + line({ type: 'user', cwd: wt, message: { content: 'next' } }) + line({ type: 'user', cwd: '/elsewhere', isSidechain: true, message: { content: 'sub' } }));
    assert.equal((await new TranscriptReader(dir).read('sid-5', '/work/app')).cwd, wt, 'a subagent line does not move it');
    assert.equal(latestCwd(line({ type: 'user', message: { content: 'no cwd' } })), null);
  });
});
