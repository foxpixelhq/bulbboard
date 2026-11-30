// The register keeps the newest RECENT_KEPT unpinned decisions in force, confirmed or not, and every one the
// person pinned (src/decisions.ts): the one age-out, which never refuses, the pin, why a decision was retired,
// Restore at the bound, Clear unpinned and Confirm all with their Undo. Every file is in a scratch folder.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type Changed, type Decision, type DecisionError, DecisionStore, MAX_ACTIVE, MAX_KEPT, MAX_PINNED, RECENT_KEPT, WAITING_KEPT } from '../src/decisions.ts';

describe('the decision register keeps the newest and what the person pinned', () => {
  let dir = '';
  let n = 0;
  const fresh = () => path.join(dir, `decisions-${++n}.json`);
  before(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'bulbboard-decisions-age-'));
  });
  after(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const ok = (r: Changed | DecisionError): Changed => {
    assert.ok(!('error' in r), JSON.stringify(r));
    return r as Changed;
  };
  const refused = (r: unknown): string => {
    assert.ok(typeof r === 'object' && r !== null && 'error' in r, `expected a refusal: ${JSON.stringify(r)}`);
    return (r as DecisionError).error;
  };
  /** A store whose clock moves one tick per call, and a write counter. */
  const store = async (file = fresh()) => {
    let tick = 1000;
    const writes: string[] = [];
    const s = await DecisionStore.load(file, { now: () => (tick += 10), write: async (f, text) => void writes.push(text) });
    return { s, writes };
  };
  /** Adds a decision the person wrote (confirmed at once). */
  const confirmed = (s: DecisionStore, text: string) => s.add({ text, quote: null, repo: null, by: 'Ada', confirmed: true }).then(ok);
  /** Adds one the orchestrator wrote: it waits for Confirm. */
  const waiting = (s: DecisionStore, text: string) => s.add({ text, quote: null, repo: null, by: 'the orchestrator' }).then(ok);
  const ids = (list: Decision[]) => list.map((d) => d.id);
  /** The decisions Undo restored. */
  const restored = (r: { restored: Decision[]; left: number } | DecisionError): Decision[] => {
    assert.ok(!('error' in r), JSON.stringify(r));
    return r.restored;
  };

  it('loads a file from before pinning and reasons unchanged, with defaults', async () => {
    const file = fresh();
    const old = {
      next: 5,
      items: [
        { id: 'd1', text: 'Up to 4 workers', quote: 'up to 4', repo: null, by: 'the orchestrator', createdAt: 100, editedAt: null, retiredAt: 300, confirmedAt: 100, confirmedBy: 'page', quoteAt: null, replaces: null, replacedBy: 'd2' },
        { id: 'd2', text: 'Up to 6 workers', quote: null, repo: 'app', by: 'Ada', createdAt: 200, editedAt: 250, retiredAt: null, confirmedAt: 200, confirmedBy: 'page', quoteAt: null, replaces: 'd1', replacedBy: null },
        { id: 'd3', text: 'Waits', quote: null, repo: null, by: 'the orchestrator', createdAt: 210, editedAt: null, retiredAt: null, confirmedAt: null, confirmedBy: null, quoteAt: null, replaces: null, replacedBy: null },
        { id: 'd4', text: 'Dropped by hand', quote: null, repo: null, by: 'Ada', createdAt: 220, editedAt: null, retiredAt: 400, confirmedAt: 220, confirmedBy: 'page', quoteAt: null, replaces: null, replacedBy: null },
      ],
    };
    await writeFile(file, JSON.stringify(old));
    const s = await DecisionStore.load(file, { now: () => 500 });
    assert.deepEqual(
      s.list().map((d) => [d.id, d.pinned, d.retiredAt, d.retiredReason, d.retiredBatch, d.restoredAt]),
      [['d1', false, 300, 'replaced', null, null], ['d2', false, null, null, null, null], ['d3', false, null, null, null, null], ['d4', false, 400, 'manual', null, null]],
    );
    // What was there is as it was: the text, the quote, the dates and who confirmed it.
    assert.deepEqual(s.list().map((d) => [d.text, d.quote, d.createdAt, d.editedAt, d.confirmedAt, d.by]), old.items.map((d) => [d.text, d.quote, d.createdAt, d.editedAt, d.confirmedAt, d.by]));
    assert.deepEqual(ids(s.active()), ['d2', 'd3']);
    // The next write keeps all of it and gives out the next id.
    assert.equal((await confirmed(s, 'new')).id, 'd5');
    assert.deepEqual(ids(s.active()), ['d2', 'd3', 'd5']);
  });

  it('a new decision ages out the oldest unpinned ones past the newest RECENT_KEPT, with the reason and the batch', async () => {
    const { s } = await store();
    for (let i = 1; i <= RECENT_KEPT; i++) assert.deepEqual((await confirmed(s, `order ${i}`)).aged, []);
    assert.equal(s.active().length, RECENT_KEPT);
    const next = await confirmed(s, 'one more');
    assert.deepEqual(ids(next.aged), ['d1']);
    assert.equal(s.active().length, RECENT_KEPT);
    const [first] = s.list();
    assert.deepEqual([first!.retiredReason, first!.retiredBatch !== null, first!.retiredAt !== null], ['aged', true, true]);
    assert.equal(s.list().length, RECENT_KEPT + 1, 'it stays in the history');
    assert.ok(!ids(s.active()).includes('d1'));
  });

  it('a pinned decision never ages out; one waiting for a Confirm ages out by recency like the others', async () => {
    const { s } = await store();
    const old = await confirmed(s, 'worker cap');
    await waiting(s, 'waits for the person');
    ok(await s.setPinned(old.id, true));
    for (let i = 0; i < RECENT_KEPT + 5; i++) await confirmed(s, `order ${i}`);
    const live = s.active();
    assert.ok(ids(live).includes('d1'), 'the pinned one is still in force');
    assert.ok(!ids(live).includes('d2'), 'the waiting one is not exempt');
    assert.equal(live.filter((d) => !d.pinned).length, RECENT_KEPT);
    assert.deepEqual(s.list().filter((d) => d.retiredReason === 'aged').map((d) => d.id), ['d2', 'd3', 'd4', 'd5', 'd6', 'd7']);
    // It went to Retired still waiting: nothing confirmed it on the way.
    assert.deepEqual([s.list()[1]!.confirmedAt, s.list()[1]!.confirmedBy], [null, null]);
  });

  it('one confirmed late counts as decided then: it does not age out first for being written long ago', async () => {
    const { s } = await store();
    const early = await waiting(s, 'written early, confirmed late');
    for (let i = 0; i < RECENT_KEPT - 1; i++) await confirmed(s, `order ${i}`);
    const done = ok(await s.confirm(early.id));
    assert.deepEqual(ids(done.aged), [], 'a Confirm moves nothing in or out of force');
    const next = await confirmed(s, 'one more');
    assert.deepEqual(ids(next.aged), ['d2'], 'the oldest of the others goes, not the one just confirmed');
    assert.ok(ids(s.active()).includes(early.id));
  });

  it('waiting decisions past the newest WAITING_KEPT go before the person\'s confirmed ones: 40 waiting adds leave a confirmed one in force', async () => {
    const { s } = await store();
    const mine = await confirmed(s, 'mine, the oldest');
    for (let i = 1; i <= RECENT_KEPT; i++) await waiting(s, `waits ${i}`);
    assert.ok(ids(s.active()).includes(mine.id), 'the confirmed, unpinned one is still in force');
    assert.equal(s.active().filter((d) => !d.pinned).length, RECENT_KEPT);
    // The oldest waiting one went instead, still waiting.
    assert.deepEqual(s.list().filter((d) => d.retiredReason === 'aged').map((d) => [d.id, d.confirmedAt]), [['d2', null]]);
  });

  it('a flood of waiting decisions pushes out at most WAITING_KEPT confirmed ones; the newest WAITING_KEPT waiting stay to be confirmed', async () => {
    const { s } = await store();
    for (let i = 1; i <= RECENT_KEPT; i++) await confirmed(s, `order ${i}`);
    // The first waiting ones compete by recency: each displaces the oldest confirmed one and stays.
    for (let i = 1; i <= WAITING_KEPT; i++) {
      const added = await waiting(s, `waits ${i}`);
      assert.deepEqual(ids(added.aged), [`d${i}`], `waiting add ${i} displaces the oldest confirmed one`);
    }
    // Past WAITING_KEPT waiting, the oldest waiting one goes, never another confirmed one.
    for (let i = WAITING_KEPT + 1; i <= 3 * RECENT_KEPT; i++) {
      const added = await waiting(s, `waits ${i}`);
      assert.equal(added.aged.length, 1);
      assert.equal(added.aged[0]!.confirmedAt, null, `waiting add ${i} displaces a waiting one`);
      assert.ok(ids(s.active()).includes(added.id), `waiting add ${i} is in force`);
    }
    const live = s.active();
    assert.equal(live.filter((d) => d.confirmedAt !== null).length, RECENT_KEPT - WAITING_KEPT, 'the flood cost WAITING_KEPT confirmed ones');
    assert.deepEqual(ids(live.filter((d) => d.confirmedAt === null)), Array.from({ length: WAITING_KEPT }, (_, i) => `d${3 * RECENT_KEPT + RECENT_KEPT - WAITING_KEPT + 1 + i}`), 'the newest waiting ones');
  });

  it('only a write or a load ages anything out: active() and list() read and save nothing', async () => {
    const file = fresh();
    const rows = Array.from({ length: RECENT_KEPT + 4 }, (_, i) => ({ id: `d${i + 1}`, text: `order ${i + 1}`, createdAt: i + 1, confirmedAt: i + 1, confirmedBy: 'page', retiredAt: null }));
    await writeFile(file, JSON.stringify({ next: rows.length + 1, items: rows }));
    const writes: string[] = [];
    const s = await DecisionStore.load(file, { now: () => 9999, write: async (f, text) => void writes.push(text) });
    assert.equal(writes.length, 1, 'the load settles the register once');
    assert.deepEqual(s.recentlyAged(1).map((d) => d.id).sort(), ['d1', 'd2', 'd3', 'd4']);
    for (let i = 0; i < 3; i++) {
      assert.equal(s.active().length, RECENT_KEPT);
      s.list();
    }
    assert.equal(writes.length, 1, 'reading writes nothing');
    const added = await confirmed(s, 'now it settles');
    assert.deepEqual(ids(added.aged), ['d5']);
    assert.equal(s.active().length, RECENT_KEPT);
  });

  it('the pin is one flag on the stored decision and survives a restart', async () => {
    const file = fresh();
    const a = await DecisionStore.load(file);
    ok(await a.add({ text: 'pin me', quote: null, repo: null, by: 'Ada', confirmed: true }));
    assert.equal(ok(await a.setPinned('d1', true)).pinned, true);
    assert.equal(JSON.parse(await readFile(file, 'utf8')).items[0].pinned, true);
    assert.equal((await DecisionStore.load(file)).list()[0]!.pinned, true);
    assert.equal(ok(await a.setPinned('d1', false)).pinned, false);
    assert.match(refused(await a.setPinned('d9', true)), /No decision d9/);
  });

  it('an add is never refused for room: past any number of decisions waiting for a Confirm it lands, and the oldest goes to Retired', async () => {
    const { s } = await store();
    const pinned = await confirmed(s, 'pinned');
    ok(await s.setPinned(pinned.id, true));
    // Far more waiting decisions than the register keeps: every add lands, each displacing the oldest.
    for (let i = 1; i <= 3 * RECENT_KEPT; i++) {
      const added = await waiting(s, `waits ${i}`);
      assert.equal(added.confirmedAt, null);
      assert.ok(ids(s.active()).includes(added.id), `add ${i} is in force`);
      assert.deepEqual(ids(added.aged), i > RECENT_KEPT ? [`d${i - RECENT_KEPT + 1}`] : [], `add ${i} displaces exactly the oldest`);
    }
    assert.equal(s.active().filter((d) => !d.pinned).length, RECENT_KEPT);
    assert.ok(ids(s.active()).includes(pinned.id), 'the pinned one stays');
    // Pin and restore are not refused either, whatever waits.
    const plain = await confirmed(s, 'plain');
    assert.equal(ok(await s.setPinned(plain.id, true)).pinned, true);
    ok(await s.setRetired(plain.id, true, { byPage: true }));
    assert.equal(ok(await s.setRetired(plain.id, false)).retiredAt, null);
    await waiting(s, 'fills the place the pin freed');
    const aged = s.list().find((d) => d.retiredReason === 'aged')!;
    const back = ok(await s.setRetired(aged.id, false));
    assert.equal(back.retiredAt, null);
    assert.equal(back.aged.length, 1, 'a restore displaces the oldest unpinned one instead of being refused');
    assert.equal(s.active().filter((d) => !d.pinned).length, RECENT_KEPT);
  });

  it('no more than MAX_ACTIVE are in force whatever is written, with the pins the page allows', async () => {
    const { s } = await store();
    for (let i = 0; i < MAX_PINNED; i++) ok(await s.setPinned((await confirmed(s, `pinned ${i}`)).id, true));
    for (let i = 0; i < RECENT_KEPT; i++) await waiting(s, `waits ${i}`);
    for (let i = 0; i < RECENT_KEPT + 7; i++) await confirmed(s, `order ${i}`);
    assert.equal(s.active().length, MAX_ACTIVE);
  });

  it('restoring an aged-out decision displaces the oldest unpinned, confirmed one, and it is not the first to go next', async () => {
    const { s } = await store();
    for (let i = 1; i <= RECENT_KEPT + 1; i++) await confirmed(s, `order ${i}`); // d1 aged out
    assert.equal(s.list()[0]!.retiredReason, 'aged');
    const back = ok(await s.setRetired('d1', false));
    assert.deepEqual(ids(back.aged), ['d2'], 'the oldest one in force makes room');
    assert.deepEqual([back.retiredAt, back.retiredReason, back.retiredBatch], [null, null, null]);
    assert.equal(s.active().length, RECENT_KEPT);
    assert.ok(ids(s.active()).includes('d1'));
    assert.equal(s.list().find((d) => d.id === 'd2')!.retiredReason, 'aged');
    // The next write ages out d3, not the restored d1.
    const next = await confirmed(s, 'another');
    assert.deepEqual(ids(next.aged), ['d3']);
    assert.ok(ids(s.active()).includes('d1'));
    // A pinned decision is not displaced when one is restored.
    ok(await s.setPinned('d4', true));
    const again = ok(await s.setRetired('d2', false));
    assert.ok(!ids(again.aged).includes('d4'));
    assert.ok(ids(s.active()).includes('d4'));
  });

  it('an Unpin makes the decision a recent one again: past the newest RECENT_KEPT it moves to history by age at once, and is told', async () => {
    const { s } = await store();
    const old = await confirmed(s, 'worker cap');
    ok(await s.setPinned(old.id, true));
    for (let i = 0; i < RECENT_KEPT; i++) await confirmed(s, `order ${i}`);
    assert.equal(s.active().length, RECENT_KEPT + 1);
    const unpinned = ok(await s.setPinned(old.id, false));
    assert.deepEqual(ids(unpinned.aged), [old.id]);
    assert.deepEqual([s.list()[0]!.retiredReason, s.active().length], ['aged', RECENT_KEPT]);
  });

  it('retire records why: by hand, replaced, and a pinned one is retired by the page only', async () => {
    const { s } = await store();
    await confirmed(s, 'a');
    await confirmed(s, 'b');
    ok(await s.setRetired('d1', true));
    assert.deepEqual([s.list()[0]!.retiredReason, s.list()[0]!.retiredBatch], ['manual', null]);
    ok(await s.setPinned('d2', true));
    assert.match(refused(await s.setRetired('d2', true)), /pinned.*unpin or retire it on the page/);
    assert.equal(s.active().length, 1);
    const byPage = ok(await s.setRetired('d2', true, { byPage: true }));
    assert.equal(byPage.retiredReason, 'manual');
    // Restoring a retired one leaves no reason behind.
    assert.equal(ok(await s.setRetired('d2', false)).retiredReason, null);
  });

  it('--replaces retires with the reason replaced; a pinned decision is replaced from the page only, and its replacement keeps the pin', async () => {
    const { s } = await store();
    await confirmed(s, 'Up to 4 workers');
    ok(await s.setPinned('d1', true));
    // The orchestrator cannot drop a standing order by replacing it: the same rule as retiring it.
    assert.match(refused(await s.add({ text: 'Up to 6 workers', quote: null, repo: null, by: 'the orchestrator', replaces: 'd1' })), /d1 is pinned.*only they replace it.*unpin, retire or edit d1 on the Decisions page/);
    assert.deepEqual(ids(s.active()), ['d1']);
    assert.equal(s.list()[0]!.retiredAt, null);
    const six = ok(await s.add({ text: 'Up to 6 workers', quote: null, repo: null, by: 'Ada', confirmed: true, byPage: true, replaces: 'd1' }));
    assert.equal(s.list()[0]!.retiredReason, 'replaced');
    assert.equal(six.pinned, true, 'the standing order keeps its pin');
    assert.equal(s.list()[0]!.pinned, true);
    const plain = await confirmed(s, 'plain');
    const four = ok(await s.add({ text: 'plain, reworded', quote: null, repo: null, by: 'the orchestrator', replaces: plain.id }));
    assert.equal(four.pinned, false);
    assert.equal(s.list().find((d) => d.id === plain.id)!.retiredReason, 'replaced', 'an unpinned one is replaced by the orchestrator as before');
  });

  it('Clear unpinned retires only the shown ids that are in force, confirmed and unpinned, in one batch; Undo restores exactly them', async () => {
    const { s, writes } = await store();
    for (let i = 1; i <= 6; i++) await confirmed(s, `order ${i}`);
    ok(await s.setPinned('d2', true));
    await waiting(s, 'waits'); // d7
    ok(await s.setRetired('d3', true)); // already retired
    const shown = ['d1', 'd2', 'd3', 'd4', 'd5', 'd7', 'nonsense', 5];
    await confirmed(s, 'came in after the page drew the list'); // d8, not shown
    const before = writes.length;
    const done = await s.clearUnpinned(shown);
    assert.equal(writes.length, before + 1, 'one save');
    assert.deepEqual(ids(done.cleared), ['d1', 'd4', 'd5']);
    assert.ok(done.batch);
    assert.deepEqual(ids(s.active()), ['d2', 'd6', 'd7', 'd8']);
    for (const d of s.list().filter((d) => ['d1', 'd4', 'd5'].includes(d.id))) assert.deepEqual([d.retiredReason, d.retiredBatch], ['cleared', done.batch]);
    assert.equal(s.list().find((d) => d.id === 'd3')!.retiredReason, 'manual', 'one retired before stays as it was');
    // Undo brings back those three, not d3.
    assert.deepEqual(ids(restored(await s.restoreBatch(done.batch))), ['d5', 'd4', 'd1'], 'newest first');
    assert.deepEqual(ids(s.active()), ['d1', 'd2', 'd4', 'd5', 'd6', 'd7', 'd8']);
    assert.deepEqual(s.list().filter((d) => d.retiredAt !== null).map((d) => d.id), ['d3']);
    assert.match(refused(await s.restoreBatch(done.batch)), /Nothing is left to undo/);
    assert.match(refused(await s.restoreBatch('b999')), /Nothing is left to undo/);
  });

  it('Clear unpinned with nothing to clear changes and saves nothing', async () => {
    const { s, writes } = await store();
    await confirmed(s, 'a');
    ok(await s.setPinned('d1', true));
    await waiting(s, 'b');
    const before = writes.length;
    assert.deepEqual(await s.clearUnpinned(['d1', 'd2']), { batch: null, cleared: [] });
    assert.deepEqual(await s.clearUnpinned('d1'), { batch: null, cleared: [] });
    assert.equal(writes.length, before);
    assert.equal(s.active().length, 2);
  });

  it('a decision the orchestrator adds while Clear unpinned runs is never cleared, and Undo leaves it alone', async () => {
    const { s } = await store();
    for (let i = 1; i <= 4; i++) await confirmed(s, `order ${i}`);
    const shown = ids(s.active());
    // The add stands at its quote proof (it reads transcripts) while the person presses Clear unpinned.
    let release: (at: number | null) => void = () => {};
    const proof = new Promise<number | null>((resolve) => (release = resolve));
    const adding = s.add({ text: 'Never push to main', quote: 'do not push anything to main', repo: null, by: 'the orchestrator', quoteProof: () => proof });
    const done = await s.clearUnpinned(shown);
    assert.deepEqual(ids(done.cleared), shown);
    release(5000); // the quote is in the person's message: the new decision is confirmed at once
    const added = ok(await adding);
    assert.equal(added.confirmedAt !== null, true);
    assert.deepEqual(ids(s.active()), [added.id], 'the new one is in force, the shown ones are cleared');
    assert.equal(restored(await s.restoreBatch(done.batch)).length, shown.length);
    assert.deepEqual(ids(s.active()), [...shown, added.id]);
    // The reverse: the add lands first, then Clear with the ids drawn before it.
    const late = await confirmed(s, 'landed before the click');
    const second = await s.clearUnpinned(shown);
    assert.deepEqual(ids(second.cleared), shown);
    assert.ok(ids(s.active()).includes(late.id));
  });

  it('a decision the orchestrator replaces while the person pins it is not replaced: the check is made again after the quote proof', async () => {
    const { s } = await store();
    await confirmed(s, 'Up to 4 workers');
    let release: (at: number | null) => void = () => {};
    const proof = new Promise<number | null>((resolve) => (release = resolve));
    const replacing = s.add({ text: 'Up to 6 workers', quote: 'jednak 6', repo: null, by: 'the orchestrator', replaces: 'd1', quoteProof: () => proof });
    ok(await s.setPinned('d1', true)); // the person pins it while the proof is read
    release(7000);
    assert.match(refused(await replacing), /d1 is pinned/);
    assert.deepEqual(ids(s.active()), ['d1']);
    assert.equal(s.list().length, 1, 'nothing was written');
  });

  it('Undo restores what fits, newest first, says how many stay retired, and keeps the batch for another try', async () => {
    const { s } = await store();
    for (let i = 1; i <= RECENT_KEPT; i++) await confirmed(s, `order ${i}`);
    const done = await s.clearUnpinned(ids(s.active()));
    assert.equal(done.cleared.length, RECENT_KEPT);
    const newer = await confirmed(s, 'newer');
    const first = await s.restoreBatch(done.batch);
    assert.ok(!('error' in first));
    assert.equal((first as { left: number }).left, 1);
    assert.deepEqual(ids(restored(first)), Array.from({ length: RECENT_KEPT - 1 }, (_, i) => `d${RECENT_KEPT - i}`), 'the newest of the batch but one, newest first');
    assert.equal(s.active().length, RECENT_KEPT);
    assert.deepEqual(s.list().filter((d) => d.retiredReason === 'cleared').map((d) => d.id), ['d1'], 'the oldest stays retired, in its batch');
    // No room at all: refused, and the batch is kept.
    assert.match(refused(await s.restoreBatch(done.batch)), new RegExp(`Undo does not fit: ${RECENT_KEPT} newer unpinned decisions are in force`));
    assert.equal(s.list().find((d) => d.id === 'd1')!.retiredBatch, done.batch);
    // Room again: the rest comes back.
    ok(await s.setRetired(newer.id, true));
    const second = await s.restoreBatch(done.batch);
    assert.deepEqual([ids(restored(second)), (second as { left: number }).left], [['d1'], 0]);
    assert.match(refused(await s.restoreBatch(done.batch)), /Nothing is left to undo/);
  });

  it('Pin on a retired decision brings it back pinned and displaces nothing; at MAX_PINNED a Pin is refused', async () => {
    const { s } = await store();
    for (let i = 1; i <= RECENT_KEPT + 1; i++) await confirmed(s, `order ${i}`); // d1 aged out
    const before = ids(s.active());
    const pinned = ok(await s.setPinned('d1', true));
    assert.deepEqual([pinned.pinned, pinned.retiredAt, pinned.retiredReason, pinned.retiredBatch, pinned.aged], [true, null, null, null, []]);
    assert.deepEqual(ids(s.active()), ['d1', ...before], 'every other one stays in force');
    assert.equal(s.active().filter((d) => !d.pinned).length, RECENT_KEPT);
    // A pinned one the person retired by hand comes back the same way.
    ok(await s.setRetired('d1', true, { byPage: true }));
    assert.equal(ok(await s.setRetired('d1', false)).pinned, true);
    // At MAX_PINNED a Pin is refused, on a retired decision too, and nothing changes; an Unpin makes room.
    ok(await s.setRetired('d1', true, { byPage: true }));
    for (let i = 0; i < MAX_PINNED; i++) ok(await s.setPinned(`d${i + 2}`, true));
    const unchanged = JSON.stringify(s.list());
    assert.match(refused(await s.setPinned('d1', true)), new RegExp(`${MAX_PINNED} decisions are pinned`));
    assert.match(refused(await s.setPinned(`d${MAX_PINNED + 2}`, true)), /Unpin one first/);
    assert.equal(JSON.stringify(s.list()), unchanged, 'a refused Pin changes nothing');
    assert.equal(s.active().filter((d) => d.pinned).length, MAX_PINNED);
    // Pin on one already pinned and in force is no change, so it is not refused.
    assert.equal(ok(await s.setPinned('d2', true)).pinned, true);
    ok(await s.setPinned('d2', false));
    assert.equal(ok(await s.setPinned('d1', true)).retiredAt, null);
    assert.equal(s.active().filter((d) => d.pinned).length, MAX_PINNED);
  });

  it('a batch id that is not b and digits is dropped on load, and the next batch is still numbered', async () => {
    const file = fresh();
    const row = (id: string, batch: unknown) => ({ id, text: id, createdAt: 1, confirmedAt: 1, retiredAt: 5, retiredReason: 'cleared', retiredBatch: batch });
    await writeFile(file, JSON.stringify({ next: 5, items: [row('d1', 'bNaN'), row('d2', 'b3'), row('d3', 42), row('d4', 'b1234567')] }));
    const s = await DecisionStore.load(file, { now: () => 9 });
    assert.deepEqual(s.list().map((d) => d.retiredBatch), [null, 'b3', null, null]);
    await confirmed(s, 'a');
    const done = await s.clearUnpinned(['d5']);
    assert.equal(done.batch, 'b4');
  });

  it('past MAX_KEPT the history drops the oldest retired ones but not the batch Undo can still restore', async () => {
    const { s } = await store();
    for (let i = 0; i < 3; i++) await confirmed(s, `keep ${i}`);
    const done = await s.clearUnpinned(['d1', 'd2', 'd3']);
    for (let i = 0; i < MAX_KEPT; i++) ok(await s.setRetired((await waiting(s, `gone ${i}`)).id, true));
    assert.equal(s.list().length, MAX_KEPT, 'the history is bounded');
    assert.deepEqual(ids(s.list().filter((d) => d.retiredReason === 'cleared')), ['d1', 'd2', 'd3'], 'the cleared batch is still there');
    assert.deepEqual(ids(restored(await s.restoreBatch(done.batch))).sort(), ['d1', 'd2', 'd3']);
    assert.equal(s.list().length, MAX_KEPT);
  });

  it('past MAX_KEPT the history keeps the batch an age-out just made, so its Undo still restores it', async () => {
    const file = fresh();
    const row = (i: number, retired: boolean) => ({ id: `d${i}`, text: `rule ${i}`, by: 'Ada', createdAt: i, confirmedAt: i, confirmedBy: 'page', retiredAt: retired ? 900 : null, retiredReason: retired ? 'manual' : null });
    // The ones in force first in the file, so the oldest of them is the first retired one the trim meets.
    const items = [...Array.from({ length: RECENT_KEPT }, (_, i) => row(i + 1, false)), ...Array.from({ length: MAX_KEPT - RECENT_KEPT }, (_, i) => row(RECENT_KEPT + i + 1, true))];
    await writeFile(file, JSON.stringify({ next: MAX_KEPT + 1, items }));
    const { s } = await store(file);
    const added = await confirmed(s, 'one more');
    assert.deepEqual(ids(added.aged), ['d1']);
    assert.equal(s.list().length, MAX_KEPT, 'the history is bounded');
    assert.ok(ids(s.list()).includes('d1'), 'the aged one is kept');
    assert.ok(!ids(s.list()).includes(`d${RECENT_KEPT + 1}`), 'the oldest retired one outside that batch went instead');
    ok(await s.setRetired('d2', true));
    assert.deepEqual(ids(restored(await s.restoreBatch(added.aged[0]!.retiredBatch))), ['d1']);
  });

  it('the batches survive a restart, and an id of a batch is not given out twice while a decision holds it', async () => {
    const file = fresh();
    const a = await DecisionStore.load(file, { now: () => 1 });
    for (let i = 0; i < 3; i++) await a.add({ text: `o${i}`, quote: null, repo: null, by: 'Ada', confirmed: true });
    const one = await a.clearUnpinned(['d1']);
    const b = await DecisionStore.load(file, { now: () => 2 });
    const two = await b.clearUnpinned(['d2']);
    assert.notEqual(one.batch, two.batch);
    assert.deepEqual(ids(restored(await b.restoreBatch(one.batch))), ['d1']);
    assert.deepEqual(ids(b.active()), ['d1', 'd3']);
  });
});

