// The test helpers every other file leans on (test/helpers.ts): a scratch folder is never left behind,
// and the real server, started on a port another process takes first, starts again on another one.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { freePort, scratch, sessionsRead, startBulbboard } from './helpers.ts';

const HELPERS = path.join(import.meta.dirname, 'helpers.ts');

describe('scratch', () => {
  it('removes the folder after the test whose context it was given', async (t) => {
    let dir = '';
    await t.test('makes it', (inner) => {
      dir = scratch(inner, 'helpers-after');
      assert.match(path.basename(dir), /^bulbboard-helpers-after-\w{6}$/);
      assert.ok(existsSync(dir));
    });
    assert.ok(dir !== '' && !existsSync(dir), `${dir} is gone once its test ended`);
  });

  it('removes a folder made without a context, and a read-only one, when the process ends', async () => {
    // A process of its own makes them and exits; the folders must be gone after it.
    const script = [
      `import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';`,
      `import path from 'node:path';`,
      `const { scratch } = await import(${JSON.stringify(HELPERS)});`,
      `const plain = scratch(null, 'helpers-exit');`,
      `writeFileSync(path.join(plain, 'a'), 'x');`,
      `const locked = scratch(null, 'helpers-locked');`,
      `mkdirSync(path.join(locked, 'inner'));`,
      `writeFileSync(path.join(locked, 'inner', 'b'), 'y');`,
      `chmodSync(path.join(locked, 'inner'), 0o500);`,
      `console.log(JSON.stringify([plain, locked]));`,
    ].join('\n');
    const out = await new Promise<string>((resolve, reject) =>
      execFile(process.execPath, ['--input-type=module', '-e', script], (err, stdout) => (err ? reject(err) : resolve(stdout))),
    );
    const dirs = JSON.parse(out) as string[];
    assert.equal(dirs.length, 2);
    for (const dir of dirs) assert.ok(!existsSync(dir), `${dir} is gone after the process ended`);
  });
});

describe('sessionsRead', () => {
  it('waits through failed reads, as the poller tries again, and says each new error once', async () => {
    const reads = [
      { updatedAt: null, error: null },
      { updatedAt: null, error: 'claude did not answer' },
      { updatedAt: null, error: 'claude did not answer' },
      { updatedAt: null, error: 'claude is not on PATH' },
      { updatedAt: 1, error: null },
    ];
    let asked = 0;
    const said: string[] = [];
    await sessionsRead(async () => ({ sources: { sessions: reads[Math.min(asked++, reads.length - 1)] } }), (line) => void said.push(line));
    assert.equal(asked, reads.length, 'read until the list was read');
    assert.deepEqual(said, [
      'the server could not read the sessions yet, and tries again: claude did not answer',
      'the server could not read the sessions yet, and tries again: claude is not on PATH',
    ]);
  });
});

describe('startBulbboard', () => {
  it('starts again on another port when the one it picked is taken before the server listens', { timeout: 90_000 }, async (t) => {
    // What a parallel test file does in the gap between freePort() and the server's listen: take the port.
    const taker = createServer();
    const taken = await new Promise<number>((resolve) => taker.listen(0, '127.0.0.1', () => resolve((taker.address() as { port: number }).port)));
    t.after(() => taker.close());
    const home = scratch(t, 'helpers-start');
    const bin = path.join(home, 'bin');
    mkdirSync(bin);
    writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\necho "[]"\n');
    chmodSync(path.join(bin, 'claude'), 0o755);
    const picked: number[] = [];
    const server = await startBulbboard(
      { PATH: `${bin}:/usr/bin:/bin`, HOME: home, BULBBOARD_HOME: path.join(home, '.config', 'bulbboard'), BULBBOARD_TOKEN: 'helpers-token-0123456789' },
      { pickPort: async () => (picked.push(picked.length === 0 ? taken : await freePort()), picked.at(-1)!) },
    );
    t.after(() => server.stop());
    assert.equal(picked.length, 2, 'a second port after the first was taken');
    assert.equal(picked[0], taken);
    assert.equal(server.port, picked[1]);
    const res = await fetch(`http://127.0.0.1:${server.port}/api/version`, { signal: AbortSignal.timeout(10_000) });
    assert.equal(res.status, 200, 'the server it returns answers on its port');
  });

  it('leaves nothing in a scratch folder made before the server, whichever of the two t.after hooks runs first', { timeout: 90_000 }, async (t) => {
    // node:test runs t.after hooks in the order they were registered: the folder is removed first, the server stopped after.
    // The server here is a stand-in that, stopping on SIGTERM, writes into its folder as the real one does (and so makes the folder again).
    let home = '';
    await t.test('a test that makes its folder, then starts the server', async (inner) => {
      home = scratch(inner, 'helpers-order');
      const main = path.join(home, 'main.mjs');
      writeFileSync(
        main,
        [
          `import { mkdirSync, writeFileSync } from 'node:fs';`,
          `process.on('SIGTERM', () => { mkdirSync(process.env.HOME, { recursive: true }); writeFileSync(process.env.HOME + '/state.json', '{}'); process.exit(0); });`,
          `console.log('Bulbboard is running.');`,
          `setInterval(() => {}, 1000);`,
        ].join('\n'),
      );
      const server = await startBulbboard({ PATH: '/usr/bin:/bin', HOME: home }, { main });
      inner.after(() => server.stop());
    });
    assert.ok(home !== '' && !existsSync(home), `${home} is gone once the test ended, the server stopped too`);
  });

  it('fails with the server output when it exits for another reason', { timeout: 60_000 }, async (t) => {
    const home = scratch(t, 'helpers-bad');
    // node itself cannot start (a module to preload that is not there): no other port changes that.
    const env = { PATH: '/usr/bin:/bin', HOME: home, BULBBOARD_HOME: path.join(home, 'app'), BULBBOARD_TOKEN: 'helpers-token-0123456789', NODE_OPTIONS: '--require /nonexistent/preload.cjs' };
    let tries = 0;
    const attempt = startBulbboard(env, { pickPort: async () => (tries++, freePort()) });
    // Never a server left behind, whatever the outcome.
    attempt.then((server) => server.stop(), () => {});
    await assert.rejects(attempt, (err: Error) => /before it was running/.test(err.message) && /preload\.cjs/.test(err.message));
    assert.equal(tries, 1, 'not tried again on another port');
  });
});
