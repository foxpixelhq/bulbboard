// A leaked page link must stop working: `bulbboard token rotate` replaces the token while the server
// runs, and open.html (the redirect page that holds the link) does not outlive the page load. Everything
// here lives in a temp folder; the real ~/.config/bulbboard is never read or written.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import type { Server } from 'node:http';
import { type AddressInfo, connect } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
// @ts-expect-error: plain JavaScript served to the page, without types.
import { tokenGate } from '../public/handshake.js';
import { OPEN_FILE_MAX_AGE_MS, forgetOpenFile, openPage } from '../src/launch.ts';
import type { Runner } from '../src/run.ts';
import { CLI as NAME_ON_WIRE } from '../src/brand.ts';
import { ROTATE_COOLDOWN_MS, ROTATE_GRACE_MS, ROTATE_TICKET_MS, type ServerOptions, createServer, helloProof } from '../src/server.ts';
import type { DashboardState } from '../src/state.ts';
import { TerminalManager } from '../src/terminals.ts';
import { loadToken, rotateToken } from '../src/token.ts';
import { fakePtys, noSessions, result, rotateConfirmed, scratch as scratchDir, SERVER_MODULES } from './helpers.ts';

const CLI = fileURLToPath(new URL('../bin/bulbboard.mjs', import.meta.url));
const publicDir = fileURLToPath(new URL('../public', import.meta.url));
const { modulesDir } = SERVER_MODULES;
const VALID = /^[A-Za-z0-9_-]{32,128}$/;

let scratch: string;
before(async () => {
  scratch = scratchDir(null, 'rotate');
});

const folder = async (name: string) => {
  const dir = path.join(scratch, name);
  await rm(dir, { recursive: true, force: true });
  return dir;
};

describe('rotateToken', () => {
  it('writes a new token to the same file, mode 600 in the same folder, and leaves no temp file', async () => {
    const dir = await folder('file');
    const file = path.join(dir, 'token');
    const first = await loadToken(file, {});
    const second = await rotateToken(file);
    assert.match(second, VALID);
    assert.notEqual(second, first);
    assert.equal(readFileSync(file, 'utf8'), `${second}\n`);
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(statSync(dir).mode & 0o777, 0o700);
    assert.deepEqual(readdirSync(dir), ['token']);
    assert.equal(await loadToken(file, {}), second, 'a restart reads the new one');
  });
});

