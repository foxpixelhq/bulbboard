import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { HiddenRepos } from '../src/hidden.ts';
import { demoState } from '../src/demo.ts';
import { lateWrite, scratch } from './helpers.ts';


describe('HiddenRepos', () => {
  it('hides and shows repos by full path, and keeps them across a restart', async () => {
    const file = path.join(scratch(null, 'hidden'), 'hidden.json');
    const store = await HiddenRepos.load(file);
    assert.deepEqual(store.list(), []);
    assert.deepEqual(await store.hide('/code/web'), { ok: true });
    assert.deepEqual(await store.hide('/code/api'), { ok: true });
    assert.deepEqual(await store.hide('/code/api'), { ok: true });
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { repos: ['/code/api', '/code/web'] });
    assert.deepEqual((await HiddenRepos.load(file)).list(), ['/code/api', '/code/web']);
    assert.equal(await store.show('/code/api'), true);
    assert.equal(await store.show('/code/api'), false);
    assert.deepEqual((await HiddenRepos.load(file)).list(), ['/code/web']);
  });

  it('keeps both of two repos hidden at once', async () => {
    const file = path.join(scratch(null, 'hidden'), 'hidden.json');
    const { write, holdNext } = lateWrite();
    const store = await HiddenRepos.load(file, write);
    holdNext();
    await Promise.all([store.hide('/code/web'), store.hide('/code/api')]);
    assert.deepEqual((await HiddenRepos.load(file)).list(), ['/code/api', '/code/web']);
  });

  it('holds at most 500 repos: a longer file is cut, and one more is refused', async () => {
    const file = path.join(scratch(null, 'hidden'), 'hidden.json');
    const paths = Array.from({ length: 501 }, (_, i) => `/code/repo-${String(i).padStart(3, '0')}`);
    writeFileSync(file, JSON.stringify({ repos: paths }));
    const store = await HiddenRepos.load(file);
    assert.equal(store.list().length, 500);
    assert.ok('error' in (await store.hide('/code/one-more')));
    assert.deepEqual(await store.hide(paths[0]), { ok: true }, 'one that is hidden already is no error');
    assert.equal(store.list().length, 500);
  });

  it('takes the 500th repo', async () => {
    const file = path.join(scratch(null, 'hidden'), 'hidden.json');
    writeFileSync(file, JSON.stringify({ repos: Array.from({ length: 499 }, (_, i) => `/code/repo-${i}`) }));
    const store = await HiddenRepos.load(file);
    assert.deepEqual(await store.hide('/code/last'), { ok: true });
    assert.equal(store.list().length, 500);
  });

  it('refuses what is not a full path, and drops such entries from the file', async () => {
    const dir = scratch(null, 'hidden');
    const store = await HiddenRepos.load(path.join(dir, 'hidden.json'));
    for (const bad of ['', 'web', '~/code/web', `/code/${'x'.repeat(400)}`, '/code/a\nb', 42, null]) {
      assert.ok('error' in (await store.hide(bad)), String(bad));
    }
    const file = path.join(dir, 'edited.json');
    writeFileSync(file, JSON.stringify({ repos: ['/code/web', 'web', 7, '/code/web'] }));
    assert.deepEqual((await HiddenRepos.load(file)).list(), ['/code/web']);
    writeFileSync(file, 'not json');
    assert.deepEqual((await HiddenRepos.load(file)).list(), []);
  });
});

describe('hidden repos in the state', () => {
  it('marks hidden repos and nothing else; the page decides what to leave out', () => {
    const demo = demoState(Date.UTC(2026, 9, 30, 15));
    assert.deepEqual(demo.repos.filter((r) => r.hidden).map((r) => r.name), ['cli-tools']);
    assert.equal(demo.repos.length, 10, 'a hidden repo is still in the state');
  });
});
