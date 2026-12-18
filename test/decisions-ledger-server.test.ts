// The real server (src/main.ts) started with a ledger of what Bulbboard typed into the orchestrator that
// it cannot read: for 24 hours no quote confirms a decision by itself, the log says why and until when,
// and the orchestrator is told. Scratch home, fake claude on PATH: nothing reads the real ~/.claude or
// ~/.config/bulbboard.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { DashboardState } from '../src/state.ts';
import { projectFolder } from '../src/transcripts.ts';
import { type RunningBulbboard, SessionRelays, sessionsRead, startBulbboard } from './helpers.ts';

describe('a ledger of typed text that cannot be read', () => {
  const TOKEN = 'test-token-0123456789';
  const home = mkdtempSync(path.join(tmpdir(), 'bulbboard-ledger-server-'));
  const appDir = path.join(home, '.config', 'bulbboard');
  const orchestratorDir = path.join(appDir, 'orchestrator');
  const transcript = path.join(home, '.claude', 'projects', projectFolder(orchestratorDir), 'orchestrator-sid.jsonl');
  let running: RunningBulbboard | null = null;
  // Each session's claude process is a process of its own, which the server proves the session by.
  const relays = new SessionRelays();
  const sessions = [{ cwd: orchestratorDir, kind: 'background', id: 'ab0000or', name: 'bulbboard-orchestrator', sessionId: 'orchestrator-sid', status: 'idle', state: 'done', ...relays.of('orchestrator-sid') }];

  before(async () => {
    const bin = path.join(home, 'bin');
    mkdirSync(bin);
    mkdirSync(path.join(home, 'code'), { recursive: true });
    mkdirSync(path.dirname(transcript), { recursive: true });
    mkdirSync(appDir, { recursive: true });
    writeFileSync(path.join(appDir, 'settings.json'), JSON.stringify({ adaptToMac: 'off' }));
    writeFileSync(path.join(appDir, 'typed-into-orchestrator.json'), '{ cut off half way');
    const message = { type: 'user', timestamp: new Date(Date.now() - 3_600_000).toISOString(), origin: { kind: 'human' }, promptSource: 'typed', message: { role: 'user', content: 'Up to four tasks at once, no more.' } };
    appendFileSync(transcript, `${JSON.stringify(message)}\n`);
    writeFileSync(path.join(home, 'fake-claude.mjs'), `if (process.argv[2] === 'agents') console.log(${JSON.stringify(JSON.stringify(sessions))});\n`);
    writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(path.join(home, 'fake-claude.mjs'))} "$@"\n`);
    chmodSync(path.join(bin, 'claude'), 0o755);
    running = await startBulbboard({
      PATH: `${bin}:/usr/bin:/bin`,
      HOME: home,
      BULBBOARD_HOME: appDir,
      BULBBOARD_TOKEN: TOKEN,
      BULBBOARD_ROOTS: path.join(home, 'code'),
      BULBBOARD_OPERATOR: 'Ada',
    });
    // Who calls is told by the session list, so the tests begin once it has been read.
    await sessionsRead(async () => (await call('GET', '/api/state')).body);
    assert.match(JSON.stringify((await call('GET', '/api/sessions')).body), /orchestrator-sid/, 'the sessions are listed');
  });

  after(async () => {
    relays.close();
    await running?.stop();
    await rm(home, { recursive: true, force: true });
  });

  function call(method: string, route: string, body?: unknown, session?: string) {
    // A call that names a session comes from that session's own process, as the CLI in it does.
    if (session) {
      const headers = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json', 'x-bulbboard-session': session };
      return relays.json(session, { port: running!.port, method, path: route, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    }
    return new Promise<{ status: number; body: Record<string, unknown> }>((resolve, reject) => {
      const req = request(
        {
          host: '127.0.0.1',
          port: running!.port,
          method,
          path: route,
          headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json', ...(session ? { 'x-bulbboard-session': session } : {}) },
        },
        (res) => {
          let data = '';
          res.setEncoding('utf8');
          res.on('data', (chunk: string) => (data += chunk));
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body: JSON.parse(data) as Record<string, unknown> }));
        },
      );
      req.on('error', reject);
      req.end(body === undefined ? undefined : JSON.stringify(body));
    });
  }

  it('confirms no quote by itself, even one Ada typed, says why to the orchestrator and in the log, and keeps that on disk', async () => {
    const written = await call('POST', '/api/actions/decisions.add', { text: 'Up to 4 workers at a time', quote: 'Up to four tasks at once, no more.' }, 'orchestrator-sid');
    assert.equal(written.status, 200, JSON.stringify(written.body));
    assert.match(String(written.body.message), /Not confirmed: Bulbboard could not read its record of what it typed into you, so no quote confirms by itself until \d\d:\d\d/);
    const state = (await call('GET', '/api/state')).body as unknown as DashboardState;
    assert.equal(state.decisions.items[0]!.confirmedAt, null);
    assert.match(running!.output(), /Could not read .*typed-into-orchestrator\.json .*no quote confirms a decision by itself until/);
    assert.equal(typeof (JSON.parse(readFileSync(path.join(appDir, 'typed-into-orchestrator.json'), 'utf8')) as { untrustedUntil?: number }).untrustedUntil, 'number');
  });
});