/** A real server whose token can be rotated, started once and never again in these tests. */
async function serverWith(
  dir: string,
  options: {
    rotatable?: boolean;
    pageLoaded?: (via: string | null) => void;
    terminals?: TerminalManager;
    modules?: ServerOptions['modules'];
    now?: () => number;
    rotateToken?: (file: string) => Promise<string>;
  } = {},
) {
  const file = path.join(dir, 'token');
  const token = await loadToken(file, {});
  const server = createServer({
    token,
    rotateToken: options.rotatable === false ? undefined : () => (options.rotateToken ?? rotateToken)(file),
    pageLoaded: options.pageLoaded,
    publicDir,
    modulesDir,
    getState: () => ({ generatedAt: 1 }) as unknown as DashboardState,
    getSessions: noSessions,
    operator: () => 'Ada',
    refresh: () => true,
    actions: {},
    connectTerminal: (id, ws) => options.terminals?.connect(id, ws) ?? false,
    modules: options.modules,
    now: options.now,
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const origin = `http://127.0.0.1:${port}`;
  const get = (route: string, bearer: string) => fetch(`${origin}${route}`, { headers: { Authorization: `Bearer ${bearer}` } });
  /** A confirmed rotation: a ticket, then the rotation with it. */
  const rotate = (bearer: string, headers: Record<string, string> = {}) => rotateConfirmed(origin, bearer, headers);
  const post = (route: string, bearer: string, body: unknown = {}, headers: Record<string, string> = {}) =>
    fetch(`${origin}${route}`, { method: 'POST', headers: { Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const ticket = async (bearer: string, headers: Record<string, string> = {}) => {
    const res = await post('/api/token/rotate/ticket', bearer, {}, headers);
    assert.equal(res.status, 200);
    return ((await res.json()) as { ticket: string }).ticket;
  };
  const close = () => new Promise((resolve) => (server as Server).close(resolve));
  return { server, file, token, port, origin, get, rotate, post, ticket, close };
}

describe('POST /api/token/rotate', () => {
  it('switches the running server to a new token: the old one is refused, the new one accepted, no restart', async () => {
    const s = await serverWith(await folder('server'));
    try {
      assert.equal((await s.get('/api/state', s.token)).status, 200);
      const res = await s.rotate(s.token);
      assert.equal(res.status, 200);
      const body = (await res.json()) as Record<string, unknown>;
      assert.equal(body.ok, true);
      const fresh = readFileSync(s.file, 'utf8').trim();
      assert.notEqual(fresh, s.token);
      assert.ok(!JSON.stringify(body).includes(fresh), 'the answer does not carry the token: the file does');

      assert.equal((await s.get('/api/state', s.token)).status, 401, 'a link printed before stops working');
      assert.equal((await s.get('/api/sessions', s.token)).status, 401);
      assert.equal((await s.get('/api/state', fresh)).status, 200, 'the same server, now on the new token');
      assert.equal((await s.rotate(s.token)).status, 401, 'the old token cannot rotate again');
    } finally {
      await s.close();
    }
  });

  it('proves the new token at /api/hello, and no longer the old one', async () => {
    const s = await serverWith(await folder('hello'));
    try {
      const nonce = 'ab'.repeat(16);
      const proof = async () => ((await (await fetch(`${s.origin}/api/hello?nonce=${nonce}&name=bulbboard`)).json()) as { proof: string }).proof;
      assert.equal(await proof(), helloProof(s.token, s.port, nonce, NAME_ON_WIRE));
      await s.rotate(s.token);
      const fresh = readFileSync(s.file, 'utf8').trim();
      assert.equal(await proof(), helloProof(fresh, s.port, nonce, NAME_ON_WIRE));
      assert.notEqual(await proof(), helloProof(s.token, s.port, nonce, NAME_ON_WIRE));
    } finally {
      await s.close();
    }
  });

  it('is refused from a session, so a worker cannot lock the page out', async () => {
    const s = await serverWith(await folder('session'));
    try {
      const res = await s.rotate(s.token, { 'X-Bulbboard-Session': 'abc123' });
      assert.equal(res.status, 403);
      assert.equal((await s.get('/api/state', s.token)).status, 200, 'nothing changed');
    } finally {
      await s.close();
    }
  });

  it('says so, and changes nothing, when the token comes from BULBBOARD_TOKEN', async () => {
    const s = await serverWith(await folder('env'), { rotatable: false });
    try {
      const res = await s.rotate(s.token);
      assert.equal(res.status, 409);
      assert.match(((await res.json()) as { message: string }).message, /BULBBOARD_TOKEN/);
      assert.equal((await s.get('/api/state', s.token)).status, 200);
    } finally {
      await s.close();
    }
  });
});

describe('a rotation needs a fresh confirmation', () => {
  it('is refused without a ticket, with a wrong one, or with one already used, and changes nothing', async () => {
    const s = await serverWith(await folder('confirm'));
    try {
      for (const body of [{}, { ticket: 'f'.repeat(64) }, { ticket: 42 }]) {
        const res = await s.post('/api/token/rotate', s.token, body);
        assert.equal(res.status, 409, JSON.stringify(body));
        assert.equal(((await res.json()) as { code: string }).code, 'not-confirmed');
      }
      assert.equal(readFileSync(s.file, 'utf8').trim(), s.token, 'the token file is untouched');
      assert.equal((await s.get('/api/state', s.token)).status, 200, 'the token still works');

      // Asking again replaces the ticket: only the newest one rotates.
      const older = await s.ticket(s.token);
      const newer = await s.ticket(s.token);
      assert.equal((await s.post('/api/token/rotate', s.token, { ticket: older })).status, 409, 'an older ticket is void');
      assert.equal((await s.post('/api/token/rotate', s.token, { ticket: newer })).status, 200);
    } finally {
      await s.close();
    }
  });

  it('takes a ticket once: a replay is refused even when the first try failed', async () => {
    let fail = true;
    const s = await serverWith(await folder('confirm-once'), {
      rotateToken: async (file) => {
        if (fail) throw new Error('disk full');
        return rotateToken(file);
      },
    });
    try {
      const ticket = await s.ticket(s.token);
      assert.equal((await s.post('/api/token/rotate', s.token, { ticket })).status, 500, 'the first try fails');
      fail = false;
      const replay = await s.post('/api/token/rotate', s.token, { ticket });
      assert.equal(replay.status, 409, 'the same request again does not rotate');
      assert.equal(readFileSync(s.file, 'utf8').trim(), s.token);
      assert.equal((await s.rotate(s.token)).status, 200, 'a failed rotation does not hold the next one back');
    } finally {
      await s.close();
    }
  });

  it('is refused with a ticket older than ROTATE_TICKET_MS', async () => {
    let clock = 1_000_000;
    const s = await serverWith(await folder('confirm-late'), { now: () => clock });
    try {
      const ticket = await s.ticket(s.token);
      clock += ROTATE_TICKET_MS + 1;
      const res = await s.post('/api/token/rotate', s.token, { ticket });
      assert.equal(res.status, 409);
      assert.equal((await s.get('/api/state', s.token)).status, 200, 'nothing changed');
    } finally {
      await s.close();
    }
  });

  it('gives no ticket to a session, and the ticket answer holds no token', async () => {
    const s = await serverWith(await folder('confirm-session'));
    try {
      const refused = await s.post('/api/token/rotate/ticket', s.token, {}, { 'X-Bulbboard-Session': 'abc123' });
      assert.equal(refused.status, 403);
      const res = await s.post('/api/token/rotate/ticket', s.token, {}, { Origin: s.origin });
      const text = await res.text();
      assert.equal(res.status, 200);
      assert.ok(!text.includes(s.token), 'the ticket answer does not repeat the token');
      assert.match((JSON.parse(text) as { ticket: string }).ticket, /^[0-9a-f]{64}$/);
    } finally {
      await s.close();
    }
  });
});

describe('a rotation from the page', () => {
  it('rotates with the same code path, answers without the new token, and the old token is refused', async () => {
    const s = await serverWith(await folder('from-page'));
    try {
      const res = await s.rotate(s.token, { Origin: s.origin });
      assert.equal(res.status, 200);
      const text = await res.text();
      const fresh = readFileSync(s.file, 'utf8').trim();
      assert.notEqual(fresh, s.token);
      assert.ok(!text.includes(fresh), 'a leaked page link never obtains the new token');
      assert.deepEqual(JSON.parse(text), { ok: true });
      assert.equal((await s.get('/api/state', s.token)).status, 401, 'the old token is refused');
      assert.equal((await s.post('/api/token/rotate/ticket', s.token, {}, { Origin: s.origin })).status, 401, 'and cannot ask for another ticket');
      assert.equal((await s.get('/api/state', fresh)).status, 200);
    } finally {
      await s.close();
    }
  });
});

describe('a second rotation soon after', () => {
  it('is refused for ROTATE_COOLDOWN_MS, the ticket too, and allowed after', async () => {
    let clock = 5_000_000;
    const s = await serverWith(await folder('cooldown'), { now: () => clock });
    try {
      assert.equal((await s.rotate(s.token, { Origin: s.origin })).status, 200);
      const second = readFileSync(s.file, 'utf8').trim();

      clock += ROTATE_COOLDOWN_MS - 1000;
      const ticket = await s.post('/api/token/rotate/ticket', second, {}, { Origin: s.origin });
      assert.equal(ticket.status, 429);
      const body = (await ticket.json()) as { code: string; message: string; retryAfterSeconds: number };
      assert.equal(body.code, 'rotate-too-soon');
      assert.equal(body.retryAfterSeconds, 1);
      assert.equal(ticket.headers.get('retry-after'), '1');
      assert.match(body.message, /bulbboard stop/, 'says the way out from a terminal');
      assert.equal((await s.rotate(second)).status, 429, 'from the CLI as well');
      assert.equal(readFileSync(s.file, 'utf8').trim(), second, 'the token stays');
      assert.equal((await s.get('/api/state', second)).status, 200);

      clock += 1000;
      assert.equal((await s.rotate(second, { Origin: s.origin })).status, 200, 'allowed once the time is up');
      assert.notEqual(readFileSync(s.file, 'utf8').trim(), second);
    } finally {
      await s.close();
    }
  });

  it('rotates once when two requests carry the same ticket', async () => {
    const s = await serverWith(await folder('cooldown-race'));
    try {
      const ticket = await s.ticket(s.token);
      const [a, b] = await Promise.all([
        s.post('/api/token/rotate', s.token, { ticket }),
        s.post('/api/token/rotate', s.token, { ticket }),
      ]);
      assert.equal([a.status, b.status].filter((status) => status === 200).length, 1, 'one ticket rotates once');
    } finally {
      await s.close();
    }
  });
});

describe('a terminal socket opened before a rotation', () => {
  /** A terminal with a fake pty, and a server whose sockets reach it. */
  async function withTerminal(name: string) {
    const ptys = fakePtys();
    const terminals = new TerminalManager({ spawn: ptys.spawn, max: () => 3, home: '/h' });
    const info = terminals.open({ kind: 'attach', target: 'aaaaaaa1', label: 'Worker' });
    assert.ok(!('error' in info));
    const s = await serverWith(await folder(name), { terminals });
    return { s, pty: ptys.spawned[0]!, socketPath: `/api/terminals/${info.id}/socket` };
  }

  for (const from of ['the CLI', 'the page'] as const) {
    it(`is closed with 4401 when the token rotates from ${from}, and what it sends after that no longer reaches the terminal`, async () => {
      const { s, pty, socketPath } = await withTerminal(`socket-${from === 'the page' ? 'page' : 'cli'}`);
      let ws: WebSocket | undefined;
      try {
        const client = new WebSocket(`ws://127.0.0.1:${s.port}${socketPath}`, ['bulbboard', `t.${s.token}`], { origin: s.origin });
        ws = client;
        const closed = new Promise<{ code: number; reason: string }>((resolve) => client.on('close', (code, reason) => resolve({ code, reason: String(reason) })));
        await new Promise((resolve, reject) => client.once('open', resolve).once('error', reject));
        client.send(JSON.stringify({ t: 'i', d: 'before\r' }));
        for (let i = 0; i < 40 && pty.writes.length === 0; i++) await new Promise((r) => setTimeout(r, 25));
        assert.deepEqual(pty.writes, ['before\r'], 'the socket works before the rotation');

        assert.equal((await s.rotate(s.token, from === 'the page' ? { Origin: s.origin } : {})).status, 200);
        client.send(JSON.stringify({ t: 'i', d: 'after\r' }));
        const outcome = await Promise.race([closed, new Promise<null>((r) => setTimeout(() => r(null), 3000))]);
        await new Promise((r) => setTimeout(r, 100));
        assert.deepEqual(pty.writes, ['before\r'], 'input after the rotation is not written');
        assert.ok(outcome, 'the socket was closed');
        assert.equal(outcome.code, 4401);
        assert.match(outcome.reason, /rotated/i);
      } finally {
        ws?.terminate();
        await s.close();
      }
    });
  }

  it('is cut off after ROTATE_GRACE_MS when the other side ignores the close', async () => {
    const { s, socketPath } = await withTerminal('socket-deaf');
    try {
      // A raw client that completes the upgrade and then never answers the close frame.
      const raw = connect(s.port, '127.0.0.1');
      raw.on('error', () => {});
      const ended = new Promise<number>((resolve) => raw.on('close', () => resolve(Date.now())));
      await new Promise<void>((resolve) => {
        raw.write(
          `GET ${socketPath} HTTP/1.1\r\nHost: 127.0.0.1:${s.port}\r\nOrigin: ${s.origin}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n` +
            `Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Protocol: bulbboard, t.${s.token}\r\n\r\n`,
        );
        raw.once('data', (chunk) => {
          assert.match(String(chunk), /^HTTP\/1\.1 101/);
          resolve();
        });
      });
      const rotatedAt = Date.now();
      assert.equal((await s.rotate(s.token)).status, 200);
      const cut = await Promise.race([ended, new Promise<null>((r) => setTimeout(() => r(null), ROTATE_GRACE_MS + 3000))]);
      raw.destroy();
      assert.ok(cut !== null, "the server dropped the connection instead of waiting for ws's own 30 s timer");
      assert.ok(cut - rotatedAt >= ROTATE_GRACE_MS - 50, 'not before the grace, so a page can take the close frame');
    } finally {
      await s.close();
    }
  });
});

describe('a module ticket given out before a rotation', () => {
  it('no longer loads the module: the rotation voids every ticket the old token got', async () => {
    const s = await serverWith(await folder('tickets'), {
      modules: {
        list: async () => ({ dir: '/m', problem: null, modules: [] }),
        code: async (id) => (id === 'notes' ? { text: 'export default {};\n', hash: 'h'.repeat(64) } : null),
      },
    });
    try {
      const ask = async (token: string) => {
        const res = await fetch(`${s.origin}/api/modules/notes/code`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, Origin: s.origin } });
        assert.equal(res.status, 200);
        return ((await res.json()) as { url: string }).url;
      };
      const before = await ask(s.token);
      const kept = await ask(s.token);
      assert.equal((await fetch(`${s.origin}${before}`)).status, 200, 'a ticket loads the code once');
      assert.equal((await s.rotate(s.token)).status, 200);
      assert.equal((await fetch(`${s.origin}${kept}`)).status, 403, 'a ticket from before the rotation is void');
      const fresh = readFileSync(s.file, 'utf8').trim();
      assert.equal((await fetch(`${s.origin}${await ask(fresh)}`)).status, 200, 'one asked with the new token works');
    } finally {
      await s.close();
    }
  });
});

describe('a page that holds the old link after a rotation', () => {
  it('is not sent to the new token: its handshake fails; a page opened from the new link signs in', async () => {
    const s = await serverWith(await folder('page'));
    try {
      type Gate = { send: <T>(use: (token: string, signal: AbortSignal) => T | Promise<T>) => Promise<T> };
      const gateOf = tokenGate as (token: string, origin: string) => Gate;
      const stale = gateOf(s.token, s.origin);
      assert.equal(await stale.send((t) => (t === s.token ? 'sent' : 'other')), 'sent', 'before: the page signs in with its link');

      await s.rotate(s.token);
      const fresh = readFileSync(s.file, 'utf8').trim();
      // The old page asks the server to prove the token it holds; the server now proves another one, so
      // the page sends nothing (status.js then asks for the new link: bulbboard open).
      await assert.rejects(stale.send((t) => t), /impostor/);
      const reopened = gateOf(fresh, s.origin);
      assert.equal(await reopened.send((t) => fetch(`${s.origin}/api/state`, { headers: { Authorization: `Bearer ${t}` } }).then((r) => r.status)), 200);
    } finally {
      await s.close();
    }
  });
});

/** Runs the CLI with its own HOME-like folder; resolves with the exit code and both streams. */
function cli(args: string[], env: Record<string, string>): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(process.execPath, [CLI, ...args], { env: { PATH: process.env.PATH, ...env }, timeout: 30_000 }, (err, stdout, stderr) =>
      resolve({ code: err ? Number((err as { code?: number }).code) : 0, stdout, stderr }),
    );
  });
}

