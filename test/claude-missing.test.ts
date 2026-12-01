// While Claude Code updates itself, `claude` is gone from the PATH for a while (npm replaces the binary).
// The real server (src/main.ts) runs against a PATH without it: it must keep answering, say why it has no
// sessions in its state and in GET /api/sessions, let the page leave its loading view, and read the sessions
// by itself as soon as `claude` is back, without a restart.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { cannotStartShort } from '../public/claude-start.js';
import type { DashboardState, SessionsAnswer } from '../src/state.ts';
import { type RunningBulbboard, scratch, startBulbboard } from './helpers.ts';

const TOKEN = 'test-token-0123456789';

describe('Claude Code cannot be started', () => {
  let home = '';
  let bin = '';
  let port = 0;
  let server: RunningBulbboard | null = null;

  const get = async <T>(url: string): Promise<T> => {
    const res = await fetch(`http://127.0.0.1:${port}${url}`, { headers: { Authorization: `Bearer ${TOKEN}` }, signal: AbortSignal.timeout(5_000) });
    assert.equal(res.status, 200, `${url} answers 200`);
    return (await res.json()) as T;
  };
  /** Asks for `read` until `done` holds, for up to `ms`; returns the last answer. */
  async function until<T>(read: () => Promise<T>, done: (answer: T) => boolean, ms: number): Promise<T> {
    let answer = await read().catch(() => null as T);
    for (const end = Date.now() + ms; !(answer && done(answer)) && Date.now() < end; answer = await read().catch(() => null as T)) await sleep(250);
    return answer;
  }

  before(async () => {
    home = scratch(null, 'no-claude');
    bin = path.join(home, 'bin');
    mkdirSync(bin);
    // node only: a PATH with no claude on it.
    symlinkSync(process.execPath, path.join(bin, 'node'));
    // Running before any test asks it: a server that did not start fails here with its output, not as an
    // answer that never came. On a port of its own (startBulbboard tries another when one was taken).
    server = await startBulbboard({
      PATH: `${bin}:/usr/bin:/bin`,
      HOME: home,
      BULBBOARD_HOME: path.join(home, '.config', 'bulbboard'),
      BULBBOARD_TOKEN: TOKEN,
    });
    port = server.port;
  });
  after(async () => {
    await server?.stop();
  });

  it('names the cause in the state and in /api/sessions, and lets the page leave its loading view', { timeout: 60_000 }, async () => {
    const state = await until(
      () => get<DashboardState>('/api/state'),
      (s) => s.sources.sessions.attemptedAt !== null && !s.sources.sessions.running,
      30_000,
    );
    assert.match(state.sources.sessions.error ?? '', /^Claude Code cannot be started: .*ENOENT/);
    assert.ok(
      state.sources.sessions.error!.includes(`claude is not on the PATH of Bulbboard's server (${bin}:/usr/bin:/bin)`) && /run bulbboard setup there[^]*tries again by itself/.test(state.sources.sessions.error!),
      `ENOENT names the server's PATH and the fix: ${state.sources.sessions.error}`,
    );
    assert.equal(cannotStartShort(state.sources.sessions.error), 'Claude Code cannot be started: spawn claude ENOENT, retrying', 'the page’s short line is cut from it before the advice');
    const setup = await until(() => get<DashboardState>('/api/state'), (s) => s.setup !== null, 30_000);
    assert.equal(setup.setup?.agents.find((a) => a.id === 'claude')?.onPath, false, 'Health is told claude is not on the server’s PATH');
    assert.ok(
      state.warnings.some((w) => w.startsWith('Claude Code cannot be started: ') && w.includes('tries again by itself')),
      `a warning says why and that it retries: ${JSON.stringify(state.warnings)}`,
    );
    assert.notEqual(state.sources.sessions.updatedAt, null, 'the page counts the sessions as read (an empty list), so it leaves "Reading your sessions…"');

    const answer = await get<SessionsAnswer>('/api/sessions');
    assert.deepEqual(answer.sessions, []);
    assert.match(answer.problem ?? '', /^Claude Code cannot be started: .*ENOENT/);
  });

  it('reads the sessions by itself once claude is back, and drops the cause', { timeout: 60_000 }, async () => {
    // What the update leaves behind: a claude that lists one background session.
    const claude = path.join(bin, 'claude');
    writeFileSync(claude, `#!/bin/sh\ncase "$1" in agents) echo '[{"sessionId":"s-1","id":"abc123","cwd":"${home}","kind":"background","pid":1,"status":"idle","name":"back"}]';; *) exit 1;; esac\n`);
    chmodSync(claude, 0o755);
    const answer = await until(
      () => get<SessionsAnswer>('/api/sessions'),
      (a) => a.sessions.length > 0,
      30_000,
    );
    assert.equal(answer.sessions.length, 1);
    assert.equal(answer.problem, null);
    const state = await get<DashboardState>('/api/state');
    assert.equal(state.sources.sessions.error, null);
    assert.deepEqual(
      state.warnings.filter((w) => w.startsWith('Claude Code cannot be started')),
      [],
    );
  });
});
