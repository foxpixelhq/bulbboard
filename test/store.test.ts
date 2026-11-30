import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { keepPrivate, writeAtomically } from '../src/store.ts';

const mode = async (file: string) => (await stat(file)).mode & 0o777;

describe('keepPrivate', () => {
  it('puts the folder back to 700 and the files named in it to 600', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'bulbboard-store-'));
    try {
      const dir = path.join(root, 'bulbboard');
      await mkdir(dir, { mode: 0o755 });
      await chmod(dir, 0o755);
      await writeFile(path.join(dir, 'server.log'), 'http://127.0.0.1:4747/#token=…\n', { mode: 0o644 });
      await writeFile(path.join(dir, 'notes.txt'), 'not named\n', { mode: 0o644 });

      await keepPrivate(dir, ['token', 'server.log', 'app-server.log']);
      assert.equal(await mode(dir), 0o700);
      assert.equal(await mode(path.join(dir, 'server.log')), 0o600);
      assert.equal(await mode(path.join(dir, 'notes.txt')), 0o644, 'only the files it is given');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('leaves alone what belongs to someone else, and a folder that is not there', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'bulbboard-store-'));
    try {
      await chmod(root, 0o755);
      await writeFile(path.join(root, 'server.log'), '', { mode: 0o644 });
      await keepPrivate(root, ['server.log'], (process.getuid?.() ?? 0) + 1);
      assert.equal(await mode(root), 0o755);
      assert.equal(await mode(path.join(root, 'server.log')), 0o644);
      await keepPrivate(path.join(root, 'missing'), ['server.log']);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe('writeAtomically', () => {
  it('writes a private file in a private new folder, and replaces the file whole', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'bulbboard-store-'));
    try {
      const file = path.join(root, 'new', 'token');
      await writeAtomically(file, 'one\n');
      await writeAtomically(file, 'two\n');
      assert.equal(await readFile(file, 'utf8'), 'two\n');
      assert.equal(await mode(file), 0o600);
      assert.equal(await mode(path.dirname(file)), 0o700);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('takes away its temp file when the write itself fails, and leaves the target as it was', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'bulbboard-store-'));
    try {
      const file = path.join(root, 'out.json');
      await writeFile(file, 'old\n');
      // ulimit -f 8: no file may grow past 4 KiB, so writing 200 kB fails with EFBIG after part of it landed.
      const script = `import { writeAtomically } from ${JSON.stringify(new URL('../src/store.ts', import.meta.url).href)};
        try { await writeAtomically(${JSON.stringify(file)}, 'x'.repeat(200000)); console.log('wrote'); } catch (err) { console.log(err.code); }`;
      const out = execFileSync('sh', ['-c', 'ulimit -f 8; exec "$0" --input-type=module -e "$1"', process.execPath, script], { encoding: 'utf8' });
      assert.equal(out.trim(), 'EFBIG');
      assert.equal(await readFile(file, 'utf8'), 'old\n');
      assert.deepEqual(await readdir(root), ['out.json']);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('leaves no temp file behind when the rename fails', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'bulbboard-store-'));
    try {
      // A file cannot be renamed over a folder that has something in it.
      const target = path.join(root, 'taken');
      await mkdir(path.join(target, 'inner'), { recursive: true });
      await assert.rejects(writeAtomically(target, 'x'));
      assert.deepEqual(await readdir(root), ['taken']);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