describe('bulbboard token rotate', () => {
  it('rotates through the running server; the CLI then keeps working from the token file, the old link does not', async () => {
    const dir = await folder('cli-live');
    const s = await serverWith(dir);
    try {
      const env = { BULBBOARD_HOME: dir, BULBBOARD_PORT: String(s.port) };
      const out = await cli(['token', 'rotate'], env);
      assert.equal(out.code, 0, out.stderr);
      const fresh = readFileSync(s.file, 'utf8').trim();
      assert.notEqual(fresh, s.token);
      assert.ok(!out.stdout.includes(fresh) && !out.stderr.includes(fresh), 'the new token is not printed');
      assert.match(out.stdout, /rotated/i);
      assert.match(out.stdout, /bulbboard open/, 'says how to get a page on the new link');

      assert.equal((await s.get('/api/state', s.token)).status, 401, 'the server switched without a restart');
      const sessions = await cli(['sessions'], env);
      assert.equal(sessions.code, 0, sessions.stderr);
      const link = await cli(['url'], env);
      assert.equal(link.stdout.trim(), `${s.origin}/#token=${fresh}`);
    } finally {
      await s.close();
    }
  });

  it('says when the last rotation was too recent, and changes nothing', async () => {
    const dir = await folder('cli-soon');
    const s = await serverWith(dir);
    try {
      assert.equal((await s.rotate(s.token, { Origin: s.origin })).status, 200, 'rotated from the page');
      const second = readFileSync(s.file, 'utf8').trim();
      const out = await cli(['token', 'rotate'], { BULBBOARD_HOME: dir, BULBBOARD_PORT: String(s.port) });
      assert.equal(out.code, 1, out.stdout);
      assert.match(out.stderr, /rotated less than 5 minutes ago/);
      assert.equal(readFileSync(s.file, 'utf8').trim(), second);
    } finally {
      await s.close();
    }
  });

  it('writes the new token to the file when no Bulbboard is running, and the old one is gone', async () => {
    const dir = await folder('cli-down');
    const file = path.join(dir, 'token');
    const first = await loadToken(file, {});
    const closed = await serverWith(await folder('cli-down-port'));
    const free = closed.port;
    await closed.close();
    const out = await cli(['token', 'rotate'], { BULBBOARD_HOME: dir, BULBBOARD_PORT: String(free) });
    assert.equal(out.code, 0, out.stderr);
    const second = readFileSync(file, 'utf8').trim();
    assert.match(second, VALID);
    assert.notEqual(second, first);
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.match(out.stdout, /not running/i);
  });

  it('refuses when BULBBOARD_TOKEN is set, which the file cannot override', async () => {
    const dir = await folder('cli-env');
    const file = path.join(dir, 'token');
    const first = await loadToken(file, {});
    const out = await cli(['token', 'rotate'], { BULBBOARD_HOME: dir, BULBBOARD_TOKEN: 'x'.repeat(40) });
    assert.equal(out.code, 1);
    assert.match(out.stderr, /BULBBOARD_TOKEN/);
    assert.equal(readFileSync(file, 'utf8').trim(), first);
  });

  it('refuses inside a Claude Code session, also with no Bulbboard running, and leaves the file alone', async () => {
    const dir = await folder('cli-session');
    const file = path.join(dir, 'token');
    const first = await loadToken(file, {});
    const closed = await serverWith(await folder('cli-session-port'));
    const free = closed.port;
    await closed.close();
    const out = await cli(['token', 'rotate'], { BULBBOARD_HOME: dir, BULBBOARD_PORT: String(free), CLAUDE_CODE_SESSION_ID: 'abc123' });
    assert.equal(out.code, 1, out.stdout);
    assert.match(out.stderr, /not from a session/);
    assert.equal(readFileSync(file, 'utf8').trim(), first);
  });

  it('takes only "rotate"', async () => {
    const out = await cli(['token', 'bogus'], { BULBBOARD_HOME: await folder('cli-usage') });
    assert.equal(out.code, 2);
    assert.match(out.stderr, /token rotate/);
  });
});