describe('Confirm all and the Undo of an age-out', () => {
  let dir = '';
  let n = 0;
  before(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'bulbboard-decisions-confirm-all-'));
  });
  after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  const ok = (r: Changed | DecisionError): Changed => {
    assert.ok(!('error' in r), JSON.stringify(r));
    return r as Changed;
  };
  const refused = (r: unknown): string => {
    assert.ok(typeof r === 'object' && r !== null && 'error' in r, `expected a refusal: ${JSON.stringify(r)}`);
    return (r as DecisionError).error;
  };
  const store = async (file = path.join(dir, `decisions-${++n}.json`)) => {
    let tick = 1000;
    const writes: string[] = [];
    const s = await DecisionStore.load(file, { now: () => (tick += 10), write: async (f, text) => void writes.push(text) });
    return { s, writes };
  };
  const waiting = (s: DecisionStore, text: string) => s.add({ text, quote: null, repo: null, by: 'the orchestrator' }).then(ok);
  const ids = (list: Decision[]) => list.map((d) => d.id);
  const state = (s: DecisionStore) => s.list().map((d) => [d.id, d.confirmedAt === null ? 'waits' : d.confirmedBy]);

  it('confirms exactly the shown ids that still wait, in one batch and one save: the count equals what changed', async () => {
    const { s, writes } = await store();
    for (let i = 1; i <= 4; i++) await waiting(s, `waits ${i}`);
    ok(await s.setRetired('d3', true)); // retired since the page drew the list
    ok(await s.confirm('d4')); // confirmed by itself since
    const shown = ['d1', 'd2', 'd3', 'd4', 'nonsense', 7];
    const before = writes.length;
    const done = await s.confirmMany(shown);
    assert.equal(writes.length, before + 1, 'one save');
    assert.deepEqual(ids(done.confirmed), ['d1', 'd2']);
    assert.equal(done.confirmed.length, s.list().filter((d) => d.confirmedBatch === done.batch).length, 'the count is what changed');
    assert.match(done.batch!, /^b\d+$/);
    assert.deepEqual(state(s), [['d1', 'page'], ['d2', 'page'], ['d3', 'waits'], ['d4', 'page']]);
    // On disk too.
    const stored = JSON.parse(writes.at(-1)!).items as Decision[];
    assert.deepEqual(stored.map((d) => d.confirmedBatch), [done.batch, done.batch, null, null]);
  });

  it('an item that arrives between display and press is left waiting, and Undo leaves it alone', async () => {
    const { s } = await store();
    await waiting(s, 'a');
    await waiting(s, 'b');
    const shown = ids(s.active());
    const late = await waiting(s, 'arrived while the person read the list');
    const done = await s.confirmMany(shown);
    assert.deepEqual(ids(done.confirmed), ['d1', 'd2']);
    assert.equal(s.list().find((d) => d.id === late.id)!.confirmedAt, null);
    const undone = await s.unconfirmBatch(done.batch);
    assert.ok(!('error' in undone));
    assert.deepEqual(ids(undone.unconfirmed), ['d1', 'd2']);
    assert.deepEqual(state(s), [['d1', 'waits'], ['d2', 'waits'], ['d3', 'waits']]);
    assert.ok(s.list().every((d) => d.confirmedBatch === null));
  });

  it('an empty list, or ids that do not wait, change and save nothing', async () => {
    const { s, writes } = await store();
    await s.add({ text: 'mine', quote: null, repo: null, by: 'Ada', confirmed: true });
    const before = writes.length;
    assert.deepEqual(await s.confirmMany([]), { batch: null, confirmed: [] });
    assert.deepEqual(await s.confirmMany('d1'), { batch: null, confirmed: [] });
    assert.deepEqual(await s.confirmMany(['d1']), { batch: null, confirmed: [] });
    assert.match(refused(await s.unconfirmBatch(null)), /Nothing is left to undo/);
    assert.match(refused(await s.unconfirmBatch('b99')), /Nothing is left to undo/);
    assert.equal(writes.length, before);
  });

  it('leaves a decision confirmed from the chat alone, by its quote or by a reply, whatever its text says', async () => {
    const { s } = await store();
    ok(await s.add({ text: 'Never push to main', quote: 'never push to main.', repo: null, by: 'the orchestrator', quoteProof: async () => 500 }));
    ok(await s.add({ text: 'Pushes need a review', quote: 'tak', shown: 'Każdy push do main po przeglądzie?', repo: null, by: 'the orchestrator', quoteProof: async () => 600 }));
    await waiting(s, 'waits');
    const done = await s.confirmMany(ids(s.active()));
    assert.deepEqual(ids(done.confirmed), ['d3']);
    const after = s.list();
    assert.deepEqual([after[0]!.confirmedBy, after[0]!.quoteAt, after[0]!.confirmedBatch], ['quote', 500, null]);
    assert.deepEqual([after[1]!.confirmedBy, after[1]!.quoteAt, after[1]!.confirmedBatch], ['reply', 600, null]);
  });

  it('Undo skips one the person confirmed or corrected by itself since, and a second Undo finds nothing', async () => {
    const { s } = await store();
    for (let i = 1; i <= 3; i++) await waiting(s, `waits ${i}`);
    const done = await s.confirmMany(ids(s.active()));
    ok(await s.edit('d2', { text: 'corrected' }));
    const undone = await s.unconfirmBatch(done.batch);
    assert.ok(!('error' in undone));
    assert.deepEqual(ids(undone.unconfirmed), ['d1', 'd3']);
    assert.deepEqual(state(s), [['d1', 'waits'], ['d2', 'page'], ['d3', 'waits']]);
    assert.match(refused(await s.unconfirmBatch(done.batch)), /Nothing is left to undo/);
  });

  it('Undo skips one retired or pinned since: an aged-out or pinned decision stays confirmed', async () => {
    const { s } = await store();
    for (let i = 1; i <= 3; i++) await waiting(s, `waits ${i}`);
    const done = await s.confirmMany(ids(s.active()));
    ok(await s.setPinned('d2', true));
    // d1 is the oldest unpinned one: enough new ones of the person's push it out by age.
    for (let i = 0; i < RECENT_KEPT - 1; i++) await s.add({ text: `order ${i}`, quote: null, repo: null, by: 'Ada', confirmed: true });
    assert.equal(s.list()[0]!.retiredReason, 'aged');
    const undone = await s.unconfirmBatch(done.batch);
    assert.ok(!('error' in undone));
    assert.deepEqual(ids(undone.unconfirmed), ['d3']);
    assert.deepEqual(state(s).slice(0, 3), [['d1', 'page'], ['d2', 'page'], ['d3', 'waits']]);
    // Restored later, the aged one is confirmed and in no batch, so a second Undo finds nothing.
    assert.match(refused(await s.unconfirmBatch(done.batch)), /Nothing is left to undo/);
    assert.deepEqual(s.list().slice(0, 3).map((d) => d.confirmedBatch), [null, null, null]);
  });

  it('the batch of a Confirm all survives a restart, shares the numbering with retired batches, and Undo works after it', async () => {
    const file = path.join(dir, `decisions-${++n}.json`);
    const a = await DecisionStore.load(file, { now: () => 1 });
    for (let i = 0; i < 3; i++) await a.add({ text: `o${i}`, quote: null, repo: null, by: 'the orchestrator' });
    const done = await a.confirmMany(['d1', 'd2']);
    const b = await DecisionStore.load(file, { now: () => 2 });
    assert.deepEqual(b.list().map((d) => d.confirmedBatch), [done.batch, done.batch, null]);
    await b.add({ text: 'mine', quote: null, repo: null, by: 'Ada', confirmed: true });
    const cleared = await b.clearUnpinned(['d4']);
    assert.ok(cleared.batch);
    assert.notEqual(cleared.batch, done.batch, 'a batch id is not given out twice');
    const undone = await b.unconfirmBatch(done.batch);
    assert.ok(!('error' in undone));
    assert.deepEqual(state(b).slice(0, 3), [['d1', 'waits'], ['d2', 'waits'], ['d3', 'waits']]);
  });

  it('the decisions one age-out retired share a batch, and Undo brings them back once there is room', async () => {
    const { s } = await store();
    for (let i = 1; i <= RECENT_KEPT; i++) await waiting(s, `waits ${i}`);
    const mine = await s.add({ text: 'mine', quote: null, repo: null, by: 'Ada', confirmed: true }).then(ok);
    assert.deepEqual(ids(mine.aged), ['d1']);
    const batch = s.list()[0]!.retiredBatch!;
    assert.match(batch, /^b\d+$/);
    // No room: refused with the way out, and the batch stays.
    assert.match(refused(await s.restoreBatch(batch)), /Undo does not fit/);
    ok(await s.setRetired('d2', true));
    const undone = await s.restoreBatch(batch);
    assert.ok(!('error' in undone));
    assert.deepEqual(ids(undone.restored), ['d1']);
    assert.deepEqual([s.list()[0]!.retiredAt, s.list()[0]!.confirmedAt], [null, null], 'back in force as it was: still waiting');
  });
});
