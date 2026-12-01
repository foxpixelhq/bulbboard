// The start queue in the real server (src/main.ts), on a free port against a scratch home, with a fake
// claude on PATH that lists agents.json and records its arguments. Trunks is 1 and one
// worker runs, so a start is queued whatever load this Mac is under; Adapt to the Mac is off.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { type ChildProcess, execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startBulbboard } from './helpers.ts';

describe('the start queue in the running server', () => {
  const TOKEN = 'test-token-0123456789';
  const MAIN = fileURLToPath(new URL('../src/main.ts', import.meta.url));
  const home = mkdtempSync(path.join(tmpdir(), 'bulbboard-queue-server-'));
  const appDir = path.join(home, '.config', 'bulbboard');
  const repo = path.join(home, 'code', 'app');
  const agentsFile = path.join(home, 'agents.json');
  const log = path.join(home, 'claude-calls.jsonl');
  let port = 0;
  let server: ChildProcess | null = null;

  const worker = (live: boolean) => ({ ...(live ? { pid: 1 } : {}), id: 'aa000001', cwd: repo, kind: 'background', startedAt: 1, sessionId: 'w0-conv', name: 'w0', status: 'idle', state: live ? 'idle' : 'done' });
  const setAgents = (list: unknown[]) => writeFileSync(agentsFile, JSON.stringify(list));
  const starts = () =>
    existsSync(log)
      ? readFileSync(log, 'utf8')
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line) as string[])
          .filter((args) => args[0] === '--bg')
      : [];

  before(async () => {
    execFileSync('git', ['init', '-q', repo]);
    const bin = path.join(home, 'bin');
    mkdirSync(bin);
    mkdirSync(appDir, { recursive: true });
    writeFileSync(path.join(appDir, 'settings.json'), JSON.stringify({ maxBackground: 1, adaptToMac: 'off' }));
    setAgents([worker(true)]);
    writeFileSync(
      path.join(home, 'fake-claude.mjs'),
      `import { appendFileSync, readFileSync } from 'node:fs';
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n');
if (args[0] === '--bg') console.log('backgrounded · ab000001 · ' + args[2]);
else if (args[0] === 'agents') console.log(readFileSync(${JSON.stringify(agentsFile)}, 'utf8'));
else if (args[0] === 'auth') console.log(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', subscriptionType: 'pro' }));
`,
    );
    writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(path.join(home, 'fake-claude.mjs'))} "$@"\n`);
    chmodSync(path.join(bin, 'claude'), 0o755);

    // On a port of its own: startBulbboard tries another when a parallel test took this one first.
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
    assert.notEqual(port, 4747);
  });

  after(async () => {
    if (server && server.exitCode === null) {
      const exited = new Promise((resolve) => server!.on('exit', resolve));
      server.kill('SIGTERM');
      await exited;
    }
    await rm(home, { recursive: true, force: true });
  });

  function call(method: string, route: string, body: unknown, from: { session?: string; page?: boolean } = {}) {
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

  async function until<T>(what: string, check: () => Promise<T | null>): Promise<T> {
    for (let tries = 0; tries < 100; tries++) {
      const found = await check();
      if (found) return found;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`Never happened: ${what}`);
  }

  type Row = { name: string; activity: string; queued?: { why: string } };
  const rows = async () => (await call('GET', '/api/sessions', undefined)).body as { sessions: Row[]; room: { free: number; full: string | null } };

  it('queues a start at the ceiling, lists it, and starts it by itself once a session stops', async () => {
    await until('the worker is listed', async () => ((await rows()).sessions.some((s) => s.name === 'w0' && s.activity === 'idle') ? true : null));
    let start = await call('POST', '/api/actions/sessions.start', { repo: 'app', name: 'w1', prompt: 'fix it' }, { session: 'caller-sid' });
    for (let tries = 0; /No scanned repo/.test(String(start.body.message)) && tries < 100; tries++) {
      await new Promise((r) => setTimeout(r, 200));
      start = await call('POST', '/api/actions/sessions.start', { repo: 'app', name: 'w1', prompt: 'fix it' }, { session: 'caller-sid' });
    }
    assert.equal(start.status, 200, JSON.stringify(start.body));
    assert.equal(start.body.queued, true);
    assert.equal(start.body.message, 'Queued w1: it starts by itself when a background session stops. 1 background session is already running, the limit is 1.');
    assert.deepEqual(starts(), [], 'nothing started');
    assert.ok(existsSync(path.join(appDir, 'start-queue.json')));

    const listed = await rows();
    const row = listed.sessions.find((s) => s.name === 'w1');
    assert.equal(row?.activity, 'queued');
    assert.match(row?.queued?.why ?? '', /the limit is 1/);
    assert.equal(listed.room.free, 0);
    const send = await call('POST', '/api/actions/sessions.send', { session: 'w1', text: 'hi' }, { session: 'caller-sid' });
    assert.equal(send.status, 409);
    assert.match(String(send.body.message), /waits in the start queue/);

    // The worker stops: the next read of the session list starts w1, with the brief and the task.
    setAgents([worker(false)]);
    await call('POST', '/api/refresh', { source: 'sessions' });
    const [args] = await until('w1 started', async () => (starts().length ? starts() : null));
    // The worker's settings come from the brief the queue kept (src/workerSettings.ts).
    assert.deepEqual([...args!.slice(0, 4), args![5]], ['--bg', '-n', 'w1', '--settings', '--']);
    assert.deepEqual(JSON.parse(args![4]!).permissions, { ask: ['Bash(git push:*)', 'Bash(git merge:*)', 'Bash(gh pr create:*)', 'Bash(gh pr merge:*)'], allow: ['Bash(bulbboard sync-main)', 'Bash(bulbboard push-branch)'], deny: ['Skill(plugin-authoring)'] });
    assert.match(args![6]!, /^fix it\n\n/);
    // Off the queue and started, but the session list (the fake claude's agents.json) does not show it yet: it stays a
    // "queued" row, so `wait` does not settle on nothing, or on an older stopped session of the name.
    await until('w1 is told as arriving', async () => ((await rows()).sessions.find((s) => s.name === 'w1' && s.activity === 'queued' && /does not list it as running yet/.test(s.queued?.why ?? '')) ? true : null));
    assert.equal(starts().length, 1, 'started once');
    setAgents([worker(false), { ...worker(true), id: 'ab000001', name: 'w1', sessionId: 'w1-conv' }]);
    await call('POST', '/api/refresh', { source: 'sessions' });
    await until('w1 runs and is no longer queued', async () => {
      const { sessions } = await rows();
      return sessions.some((s) => s.name === 'w1' && s.activity === 'idle') && !sessions.some((s) => s.activity === 'queued') ? true : null;
    });
    assert.equal(starts().length, 1, 'still started once');
  });

  it('takes a queued start off the queue with stop', async () => {
    setAgents([worker(true)]);
    await call('POST', '/api/refresh', { source: 'sessions' });
    await until('the worker runs again', async () => ((await rows()).sessions.some((s) => s.name === 'w0' && s.activity === 'idle') ? true : null));
    // A Pro login (claude auth status): a start on Fable says it runs on usage credits; one on another model says nothing of the kind.
    await until('the plan is read', async () => (((await call('GET', '/api/state', undefined)).body.setup as { auth?: { plan?: string } } | undefined)?.auth?.plan === 'pro' ? true : null));
    const queued = await call('POST', '/api/actions/sessions.start', { repo: 'app', name: 'w2', model: 'fable' }, { session: 'caller-sid' });
    assert.equal(queued.body.queued, true, JSON.stringify(queued.body));
    assert.match(String(queued.body.message), /^Queued w2: .* Warning: on a Pro plan Fable runs on usage credits from the first request\./);
    const stopped = await call('POST', '/api/actions/sessions.stop', { session: 'w2' }, { session: 'caller-sid' });
    assert.deepEqual(stopped.body, { ok: true, message: 'Took w2 off the queue. It never started.' });
    assert.equal((await rows()).sessions.some((s) => s.name === 'w2'), false);
  });

  it('edits a waiting start from the page only, keeps its place, updates the task start and scrubs it', async () => {
    // w1 started earlier is listed (stopped) now, so it no longer counts as a start the list has not shown yet.
    const w1 = { id: 'ab000001', cwd: repo, kind: 'background', startedAt: 2, sessionId: 'w1-conv', name: 'w1', status: 'idle', state: 'done' };
    setAgents([worker(true), w1]);
    await call('POST', '/api/refresh', { source: 'sessions' });
    await until('the worker runs again', async () => ((await rows()).sessions.some((s) => s.name === 'w0' && s.activity === 'idle') ? true : null));
    const added = await call('POST', '/api/actions/tasks.add', { title: 'Edit me', repo: 'app' }, { page: true });
    const taskId = String(added.body.id);
    assert.match(taskId, /^t\d+$/, JSON.stringify(added.body));
    const queued = await call('POST', '/api/actions/sessions.start', { repo: 'app', name: 'w3', prompt: 'first version', task: taskId }, { page: true });
    assert.equal(queued.body.queued, true, JSON.stringify(queued.body));
    const later = await call('POST', '/api/actions/sessions.start', { repo: 'app', name: 'w4', prompt: 'behind w3' }, { page: true });
    assert.equal(later.body.queued, true, JSON.stringify(later.body));
    const queueFile = path.join(appDir, 'start-queue.json');
    const entries = () => (JSON.parse(readFileSync(queueFile, 'utf8')) as { entries: Array<{ key: string; name: string; work: { input: { prompt: string; model?: string; effort?: string } } }> }).entries;
    const key = entries().find((e) => e.name === 'w3')!.key;

    // From the CLI and from a session: refused, whatever the text.
    for (const from of [{}, { session: 'caller-sid' }]) {
      for (const action of ['editBegin', 'editSave', 'editCancel']) {
        const refused = await call('POST', `/api/actions/queue.${action}`, { key, prompt: 'hijacked' }, from);
        assert.equal(refused.status, 403, `${action}: ${JSON.stringify(refused.body)}`);
      }
    }
    assert.equal(entries().find((e) => e.name === 'w3')!.work.input.prompt, 'first version');

    const begun = await call('POST', '/api/actions/queue.editBegin', { key }, { page: true });
    assert.deepEqual(begun.body.edit, { name: 'w3', prompt: 'first version', model: '', effort: '' }, JSON.stringify(begun.body));
    const secret = `ghp_${'a1'.repeat(15)}`;
    const saved = await call('POST', '/api/actions/queue.editSave', { key, prompt: `second version, token ${secret}`, model: 'opus', effort: 'high' }, { page: true });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.deepEqual(entries().map((e) => e.name), ['w3', 'w4'], 'same place');
    const taskStart = readFileSync(path.join(appDir, 'task-starts', `${taskId}.txt`), 'utf8');
    assert.match(taskStart, /^second version, token \[redacted:github-token\]/);
    assert.ok(!taskStart.includes(secret));

    // The worker stops: w3 starts first, with what was saved.
    setAgents([worker(false), w1]);
    await call('POST', '/api/refresh', { source: 'sessions' });
    const w3 = await until('w3 started', async () => starts().find((a) => a[2] === 'w3') ?? null);
    assert.equal(w3[w3.indexOf('--model') + 1], 'opus');
    assert.equal(w3[w3.indexOf('--effort') + 1], 'high');
    assert.match(w3[w3.length - 1]!, /^second version/);

    // A save after the start is refused, and says why.
    const late = await call('POST', '/api/actions/queue.editSave', { key, prompt: 'too late' }, { page: true });
    assert.equal(late.status, 409, JSON.stringify(late.body));
    assert.match(String(late.body.message), /already started/);
  });
});
