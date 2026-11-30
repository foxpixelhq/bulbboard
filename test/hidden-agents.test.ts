// Names the Agents section hides: names that transcripts used and no file defines (src/hiddenAgents.ts).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { HiddenAgentNames } from '../src/hiddenAgents.ts';
import { lateWrite, scratch } from './helpers.ts';

describe('HiddenAgentNames', () => {
  it('hides and shows names per kind, and keeps them across a restart', async () => {
    const file = path.join(scratch(null, 'hidden-agents'), 'hidden-agents.json');
    const store = await HiddenAgentNames.load(file);
    assert.deepEqual(store.list(), { agents: [], skills: [] });
    assert.deepEqual(await store.hide('agents', ['seat-b', 'council-x', 'seat-b']), { ok: true, added: 2 });
    assert.deepEqual(await store.hide('skills', ['old-skill']), { ok: true, added: 1 });
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { agents: ['council-x', 'seat-b'], skills: ['old-skill'] });
    assert.deepEqual((await HiddenAgentNames.load(file)).list(), { agents: ['council-x', 'seat-b'], skills: ['old-skill'] });
    assert.equal(store.has('agents', 'seat-b'), true);
    assert.equal(store.has('skills', 'seat-b'), false, 'a name is hidden per kind');
    assert.equal(await store.show('agents', ['seat-b']), 1);
    assert.equal(await store.show('agents', ['seat-b']), 0, 'one that is not hidden is no error, and not counted');
    assert.deepEqual((await HiddenAgentNames.load(file)).list(), { agents: ['council-x'], skills: ['old-skill'] });
  });

  it('shows every name of a kind at once when none is named', async () => {
    const file = path.join(scratch(null, 'hidden-agents'), 'hidden-agents.json');
    const store = await HiddenAgentNames.load(file);
    await store.hide('agents', ['a', 'b']);
    await store.hide('skills', ['s']);
    assert.equal(await store.show('agents'), 2);
    assert.deepEqual(store.list(), { agents: [], skills: ['s'] });
  });

  it('keeps both of two hides at once', async () => {
    const file = path.join(scratch(null, 'hidden-agents'), 'hidden-agents.json');
    const { write, holdNext } = lateWrite();
    const store = await HiddenAgentNames.load(file, write);
    holdNext();
    await Promise.all([store.hide('agents', ['a']), store.hide('agents', ['b'])]);
    assert.deepEqual((await HiddenAgentNames.load(file)).list().agents, ['a', 'b']);
  });

  it('refuses what is no usable name or kind, and drops such entries from the file', async () => {
    const dir = scratch(null, 'hidden-agents');
    const store = await HiddenAgentNames.load(path.join(dir, 'hidden-agents.json'));
    for (const bad of ['', 'two words', 'a/b', 'a\\b', 'a\nb', 'x'.repeat(101), 42, null]) {
      assert.ok('error' in (await store.hide('agents', [bad])), String(bad));
    }
    assert.ok('error' in (await store.hide('plugins' as never, ['a'])), 'only agents and skills');
    assert.ok('error' in (await store.hide('agents', 'a' as never)), 'a list of names');
    assert.deepEqual(store.list(), { agents: [], skills: [] }, 'one bad name in a list hides none of it');
    assert.ok('error' in (await store.hide('agents', ['ok', 'bad name'])));
    assert.deepEqual(store.list().agents, []);
    const file = path.join(dir, 'edited.json');
    writeFileSync(file, JSON.stringify({ agents: ['good', 'bad name', 7], skills: 'nope', other: ['x'] }));
    assert.deepEqual((await HiddenAgentNames.load(file)).list(), { agents: ['good'], skills: [] });
    writeFileSync(file, 'not json');
    assert.deepEqual((await HiddenAgentNames.load(file)).list(), { agents: [], skills: [] });
  });

  it('holds at most 500 names per kind: a longer file is cut, and more are refused', async () => {
    const file = path.join(scratch(null, 'hidden-agents'), 'hidden-agents.json');
    const names = Array.from({ length: 501 }, (_, i) => `n-${String(i).padStart(3, '0')}`);
    writeFileSync(file, JSON.stringify({ agents: names }));
    const store = await HiddenAgentNames.load(file);
    assert.equal(store.list().agents.length, 500);
    assert.ok('error' in (await store.hide('agents', ['one-more'])));
    assert.deepEqual(await store.hide('agents', [names[0]!]), { ok: true, added: 0 }, 'one that is hidden already is no error');
    assert.deepEqual(await store.hide('skills', ['fine']), { ok: true, added: 1 }, 'skills have a list of their own');
  });

  it('leaves the list as it was when a save fails, so what is shown is what the disk holds', async () => {
    const file = path.join(scratch(null, 'hidden-agents'), 'hidden-agents.json');
    let fail = false;
    const store = await HiddenAgentNames.load(file, async (f, text) => {
      if (fail) throw new Error('disk full');
      writeFileSync(f, text);
    });
    await store.hide('agents', ['keep']);
    fail = true;
    await assert.rejects(store.hide('agents', ['lost', 'keep']), /disk full/);
    assert.deepEqual(store.list().agents, ['keep'], 'the failed hide is undone in memory');
    fail = false;
    await store.hide('agents', ['b']);
    fail = true;
    await assert.rejects(store.show('agents', ['keep']), /disk full/);
    await assert.rejects(store.show('agents'), /disk full/);
    assert.deepEqual(store.list().agents, ['b', 'keep'], 'a failed show is undone too');
    assert.deepEqual((await HiddenAgentNames.load(file)).list().agents, ['b', 'keep'], 'and memory matches the file');
  });
});
