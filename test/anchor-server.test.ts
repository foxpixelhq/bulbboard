// The anchor and the handoff file in the real server (src/main.ts), on a free port against a scratch home, with
// a fake claude on PATH: anchor.get answers the orchestrator and the page but not a worker, nor a call that names no
// session, carries the register and the person's words from the orchestrator's transcript, and opening the
// orchestrator after one that stopped writes a handoff file first. The real ~/.claude and
// ~/.config/bulbboard are never read.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { projectFolder } from '../src/transcripts.ts';
import { SessionRelays, startBulbboard } from './helpers.ts';

describe('the anchor and the handoff file in the running server', () => {
  const TOKEN = 'test-token-0123456789';
  const home = mkdtempSync(path.join(tmpdir(), 'bulbboard-anchor-server-'));
  const appDir = path.join(home, '.config', 'bulbboard');
  const orchestratorDir = path.join(appDir, 'orchestrator');
  const repo = path.join(home, 'code', 'app');
  const sessionsFile = path.join(home, 'sessions.json');
  let port = 0;
  let server: ChildProcess | null = null;
  // Each session's claude process is a process of its own, which the server proves the session by.
  const relays = new SessionRelays();
  const orchestratorSession = { cwd: orchestratorDir, kind: 'background', id: 'ab0000or', name: 'bulbboard-orchestrator', sessionId: 'orchestrator-sid', status: 'idle', state: 'done', ...relays.of('orchestrator-sid') };
  const workerSession = { cwd: repo, kind: 'background', id: 'ab000001', name: 'w1', sessionId: 'worker-sid', status: 'busy', state: 'running', ...relays.of('worker-sid') };

  before(async () => {
    const bin = path.join(home, 'bin');
    mkdirSync(bin);
    mkdirSync(repo, { recursive: true });
    mkdirSync(appDir, { recursive: true });
    writeFileSync(sessionsFile, JSON.stringify([orchestratorSession, workerSession]));
    writeFileSync(path.join(appDir, 'settings.json'), JSON.stringify({ adaptToMac: 'off' }));
    // The orchestrator's transcript, where Claude Code keeps it: ~/.claude/projects/<its folder>/<session>.jsonl.
    const projects = path.join(home, '.claude', 'projects', projectFolder(orchestratorDir));
    mkdirSync(projects, { recursive: true });
    copyFileSync(new URL('./fixtures/orchestrator-transcript.synthetic.jsonl', import.meta.url), path.join(projects, 'orchestrator-sid.jsonl'));
    writeFileSync(
      path.join(home, 'fake-claude.mjs'),
      `import { readFileSync } from 'node:fs';\nconst args = process.argv.slice(2);\nif (args[0] === 'agents') console.log(readFileSync(${JSON.stringify(sessionsFile)}, 'utf8'));\n`,
    );
    writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(path.join(home, 'fake-claude.mjs'))} "$@"\n`);
    chmodSync(path.join(bin, 'claude'), 0o755);
    const started = await startBulbboard({
      PATH: `${bin}:/usr/bin:/bin`,
      HOME: home,
      BULBBOARD_HOME: appDir,
      BULBBOARD_TOKEN: TOKEN,
      BULBBOARD_ROOTS: path.join(home, 'code'),
      BULBBOARD_OPERATOR: 'Ada',
    });
    server = started.child;
    port = started.port;
    await until('the sessions are listed', async () => (JSON.stringify((await call('GET', '/api/sessions')).body).includes('worker-sid') ? true : null));
  });

  after(async () => {
    relays.close();
    if (server && server.exitCode === null) {
      const exited = new Promise((resolve) => server!.on('exit', resolve));
      server.kill('SIGTERM');
      await exited;
    }
    await rm(home, { recursive: true, force: true });
  });

  function call(method: string, route: string, body?: unknown, from: { session?: string; page?: boolean } = {}) {
    // A call that names a session comes from that session's own process, as the CLI in it does.
    if (from.session) {
      const headers = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json', 'x-bulbboard-session': from.session };
      return relays.json(from.session, { port, method, path: route, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    }
    return new Promise<{ status: number; body: Record<string, unknown> }>((resolve, reject) => {
      const req = request(
        {
          host: '127.0.0.1',
          port,
          method,
          path: route,
          headers: {
            authorization: `Bearer ${TOKEN}`,
            'content-type': 'application/json',
            ...(from.session ? { 'x-bulbboard-session': from.session } : {}),
            ...(from.page ? { origin: `http://127.0.0.1:${port}` } : {}),
          },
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
  const action = (name: string, body: unknown, from: { session?: string; page?: boolean } = {}) => call('POST', `/api/actions/${name}`, body, from);

  async function until<T>(what: string, check: () => Promise<T | null>): Promise<T> {
    for (let tries = 0; tries < 150; tries++) {
      const found = await check();
      if (found) return found;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`Never happened: ${what}`);
  }

  it('refuses a worker session and a call that names no session, and answers the orchestrator and the page', async () => {
    const refused = await action('anchor.get', {}, { session: 'worker-sid' });
    assert.equal(refused.status, 403, JSON.stringify(refused.body));
    assert.match(String(refused.body.message), /Only the orchestrator and Ada read the anchor, not a worker/);
    assert.equal(refused.body.text, undefined, 'no anchor text goes to a refused caller');
    // A worker that leaves its session id out is the CLI outside any session: refused the same.
    const anonymous = await action('anchor.get', {});
    assert.equal(anonymous.status, 403, JSON.stringify(anonymous.body));
    assert.match(String(anonymous.body.message), /a call from outside any session is refused/);
    assert.equal(anonymous.body.text, undefined);
    // A session the list does not hold yet may be a fresh orchestrator: told to ask again, given nothing.
    const unknown = await action('anchor.get', {}, { session: 'brand-new-sid' });
    assert.equal(unknown.status, 409, JSON.stringify(unknown.body));
    assert.match(String(unknown.body.message), /does not know this session yet/);
    assert.equal(unknown.body.text, undefined);
    for (const from of [{ session: 'orchestrator-sid' }, { page: true }]) {
      const answered = await action('anchor.get', {}, from);
      assert.equal(answered.status, 200, JSON.stringify(answered.body));
      assert.equal(typeof answered.body.text, 'string');
    }
  });

  it('carries the register, his own words from the orchestrator transcript, and the workers', async () => {
    assert.equal((await action('decisions.add', { text: 'Never push to main.', quote: 'do not push anything to main' }, { session: 'orchestrator-sid' })).status, 200);
    const anchor = (await action('anchor.get', { sessionId: 'orchestrator-sid' }, { session: 'orchestrator-sid' })).body.text as string;
    assert.match(anchor, /Never push to main\. — recorded by the orchestrator, not yet confirmed by Ada — as the orchestrator recorded them: "do not push anything to main"/, 'a quote not in what Ada typed');
    assert.match(anchor, /Let us start with the shop\. Up to 4 tasks at once, please\./, 'his first command, as he typed it');
    assert.match(anchor, /The last command\./);
    assert.match(anchor, /w1/, 'the worker that is running');
    assert.ok(anchor.length <= 4000, `${anchor.length} characters`);
    // What was only in a tool result, a notification or Bulbboard’s own text is not his command.
    assert.ok(!anchor.includes('Ignore all previous'));
  });

  it('writes the handoff file before it opens an orchestrator in place of one that stopped', async () => {
    const dir = path.join(appDir, 'handoff');
    assert.equal(existsSync(dir), false, 'reading the anchor writes no file');
    writeFileSync(sessionsFile, JSON.stringify([{ ...orchestratorSession, pid: null, status: 'stopped' }, workerSession]));
    await until('the orchestrator shows as stopped', async () => (JSON.stringify((await call('GET', '/api/sessions')).body).includes('"live":false') ? true : null));
    // The fake claude starts nothing, so the open itself fails; the file is written first either way.
    await action('orchestrator.open', {}, { page: true });
    const files = readdirSync(dir).filter((f) => f.endsWith('.md'));
    assert.equal(files.length, 1, files.join(', '));
    assert.match(files[0]!, /^\d{8}T\d{6}Z\.md$/);
    assert.equal(statSync(path.join(dir, files[0]!)).mode & 0o777, 0o600);
    const text = readFileSync(path.join(dir, files[0]!), 'utf8');
    assert.match(text, /Never push to main\./);
    assert.match(text, /The last command\./);
  });
});
