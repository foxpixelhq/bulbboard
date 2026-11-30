// The register from before the one age-out rule, loaded by this version (src/decisions.ts, DecisionStore.load):
// a file shaped like a real one that filled up (test/decisions-shape.ts) keeps its newest RECENT_KEPT unpinned
// decisions in force and moves the rest to history by age in one batch, confirms nothing, keeps every id and
// `next`, leaves a copy of the old file, writes atomically, and a second load changes nothing.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { COPIES_KEPT, type Decision, DecisionStore, RECENT_KEPT, recency } from '../src/decisions.ts';
import { liveShapedFile } from './decisions-shape.ts';

const NOW = Date.UTC(2026, 10, 21, 9);

describe('loading a register from before the one age-out rule', () => {
  let dir = '';
  let n = 0;
  before(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'bulbboard-decisions-migrate-'));
  });
  after(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  /** A folder of its own with the register written as `raw`, and its bytes. */
  async function onDisk(raw: unknown): Promise<{ file: string; bytes: Buffer; folder: string }> {
    const folder = await mkdtemp(path.join(dir, `case-${++n}-`));
    const file = path.join(folder, 'decisions.json');
    await writeFile(file, `${JSON.stringify(raw, null, 2)}\n`, { mode: 0o600 });
    return { file, bytes: await readFile(file), folder };
  }
  const copies = async (folder: string) => (await readdir(folder)).filter((f) => f.startsWith('decisions.json.before-age-out-')).sort();
  const reasons = (list: Decision[]) => list.filter((d) => d.retiredAt !== null).reduce<Record<string, number>>((all, d) => ({ ...all, [d.retiredReason!]: (all[d.retiredReason!] ?? 0) + 1 }), {});

  it('keeps the newest RECENT_KEPT in force, moves the oldest to history by age in one batch, and keeps everything else as it was', async () => {
    const raw = liveShapedFile();
    const before = raw.items.filter((d) => d.retiredAt === null);
    assert.equal(before.length, 50, 'the fixture is the full register');
    assert.ok(before.length > RECENT_KEPT, 'more than the bound is in force, so the load must settle it');
    const { file, bytes, folder } = await onDisk(raw);
    const s = await DecisionStore.load(file, { now: () => NOW });

    const list = s.list();
    assert.equal(list.length, raw.items.length, 'nothing is deleted');
    assert.deepEqual(list.map((d) => d.id), raw.items.map((d) => d.id), 'every id as it was, in order');
    assert.equal(s.active().length, RECENT_KEPT);
    assert.deepEqual(reasons(list), { replaced: 24, manual: 45, aged: 50 - RECENT_KEPT });
    // The oldest by recency go (a higher id wins a tie), worked out here from the file itself.
    const order = [...before].map((d) => list.find((x) => x.id === d.id)!).sort((a, b) => recency(a) - recency(b) || Number(a.id.slice(1)) - Number(b.id.slice(1)));
    const aged = list.filter((d) => d.retiredReason === 'aged');
    assert.deepEqual(aged.map((d) => d.id).sort(), order.slice(0, 50 - RECENT_KEPT).map((d) => d.id).sort());
    assert.equal(new Set(aged.map((d) => d.retiredBatch)).size, 1, 'one batch');
    assert.match(aged[0]!.retiredBatch!, /^b\d+$/);
    assert.ok(aged.every((d) => d.retiredAt === NOW));
    // Nothing is confirmed, pinned or changed on the way: the confirmation fields are the file's own. One confirmed by
    // a quote in other words than its text (once "the orchestrator's reading") has the quote in force now, its old
    // text as the note; one whose quote says the same keeps its text.
    let moved = 0;
    for (const d of list) {
      const was = raw.items.find((x) => x.id === d.id)!;
      const reading = was.confirmedBy === 'quote' && String(was.quote).startsWith('something else');
      moved += reading ? 1 : 0;
      assert.deepEqual(
        [d.text, d.note, d.quote, d.createdAt, d.confirmedAt, d.confirmedBy, d.quoteAt, d.replacedBy, d.pinned],
        [reading ? was.quote : was.text, reading ? was.text : null, was.quote, was.createdAt, was.confirmedAt, was.confirmedBy, was.quoteAt, was.replacedBy, false],
        d.id,
      );
    }
    assert.ok(moved > 0, 'the fixture holds such readings');
    // On disk: the same, with `next` as it was, and the old file kept beside it byte for byte.
    const stored = JSON.parse(await readFile(file, 'utf8')) as { next: number; items: Decision[] };
    assert.equal(stored.next, raw.next);
    assert.deepEqual(stored.items.map((d) => [d.id, d.retiredReason, d.text, d.note]), list.map((d) => [d.id, d.retiredReason, d.text, d.note]));
    const kept = await copies(folder);
    assert.equal(kept.length, 1);
    assert.deepEqual(await readFile(path.join(folder, kept[0]!)), bytes);
    // The next id is the file's next.
    const added = await s.add({ text: 'a new one', quote: null, repo: null, by: 'the orchestrator' });
    assert.ok(!('error' in added));
    assert.equal(added.id, `d${raw.next}`);
  });

  it('a second load changes nothing: same bytes, no new copy', async () => {
    const { file, folder } = await onDisk(liveShapedFile());
    await DecisionStore.load(file, { now: () => NOW });
    const settled = await readFile(file);
    const again = await DecisionStore.load(file, { now: () => NOW + 3_600_000 });
    assert.deepEqual(await readFile(file), settled);
    assert.equal((await copies(folder)).length, 1);
    assert.equal(again.active().length, RECENT_KEPT);
  });

  it('is deterministic: the same file loaded at another time ages out the same decisions', async () => {
    const one = await DecisionStore.load((await onDisk(liveShapedFile())).file, { now: () => NOW });
    const two = await DecisionStore.load((await onDisk(liveShapedFile())).file, { now: () => NOW + 86_400_000 });
    const agedIds = (s: DecisionStore) => s.list().filter((d) => d.retiredReason === 'aged').map((d) => d.id);
    assert.deepEqual(agedIds(one), agedIds(two));
  });

  it('confirms none of the ones that waited: they stay waiting in force or in history', async () => {
    const raw = liveShapedFile();
    for (const d of raw.items) if (d.retiredAt === null && d.confirmedBy === 'page') Object.assign(d, { confirmedAt: null, confirmedBy: null });
    const s = await DecisionStore.load((await onDisk(raw)).file, { now: () => NOW });
    const waitingBefore = raw.items.filter((d) => d.confirmedAt === null).map((d) => d.id).sort();
    assert.ok(waitingBefore.length > 25, 'most waited');
    assert.deepEqual(s.list().filter((d) => d.confirmedAt === null).map((d) => d.id).sort(), waitingBefore);
    assert.equal(s.active().length, RECENT_KEPT);
    assert.ok(s.list().every((d) => d.confirmedBatch === null));
  });

  it('Undo brings the aged batch back once there is room', async () => {
    const s = await DecisionStore.load((await onDisk(liveShapedFile())).file, { now: () => NOW });
    const batch = s.list().find((d) => d.retiredReason === 'aged')!.retiredBatch!;
    assert.match(((await s.restoreBatch(batch)) as { error: string }).error, /Undo does not fit/);
    for (const d of s.active().slice(0, 50 - RECENT_KEPT)) await s.setRetired(d.id, true);
    const undone = await s.restoreBatch(batch);
    assert.ok(!('error' in undone));
    assert.equal(undone.restored.length, 50 - RECENT_KEPT);
    assert.equal(undone.left, 0);
  });

  it('a register within the bound is read and not written, and gets no copy', async () => {
    const raw = liveShapedFile();
    let cut = 0;
    for (const d of raw.items) if (d.retiredAt === null && cut < 50 - RECENT_KEPT) (d.retiredAt = Number(d.createdAt) + 1), cut++;
    const { file, bytes, folder } = await onDisk(raw);
    const writes: string[] = [];
    const s = await DecisionStore.load(file, { now: () => NOW, write: async (_f, text) => void writes.push(text) });
    assert.equal(s.active().length, RECENT_KEPT);
    assert.deepEqual(writes, []);
    assert.deepEqual(await readFile(file), bytes);
    assert.deepEqual(await copies(folder), []);
  });

  it('a failed write leaves the old file whole and readable, says so in the log, and a later load settles it', async () => {
    const { file, bytes, folder } = await onDisk(liveShapedFile());
    const lines: string[] = [];
    const first = await DecisionStore.load(file, { now: () => NOW, write: async () => { throw new Error('disk full'); }, log: (line) => lines.push(line) });
    assert.equal(first.active().length, RECENT_KEPT, 'the server goes on with the register settled in memory');
    assert.match(lines.join('\n'), /^Left .*decisions\.json as it was: Bulbboard could not write it \(disk full\)\. The 10 older unpinned decisions show in Retired by age/);
    assert.deepEqual(await readFile(file), bytes, 'the old file as it was');
    assert.equal((await copies(folder)).length, 1, 'its copy was made first');
    const s = await DecisionStore.load(file, { now: () => NOW });
    assert.equal(s.active().length, RECENT_KEPT);
    assert.equal((await copies(folder)).length, 2, 'an earlier copy is never written over');
  });

  it('a copy it may not write (a read-only folder) leaves the file as it was and says so; the next change writes it', { skip: process.getuid?.() === 0 ? 'root writes anywhere' : false }, async () => {
    const { file, bytes, folder } = await onDisk(liveShapedFile());
    const lines: string[] = [];
    await chmod(folder, 0o500);
    try {
      const s = await DecisionStore.load(file, { now: () => NOW, log: (line) => lines.push(line) });
      assert.equal(s.active().length, RECENT_KEPT, 'the register is there, settled in memory');
      assert.equal(lines.length, 1);
      assert.match(lines[0]!, /^Left .*decisions\.json as it was: Bulbboard could not keep a copy of it \(EACCES\)\. .*nothing is deleted\.$/);
      assert.deepEqual(await readFile(file), bytes, 'the old file as it was');
      assert.deepEqual(await copies(folder), []);
    } finally {
      await chmod(folder, 0o700);
    }
    // Once the folder takes writes again, the next load makes the copy and settles the file.
    const again = await DecisionStore.load(file, { now: () => NOW + 1000 });
    assert.equal(again.active().length, RECENT_KEPT);
    assert.equal((await copies(folder)).length, 1);
    assert.equal(JSON.parse(await readFile(file, 'utf8')).items.filter((d: Decision) => d.retiredReason === 'aged').length, 50 - RECENT_KEPT);
  });

  it('every name for the copy taken: the file stays as it was, the log says so, and no copy is touched', async () => {
    const { file, bytes, folder } = await onDisk(liveShapedFile());
    const stamp = '20261121-090000';
    for (let n = 1; n <= 100; n++) await writeFile(`${file}.before-age-out-${stamp}${n === 1 ? '' : `-${n}`}`, `copy ${n}`);
    const lines: string[] = [];
    const s = await DecisionStore.load(file, { now: () => NOW, log: (line) => lines.push(line) });
    assert.equal(s.active().length, RECENT_KEPT);
    assert.match(lines.join('\n'), /could not keep a copy of it \(EEXIST\)/);
    assert.deepEqual(await readFile(file), bytes, 'the old file as it was');
    assert.equal((await copies(folder)).length, 100, 'every earlier copy is still there');
    assert.equal(await readFile(`${file}.before-age-out-${stamp}-7`, 'utf8'), 'copy 7', 'and none was written over');
  });

  it(`keeps the newest ${COPIES_KEPT} copies and deletes older ones, by time and then by number`, async () => {
    const { file, folder } = await onDisk(liveShapedFile());
    // -10 is newer than -9 and -2; by name alone -10 would sort before -2 and be the one deleted.
    const older = ['20261101-000000', '20261103-000000-2', '20261103-000000-9', '20261103-000000-10'];
    for (const name of older) await writeFile(`${file}.before-age-out-${name}`, name);
    await writeFile(`${file}.before-age-out-notes`, 'not a copy of ours');
    await DecisionStore.load(file, { now: () => NOW });
    assert.deepEqual(await copies(folder), [
      'decisions.json.before-age-out-20261103-000000-10',
      'decisions.json.before-age-out-20261103-000000-9',
      'decisions.json.before-age-out-20261121-090000',
      'decisions.json.before-age-out-notes',
    ]);
  });
});
