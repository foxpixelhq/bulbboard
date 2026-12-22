import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import fsPromises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import {
  type ArchiveEntry,
  type ArchiveLimits,
  archiveLabel,
  archiveTmp,
  clearStaging,
  deleteArchives,
  limitsOf,
  planArchivePrune,
  readArchive,
  scratchMarker,
} from '../src/sessionArchive.ts';
import { scratch } from './helpers.ts';

const NOW = Date.parse('2026-11-11T12:00:00Z');
const DAY = 86_400_000;

/** Writes `files` (path under `dir` → size in bytes, or its text). */
function fill(dir: string, files: Record<string, number | string>): void {
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), typeof content === 'number' ? 'x'.repeat(content) : content);
  }
}

function job(files: Record<string, number | string>): string {
  const dir = scratch(null, 'archive-job');
  mkdirSync(path.join(dir, 'tmp'));
  fill(path.join(dir, 'tmp'), files);
  return dir;
}

const root = () => path.join(scratch(null, 'archive-root'), 'archive', 'sessions');
/** Files and links under `dir`, a link never followed. */
const filesIn = (dir: string, at = ''): string[] =>
  readdirSync(path.join(dir, at), { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? filesIn(dir, path.join(at, e.name)) : [path.join(at, e.name)]))
    .sort();

describe('scratchMarker', () => {
  it('knows node_modules folders and official Node downloads by name, and keeps everything else', () => {
    // The fourth value: the folder holds include/node/node_version.h, as an unpacked Node does.
    const cases: Array<[string, 'dir' | 'file', 'node_modules' | 'node-download' | null, boolean?]> = [
      ['node-v24.3.0-darwin-arm64', 'dir', 'node-download', true],
      ['node-v24.3.0', 'dir', 'node-download', true],
      ['node-v24.3.0', 'dir', null],
      ['node-v24.3.0-report', 'dir', null, true],
      ['my-node-v24.3.0', 'dir', null, true],
      ['node-v24', 'dir', null, true],
      ['node-v24.3.0', 'file', null, true],
      ['node_modules', 'dir', 'node_modules'],
      ['node_modules', 'file', null],
      ['node_modules.bak', 'dir', null],
      ['my_node_modules', 'dir', null],
      ['Node_Modules', 'dir', null],
      ['node-v24.3.0-darwin-arm64.tar.gz', 'file', 'node-download'],
      ['node-v24.3.0-linux-x64.tar.xz', 'file', 'node-download'],
      ['node-v24.3.0-linux-ppc64le.tar.gz', 'file', 'node-download'],
      ['node-v24.3.0-aix-ppc64.tar.gz', 'file', 'node-download'],
      ['node-v24.3.0-win-x64.zip', 'file', 'node-download'],
      ['node-v24.3.0-win-arm64.7z', 'file', 'node-download'],
      ['node-v24.3.0-x64.msi', 'file', 'node-download'],
      ['node-v24.3.0.pkg', 'file', 'node-download'],
      ['node-v24.3.0.tar.gz', 'file', 'node-download'],
      ['node-v24.3.0-headers.tar.xz', 'file', 'node-download'],
      // Near misses, all kept.
      ['node-v24.3.0.tar.gz', 'dir', null],
      ['node-v24.3.0-darwin-arm64', 'dir', null],
      ['node-v24.3.0-darwin-arm64.log', 'file', null],
      ['node-v24.3.0-report.zip', 'file', null],
      ['node-v24.3.0-notes.md', 'file', null],
      ['node-v24.3.0.tar.gz.sha256', 'file', null],
      ['node-v24.tar.gz', 'file', null],
      ['node-24.3.0.tar.gz', 'file', null],
      ['my-node-v24.3.0.tar.gz', 'file', null],
      ['node.tar.gz', 'file', null],
      ['server.log', 'file', null],
      ['logs', 'dir', null],
      ['home', 'dir', null],
      ['clone', 'dir', null],
      ['.git', 'dir', null],
    ];
    for (const [name, kind, marker, header] of cases) assert.equal(scratchMarker(name, kind === 'dir', header), marker, `${kind} ${name}${header ? ' with the header' : ''}`);
  });
});

