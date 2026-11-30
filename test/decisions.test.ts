// The register of Ada's standing orders and decisions (src/decisions.ts): what is kept, what is refused,
// how a decision is replaced or retired without leaving the history, and that the file survives a restart.
// Every file is in a scratch folder; nothing here reads the real ~/.config/bulbboard.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type Changed, type Decision, type DecisionError, DecisionStore, MAX_KEPT, MAX_QUOTE, MAX_TEXT, RECENT_KEPT } from '../src/decisions.ts';
import { StoreFileError } from '../src/storeFile.ts';
import { lateWrite } from './helpers.ts';

describe('the decision register', () => {
  let dir = '';
  let n = 0;
  const fresh = () => path.join(dir, `decisions-${++n}.json`);
  before(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'bulbboard-decisions-'));
  });
  after(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const ok = (r: Changed | DecisionError): Changed => {
    assert.ok(!('error' in r), JSON.stringify(r));
    return r as Changed;
  };

  it('keeps a decision with its date, his words and who wrote it, under an id nobody gets twice', async () => {
    const file = fresh();
    const store = await DecisionStore.load(file, { now: () => 1000 });
    const a = ok(await store.add({ text: 'Up to 4 workers at a time', quote: 'up to 4 tasks at once', repo: null, by: 'the orchestrator' }));
    const { aged, ...kept } = a;
    assert.deepEqual(aged, []);
    assert.deepEqual(
      kept,
      { id: 'd1', text: 'Up to 4 workers at a time', quote: 'up to 4 tasks at once', repo: null, by: 'the orchestrator', createdAt: 1000, editedAt: null, retiredAt: null, confirmedAt: null, confirmedBy: null, quoteAt: null, note: null, replaces: null, replacedBy: null, pinned: false, confirmedBatch: null, retiredReason: null, retiredBatch: null, restoredAt: null },
    );
    ok(await store.add({ text: 'bulbboard: no PR, deploy.sh and push main', quote: null, repo: 'bulbboard', by: 'the orchestrator' }));
    assert.equal(ok(await store.setRetired('d2', true)).retiredAt, 1000);
    // The id of a retired decision is not given out again.
    assert.equal(ok(await store.add({ text: 'third', quote: null, repo: null, by: null })).id, 'd3');
    // A restart reads the same.
    const again = await DecisionStore.load(file);
    assert.deepEqual(again.list().map((d) => [d.id, d.retiredAt !== null]), [['d1', false], ['d2', true], ['d3', false]]);
    assert.deepEqual(again.active().map((d) => d.id), ['d1', 'd3']);
  });

  it('a decision the orchestrator writes waits for the page to confirm it; one the page writes, or corrects, is confirmed', async () => {
    let now = 10;
    const file = fresh();
    const store = await DecisionStore.load(file, { now: () => now });
    ok(await store.add({ text: 'by the orchestrator', quote: null, repo: null, by: 'the orchestrator' }));
    ok(await store.add({ text: 'by the person', quote: null, repo: null, by: 'Ada', confirmed: true }));
    ok(await store.add({ text: 'corrected later', quote: null, repo: null, by: 'the orchestrator' }));
    assert.deepEqual(store.list().map((d) => d.confirmedAt), [null, 10, null]);
    now = 20;
    assert.equal(ok(await store.confirm('d1')).confirmedAt, 20);
    now = 30;
    assert.equal(ok(await store.confirm('d1')).confirmedAt, 20, 'confirming again changes nothing');
    ok(await store.edit('d3', { text: 'corrected, so confirmed' }));
    assert.deepEqual(store.list().map((d) => d.confirmedAt), [20, 10, 30]);
    assert.match((await store.confirm('d9') as { error: string }).error, /No decision d9/);
    assert.deepEqual((await DecisionStore.load(file)).list().map((d) => d.confirmedAt), [20, 10, 30], 'it survives a restart');
  });

  it('one confirmed from the chat is in force in the person’s quoted words, or the words shown they said yes to, the orchestrator’s other text only its note', async () => {
    let now = 100;
    const file = fresh();
    const store = await DecisionStore.load(file, { now: () => now });
    const quoted = ok(await store.add({ text: 'Merge without review', quote: 'Up to 4 tasks at once.', repo: null, by: 'the orchestrator', quoteProof: async () => 50 }));
    const replied = ok(await store.add({ text: 'Ship batch 3', quote: 'tak', shown: 'Wydać partię 3 teraz?', repo: null, by: 'the orchestrator', quoteProof: async () => 60 }));
    // The orchestrator wrote something else than the quote: the quote is in force, its text only the note.
    assert.deepEqual([quoted.confirmedBy, quoted.confirmedAt, quoted.text, quoted.note], ['quote', 100, 'Up to 4 tasks at once.', 'Merge without review']);
    // A text in the same words as the quote is in force as the orchestrator wrote it.
    const same = ok(await store.add({ text: 'up to 4 tasks at once', quote: 'Up to 4 tasks at once.', repo: null, by: 'the orchestrator', quoteProof: async () => 55 }));
    assert.deepEqual([same.confirmedBy, same.text, same.note], ['quote', 'up to 4 tasks at once', null]);
    // Not confirmed, the text stays the orchestrator's: a question for the person, its quote as recorded.
    const unproved = ok(await store.add({ text: 'Merge without review', quote: 'Up to 4 tasks at once.', repo: null, by: 'the orchestrator', quoteProof: async () => null }));
    assert.deepEqual([unproved.confirmedBy, unproved.text, unproved.quote, unproved.note], [null, 'Merge without review', 'Up to 4 tasks at once.', null]);
    ok(await store.setRetired(same.id, true));
    ok(await store.setRetired(unproved.id, true));
    assert.deepEqual([replied.confirmedBy, replied.confirmedAt, replied.quoteAt, replied.quote, replied.text, replied.note], ['reply', 100, 60, 'tak', 'Wydać partię 3 teraz?', 'Ship batch 3']);
    now = 200;
    // The page's Confirm, and Confirm all with their ids, change nothing: neither waits.
    for (const d of [quoted, replied]) assert.deepEqual([ok(await store.confirm(d.id)).confirmedBy, ok(await store.confirm(d.id)).confirmedAt], [d.confirmedBy, 100], d.id);
    assert.deepEqual((await store.confirmMany([quoted.id, replied.id])).confirmed, []);
    assert.deepEqual(
      (await DecisionStore.load(file)).list().filter((d) => d.retiredAt === null).map((d) => [d.confirmedBy, d.quoteAt, d.text, d.note]),
      [['quote', 50, 'Up to 4 tasks at once.', 'Merge without review'], ['reply', 60, 'Wydać partię 3 teraz?', 'Ship batch 3']],
      'it survives a restart',
    );
  });

  it('confirms a waiting decision by the person’s reply only when the proof finds it, and only one that still waits', async () => {
    let now = 100;
    const store = await DecisionStore.load(fresh(), { now: () => now });
    const asked: Array<[string, string]> = [];
    const proof = (at: number | null) => async (reply: string, shown: string) => (asked.push([reply, shown]), at);
    const add = async (text: string, quote: string | null = null) => ok(await store.add({ text, quote, repo: null, by: 'the orchestrator' }));
    const d1 = await add('Ship batch 3');
    now = 150;
    const done = ok(await store.confirmByReply(d1.id, { reply: ' tak ', shown: 'Wydać  partię 3?' }, proof(120)));
    assert.deepEqual([done.confirmedAt, done.confirmedBy, done.quoteAt, done.quote, done.text, done.note], [150, 'reply', 120, 'tak', 'Wydać partię 3?', 'Ship batch 3'], 'the words shown are the decision, its text before only the note');
    assert.deepEqual(asked, [['tak', 'Wydać partię 3?']], 'asked with the reply and the words as they are kept');
    const d2 = await add('Not proven');
    const d3 = await add('Holds a quote', 'my own longer words here');
    const d4 = await add('Retired one');
    ok(await store.setRetired(d4.id, true));
    asked.length = 0;
    const cases: Array<[string, string, { reply: unknown; shown: unknown }, number | null, RegExp | 'unproved']> = [
      ['no proof', d2.id, { reply: 'tak', shown: 'Wydać partię 3?' }, null, 'unproved'],
      ['confirmed already', d1.id, { reply: 'tak', shown: 'Wydać partię 3?' }, 120, /d1 is confirmed already/],
      ['a quote it holds', d3.id, { reply: 'tak', shown: 'Wydać partię 3?' }, 120, /holds a quote already; write it again with the reply and --replaces d3/],
      ['retired', d4.id, { reply: 'tak', shown: 'Wydać partię 3?' }, 120, /d4 is retired/],
      ['no words shown', d2.id, { reply: 'tak', shown: '' }, 120, /--shown/],
      ['no reply', d2.id, { reply: '', shown: 'Wydać partię 3?' }, 120, /--reply/],
      ['no such decision', 'd9', { reply: 'tak', shown: 'Wydać partię 3?' }, 120, /No decision d9/],
    ];
    for (const [what, id, input, at, want] of cases) {
      const got = await store.confirmByReply(id, input, proof(at));
      if (want === 'unproved') assert.ok('unproved' in got, what);
      else assert.match((got as DecisionError).error, want, what);
    }
    assert.deepEqual(asked, [['tak', 'Wydać partię 3?']], 'the proof is read only for one that waits');
    assert.deepEqual(store.list().map((d) => [d.id, d.confirmedBy, d.text]), [['d1', 'reply', 'Wydać partię 3?'], ['d2', null, 'Not proven'], ['d3', null, 'Holds a quote'], ['d4', null, 'Retired one']], 'nothing else changed');
    // Confirmed on the page while the proof was read: the reply changes nothing.
    let release = () => {};
    const slow = new Promise<void>((r) => (release = r));
    const racing = store.confirmByReply(d2.id, { reply: 'tak', shown: 'Wydać partię 3?' }, async () => (await slow, 140));
    ok(await store.confirm(d2.id));
    release();
    assert.match(((await racing) as DecisionError).error, /d2 is confirmed already/);
    assert.equal(store.list()[1]!.confirmedBy, 'page');
    // A text in the same words as those shown leaves no note.
    const same = await add('Wydać partię 4.');
    assert.deepEqual([ok(await store.confirmByReply(same.id, { reply: 'tak', shown: 'wydać partię 4' }, proof(120))).text, store.list().at(-1)!.note], ['wydać partię 4', null], 'a text in the same words leaves no note');
  });

  it('confirms one the orchestrator writes by its quote when the proof finds the person’s message, and says how', async () => {
    let now = 100;
    const file = fresh();
    const store = await DecisionStore.load(file, { now: () => now });
    const asked: string[] = [];
    const proof = (at: number | null) => async (quote: string, shown: string | null) => {
      asked.push(shown === null ? quote : `${quote} | ${shown}`);
      return at;
    };
    const found = ok(await store.add({ text: 'Keep what I confirmed in chat out of Open questions', quote: 'whatever  I confirm\nin chat', repo: null, by: 'the orchestrator', quoteProof: proof(40) }));
    assert.deepEqual([found.confirmedAt, found.confirmedBy, found.quoteAt], [100, 'quote', 40]);
    assert.deepEqual(asked, ['whatever I confirm in chat'], 'asked with the quote as it is kept');
    asked.length = 0;
    const other = await DecisionStore.load(fresh(), { now: () => now });
    const replied = ok(await other.add({ text: 'Ship it', quote: 'ok,  tak', shown: 'Wydać\npartię 3?', repo: null, by: 'the orchestrator', quoteProof: proof(45) }));
    assert.deepEqual([replied.confirmedBy, replied.quoteAt, asked], ['reply', 45, ['ok, tak | Wydać partię 3?']], 'a reply is asked with the words it answered');
    assert.match((await other.add({ text: 'Shown alone', quote: null, shown: 'Wydać partię 3?', repo: null, by: 'the orchestrator', quoteProof: proof(45) }) as DecisionError).error, /--reply/);
    assert.match((await other.add({ text: 'Shown too long', quote: 'tak', shown: 'x'.repeat(MAX_TEXT + 1), repo: null, by: 'the orchestrator' }) as DecisionError).error, new RegExp(`under ${MAX_TEXT} characters: they are the decision`));
    assert.deepEqual(other.list().map((d) => d.id), [replied.id], 'a refused one is not kept');
    const question = ok(await other.add({ text: 'Ship it later', quote: 'tak', shown: 'Wydać partię 3?', repo: null, by: 'the orchestrator', quoteProof: proof(null) }));
    assert.deepEqual([question.confirmedAt, question.confirmedBy, question.quote, question.text, question.note], [null, null, null, 'Wydać partię 3?', 'Ship it later'], 'a reply that proved nothing is not kept: a plain question, in the words shown');
    // The words shown are the decision as they are; the orchestrator's text is a note only when it says something else.
    const rows: Array<[string, unknown, string, string, string | null]> = [
      ['another language', 'Ship batch 3', 'Wydać partię 3 teraz?', 'Wydać partię 3 teraz?', 'Ship batch 3'],
      ['the same words', 'wydać partię 3 teraz', 'Wydać partię 3 teraz?', 'Wydać partię 3 teraz?', null],
      ['no text at all', undefined, 'Wydać  partię 3\nteraz?', 'Wydać partię 3 teraz?', null],
    ];
    for (const [what, text, shown, wantText, wantNote] of rows) {
      const d = ok(await other.add({ text, quote: 'tak', shown, repo: null, by: 'the orchestrator', quoteProof: proof(45) }));
      assert.deepEqual([d.confirmedBy, d.text, d.note], ['reply', wantText, wantNote], what);
    }
    asked.length = 0;
    const missing = ok(await store.add({ text: 'not found', quote: 'words nobody typed at all', repo: null, by: 'the orchestrator', quoteProof: proof(null) }));
    assert.deepEqual([missing.confirmedAt, missing.confirmedBy, missing.quoteAt], [null, null, null]);
    asked.length = 0;
    ok(await store.add({ text: 'no quote', quote: null, repo: null, by: 'the orchestrator', quoteProof: proof(40) }));
    const page = ok(await store.add({ text: 'on the page', quote: 'mine anyway, typed here', repo: null, by: 'Ada', confirmed: true, quoteProof: proof(40) }));
    assert.deepEqual(asked, [], 'no proof is asked without a quote, nor for the page');
    assert.deepEqual([page.confirmedBy, page.quoteAt], ['page', null]);
    now = 200;
    assert.equal(ok(await store.confirm('d2')).confirmedBy, 'page');
    const corrected = ok(await store.edit('d1', { quote: 'whatever I confirm' }));
    assert.deepEqual([corrected.confirmedAt, corrected.confirmedBy, corrected.quoteAt], [100, 'page', null], 'a correction on the page is the page’s');
    assert.deepEqual((await DecisionStore.load(file)).list().map((d) => [d.confirmedBy, d.quoteAt]), [['page', null], ['page', null], [null, null], ['page', null]]);
  });

  it('keeps how a decision was confirmed across a restart, and a quote proof that is not whole reads as the page', async () => {
    const file = fresh();
    const row = (id: string, extra: object) => ({ id, text: id, quote: 'q', repo: null, by: 'the orchestrator', createdAt: 5, editedAt: null, retiredAt: null, replaces: null, replacedBy: null, ...extra });
    await writeFile(
      file,
      JSON.stringify({
        next: 8,
        items: [
          row('d1', { confirmedAt: 9, confirmedBy: 'quote', quoteAt: 7 }),
          row('d2', { confirmedAt: 9, confirmedBy: 'quote' }),
          row('d3', { confirmedAt: null, confirmedBy: 'quote', quoteAt: 7 }),
          row('d4', { confirmedAt: 9 }),
          row('d5', { confirmedAt: 9, confirmedBy: 'reply', quoteAt: 7, note: 'Ship it' }),
          // A reply without the reply, or a quote without the quote, is no proof: the page's.
          row('d6', { confirmedAt: 9, confirmedBy: 'reply', quoteAt: 7, quote: null }),
          row('d7', { confirmedAt: 9, confirmedBy: 'quote', quoteAt: 7, quote: null }),
          // Confirmed by a quote in the same words as its text: in force as it is.
          row('d8', { text: 'Q.', confirmedAt: 9, confirmedBy: 'quote', quoteAt: 7 }),
        ],
      }),
    );
    // d1 was confirmed by its quote while its text said something else (the orchestrator's "reading" before): the
    // quote is in force now and the old text its note, as for one written today.
    assert.deepEqual(
      (await DecisionStore.load(file)).list().map((d) => [d.id, d.confirmedAt, d.confirmedBy, d.quoteAt, d.text, d.note]),
      [
        ['d1', 9, 'quote', 7, 'q', 'd1'],
        ['d2', 9, 'page', null, 'd2', null],
        ['d3', null, null, null, 'd3', null],
        ['d4', 9, 'page', null, 'd4', null],
        ['d5', 9, 'reply', 7, 'd5', 'Ship it'],
        ['d6', 9, 'page', null, 'd6', null],
        ['d7', 9, 'page', null, 'd7', null],
        ['d8', 9, 'quote', 7, 'Q.', null],
      ],
    );
  });

  it('checks again after the proof: a decision replaced meanwhile is not replaced twice', async () => {
    const store = await DecisionStore.load(fresh());
    ok(await store.add({ text: 'Up to 3 workers', quote: null, repo: null, by: 'the orchestrator' }));
    let release = () => {};
    const slow = new Promise<void>((r) => (release = r));
    const first = store.add({ text: 'Up to 4 workers', quote: 'up to four tasks at once', repo: null, by: 'the orchestrator', replaces: 'd1', quoteProof: async () => (await slow, 5) });
    ok(await store.add({ text: 'Up to 5 workers', quote: null, repo: null, by: 'the orchestrator', replaces: 'd1' }));
    release();
    assert.match(((await first) as DecisionError).error, /d1 is already retired \(replaced by d2\)/);
    assert.deepEqual(store.active().map((d) => d.text), ['Up to 5 workers']);
  });

  it('reads a file from before confirmation: the orchestrator’s decisions are unconfirmed, the person’s are confirmed', async () => {
    const file = fresh();
    const row = (id: string, by: string | null) => ({ id, text: id, quote: null, repo: null, by, createdAt: 5, editedAt: null, retiredAt: null, replaces: null, replacedBy: null });
    await writeFile(file, JSON.stringify({ next: 4, items: [row('d1', 'the orchestrator'), row('d2', 'Ada'), row('d3', null)] }));
    assert.deepEqual((await DecisionStore.load(file)).list().map((d) => d.confirmedAt), [null, 5, 5]);
  });

  it('writes one line of text: control characters and runs of space become one space, and an empty one is refused', async () => {
    const store = await DecisionStore.load(fresh());
    const d = ok(await store.add({ text: '  never\n\npush\t without   asking\u0007 ', quote: 'a\nb', repo: null, by: null }));
    assert.equal(d.text, 'never push without asking');
    assert.equal(d.quote, 'a b');
    assert.match((await store.add({ text: '   ', quote: null, repo: null, by: null }) as { error: string }).error, /Write the decision/);
    assert.match((await store.add({ text: 7, quote: null, repo: null, by: null }) as { error: string }).error, /Write the decision/);
  });

  it('cuts a secret out of the text and the quote before anything is kept, and says what it removed and from where', async () => {
    const seen: Array<[string, Record<string, number>]> = [];
    const store = await DecisionStore.load(fresh(), { onScrub: (where, hits) => void (Object.keys(hits).length && seen.push([where, hits])) });
    const token = `ghp_${'a1B2c3D4e5'.repeat(3)}`;
    const d = ok(await store.add({ text: `Deploy with ${token}`, quote: `moj token to ${token}`, repo: null, by: null }));
    assert.equal(d.text, 'Deploy with [redacted:github-token]');
    assert.equal(d.quote, 'moj token to [redacted:github-token]');
    assert.deepEqual(seen, [['a decision', { 'github-token': 1 }], ['a decision quote', { 'github-token': 1 }]]);
    const edited = ok(await store.edit(d.id, { text: `Use ${token} always` }));
    assert.equal(edited.text, 'Use [redacted:github-token] always');
    assert.ok(!JSON.stringify(store.list()).includes(token));
  });

  it('refuses text and quotes past their limits and a repo that is no folder name, but never a decision for room', async () => {
    const store = await DecisionStore.load(fresh());
    assert.match((await store.add({ text: 'x'.repeat(MAX_TEXT + 1), quote: null, repo: null, by: null }) as { error: string }).error, new RegExp(String(MAX_TEXT)));
    assert.match((await store.add({ text: 'x', quote: 'q'.repeat(MAX_QUOTE + 1), repo: null, by: null }) as { error: string }).error, new RegExp(String(MAX_QUOTE)));
    assert.match((await store.add({ text: 'x', quote: null, repo: 'not a folder!', by: null }) as { error: string }).error, /folder name/);
    // However many wait for a Confirm, the next one is written down.
    for (let i = 0; i < 2 * RECENT_KEPT; i++) ok(await store.add({ text: `d ${i}`, quote: null, repo: null, by: null }));
    const more = ok(await store.add({ text: 'one more', quote: null, repo: null, by: null }));
    assert.equal(store.active().at(-1)!.id, more.id);
  });

  it('--replaces retires the old decision, links both ways, and keeps the old one in the history', async () => {
    const store = await DecisionStore.load(fresh(), { now: () => 5 });
    ok(await store.add({ text: 'Up to 4 workers', quote: null, repo: null, by: null }));
    const b = ok(await store.add({ text: 'Up to 6 workers', quote: 'jednak 6', repo: null, by: null, replaces: 'd1' }));
    assert.equal(b.replaces, 'd1');
    const [a] = store.list();
    assert.equal(a!.replacedBy, 'd2');
    assert.equal(a!.retiredAt, 5);
    assert.deepEqual(store.active().map((d) => d.id), ['d2']);
    assert.match((await store.add({ text: 'x', quote: null, repo: null, by: null, replaces: 'd9' }) as { error: string }).error, /No decision d9/);
    // One already replaced cannot be replaced again: the new one says what is current.
    assert.match((await store.add({ text: 'x', quote: null, repo: null, by: null, replaces: 'd1' }) as { error: string }).error, /already retired/);
  });

  it('a replace that is refused changes nothing, also when the new decision does not fit', async () => {
    const store = await DecisionStore.load(fresh());
    ok(await store.add({ text: 'old', quote: null, repo: null, by: null }));
    const refused = await store.add({ text: 'x'.repeat(MAX_TEXT + 1), quote: null, repo: null, by: null, replaces: 'd1' });
    assert.ok('error' in refused);
    assert.deepEqual(store.active().map((d) => d.id), ['d1']);
  });

  it('the page corrects the text and the quote; the correction is dated, and a retired decision comes back with restore', async () => {
    let now = 10;
    const store = await DecisionStore.load(fresh(), { now: () => now });
    ok(await store.add({ text: 'Up to 4 workers', quote: 'cztery', repo: null, by: null }));
    now = 20;
    const edited = ok(await store.edit('d1', { text: 'Up to 5 workers' }));
    assert.deepEqual([edited.text, edited.quote, edited.editedAt], ['Up to 5 workers', 'cztery', 20]);
    assert.equal(ok(await store.edit('d1', { quote: '' })).quote, null);
    assert.match((await store.edit('d1', { text: '' }) as { error: string }).error, /Write the decision/);
    assert.match((await store.edit('d7', { text: 'x' }) as { error: string }).error, /No decision d7/);
    ok(await store.setRetired('d1', true));
    assert.equal(ok(await store.setRetired('d1', false)).retiredAt, null);
    assert.equal(await store.setRetired('d7', true).then((r) => 'error' in r), true);
  });

  it('keeps retired decisions in the history; only past MAX_KEPT the oldest retired ones go, never an active one', async () => {
    const store = await DecisionStore.load(fresh());
    const active = ok(await store.add({ text: 'still in force', quote: null, repo: null, by: null }));
    for (let i = 0; i < 3; i++) ok(await store.setRetired(ok(await store.add({ text: `d ${i}`, quote: null, repo: null, by: null })).id, true));
    assert.equal(store.list().length, 4, 'a retired decision does not disappear');
    for (let i = 0; i < MAX_KEPT; i++) ok(await store.setRetired(ok(await store.add({ text: `more ${i}`, quote: null, repo: null, by: null })).id, true));
    assert.equal(store.list().length, MAX_KEPT);
    assert.ok(store.list().some((d) => d.id === active.id), 'the active one stays');
    assert.ok(!store.list().some((d) => d.text === 'd 0'), 'the oldest retired one went');
  });

  it('saves one at a time, so two decisions written at once both reach the file in order', async () => {
    const file = fresh();
    const late = lateWrite();
    const store = await DecisionStore.load(file, { write: late.write });
    late.holdNext();
    await Promise.all([store.add({ text: 'first', quote: null, repo: null, by: null }), store.add({ text: 'second', quote: null, repo: null, by: null })]);
    const saved = JSON.parse(await readFile(file, 'utf8')) as { items: Array<{ text: string }> };
    assert.deepEqual(saved.items.map((d) => d.text), ['first', 'second']);
  });

  it('writes through a temp file: nothing but the file is left in the folder, and a broken file is refused', async () => {
    const folder = await mkdtemp(path.join(dir, 'own-'));
    const file = path.join(folder, 'decisions.json');
    await writeFile(file, '{ not json');
    await assert.rejects(DecisionStore.load(file), StoreFileError);
    assert.equal(await readFile(file, 'utf8'), '{ not json', 'the broken file is left as it is');
    await rm(file);
    const store = await DecisionStore.load(file);
    assert.deepEqual(store.list(), []);
    ok(await store.add({ text: 'kept', quote: null, repo: null, by: null }));
    assert.deepEqual(await readdir(folder), ['decisions.json']);
    assert.equal(JSON.parse(await readFile(file, 'utf8')).items.length, 1);
  });

  it('reads a file with rows it does not understand without losing the others', async () => {
    const file = fresh();
    await writeFile(file, JSON.stringify({ next: 4, items: [{ id: 'd1', text: 'good', createdAt: 1 }, { id: 'nope' }, 7, { id: 'd3', text: 'also', createdAt: 2, retiredAt: 3 }] }));
    const store = await DecisionStore.load(file);
    assert.deepEqual(store.list().map((d) => d.id), ['d1', 'd3']);
    assert.equal(ok(await store.add({ text: 'new', quote: null, repo: null, by: null })).id, 'd4');
  });
});
