// "Waiting on others" notes: what is accepted, what lapses, and the limits of each field.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { MAX_WAIT_MS, MAX_WAIT_TEXT, readWaits, waitProblem, writeWait } from '../src/waits.ts';
import { scratch } from './helpers.ts';

const NOW = 1_800_000_000_000;

describe('waitProblem', () => {
  it('allows a wait from 1 minute to exactly 7 days, in whole minutes', () => {
    assert.match(waitProblem('ci', 0) ?? '', /1 minute to 7 days/);
    assert.equal(waitProblem('ci', 1), null);
    assert.equal(waitProblem('ci', MAX_WAIT_MS / 60_000), null, 'exactly 7 days');
    assert.match(waitProblem('ci', MAX_WAIT_MS / 60_000 + 1) ?? '', /1 minute to 7 days/);
    assert.match(waitProblem('ci', 1.5) ?? '', /1 minute to 7 days/);
    assert.match(waitProblem('ci', '5') ?? '', /1 minute to 7 days/);
  });

  it('takes a text of exactly 200 characters and refuses 201', () => {
    assert.equal(waitProblem('x'.repeat(MAX_WAIT_TEXT), undefined), null);
    assert.match(waitProblem('x'.repeat(MAX_WAIT_TEXT + 1), undefined) ?? '', /under 200 characters/);
  });
});

describe('writeWait and readWaits', () => {
  it('refuses a session id that could name a path', async () => {
    const dir = scratch(null, 'waits');
    await assert.rejects(writeWait(dir, { sessionId: '../escape', what: 'ci', since: NOW, until: NOW + 60_000 }), /Not a session id/);
    assert.deepEqual(await readdir(dir), []);
  });

  it('keeps a note of exactly 200 characters, and drops one of 201 with its file', async () => {
    const dir = scratch(null, 'waits');
    await writeWait(dir, { sessionId: 'long-ok', what: 'x'.repeat(MAX_WAIT_TEXT), since: NOW, until: NOW + 60_000 });
    writeFileSync(path.join(dir, 'long-bad.json'), JSON.stringify({ sessionId: 'long-bad', what: 'x'.repeat(MAX_WAIT_TEXT + 1), since: NOW, until: NOW + 60_000 }));
    const notes = await readWaits(dir, NOW);
    assert.deepEqual([...notes.keys()], ['long-ok']);
    assert.deepEqual(await readdir(dir), ['long-ok.json'], 'the unreadable note is deleted');
  });

  it('drops a note that lapsed this very millisecond, and deletes its file', async () => {
    const dir = scratch(null, 'waits');
    await writeWait(dir, { sessionId: 'edge', what: 'ci', since: NOW - 60_000, until: NOW });
    assert.equal((await readWaits(dir, NOW)).size, 0);
    assert.deepEqual(await readdir(dir), []);
  });

  it('drops a note whose file name is not its session id', async () => {
    const dir = scratch(null, 'waits');
    writeFileSync(path.join(dir, 'other.json'), JSON.stringify({ sessionId: 'real', what: 'ci', since: NOW, until: NOW + 60_000 }));
    assert.equal((await readWaits(dir, NOW)).size, 0);
    assert.deepEqual(await readdir(dir), []);
  });
});