describe('archiveTmp', () => {
  it('copies every file of tmp/ into its own archive folder, never into an existing one', async () => {
    const dir = job({ 'notes.md': 'kept\n', 'sub/data.json': '{}' });
    const to = root();

    const first = await archiveTmp(dir, to, 'worker-abcd1234', NOW);
    assert.equal(first!.dir, path.join(to, 'worker-abcd1234'));
    assert.equal(first!.files, 2);
    assert.equal(readFileSync(path.join(first!.dir!, 'notes.md'), 'utf8'), 'kept\n');
    assert.equal(readFileSync(path.join(first!.dir!, 'sub', 'data.json'), 'utf8'), '{}');
    assert.ok(existsSync(path.join(dir, 'tmp', 'notes.md')), 'a copy: claude rm deletes the original');

    const second = await archiveTmp(dir, to, 'worker-abcd1234', NOW);
    assert.equal(second!.dir, path.join(to, `worker-abcd1234-${NOW}`));
    assert.deepEqual(readdirSync(first!.dir!).sort(), ['notes.md', 'sub']);
    assert.deepEqual((await readArchive(to)).map((e) => e.name).sort(), ['worker-abcd1234', `worker-abcd1234-${NOW}`], 'no staging folder is left');
  });

  it('keeps nothing when tmp/ holds no file', async () => {
    const to = root();
    assert.equal(await archiveTmp(scratch(null, 'archive-no-tmp'), to, 'x-1', NOW), null);
    const empty = job({});
    mkdirSync(path.join(empty, 'tmp', 'only', 'folders'), { recursive: true });
    mkdirSync(path.join(empty, 'tmp', 'node_modules'));
    assert.equal(await archiveTmp(empty, to, 'x-2', NOW), null);
    assert.equal(existsSync(to), false, 'no archive folder for nothing');
  });

  it('throws, so the session stays, when a file goes while tmp/ is read: only a missing tmp/ means nothing', async (t) => {
    const dir = job({ 'a.md': 1, 'gone.md': 1 });
    const real = fsPromises.lstat;
    t.mock.method(fsPromises, 'lstat', async (file: string) => {
      if (file.endsWith('gone.md')) rmSync(file);
      return real(file);
    });
    syncBuiltinESMExports();
    t.after(() => {
      t.mock.restoreAll();
      syncBuiltinESMExports();
    });
    await assert.rejects(archiveTmp(dir, root(), 'w-5', NOW), { code: 'ENOENT' });
  });

  it('measures a scratch folder with more files below it than one call takes arguments', async (t) => {
    const dir = job({ 'a.md': 1, 'node_modules/.pnpm/x': 1 });
    const { readdir, lstat } = fsPromises;
    const many = Array.from({ length: 200_000 }, (_, i) => ({ name: `f${i}`, isDirectory: () => false, isFile: () => true }));
    t.mock.method(fsPromises, 'readdir', async (folder: string, options: object) => (folder.endsWith('.pnpm') ? many : readdir(folder, options as never)));
    t.mock.method(fsPromises, 'lstat', async (file: string) => (file.includes(`.pnpm${path.sep}`) ? { size: 1 } : lstat(file)));
    syncBuiltinESMExports();
    t.after(() => {
      t.mock.restoreAll();
      syncBuiltinESMExports();
    });
    const result = await archiveTmp(dir, root(), 'w-6', NOW);
    assert.deepEqual(result!.scratch, { items: 1, bytes: 200_000 });
  });

  it('leaves out what a scratch marker names, counts only what it keeps, and follows no link', async () => {
    const outside = scratch(null, 'archive-outside');
    fill(outside, { 'secret.txt': 5 });
    const dir = job({
      'report.md': 10,
      'server.log': 10,
      'home/.zshrc': 1,
      'clone/.git/HEAD': 1,
      'node_modules/a/index.js': 30,
      'sub/node_modules/b.js': 20,
      'node-v24.3.0-darwin-arm64.tar.gz': 40,
      // An unpacked Node, told by its header; a folder that only has the name stays.
      'node-v24.3.0-darwin-arm64/include/node/node_version.h': 2,
      'node-v24.3.0-darwin-arm64/bin/node': 8,
      'node-v22.1.0/notes.md': 1,
    });
    symlinkSync(outside, path.join(dir, 'tmp', 'link'));
    const to = root();

    const result = (await archiveTmp(dir, to, 'w-1', NOW))!;
    assert.deepEqual(filesIn(result.dir!), ['clone/.git/HEAD', 'home/.zshrc', 'link', 'node-v22.1.0/notes.md', 'report.md', 'server.log']);
    assert.ok(lstatSync(path.join(result.dir!, 'link')).isSymbolicLink(), 'the link is copied as a link');
    assert.equal(result.files, 6);
    assert.deepEqual(result.scratch, { items: 4, bytes: 100 });
    assert.deepEqual(result.tooBig, { items: 0, bytes: 0, names: [] });
  });

  it('says that everything was left out, and makes no folder then', async () => {
    const to = root();
    const result = (await archiveTmp(job({ 'node_modules/a.js': 7 }), to, 'w-2', NOW))!;
    assert.deepEqual(result, { dir: null, files: 0, scratch: { items: 1, bytes: 7 }, tooBig: { items: 0, bytes: 0, names: [] } });
    assert.equal(existsSync(to), false);
  });

  it('keeps at most the limit per session, smallest files first, and names what did not fit', async () => {
    const dir = job({ 'd.bin': 40, 'a.md': 10, 'sub/b.md': 20, 'c.md': 30, 'e.bin': 50 });
    const result = (await archiveTmp(dir, root(), 'w-3', NOW, { maxBytes: 60 }))!;
    assert.deepEqual(filesIn(result.dir!), ['a.md', 'c.md', 'sub/b.md'], 'exactly at the limit still fits');
    assert.equal(result.files, 3);
    assert.deepEqual(result.tooBig, { items: 2, bytes: 90, names: ['d.bin', 'e.bin'] });

    const none = (await archiveTmp(dir, root(), 'w-4', NOW, { maxBytes: 5 }))!;
    assert.equal(none.dir, null);
    assert.equal(none.tooBig.items, 5);
  });
});

