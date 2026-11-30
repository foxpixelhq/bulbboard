// `bulbboard anchor --hook`, the command the orchestrator's SessionStart hook runs (src/anchorHook.ts): JSON
// with the anchor as additionalContext, and under every failure (no server, a refusal, a server that hangs,
// a broken answer, no stdin) one line saying why, quickly, with exit code 0 and no token in it. The server is
// a stand-in on a port of its own; HOME and BULBBOARD_HOME are scratch folders, so nothing real is read.
// Each test has a stand-in and a home of its own, so the tests run side by side: the one that waits out the
// hook's real 4.5 s deadline (a server that never answers) no longer holds the others up.
import { type TestContext, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOOK_DEADLINE_MS } from '../src/anchorHook.ts';

const CLI = fileURLToPath(new URL('../bin/bulbboard.mjs', import.meta.url));
const TOKEN = 't0k-secret-0123456789abcdef';

type Mode = 'ok' | 'forbidden' | 'hang' | 'garbled' | 'echo-token' | 'no-text' | 'not-yet';

/** What a test has: the stand-in for Bulbboard, what it was asked, and the scratch home the hook runs in. */
interface Stand {
  url: string;
  home: string;
  asked: Array<{ path: string; body: unknown; session: string | undefined }>;
}

/** A stand-in for Bulbboard that answers as `mode` says, on a port of its own, and a scratch home; both end with the test. */
async function stand(t: TestContext, mode: Mode): Promise<Stand> {
  const asked: Stand['asked'] = [];
  const server = createServer((req, res) => {
    let text = '';
    req.on('data', (c) => (text += c));
    req.on('end', () => {
      asked.push({ path: req.url ?? '', body: JSON.parse(text || '{}'), session: req.headers['x-bulbboard-session'] as string | undefined });
      if (mode === 'hang') return; // never answers
      if (mode === 'not-yet' && asked.length < 3) return void res.writeHead(409, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: false, code: 'busy', message: 'Bulbboard does not know this session yet. Try again in a moment.' }));
      res.setHeader('Content-Type', 'application/json');
      if (mode === 'forbidden') return void res.writeHead(403).end(JSON.stringify({ ok: false, code: 'forbidden', message: 'Only the orchestrator and Ada read the anchor, not a worker.' }));
      if (mode === 'garbled') return void res.end('not json at all');
      if (mode === 'echo-token') return void res.writeHead(500).end(JSON.stringify({ ok: false, message: `the server says ${TOKEN} is wrong` }));
      if (mode === 'no-text') return void res.end(JSON.stringify({ ok: true, message: 'Anchor.' }));
      res.end(JSON.stringify({ ok: true, message: 'Anchor.', text: 'THE ANCHOR\nDecisions in force (1)' }));
    });
  });
  const home = await mkdtemp(path.join(tmpdir(), 'bulbboard-anchor-hook-'));
  t.after(async () => {
    server.closeAllConnections();
    server.close();
    await rm(home, { recursive: true, force: true });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, home, asked };
}

/** Runs the hook command; `stdin` is what Claude Code would pipe in (null: nothing is piped, the pipe just closes). */
function hook(at: Stand, stdin: string | null, env: Record<string, string> = {}): Promise<{ code: number | null; stdout: string; stderr: string; ms: number }> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const child = spawn(process.execPath, [CLI, 'anchor', '--hook'], {
      env: { PATH: process.env.PATH ?? '', HOME: at.home, BULBBOARD_HOME: at.home, BULBBOARD_URL: at.url, BULBBOARD_TOKEN: TOKEN, ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => (stdout += c));
    child.stderr.on('data', (c) => (stderr += c));
    const guard = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`the hook command did not end within 15 s; it printed: ${stdout}${stderr}`));
    }, 15_000);
    child.on('close', (code) => {
      clearTimeout(guard);
      resolve({ code, stdout, stderr, ms: Date.now() - started });
    });
    if (stdin !== null) child.stdin.write(stdin);
    child.stdin.end();
  });
}

const context = (stdout: string) => (JSON.parse(stdout) as { hookSpecificOutput: { hookEventName: string; additionalContext: string } }).hookSpecificOutput;

