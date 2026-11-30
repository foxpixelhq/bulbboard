// The page and the demo run the register's age-out from public/decision-order.js, the server from
// src/decisions.ts (`agedOut`, `recency`): the page cannot import the server's TypeScript. This holds the
// two to one rule: both choose the same decisions, in the same order, on the same registers.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { type Decision, RECENT_KEPT, WAITING_KEPT, agedOut, recency } from '../src/decisions.ts';
// @ts-expect-error: plain JavaScript served to the page, without types.
import { agedOut as pageAgedOut, decisionRecency, newestFirst } from '../public/decision-order.js';

type Ranked = Pick<Decision, 'id' | 'createdAt' | 'confirmedAt' | 'restoredAt'>;

/** A made-up register of unpinned decisions in force: mostly distinct times, some ties, some waiting, some restored. */
function register(seed: number, size: number): Ranked[] {
  let x = seed;
  const next = () => (x = (x * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648;
  return Array.from({ length: size }, (_, i) => {
    const createdAt = 1000 + Math.floor(next() * 60);
    const confirmed = next() < 0.5 ? null : createdAt + Math.floor(next() * 40);
    const restoredAt = next() < 0.2 ? 1000 + Math.floor(next() * 120) : null;
    return { id: `d${i + 1}`, createdAt, confirmedAt: confirmed, restoredAt };
  });
}

describe('the page and the server age out the same decisions', () => {
  const bounds = { recentKept: RECENT_KEPT, waitingKept: WAITING_KEPT };

  it('the same recency and the same order, ties broken by the higher id', () => {
    for (let seed = 1; seed <= 50; seed++) {
      const list = register(seed, 30);
      assert.deepEqual(list.map(decisionRecency), list.map(recency), `seed ${seed}`);
      const server = [...list].sort((a, b) => recency(b) - recency(a) || Number(b.id.slice(1)) - Number(a.id.slice(1)));
      assert.deepEqual([...list].sort(newestFirst).map((d) => d.id), server.map((d) => d.id), `seed ${seed}`);
    }
  });

  it('the same aged-out decisions, oldest first, at every size around the bound', () => {
    let aged = 0;
    for (let seed = 1; seed <= 200; seed++) {
      const list = register(seed, RECENT_KEPT - 2 + (seed % 30));
      const server = agedOut(list).map((d) => d.id);
      assert.deepEqual(pageAgedOut(list, bounds).map((d: Ranked) => d.id), server, `seed ${seed}, ${list.length} decisions`);
      aged += server.length;
    }
    assert.ok(aged > 0, 'some registers were past the bound');
  });

  it('a register full of waiting decisions, and one with none, agree too', () => {
    const all = (waiting: boolean) => Array.from({ length: RECENT_KEPT + 12 }, (_, i) => ({ id: `d${i + 1}`, createdAt: 1000 + i, confirmedAt: waiting ? null : 1000 + i, restoredAt: null }));
    for (const waiting of [true, false]) {
      assert.deepEqual(pageAgedOut(all(waiting), bounds).map((d: Ranked) => d.id), agedOut(all(waiting)).map((d) => d.id));
    }
  });
});
