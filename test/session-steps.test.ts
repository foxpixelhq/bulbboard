// A session's own steps (src/sessionSteps.ts): the files Claude Code keeps in ~/.claude/tasks/<session
// id>/ while a session works, read for the line under a task card and never written. Every folder here
// is a fixture in a scratch folder; nothing reads the real ~/.claude.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { MAX_STEP_BYTES, parseStep, readSteps } from '../src/sessionSteps.ts';

const step = (id: string, status: string, subject: string, extra: Record<string, unknown> = {}) => JSON.stringify({ id, subject, description: '', status, blocks: [], blockedBy: [], ...extra });

describe('a session’s steps', () => {
  let dir = '';
  before(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'bulbboard-steps-'));
  });
  after(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  async function folder(sessionId: string, files: Record<string, string>): Promise<string> {
    const at = path.join(dir, sessionId);
    await mkdir(at, { recursive: true });
    for (const [name, text] of Object.entries(files)) await writeFile(path.join(at, name), text);
    return at;
  }

  it('counts done of all and names the step in progress, as Claude Code words it while it runs', async () => {
    await folder('s1', {
      '.lock': '',
      '.highwatermark': '7',
      '1.json': step('1', 'completed', 'Read the code'),
      '2.json': step('2', 'completed', 'Write the plan'),
      '10.json': step('10', 'pending', 'Ship it'),
      '3.json': step('3', 'in_progress', 'Write the tests', { activeForm: 'Writing the tests' }),
      '4.json': step('4', 'pending', 'Make them pass'),
    });
    assert.deepEqual(await readSteps(dir, 's1'), { done: 2, total: 5, current: 'Writing the tests' });
  });

  it('is nothing for a session that keeps no list: no folder, or only its lock and high-water mark', async () => {
    assert.equal(await readSteps(dir, 'no-such-session'), null);
    await folder('s2', { '.lock': '', '.highwatermark': '3' });
    assert.equal(await readSteps(dir, 's2'), null);
  });

  it('says only the count when no step is in progress, and the subject when there is no active form', async () => {
    await folder('s3', { '1.json': step('1', 'completed', 'One'), '2.json': step('2', 'pending', 'Two') });
    assert.deepEqual(await readSteps(dir, 's3'), { done: 1, total: 2, current: null });
    await folder('s4', { '1.json': step('1', 'in_progress', 'Fix the loop') });
    assert.deepEqual(await readSteps(dir, 's4'), { done: 0, total: 1, current: 'Fix the loop' });
  });

  it('skips what is not a step: broken JSON, another status, another file, one too large, a folder', async () => {
    const at = await folder('s5', {
      '1.json': step('1', 'completed', 'Kept'),
      '2.json': '{ not json',
      '3.json': step('3', 'deleted', 'Gone'),
      '4.json': JSON.stringify({ id: '4', status: 'pending' }),
      'notes.txt': 'not a step',
      '5.json': step('5', 'pending', 'x'.repeat(MAX_STEP_BYTES)),
    });
    await mkdir(path.join(at, '6.json'));
    assert.deepEqual(await readSteps(dir, 's5'), { done: 1, total: 1, current: null });
  });

  it('keeps the text as text: one line, no control characters, cut short; markup stays as written', () => {
    assert.equal(parseStep(step('1', 'in_progress', 'x', { activeForm: 'Line one\nline two\u0007\t  end' }))!.words, 'Line one line two end');
    assert.equal(parseStep(step('1', 'in_progress', '<img src=x onerror=alert(1)>'))!.words, '<img src=x onerror=alert(1)>');
    const long = parseStep(step('1', 'pending', 'word '.repeat(60)))!.words;
    assert.ok(long.length <= 120 && long.endsWith('…'), long);
  });

  it('never leaves the tasks folder for a session id that is no folder name, and never writes', async () => {
    await folder('s6', { '1.json': step('1', 'completed', 'One') });
    assert.equal(await readSteps(path.join(dir, 's6'), '..'), null);
    assert.equal(await readSteps(dir, '../s6'), null);
    assert.equal(await readSteps(dir, 's6/..'), null);
    assert.equal(await readSteps(path.join(dir, 's6', 'x'), '..'), null, 'not the folder above, which has steps');
    const before = (await stat(path.join(dir, 's6', '1.json'))).mtimeMs;
    await readSteps(dir, 's6');
    assert.deepEqual(await readdir(path.join(dir, 's6')), ['1.json']);
    assert.equal((await stat(path.join(dir, 's6', '1.json'))).mtimeMs, before);
  });
});
