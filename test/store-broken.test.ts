// A tasks, decisions or ideas file that is there and cannot be read stops the start instead of loading empty
// (src/storeFile.ts, the rule of test/guardrails.test.ts): an empty list would be saved at the next change and
// the real list lost. A file that is not there starts empty, as on a first start. Saves go to an in-memory Write.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DecisionStore } from '../src/decisions.ts';
import { IdeaStore } from '../src/ideas.ts';
import { StoreFileError } from '../src/storeFile.ts';
import type { Write } from '../src/store.ts';
import { TaskStore } from '../src/tasks.ts';
import { connect } from 'node:net';
import { scratch, startRefused } from './helpers.ts';

type Loader = (file: string, write: Write) => Promise<{ list(): unknown[] }>;
const STORES: Array<{ name: string; file: string; key: string; what: string; load: Loader }> = [
  { name: 'tasks', file: 'worklist.json', key: 'tasks', what: 'tasks', load: (f, write) => TaskStore.load(f, { write }) },
  { name: 'decisions', file: 'decisions.json', key: 'items', what: 'decisions', load: (f, write) => DecisionStore.load(f, { write }) },
  { name: 'ideas', file: 'ideas.json', key: 'ideas', what: 'ideas', load: (f, write) => IdeaStore.load(f, { write }) },
];

for (const store of STORES) {
  describe(`the ${store.name} file that cannot be read`, () => {
    const GOOD = JSON.stringify({ [store.key]: [], next: 1, nextId: 1 });
    const CUT = `{"${store.key}": [{"id": "x1", "titl`;
    /** A folder with the file as `text` (a directory when null) and every save recorded. */
    function folder(t: { after(fn: () => void): void }, text: string | null) {
      const dir = scratch(t, `${store.name}-broken`);
      const file = path.join(dir, store.file);
      if (text === null) mkdirSync(file);
      else writeFileSync(file, text);
      const saves: string[] = [];
      const write: Write = async (target) => void saves.push(target);
      return { dir, file, saves, load: () => store.load(file, write) };
    }

    for (const [what, text, why] of [
      ['cut off in the middle', CUT, /JSON|Unexpected|end of/i],
      ['not JSON at all', 'this is not json\n', /JSON|Unexpected/i],
      ['empty', '', /JSON|Unexpected|end of/i],
      ['JSON without its list', '{"other": []}\n', new RegExp(`without a "${store.key}" list`)],
      ['a folder where the file should be', null, /EISDIR|directory/i],
    ] as const) {
      it(`${what}: load refuses, says why, and saves nothing`, async (t) => {
        const f = folder(t, text);
        await assert.rejects(f.load(), (err: unknown) => {
          assert.ok(err instanceof StoreFileError);
          assert.ok(err.message.includes(f.file), err.message);
          assert.ok(err.message.includes(`list of ${store.what}`), err.message);
          assert.match(err.message, why);
          assert.match(err.message, /did not start, and nothing was written over it/);
          return true;
        });
        assert.deepEqual(f.saves, [], 'no save at all');
        if (text !== null) assert.equal(readFileSync(f.file, 'utf8'), text, 'the file is as it was');
      });
    }

    it('a file that is not there starts an empty list, and a readable one loads', async (t) => {
      const dir = scratch(t, `${store.name}-fresh`);
      const file = path.join(dir, store.file);
      assert.deepEqual((await store.load(file, async () => {})).list(), []);
      writeFileSync(file, GOOD);
      assert.deepEqual((await store.load(file, async () => {})).list(), []);
    });

    it('the server does not start over it: it says why on stderr, exits 1, and leaves the file as it was', { timeout: 60_000 }, async (t) => {
      const home = scratch(t, `${store.name}-broken-server`);
      const dir = path.join(home, '.config', 'bulbboard');
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, store.file), CUT);
      writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ adaptToMac: 'off' }));
      const refused = await startRefused({ PATH: '/usr/bin:/bin', HOME: home, BULBBOARD_HOME: dir, BULBBOARD_TOKEN: 'store-broken-token-0123456789', BULBBOARD_ROOTS: path.join(home, 'code') });
      assert.match(refused.message, new RegExp(`exited with 1 before it was running:\\n[\\s\\S]*cannot be read as the list of ${store.what}[\\s\\S]*nothing was written over it`));
      assert.equal(readFileSync(path.join(dir, store.file), 'utf8'), CUT);
    });
  });
}

// A server that starts when the test expected a refusal used to stay running after the assertion failed, and a live
// child keeps `node --test` from ever ending: the file hung at 0% CPU for over an hour. startRefused stops it.
describe('startRefused', () => {
  const listening = (port: number) =>
    new Promise<boolean>((resolve) => {
      const socket = connect(port, '127.0.0.1');
      socket.once('connect', () => (socket.destroy(), resolve(true)));
      socket.once('error', () => resolve(false));
    });

  it('stops a server that started after all, and fails saying so with what it printed', { timeout: 60_000 }, async (t) => {
    const home = scratch(t, 'start-refused');
    const dir = path.join(home, '.config', 'bulbboard');
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ adaptToMac: 'off' }));
    let port = 0;
    await assert.rejects(startRefused({ PATH: '/usr/bin:/bin', HOME: home, BULBBOARD_HOME: dir, BULBBOARD_TOKEN: 'start-refused-token-0123456789', BULBBOARD_ROOTS: path.join(home, 'code') }), (err: Error) => {
      assert.match(err.message, /started on port \d+, but the start should have been refused[\s\S]*Bulbboard is running\./);
      port = Number(/port (\d+)/.exec(err.message)![1]);
      return true;
    });
    assert.equal(await listening(port), false, 'the server it started is gone, not left running');
  });
});