describe('bulbboard anchor --hook', { concurrency: true }, () => {
  it('prints JSON with the anchor as additionalContext, asks for the session the hook runs for, and exits 0', async (t) => {
    const at = await stand(t, 'ok');
    // No CLAUDE_CODE_SESSION_ID in the hook's environment: the session id comes from what Claude Code pipes in.
    const out = await hook(at, JSON.stringify({ session_id: 'abc-123', transcript_path: '/anywhere/else.jsonl', source: 'compact', hook_event_name: 'SessionStart' }), {});
    assert.equal(out.code, 0);
    assert.deepEqual(context(out.stdout), { hookEventName: 'SessionStart', additionalContext: 'THE ANCHOR\nDecisions in force (1)' });
    // Only the session id goes to the server, never a path from the hook's input.
    assert.deepEqual(at.asked.map((a) => [a.path, a.body, a.session]), [['/api/actions/anchor.get', { sessionId: 'abc-123' }, 'abc-123']]);
  });

  it('asks without a session id when the input has none, is not JSON, or names one that is no id', async (t) => {
    const at = await stand(t, 'ok');
    for (const stdin of [null, '', 'not json', JSON.stringify({ session_id: '../../etc/passwd' }), JSON.stringify({ session_id: 7 })]) {
      at.asked.length = 0;
      const out = await hook(at, stdin);
      assert.equal(out.code, 0);
      assert.equal(context(out.stdout).additionalContext, 'THE ANCHOR\nDecisions in force (1)');
      assert.deepEqual(at.asked.map((a) => a.body), [{}], `for ${JSON.stringify(stdin)}`);
    }
  });

  it('adds nothing and does not ask Bulbboard when a subagent compacts (input with agent_id)', async (t) => {
    const at = await stand(t, 'ok');
    const subagent = await readFile(new URL('fixtures/session-start-compact-subagent.synthetic.json', import.meta.url), 'utf8');
    const out = await hook(at, subagent);
    assert.deepEqual([out.code, out.stdout], [0, '']);
    assert.deepEqual(at.asked, [], 'no request: the anchor is the orchestrator\'s, not its subagent\'s');
    // The same input without agent_id is the orchestrator's own compaction, which gets its anchor.
    const { agent_id: _id, agent_type: _type, ...own } = JSON.parse(subagent) as Record<string, unknown>;
    const back = await hook(at, JSON.stringify(own));
    assert.equal(context(back.stdout).additionalContext, 'THE ANCHOR\nDecisions in force (1)');
  });

  it('asks again while Bulbboard does not know the session yet, and gets the anchor once it does', async (t) => {
    const at = await stand(t, 'not-yet');
    const out = await hook(at, JSON.stringify({ session_id: 'fresh-1', source: 'startup' }));
    assert.equal(out.code, 0);
    assert.equal(context(out.stdout).additionalContext, 'THE ANCHOR\nDecisions in force (1)');
    assert.equal(at.asked.length, 3);
    assert.deepEqual(new Set(at.asked.map((a) => a.session)), new Set(['fresh-1']));
    // No wall-clock limit on the child: its start-up alone can take seconds on a loaded Mac. The deadline did not
    // fire, because the answer is the anchor (not "Anchor unavailable") after three asks.
  });

  it('turns a refusal, a garbled answer and an answer with no anchor into one line, with exit code 0', async (t) => {
    for (const [wanted, why] of [['forbidden', /Anchor unavailable: Only the orchestrator and Ada read the anchor/], ['garbled', /^Anchor unavailable: /], ['no-text', /Anchor unavailable: Bulbboard answered without an anchor/]] as const) {
      const out = await hook(await stand(t, wanted), '{}');
      assert.equal(out.code, 0, wanted);
      const text = context(out.stdout).additionalContext;
      assert.match(text, why);
      assert.ok(!text.includes('\n'), 'one line');
    }
  });

  it('says so when Bulbboard is not running, and never prints the token', async (t) => {
    // A port nothing listens on: the first of the two ports tcpmux and a service no one runs.
    const out = await hook(await stand(t, 'ok'), '{}', { BULBBOARD_URL: 'http://127.0.0.1:1' });
    assert.equal(out.code, 0);
    assert.match(context(out.stdout).additionalContext, /^Anchor unavailable: /);
    assert.ok(!out.stdout.includes(TOKEN) && !out.stderr.includes(TOKEN));

    const echoed = await hook(await stand(t, 'echo-token'), '{}');
    assert.equal(echoed.code, 0);
    assert.ok(!echoed.stdout.includes(TOKEN), 'a message that holds the token is cleaned');
    assert.match(context(echoed.stdout).additionalContext, /^Anchor unavailable: /);
  });

  it('answers within its own limit when the server hangs, with a line and exit code 0', async (t) => {
    const out = await hook(await stand(t, 'hang'), '{}');
    assert.equal(out.code, 0);
    assert.match(context(out.stdout).additionalContext, /^Anchor unavailable: Bulbboard did not answer within \d+(\.\d+)? seconds\./);
    // Not before its limit; "not forever" is the 15 s guard in hook(), which a loaded Mac's slow start-up cannot trip.
    assert.ok(out.ms >= HOOK_DEADLINE_MS - 500, `${out.ms} ms`);
  });

  it('is not held up by a stdin that never closes', async (t) => {
    const at = await stand(t, 'ok');
    const out = await new Promise<{ code: number | null; stdout: string }>((resolve, reject) => {
      const child = spawn(process.execPath, [CLI, 'anchor', '--hook'], {
        env: { PATH: process.env.PATH ?? '', HOME: at.home, BULBBOARD_HOME: at.home, BULBBOARD_URL: at.url, BULBBOARD_TOKEN: TOKEN },
        stdio: ['pipe', 'pipe', 'ignore'],
      });
      let stdout = '';
      child.stdout.on('data', (c) => (stdout += c));
      const guard = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error('the hook waited for a stdin that never closes'));
      }, 12_000);
      child.on('close', (code) => {
        clearTimeout(guard);
        resolve({ code, stdout });
      });
      // The pipe stays open: Claude Code's would have closed, but a hook must not rely on it.
    });
    assert.equal(out.code, 0);
    assert.equal(context(out.stdout).additionalContext, 'THE ANCHOR\nDecisions in force (1)');
  });
});
