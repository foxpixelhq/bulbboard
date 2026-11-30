// A read-only worker never resumes without its guard: the real server (src/main.ts) keeps the kind of each
// session it starts (src/workerKinds.ts) and a wake gives it the same settings, whatever its transcript holds
// now. Against a scratch home with a fake claude on PATH that lists agents.json and records its arguments.
// Nothing of the real ~/.claude or ~/.config/bulbboard is read or written.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { type ChildProcess, execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { request } from 'node:http';
import path from 'node:path';
import { workerSettings } from '../src/workerSettings.ts';
import { scratch, startBulbboard } from './helpers.ts';

describe('the worker kind across a resume, through the running server', () => {
  const TOKEN = 'test-token-0123456789';
  const home = scratch(null, 'worker-kinds-server');
  const appDir = path.join(home, '.config', 'bulbboard');
  const repo = path.join(home, 'code', 'app');
  const agentsFile = path.join(home, 'agents.json');
  const idFile = path.join(home, 'next-id');
  const log = path.join(home, 'claude-calls.jsonl');
  const projects = path.join(home, '.claude', 'projects', repo.replace(/[^A-Za-z0-9]/g, '-'));
  let port = 0;
  let server: ChildProcess | null = null;

  const setAgents = (list: unknown[]) => writeFileSync(agentsFile, JSON.stringify(list));
  const calls = () =>
    existsSync(log)
      ? readFileSync(log, 'utf8')
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line) as string[])
          .filter((args) => args[0] === '--bg')
      : [];
  const settingsOf = (args: string[]) => (args.includes('--settings') ? (JSON.parse(args[args.indexOf('--settings') + 1]!) as Record<string, unknown>) : null);
  /** A stopped background session as `claude agents` lists it. */
  const stopped = (id: string, sessionId: string, name: string) => ({ id, sessionId, name, cwd: repo, kind: 'background', startedAt: 1, status: 'done', state: 'done' });
  /** A transcript with a reply (so the session has a conversation to resume) and the given head. */
  const transcript = (sessionId: string, head: string) => {
    mkdirSync(projects, { recursive: true });
    const reply = JSON.stringify({ type: 'assistant', timestamp: '2026-11-16T10:00:00.000Z', message: { model: 'claude-opus-5-5', usage: { input_tokens: 10 }, content: [{ type: 'text', text: 'ok' }] } });
    writeFileSync(path.join(projects, `${sessionId}.jsonl`), `${head}\n${reply}\n`);
  };

  before(async () => {
    execFileSync('git', ['init', '-q', repo]);
    const bin = path.join(home, 'bin');
    mkdirSync(bin);
    mkdirSync(appDir, { recursive: true });
    writeFileSync(path.join(appDir, 'settings.json'), JSON.stringify({ adaptToMac: 'off' }));
    setAgents([]);
    writeFileSync(idFile, 'ab000001');
    writeFileSync(
      path.join(home, 'fake-claude.mjs'),
      `import { appendFileSync, readFileSync } from 'node:fs';
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n');
if (args[0] === '--bg') console.log('backgrounded · ' + readFileSync(${JSON.stringify(idFile)}, 'utf8') + ' · x');
else if (args[0] === 'agents') console.log(readFileSync(${JSON.stringify(agentsFile)}, 'utf8'));
`,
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
  });

  after(async () => {
    if (server && server.exitCode === null) {
      const exited = new Promise((resolve) => server!.on('exit', resolve));
      server.kill('SIGTERM');
      await exited;
    }
    await rm(home, { recursive: true, force: true });
  });

  function act(name: string, body: unknown) {
    return new Promise<{ status: number; body: Record<string, unknown> }>((resolve, reject) => {
      const req = request(
        {
          host: '127.0.0.1',
          port,
          method: 'POST',
          path: name === 'refresh' ? '/api/refresh' : `/api/actions/${name}`,
          // From the page, as the person: only they, the orchestrator and the starter may wake a session.
          headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json', origin: `http://127.0.0.1:${port}` },
        },
        (res) => {
          let data = '';
          res.setEncoding('utf8');
          res.on('data', (chunk: string) => (data += chunk));
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body: JSON.parse(data) as Record<string, unknown> }));
        },
      );
      req.on('error', reject);
      req.end(JSON.stringify(body));
    });
  }

  async function startWhenScanned(body: Record<string, unknown>) {
    for (let tries = 0; ; tries++) {
      const answer = await act('sessions.start', body);
      if (!/No scanned repo/.test(String(answer.body.message ?? answer.body.error ?? '')) || tries > 100) return answer;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }

  /** Wakes `id` once the server has read it from the list (with its transcript's reply). */
  async function wake(id: string) {
    for (let tries = 0; ; tries++) {
      await act('refresh', { source: 'sessions' });
      const answer = await act('sessions.wake', { session: id });
      if (answer.status === 200 || tries > 50) return answer;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }

  const hooksOf = (s: Record<string, unknown> | null) => JSON.stringify(s);
  const findings = path.join(home, '.claude', 'findings');

  it('keeps the read-only kind at the start, and a wake with a cut, unreadable transcript still gets the guard', async () => {
    writeFileSync(idFile, 'ab000001');
    const answer = await startWhenScanned({ repo: 'app', name: 'reader', prompt: 'Find where totals are summed.', readOnly: true });
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    const kinds = JSON.parse(readFileSync(path.join(appDir, 'worker-kinds.json'), 'utf8')) as Array<{ id: string; kind: string }>;
    assert.deepEqual(kinds.map((k) => [k.id, k.kind]), [['ab000001', 'read-only']]);

    // Its transcript's first line is cut and no brief can be read from it, as after a rewrite by the worker.
    transcript('conv-reader', '{"type":"user","message":{"content":"Find where tot');
    setAgents([stopped('ab000001', 'conv-reader', 'reader')]);
    writeFileSync(idFile, 'ab000002');
    const before = calls().length;
    const woken = await wake('ab000001');
    assert.equal(woken.status, 200, JSON.stringify(woken.body));
    const resumed = calls().slice(before).find((a) => a.includes('--resume'))!;
    const settings = settingsOf(resumed);
    assert.deepEqual(settings?.permissions, (workerSettings('read-only', { node: 'n', script: 's', findingsDir: findings }) as { permissions: unknown }).permissions);
    assert.match(hooksOf(settings), /anchor --guard/);
    assert.doesNotMatch(String(woken.body.message), /no record/, 'the kind was kept: nothing to warn about');

    // A later resume under the new id finds it by the conversation.
    setAgents([stopped('ab000002', 'conv-reader', 'reader')]);
    writeFileSync(idFile, 'ab000003');
    const again = calls().length;
    assert.equal((await wake('ab000002')).status, 200);
    assert.match(hooksOf(settingsOf(calls().slice(again).find((a) => a.includes('--resume'))!)), /anchor --guard/);
  });

  /** GET /api/sessions as the CLI reads it, after the server read the list again. */
  async function listed() {
    await act('refresh', { source: 'sessions' });
    return new Promise<Array<Record<string, unknown>>>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, method: 'GET', path: '/api/sessions', headers: { authorization: `Bearer ${TOKEN}` } }, (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => (data += chunk));
        res.on('end', () => resolve((JSON.parse(data) as { sessions: Array<Record<string, unknown>> }).sessions));
      });
      req.on('error', reject);
      req.end();
    });
  }

  it('lists a stopped session started with -w in its worktree, from its transcript, as readSessions builds the view', async () => {
    const worktree = path.join(repo, '.claude', 'worktrees', 'probe');
    mkdirSync(projects, { recursive: true });
    const line = (cwd: string, extra: Record<string, unknown>) => JSON.stringify({ cwd, timestamp: '2026-11-16T10:00:00.000Z', ...extra });
    const lines = [
      line(repo, { type: 'user', message: { content: 'go' } }),
      line(worktree, { type: 'assistant', message: { model: 'claude-opus-5-5', usage: { input_tokens: 10 }, content: [{ type: 'text', text: 'ok' }] } }),
    ];
    writeFileSync(path.join(projects, 'conv-wt.jsonl'), `${lines.join('\n')}\n`);
    // As Claude Code 2.1.331 lists it once stopped: no pid, the folder it was started from.
    setAgents([stopped('ef000001', 'conv-wt', 'probe')]);
    let row: Record<string, unknown> | undefined;
    for (let tries = 0; tries < 50 && row?.cwd !== worktree; tries++) {
      row = (await listed()).find((s) => s.id === 'ef000001');
      if (row?.cwd !== worktree) await new Promise((resolve) => setTimeout(resolve, 200));
    }
    assert.equal(row?.cwd, worktree);
  });

  // A worker's hours of tool results leave no reply in the last 512 KB: wake must still find its conversation.
  it('wakes a session whose transcript holds its only reply far above the last 512 KB', async () => {
    mkdirSync(projects, { recursive: true });
    const reply = JSON.stringify({ type: 'assistant', timestamp: '2026-11-16T10:00:00.000Z', message: { model: 'claude-opus-5-5', usage: { input_tokens: 10 }, content: [{ type: 'text', text: 'ok' }] } });
    const filler = `${JSON.stringify({ type: 'user', message: { content: 'x'.repeat(1000) } })}\n`;
    writeFileSync(path.join(projects, 'conv-big.jsonl'), `${reply}\n${filler.repeat(2500)}`);
    setAgents([stopped('ab100001', 'conv-big', 'big')]);
    writeFileSync(idFile, 'ab100002');
    const woken = await wake('ab100001');
    assert.equal(woken.status, 200, JSON.stringify(woken.body));
    assert.doesNotMatch(String(woken.body.message), /before its first reply/);
  });

  it('says so when it resumes a session it has no kind for and cannot read the brief of', async () => {
    transcript('conv-unknown', '{"type":"user","message":{"content":"cut');
    setAgents([stopped('cd000001', 'conv-unknown', 'unknown')]);
    writeFileSync(idFile, 'cd000002');
    const before = calls().length;
    const woken = await wake('cd000001');
    assert.equal(woken.status, 200, JSON.stringify(woken.body));
    assert.match(String(woken.body.message), /no record of how this session was started and could not read the first message of its transcript/);
    assert.equal(settingsOf(calls().slice(before).find((a) => a.includes('--resume'))!)?.permissions, undefined);
  });
});
