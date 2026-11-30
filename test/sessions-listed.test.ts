// GET /api/sessions in the real server (src/main.ts) right after it starts: the list is empty until the
// first `claude agents` read ends, and the answer says so (`listed`), so `bulbboard wait` does not call
// a running session unknown (seen once: two waits ended "No session called …" at once).
// A fake claude on PATH answers `agents` only once a gate file exists.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type RunningBulbboard, startBulbboard } from './helpers.ts';

describe('the session list right after the server starts', () => {
  const TOKEN = 'test-token-0123456789';
  const home = mkdtempSync(path.join(tmpdir(), 'bulbboard-listed-'));
  const appDir = path.join(home, '.config', 'bulbboard');
  const gate = path.join(home, 'agents-may-answer');
  const worker = { pid: 1, id: 'aa000001', cwd: home, kind: 'background', startedAt: 1, sessionId: 'w-conv', name: 'worker', status: 'busy', state: 'working' };
  let running: RunningBulbboard | null = null;

  before(async () => {
    const bin = path.join(home, 'bin');
    mkdirSync(bin);
    mkdirSync(appDir, { recursive: true });
    writeFileSync(
      path.join(home, 'fake-claude.mjs'),
      `import { existsSync } from 'node:fs';
const args = process.argv.slice(2);
if (args[0] === 'agents') {
  // Held until the test lets it answer, as a slow first read after a restart is.
  while (!existsSync(${JSON.stringify(gate)})) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  console.log(JSON.stringify([${JSON.stringify(worker)}]));
}
`,
    );
    writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(path.join(home, 'fake-claude.mjs'))} "$@"\n`);
    chmodSync(path.join(bin, 'claude'), 0o755);
    running = await startBulbboard({ PATH: `${bin}:/usr/bin:/bin`, HOME: home, BULBBOARD_HOME: appDir, BULBBOARD_TOKEN: TOKEN, BULBBOARD_ROOTS: home });
  });

  after(async () => {
    writeFileSync(gate, '');
    await running?.stop();
    await rm(home, { recursive: true, force: true });
  });

  function sessions() {
    return new Promise<{ sessions: Array<{ name: string | null }>; listed?: boolean }>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port: running!.port, path: '/api/sessions', headers: { authorization: `Bearer ${TOKEN}` } }, (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => (data += chunk));
        res.on('end', () => resolve(JSON.parse(data)));
      });
      req.on('error', reject);
      req.end();
    });
  }

  it('says the list is not read yet before the first read ends, and read once it has', async () => {
    const before = await sessions();
    assert.deepEqual(before.sessions, []);
    assert.equal(before.listed, false, 'an empty list before the first read is not a list of no sessions');

    writeFileSync(gate, '');
    let after = await sessions();
    for (let tries = 0; !after.listed && tries < 200; tries++) {
      await new Promise((r) => setTimeout(r, 50));
      after = await sessions();
    }
    assert.equal(after.listed, true);
    assert.deepEqual(
      after.sessions.map((s) => s.name),
      ['worker'],
    );
  });
});
