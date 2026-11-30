import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { serial, serialPer } from '../src/serial.ts';

/** A promise the test settles itself. */
function deferred() {
  let resolve!: () => void;
  let reject!: (err: Error) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

describe('serial', () => {
  it('starts each piece of work only after the one before it has settled, in the order given', async () => {
    const queue = serial();
    const events: string[] = [];
    const first = deferred();
    const a = queue(async () => {
      events.push('a starts');
      await first.promise;
      events.push('a ends');
      return 'a';
    });
    const b = queue(async () => {
      events.push('b starts');
      return 'b';
    });
    await turn();
    assert.deepEqual(events, ['a starts'], 'b waits while a runs');
    first.resolve();
    assert.deepEqual(await Promise.all([a, b]), ['a', 'b']);
    assert.deepEqual(events, ['a starts', 'a ends', 'b starts']);
  });

  it('gives a failure to its own caller and goes on with the next piece', async () => {
    const queue = serial();
    const failed = queue(async () => {
      throw new Error('disk full');
    });
    const next = queue(async () => 'saved');
    await assert.rejects(failed, /disk full/);
    assert.equal(await next, 'saved');
  });
});

describe('serialPer', () => {
  it('queues work under the same key and lets other keys run at once', async () => {
    const queue = serialPer<string>();
    const events: string[] = [];
    const held = deferred();
    const one = queue('conversation-1', async () => {
      events.push('1a starts');
      await held.promise;
      events.push('1a ends');
    });
    const again = queue('conversation-1', async () => void events.push('1b starts'));
    const other = queue('conversation-2', async () => void events.push('2 starts'));
    await other;
    assert.deepEqual(events, ['1a starts', '2 starts'], 'another key does not wait');
    held.resolve();
    await Promise.all([one, again]);
    assert.deepEqual(events, ['1a starts', '2 starts', '1a ends', '1b starts']);
  });

  it('goes on under a key after a failure there', async () => {
    const queue = serialPer<string>();
    const failed = queue('k', async () => {
      throw new Error('no');
    });
    await assert.rejects(failed, /no/);
    assert.equal(await queue('k', async () => 'next'), 'next');
  });
});