describe('open.html', () => {
  const SAFARI = '/Applications/Safari.app';
  const runner: Runner = async (command) => result({ stdout: command === '/usr/bin/osascript' ? `${SAFARI}\n` : '' });
  const link = (token: string) => `http://127.0.0.1:4747/#token=${token}`;

  it('is removed once the page has loaded through it, and only then', async () => {
    const dir = await folder('open-loaded');
    const file = path.join(dir, 'open.html');
    assert.equal(await openPage(link('t'.repeat(40)), dir, runner, 'darwin'), null);
    const nonce = /[?&]open=([0-9a-f]{32})/.exec(readFileSync(file, 'utf8'))?.[1];
    assert.ok(nonce, 'the redirect names the load it is for');
    assert.ok(readFileSync(file, 'utf8').includes('#token='), 'the redirect still lands on the link');

    await forgetOpenFile(dir, 'f'.repeat(32));
    assert.ok(existsSync(file), 'another load, such as a reloaded tab, leaves it for the browser that has not read it yet');
    await forgetOpenFile(dir, nonce);
    assert.ok(!existsSync(file), 'the page that came through it loaded: nothing holds the link any more');
    await forgetOpenFile(dir, nonce);
  });

  it('is removed when nothing loaded through it for OPEN_FILE_MAX_AGE_MS, not before', async () => {
    const dir = await folder('open-stale');
    const file = path.join(dir, 'open.html');
    await openPage(link('t'.repeat(40)), dir, runner, 'darwin');
    await forgetOpenFile(dir, null);
    assert.ok(existsSync(file), 'a slow start still finds the redirect');
    const old = new Date(Date.now() - OPEN_FILE_MAX_AGE_MS - 1000);
    utimesSync(file, old, old);
    await forgetOpenFile(dir, null);
    assert.ok(!existsSync(file));
  });

  it('is removed by the server when the page it leads to is requested with its mark, over HTTP', async () => {
    const dir = await folder('open-server');
    const file = path.join(dir, 'open.html');
    const s = await serverWith(dir, { pageLoaded: (via) => void forgetOpenFile(dir, via) });
    try {
      await openPage(`${s.origin}/#token=${s.token}`, dir, runner, 'darwin');
      const nonce = /[?&]open=([0-9a-f]{32})/.exec(readFileSync(file, 'utf8'))![1]!;
      assert.equal((await fetch(`${s.origin}/`)).status, 200);
      await new Promise((r) => setTimeout(r, 50));
      assert.ok(existsSync(file), 'a plain load of the page keeps it');
      assert.equal((await fetch(`${s.origin}/?open=${nonce}`)).status, 200);
      for (let i = 0; i < 40 && existsSync(file); i++) await new Promise((r) => setTimeout(r, 25));
      assert.ok(!existsSync(file), 'the load through the redirect removed it');
    } finally {
      await s.close();
    }
  });

  it('the token still never goes on a command line', async () => {
    const dir = await folder('open-argv');
    const seen: string[][] = [];
    const recording: Runner = async (command, args, options) => {
      seen.push([command, ...args]);
      return runner(command, args, options);
    };
    const token = 'k'.repeat(40);
    await openPage(link(token), dir, recording, 'darwin');
    assert.ok(!JSON.stringify(seen).includes(token));
    assert.ok(statSync(path.join(dir, 'open.html')).isFile());
    writeFileSync(path.join(dir, 'unrelated.txt'), 'x');
    await forgetOpenFile(dir, null);
    assert.ok(existsSync(path.join(dir, 'unrelated.txt')), 'only open.html is ever removed');
  });
});