describe('archiveLabel', () => {
  it('names the folder after the session, kept plain', () => {
    assert.equal(archiveLabel('fix-login', 'b7d46edc'), 'fix-login-b7d46edc');
    assert.equal(archiveLabel('../../etc passwd', 'b7d46edc'), 'etc-passwd-b7d46edc');
    assert.equal(archiveLabel(null, 'b7d46edc'), 'session-b7d46edc');
  });
});

const entry = (name: string, bytes: number, daysAgo: number | null, createdDaysAgo = daysAgo ?? 100): ArchiveEntry => ({
  name,
  bytes,
  archivedAt: daysAgo === null ? null : NOW - daysAgo * DAY,
  createdAt: NOW - createdDaysAgo * DAY,
});

describe('limitsOf', () => {
  it('reads the size setting as GB of 1024, and keeps 0 as off', () => {
    assert.deepEqual(limitsOf(2, 30), { maxBytes: 2_147_483_648, maxDays: 30 });
    assert.deepEqual(limitsOf(0, 0), { maxBytes: 0, maxDays: 0 });
  });
});

describe('planArchivePrune', () => {
  it('takes what is older than the days limit, then the oldest until the size limit holds', () => {
    const cases: Array<[string, ArchiveEntry[], Partial<ArchiveLimits>, string[]]> = [
      ['under both limits', [entry('a', 10, 1)], {}, []],
      ['exactly the size limit', [entry('a', 60, 2), entry('b', 40, 1)], {}, []],
      ['over the size limit: oldest first, only as many as needed', [entry('new', 50, 1), entry('old', 30, 3), entry('mid', 40, 2)], {}, ['old:size']],
      ['two must go', [entry('new', 90, 1), entry('old', 30, 3), entry('mid', 40, 2)], {}, ['old:size', 'mid:size']],
      ['exactly the days limit stays', [entry('a', 1, 30), entry('b', 1, 31)], {}, ['b:age']],
      ['what age takes no longer counts for size', [entry('old', 90, 40), entry('new', 90, 1)], {}, ['old:age']],
      ['days 0 is off', [entry('a', 1, 400)], { maxDays: 0 }, []],
      ['size 0 is off', [entry('a', 1000, 1)], { maxBytes: 0 }, []],
      ['both off', [entry('a', 1000, 400)], { maxBytes: 0, maxDays: 0 }, []],
      ['unknown time: never by age', [entry('a', 1, null, 400)], {}, []],
      ['unknown time: by size in the order the folder was made', [entry('known', 60, 5), entry('newer', 60, null, 1), entry('older', 60, null, 9)], {}, ['older:size', 'known:size']],
      ['equal times: by name', [entry('b', 60, 1), entry('a', 60, 1)], {}, ['a:size']],
    ];
    for (const [what, entries, limits, gone] of cases) {
      const plan = planArchivePrune(entries, { maxBytes: 100, maxDays: 30, ...limits }, NOW);
      assert.deepEqual(plan.map((p) => `${p.name}:${p.why}`), gone, what);
    }
  });
});

describe('the archive on disk', () => {
  it('takes the archive time from the copy, not from the files in it', async () => {
    const dir = job({ 'old.md': 3 });
    const longAgo = new Date(NOW - 400 * DAY);
    utimesSync(path.join(dir, 'tmp', 'old.md'), longAgo, longAgo);
    const to = root();
    fill(to, { 'legacy/x.md': 3 });
    await archiveTmp(dir, to, 'fresh', NOW);

    const entries = await readArchive(to);
    assert.deepEqual(entries.map((e) => [e.name, e.archivedAt, e.bytes]).sort(), [['fresh', NOW, 3], ['legacy', null, 3]]);
    assert.deepEqual(planArchivePrune(entries, { maxBytes: 0, maxDays: 1 }, NOW), [], 'old file times in a fresh archive do not matter');
    assert.deepEqual(filesIn(path.join(to, 'fresh')), ['old.md'], 'the time is recorded outside the copied files');
  });

  it('leaves out a folder it cannot read, so it is never deleted, and says which', async (t) => {
    const to = root();
    fill(to, { 'open/a.md': 1, 'locked/inner/b.md': 1 });
    chmodSync(path.join(to, 'locked', 'inner'), 0o000);
    t.after(() => chmodSync(path.join(to, 'locked', 'inner'), 0o700));
    const unread: string[] = [];
    assert.deepEqual((await readArchive(to, (name, reason) => unread.push(`${name}: ${reason.slice(0, 6)}`))).map((e) => e.name), ['open']);
    assert.deepEqual(unread, ['locked: EACCES']);
  });

  it('deletes only real folders that sit directly in the archive, and never through a link', async () => {
    const outside = scratch(null, 'archive-kept');
    fill(outside, { 'precious.txt': 9 });
    const to = root();
    fill(to, { 'one/a.md': 4, 'one/deep/b.md': 4, 'two/c.md': 4, 'stray.txt': 4, '.mine/d.md': 4 });
    symlinkSync(outside, path.join(to, 'linked'));
    symlinkSync(outside, path.join(to, 'one', 'inner'));
    // As a Go module cache is: nothing in it can be unlinked until it is writable again.
    chmodSync(path.join(to, 'one', 'deep'), 0o500);

    const entries = await readArchive(to);
    assert.deepEqual(entries.map((e) => e.name).sort(), ['one', 'two']);
    const link = lstatSync(path.join(to, 'one', 'inner')).size;
    assert.equal(entries.find((e) => e.name === 'one')!.bytes, 4 + 4 + link, 'a link counts as itself, not as what it points to');

    const done = await deleteArchives(to, ['one', 'two', 'linked', 'stray.txt', '.mine', '..', 'gone']);
    assert.deepEqual(done.deleted, ['one', 'two']);
    assert.deepEqual(done.failed, []);
    assert.deepEqual(readdirSync(to).sort(), ['.mine', 'linked', 'stray.txt']);
    assert.equal(readFileSync(path.join(outside, 'precious.txt'), 'utf8'), 'x'.repeat(9));
  });

  it('refuses an archive root that is a link, and reads nothing where there is no archive', async () => {
    const elsewhere = scratch(null, 'archive-elsewhere');
    fill(elsewhere, { 'folder/a.md': 1, '.staging-ab/b.md': 1 });
    const to = path.join(scratch(null, 'archive-linked-root'), 'sessions');
    symlinkSync(elsewhere, to);
    await assert.rejects(readArchive(to), /is a link/);
    await assert.rejects(deleteArchives(to, ['folder']), /is a link/);
    await assert.rejects(clearStaging(to), /is a link/);
    assert.deepEqual(readdirSync(elsewhere).sort(), ['.staging-ab', 'folder']);
    assert.deepEqual(await readArchive(root()), []);
  });

  it('clears staging folders an interrupted copy left, and nothing else', async () => {
    const outside = scratch(null, 'archive-staging-outside');
    fill(outside, { 'keep.txt': 1 });
    const to = root();
    fill(to, { '.staging-ab12/half.md': 1, 'whole/a.md': 1, '.mine/d.md': 1 });
    symlinkSync(outside, path.join(to, '.staging-link'));
    await clearStaging(to);
    assert.deepEqual(readdirSync(to).sort(), ['.mine', '.staging-link', 'whole']);
    assert.ok(existsSync(path.join(outside, 'keep.txt')));
    await clearStaging(root());
  });
});
