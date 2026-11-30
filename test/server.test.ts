import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { type AddressInfo, connect } from 'node:net';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import type { ActionContext } from '../src/actions/context.ts';
import { actionTable } from '../src/actions/index.ts';
import type { PersonRefusal } from '../src/personOnly.ts';
import type { Build } from '../src/build.ts';
import { type Caller, type RefreshTarget, UPDATE_WINDOW_HEADER, callerOf, createServer } from '../src/server.ts';
import type { DashboardState } from '../src/state.ts';
import { noSessions, SERVER_MODULES } from './helpers.ts';

const TOKEN = 'test-token-0123456789';
/** What GET /api/sessions passes on as it is: a start the queue gave up on, and the room. */
const SESSIONS = {
  ...noSessions(),
  room: { used: 6, max: 6, free: 0, full: '6 background sessions are already running, the limit is 6.', mac: null },
  queueFailed: [{ key: 'start:worker', name: 'worker', kind: 'start' as const, at: 1, ok: false, message: 'The folder is not trusted.' }],
};
const state = { generatedAt: 1, repos: [] } as unknown as DashboardState;
const refreshed: RefreshTarget[] = [];
const actionCalls: Array<Record<string, unknown>> = [];
const callers: Caller[] = [];
const connected: string[] = [];
/**
 * The session each proof was asked for; the fake proves 'abc-123', does not know 'fresh-1', is not sure of
 * 'slow-1', throws for 'boom' and refuses the rest.
 */
const proofsAsked: string[] = [];
/** The person-only routes asked about (src/personOnly.ts), and what the fake answers them: null lets them through. */
const personAsked: string[] = [];
const outsidePage: string[] = [];
let personAnswer: PersonRefusal | null = null;

const server = createServer({
  token: TOKEN,
  personOnly: {
    check: async (what, socket, inside) => {
      assert.equal(socket.remoteAddress, '127.0.0.1', 'asked with the connection the request came over');
      personAsked.push(inside === 'run-as-session' ? `${what} (runs as the session's own)` : what);
      return personAnswer;
    },
    refusedOutsidePage: async (what) => void outsidePage.push(what),
  },
  proveSession: async (claimed, socket) => {
    proofsAsked.push(claimed);
    assert.equal(socket.remoteAddress, '127.0.0.1', 'asked with the connection the request came over');
    if (claimed === 'boom') throw new Error('lsof exploded');
    if (claimed === 'abc-123') return { proof: 'proved', why: null };
    if (claimed === 'fresh-1') return { proof: 'unlisted', why: null };
    if (claimed === 'slow-1') return { proof: 'unsure', why: 'lsof did not finish in time' };
    return { proof: 'refused', why: 'the sender does not run under the session' };
  },
  publicDir: fileURLToPath(new URL('../public', import.meta.url)),
  ...SERVER_MODULES,
  getState: () => state,
  updateWindowSeen: () => void updateWindowPolls++,
  getSessions: () => SESSIONS,
  getMenuBar: () => ({ lamp: 'busy', badge: '2' }),
  operator: () => 'Ada',
  refresh: (target) => {
    refreshed.push(target);
    return target.source !== 'packages' || target.repo === '/code/known';
  },
  actions: {
    'sessions.stop': {
      run: async (body, caller) => {
        actionCalls.push(body);
        callers.push(caller);
        return { status: 200, body: { ok: true, message: 'Stopped' } };
      },
    },
    'settings.update': {
      pageOnly: 'change settings',
      run: async () => ({ status: 200, body: { ok: true, message: 'Saved' } }),
    },
  },
  connectTerminal: (id, socket) => {
    if (id !== 'term-1') return false;
    connected.push(id);
    socket.send(JSON.stringify({ t: 'o', d: 'hello' }));
    return true;
  },
});
let port = 0;
/** State polls that said their page has the Update window open (UPDATE_WINDOW_HEADER). */
let updateWindowPolls = 0;

before(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
});
after(() => {
  server.closeAllConnections();
  server.close();
});

function call(
  method: string,
  pathname: string,
  options: { token?: string; host?: string; body?: string; origin?: string; session?: string; headers?: Record<string, string> } = {},
): Promise<{ status: number; body: string; headers: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        method,
        path: pathname,
        headers: {
          host: options.host ?? `127.0.0.1:${port}`,
          ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
          ...(options.body ? { 'content-type': 'application/json' } : {}),
          ...(options.origin ? { origin: options.origin } : {}),
          ...(options.session ? { 'x-bulbboard-session': options.session } : {}),
          ...options.headers,
        },
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => (body += chunk));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body, headers: res.headers }));
      },
    );
    req.on('error', reject);
    req.end(options.body);
  });
}

/** Opens a terminal socket and resolves with the first message, or the HTTP status it was refused with. */
function socket(options: { origin?: string; protocols?: string[]; path?: string; host?: string }): Promise<string> {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}${options.path ?? '/api/terminals/term-1/socket'}`, options.protocols ?? ['bulbboard', `t.${TOKEN}`], {
      origin: options.origin ?? `http://127.0.0.1:${port}`,
      headers: options.host ? { host: options.host } : {},
    });
    ws.on('message', (data) => {
      resolve(String(data));
      ws.close();
    });
    ws.on('unexpected-response', (_req, res) => resolve(`refused ${res.statusCode}`));
    ws.on('close', (code) => resolve(`closed ${code}`));
    ws.on('error', () => undefined);
  });
}

describe('server', () => {
  it('needs the token for every API call', async () => {
    assert.equal((await call('GET', '/api/state')).status, 401);
    assert.equal((await call('GET', '/api/state', { token: 'wrong' })).status, 401);
    assert.equal((await call('GET', '/api/state', { token: `${TOKEN}x` })).status, 401);
    assert.equal((await call('POST', '/api/actions/sessions.stop', { body: '{}' })).status, 401);
    const ok = await call('GET', '/api/state', { token: TOKEN });
    assert.equal(ok.status, 200);
    assert.deepEqual(JSON.parse(ok.body), state);
    assert.equal(ok.headers['cache-control'], 'no-store');
  });

  it('tells the restart by itself when a state poll comes from a page with its Update window open, and only then', async () => {
    const open = { [UPDATE_WINDOW_HEADER]: 'open' };
    const cases: Array<[Parameters<typeof call>[2], number]> = [
      [{ token: TOKEN, headers: open }, 1],
      [{ token: TOKEN }, 0],
      [{ token: TOKEN, headers: { [UPDATE_WINDOW_HEADER]: 'closed' } }, 0],
      [{ headers: open }, 0],
    ];
    for (const [options, polls] of cases) {
      const before = updateWindowPolls;
      await call('GET', '/api/state', options);
      assert.equal(updateWindowPolls - before, polls, JSON.stringify(options));
    }
  });

  it('rejects requests for another host name (DNS rebinding)', async () => {
    const res = await call('GET', '/api/state', { token: TOKEN, host: `evil.example:${port}` });
    assert.equal(res.status, 403);
    assert.equal((await call('GET', '/', { host: 'evil.example' })).status, 403);
    assert.equal((await call('GET', '/', { host: `localhost:${port}` })).status, 200);
  });

  it('serves only the listed static files, including the terminal library', async () => {
    const page = await call('GET', '/');
    assert.equal(page.status, 200);
    assert.match(String(page.headers['content-security-policy']), /default-src 'self'/);
    assert.equal((await call('GET', '/vendor/xterm.mjs')).status, 200);
    assert.equal((await call('GET', '/vendor/addon-fit.mjs')).status, 200);
    assert.equal((await call('GET', '/app.js')).status, 200);
    assert.equal((await call('GET', '/missing.js')).status, 404);
    assert.equal((await call('GET', '/../package.json')).status, 404);
    assert.equal((await call('GET', '/%2e%2e/package.json')).status, 404);
    assert.equal((await call('GET', '/server.ts')).status, 404);
  });

  it('validates refresh requests', async () => {
    const post = (body: string) => call('POST', '/api/refresh', { token: TOKEN, body });
    assert.equal((await post('{"source":"mcp"}')).status, 202);
    assert.equal((await post('{"source":"findings"}')).status, 202);
    assert.equal((await post('{"source":"packages","repo":"/code/known"}')).status, 202);
    assert.equal((await post('{"source":"packages","repo":"/etc"}')).status, 404);
    assert.equal((await post('{"source":"shell","cmd":"rm -rf /"}')).status, 400);
    assert.equal((await post('not json')).status, 400);
    assert.equal((await post(JSON.stringify({ source: 'mcp', pad: 'x'.repeat(40_000) }))).status, 413);
    assert.deepEqual(refreshed.slice(0, 2), [{ source: 'mcp' }, { source: 'findings' }]);
  });

  it('answers 413 once a body passes the limit, without waiting for the rest of it', async () => {
    /** A POST that sends `first` and then nothing more, never ending its body; the answer, or null after 3 s. */
    const stalled = (first: string, headers: Record<string, string> = {}) =>
      new Promise<{ status: number; connection: unknown } | null>((resolve, reject) => {
        const req = request({
          host: '127.0.0.1',
          port,
          method: 'POST',
          path: '/api/refresh',
          headers: { host: `127.0.0.1:${port}`, authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json', ...headers },
        });
        const timer = setTimeout(() => (req.destroy(), resolve(null)), 3000);
        req.on('response', (res) => {
          clearTimeout(timer);
          res.resume();
          resolve({ status: res.statusCode ?? 0, connection: res.headers.connection });
          req.destroy();
        });
        req.on('error', (err) => (clearTimeout(timer), (err as NodeJS.ErrnoException).code === 'ECONNRESET' ? resolve(null) : reject(err)));
        req.write(first);
      });
    // Chunked, so only what arrives tells: 40 KB of a body that would go on.
    assert.deepEqual(await stalled(`{"source":"mcp","pad":"${'x'.repeat(40_000)}`), { status: 413, connection: 'close' });
    // A Content-Length over the limit is refused before a byte of the body is read.
    assert.deepEqual(await stalled('', { 'content-length': String(10 * 1024 * 1024) }), { status: 413, connection: 'close' });
    // Under the limit, the server still waits for the end of the body.
    assert.equal(await stalled('{"source":'), null);
  });

  it('routes actions by name and only to registered ones', async () => {
    actionCalls.length = 0;
    const ok = await call('POST', '/api/actions/sessions.stop', { token: TOKEN, body: '{"id":"abc12345"}' });
    assert.equal(ok.status, 200);
    assert.deepEqual(actionCalls, [{ id: 'abc12345' }]);
    assert.equal((await call('POST', '/api/actions/constructor', { token: TOKEN, body: '{}' })).status, 404);
    assert.equal((await call('POST', '/api/actions/sessions.nope', { token: TOKEN, body: '{}' })).status, 404);
    assert.equal((await call('POST', '/api/actions/sessions.stop', { token: TOKEN, body: '[1]' })).status, 400);
  });

  it('tells the page from the CLI and keeps page-only actions to the page', async () => {
    const page = `http://127.0.0.1:${port}`;
    callers.length = 0;
    proofsAsked.length = 0;
    // The session a request names counts only when its process proves it; the page and a call that names none are not asked.
    const unchecked = { proof: 'refused', why: 'not checked' } as const;
    const rows: Array<[string, { origin?: string; session?: string }, Caller]> = [
      ['the page', { origin: page }, { fromPage: true, sessionId: null, claim: null }],
      ['the page, naming a session as well', { origin: page, session: 'abc-123' }, { fromPage: true, sessionId: null, claim: { id: 'abc-123', ...unchecked } }],
      ['the CLI outside any session', {}, { fromPage: false, sessionId: null, claim: null }],
      ['a session its process proves', { session: 'abc-123' }, { fromPage: false, sessionId: 'abc-123', claim: { id: 'abc-123', proof: 'proved', why: null } }],
      ['a session named by a process outside it', { session: 'forged-1' }, { fromPage: false, sessionId: null, claim: { id: 'forged-1', proof: 'refused', why: 'the sender does not run under the session' } }],
      ['a session the list does not name yet', { session: 'fresh-1' }, { fromPage: false, sessionId: null, claim: { id: 'fresh-1', proof: 'unlisted', why: null } }],
      ['a check that did not finish, with its cause', { session: 'slow-1' }, { fromPage: false, sessionId: null, claim: { id: 'slow-1', proof: 'unsure', why: 'lsof did not finish in time' } }],
      ['a check that fails', { session: 'boom' }, { fromPage: false, sessionId: null, claim: { id: 'boom', proof: 'refused', why: 'the check failed' } }],
    ];
    for (const [, from] of rows) assert.equal((await call('POST', '/api/actions/sessions.stop', { token: TOKEN, body: '{}', ...from })).status, 200);
    for (const [i, [what, , want]] of rows.entries()) assert.deepEqual(callers[i], want, what);
    assert.deepEqual(proofsAsked, ['abc-123', 'forged-1', 'fresh-1', 'slow-1', 'boom']);
    // Only an action is checked: reading the list (`bulbboard wait` polls it), a refresh, the token rotation, a
    // route that is not there and a page-only action refused before it runs pay nothing for it.
    for (const route of ['/api/sessions', '/api/state', '/api/commands']) assert.equal((await call('GET', route, { token: TOKEN, session: 'abc-123' })).status, 200, route);
    assert.equal((await call('POST', '/api/refresh', { token: TOKEN, body: '{"source":"sessions"}', session: 'abc-123' })).status, 202);
    assert.equal((await call('POST', '/api/nowhere', { token: TOKEN, body: '{}', session: 'abc-123' })).status, 404);
    assert.equal((await call('POST', '/api/actions/settings.update', { token: TOKEN, body: '{}', session: 'abc-123' })).status, 403);
    // Rotating the token is refused to any request that names a session, proved or not.
    for (const session of ['abc-123', 'forged-1']) assert.equal((await call('POST', '/api/token/rotate/ticket', { token: TOKEN, body: '{}', session })).status, 403, session);
    assert.equal(proofsAsked.length, 5, 'none of these asked for a proof');

    const refused = await call('POST', '/api/actions/settings.update', { token: TOKEN, body: '{}' });
    assert.equal(refused.status, 403);
    assert.equal(JSON.parse(refused.body).message, 'Only Ada can change settings, from the Bulbboard page.');
    assert.equal((await call('POST', '/api/actions/settings.update', { token: TOKEN, body: '{}', origin: page })).status, 200);
    assert.equal((await call('POST', '/api/actions/sessions.stop', { token: TOKEN, body: '{}', origin: 'https://evil.example' })).status, 403);
  });

  it('names the caller from the headers: the page only with exactly this origin, another site not at all', () => {
    const p = 4747;
    assert.deepEqual(callerOf(undefined, undefined, p), { fromPage: false, sessionId: null, claim: null }, 'the CLI sends no Origin');
    assert.deepEqual(callerOf(`http://127.0.0.1:${p}`, undefined, p), { fromPage: true, sessionId: null, claim: null });
    assert.deepEqual(callerOf(`http://localhost:${p}`, undefined, p), { fromPage: true, sessionId: null, claim: null });
    for (const origin of ['null', `http://127.0.0.1:${p + 1}`, `https://127.0.0.1:${p}`, `http://[::1]:${p}`, `http://127.0.0.1:${p}/`, 'https://evil.example']) {
      assert.equal(callerOf(origin, undefined, p), null, origin);
    }
    // The header alone is a claim, refused until the process proves it.
    assert.deepEqual(callerOf(undefined, 'abc-123', p), { fromPage: false, sessionId: null, claim: { id: 'abc-123', proof: 'refused', why: 'not checked' } });
    assert.equal(callerOf(undefined, 'a b', p)?.claim, null, 'only a plain session id');
    assert.equal(callerOf(undefined, ['x', 'y'], p)?.claim, null);
  });

  it('takes only this server origin for the page', async () => {
    const lookalikes = ['null', `http://127.0.0.1:${port + 1}`, `https://127.0.0.1:${port}`, `http://[::1]:${port}`, `http://127.0.0.1:${port}/`];
    for (const origin of lookalikes) {
      const res = await call('POST', '/api/actions/settings.update', { token: TOKEN, body: '{}', origin });
      assert.equal(res.status, 403, origin);
      assert.equal(JSON.parse(res.body).error, 'Requests from other sites are refused', origin);
    }
    assert.equal((await call('POST', '/api/actions/settings.update', { token: TOKEN, body: '{}', origin: `http://localhost:${port}` })).status, 200);
  });

  it('lists sessions for the CLI', async () => {
    const res = await call('GET', '/api/sessions', { token: TOKEN });
    assert.deepEqual(JSON.parse(res.body), SESSIONS);
  });

  it('tells the Mac app what its menu bar lamp shows, with the token only', async () => {
    assert.equal((await call('GET', '/api/menubar')).status, 401);
    const res = await call('GET', '/api/menubar', { token: TOKEN });
    assert.equal(res.status, 200);
    assert.deepEqual(JSON.parse(res.body), { lamp: 'busy', badge: '2' });
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.equal((await call('POST', '/api/menubar', { token: TOKEN, body: '{}' })).status, 404);
  });

  it('asks where the sender runs on every person-only route and every action with the page Origin, refuses one inside a session or unsure, and asks nothing elsewhere', async () => {
    const page = `http://127.0.0.1:${port}`;
    /** An ordinary action as the page sends it: its status and, when it ran, whether it ran as the page. */
    const ordinary = async () => {
      const answer = await call('POST', '/api/actions/sessions.stop', { token: TOKEN, body: '{}', origin: page });
      return answer.status === 200 ? `200 ${callers.at(-1)?.fromPage ? 'as the page' : 'as no page'}` : String(answer.status);
    };
    /** Each person-only route, and an ordinary action, as the page sends it, and what it answers once let through by the check. */
    const routes: Array<[string, () => Promise<string>, string]> = [
      ['settings.update', async () => String((await call('POST', '/api/actions/settings.update', { token: TOKEN, body: '{}', origin: page })).status), '200'],
      // Not page-only: from inside a session it runs, as the session's own request, never as the page's.
      ['sessions.stop', ordinary, '200 as the page'],
      ['a module ticket', async () => String((await call('POST', '/api/modules/demo/code', { token: TOKEN, body: '{}', origin: page })).status), '404'],
      ['the module relay', async () => String((await call('POST', '/api/modules/demo/fetch', { token: TOKEN, body: '{}', origin: page })).status), '404'],
      ['the token rotation ticket', async () => String((await call('POST', '/api/token/rotate/ticket', { token: TOKEN, body: '{}' })).status), '409'],
      ['the token rotation', async () => String((await call('POST', '/api/token/rotate', { token: TOKEN, body: '{}' })).status), '409'],
      ['a terminal socket', async () => (await socket({})).replace(/^refused /, ''), JSON.stringify({ t: 'o', d: 'hello' })],
    ];
    const verdicts: Array<[PersonRefusal | null, (passed: string, what: string) => string]> = [
      [null, (passed) => passed],
      [{ kind: 'session', sessionId: 'worker' }, (_, what) => (what === 'sessions.stop' ? '200 as no page' : '403')],
      [{ kind: 'unsure', why: 'lsof did not finish in time' }, (passed) => (passed.startsWith('{') ? '503' : '409')],
    ];
    for (const [verdict, want] of verdicts) {
      personAnswer = verdict;
      for (const [what, send, passed] of routes) {
        personAsked.length = 0;
        assert.equal(await send(), want(passed, what), `${what}, ${verdict?.kind ?? 'outside'}`);
        // Asked once, by its name, and told what is done with a sender inside a session, for the log and the tile.
        assert.deepEqual(personAsked, [what === 'sessions.stop' ? `${what} (runs as the session's own)` : what], `${what}: asked once, by its name`);
      }
    }
    // The words a refused page gets: who may, and why not this request.
    personAnswer = { kind: 'session', sessionId: 'worker' };
    const inside = JSON.parse((await call('POST', '/api/actions/settings.update', { token: TOKEN, body: '{}', origin: page })).body);
    assert.deepEqual(inside, { ok: false, code: 'page-only', message: 'Only Ada can change settings, from the Bulbboard page. This request came from inside a Claude Code session, so it was refused.' });
    personAnswer = { kind: 'unsure', why: 'the session list is not read yet' };
    assert.equal(JSON.parse((await call('POST', '/api/actions/settings.update', { token: TOKEN, body: '{}', origin: page })).body).code, 'busy');
    // Nothing else asks: an action without the Origin (the CLI, its hooks), reading the state, and a page-only action
    // without the Origin, which is refused before it and only logged.
    personAsked.length = 0;
    outsidePage.length = 0;
    assert.equal((await call('POST', '/api/actions/sessions.stop', { token: TOKEN, body: '{}' })).status, 200);
    assert.equal((await call('GET', '/api/state', { token: TOKEN, origin: page })).status, 200);
    assert.equal((await call('POST', '/api/actions/settings.update', { token: TOKEN, body: '{}' })).status, 403);
    assert.deepEqual([personAsked, outsidePage], [[], ['settings.update']]);
    assert.deepEqual(connected.splice(0), ['term-1'], 'only the socket let through reached its terminal');
    personAnswer = null;
  });

  it('asks the person nothing new for any page-only action: the token and the Origin, from outside every session, reach it', async () => {
    // Every page-only action Bulbboard has, each standing in with a run that says it was reached.
    const reached: string[] = [];
    const real = actionTable({} as ActionContext);
    const pageOnly = Object.entries(real).filter(([, a]) => a.pageOnly);
    const own = createServer({
      token: TOKEN,
      publicDir: fileURLToPath(new URL('../public', import.meta.url)),
      ...SERVER_MODULES,
      getState: () => state,
      getSessions: () => SESSIONS,
      operator: () => 'Ada',
      refresh: () => true,
      personOnly: { check: async () => null, refusedOutsidePage: async () => {} },
      actions: Object.fromEntries(pageOnly.map(([name, a]) => [name, { pageOnly: a.pageOnly, run: async () => (reached.push(name), { status: 200, body: { ok: true } }) }])),
      connectTerminal: () => false,
    });
    await new Promise<void>((resolve) => own.listen(0, '127.0.0.1', resolve));
    const ownPort = (own.address() as AddressInfo).port;
    try {
      assert.ok(pageOnly.length > 30, `${pageOnly.length} page-only actions`);
      for (const [name] of pageOnly) {
        const answer = await new Promise<number>((resolve, reject) => {
          const req = request({ host: '127.0.0.1', port: ownPort, method: 'POST', path: `/api/actions/${name}`, headers: { authorization: `Bearer ${TOKEN}`, origin: `http://127.0.0.1:${ownPort}`, 'content-type': 'application/json' } }, (res) => res.resume().on('end', () => resolve(res.statusCode ?? 0)));
          req.on('error', reject);
          req.end('{}');
        });
        assert.equal(answer, 200, `${name} wants more than the page's token and Origin`);
      }
      assert.deepEqual(reached, pageOnly.map(([name]) => name));
    } finally {
      own.closeAllConnections();
      own.close();
    }
  });

  it('opens a terminal socket only with the token, this origin and this host', async () => {
    assert.equal(await socket({}), JSON.stringify({ t: 'o', d: 'hello' }));
    assert.equal(await socket({ origin: 'https://evil.example' }), 'refused 403');
    assert.equal(await socket({ protocols: ['bulbboard', 't.wrong'] }), 'refused 401');
    assert.equal(await socket({ protocols: ['bulbboard'] }), 'refused 401');
    assert.equal(await socket({ host: `evil.example:${port}` }), 'refused 403');
    assert.equal(await socket({ path: '/api/terminals/nope/socket' }), 'closed 4404');
    assert.deepEqual(connected, ['term-1']);
  });

  /** Opens a terminal socket, sends one frame over maxPayload (64 KiB) and resolves with the close code. */
  const oversized = (pathname: string) =>
    new Promise<number>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}${pathname}`, ['bulbboard', `t.${TOKEN}`], { origin: `http://127.0.0.1:${port}` });
      ws.on('open', () => ws.send('x'.repeat(64 * 1024 + 1)));
      ws.on('close', (code) => resolve(code));
      ws.on('error', () => undefined);
    });

  /**
   * The messages of errors nothing caught while `fn` ran and just after. The test runner keeps the
   * process alive through them; in the real server each one ends it.
   */
  async function uncaughtDuring(fn: () => Promise<void>): Promise<string[]> {
    const seen: string[] = [];
    const record = (err: Error) => void seen.push(err.message);
    process.on('uncaughtException', record);
    try {
      await fn();
      await new Promise((resolve) => setTimeout(resolve, 50));
    } finally {
      process.off('uncaughtException', record);
    }
    return seen;
  }

  it('stays up when a terminal socket gets a frame over the size limit', async () => {
    let code = 0;
    assert.deepEqual(await uncaughtDuring(async () => void (code = await oversized('/api/terminals/term-1/socket'))), []);
    assert.equal(code, 1009, 'Message Too Big');
    assert.equal((await call('GET', '/api/state', { token: TOKEN })).status, 200);
  });

  it('stays up when a socket refused for an unknown terminal gets a frame over the size limit', async () => {
    assert.deepEqual(await uncaughtDuring(async () => void (await oversized('/api/terminals/nope/socket'))), []);
    assert.equal((await call('GET', '/api/state', { token: TOKEN })).status, 200);
  });

  it('stays up when a refused socket request is reset by the other side', async () => {
    const resets = async () => {
      for (let n = 0; n < 20; n++) {
        await new Promise<void>((resolve) => {
          const client = connect(port, '127.0.0.1', () => {
            client.write(
              'GET /api/terminals/term-1/socket HTTP/1.1\r\nHost: evil.example\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n' +
                'Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n',
            );
          });
          // The server refused (403); a reset instead of a normal close reaches its socket as ECONNRESET.
          client.once('data', () => {
            client.resetAndDestroy();
            resolve();
          });
          client.on('error', () => resolve());
        });
      }
    };
    assert.deepEqual(await uncaughtDuring(resets), []);
    assert.equal((await call('GET', '/api/state', { token: TOKEN })).status, 200);
  });
});

describe('GET /api/state from a getState that waits', () => {
  it('answers with the state once it is ready', async () => {
    const slow = createServer({
      token: TOKEN,
      publicDir: fileURLToPath(new URL('../public', import.meta.url)),
      ...SERVER_MODULES,
      // Woken pollers get a moment to finish before the answer (TIMING.wakeWaitMs).
      getState: () => new Promise<DashboardState>((resolve) => setTimeout(() => resolve({ ...state, generatedAt: 2 }), 20)),
      getSessions: noSessions,
      operator: () => 'Ada',
      refresh: () => true,
      actions: {},
      connectTerminal: () => false,
    });
    await new Promise<void>((resolve) => slow.listen(0, '127.0.0.1', resolve));
    try {
      const { port: slowPort } = slow.address() as AddressInfo;
      const res = await fetch(`http://127.0.0.1:${slowPort}/api/state`, { headers: { authorization: `Bearer ${TOKEN}` } });
      assert.equal(res.status, 200);
      assert.equal(((await res.json()) as DashboardState).generatedAt, 2);
    } finally {
      slow.closeAllConnections();
      slow.close();
    }
  });
});

describe('the build the server runs and the one its page comes from', () => {
  const RUNNING: Build = { version: '0.2.0', commit: 'a'.repeat(40), ahead: 3, label: '0.2.0 + 3 commits' };
  let onDisk: Build = { version: '0.3.0', commit: 'b'.repeat(40), ahead: 0, label: '0.3.0' };
  const built = createServer({
    token: TOKEN,
    publicDir: fileURLToPath(new URL('../public', import.meta.url)),
    ...SERVER_MODULES,
    getState: () => state,
    getSessions: noSessions,
    operator: () => 'Ada',
    refresh: () => true,
    actions: {},
    connectTerminal: () => false,
    build: { running: () => RUNNING, page: async () => onDisk },
  });
  let builtPort = 0;
  before(async () => {
    await new Promise<void>((resolve) => built.listen(0, '127.0.0.1', resolve));
    builtPort = (built.address() as AddressInfo).port;
  });
  after(() => {
    built.closeAllConnections();
    built.close();
  });
  const get = (pathname: string, headers: Record<string, string> = {}) => fetch(`http://127.0.0.1:${builtPort}${pathname}`, { headers });
  const metaIn = (html: string) => /<meta name="bulbboard-build" content="([^"]*)"/.exec(html)?.[1];

  it('says which build it runs at /api/version, without the token, and only to itself', async () => {
    const res = await get('/api/version');
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { version: '0.2.0', commit: 'a'.repeat(40) });
    assert.equal((await get('/api/version', { origin: 'https://evil.example' })).status, 403);
    assert.equal((await fetch(`http://127.0.0.1:${builtPort}/api/version`, { method: 'POST' })).status, 401, 'nothing else there without the token');
    // A server without a build to tell has no such answer; the page reads that as not known.
    assert.equal((await call('GET', '/api/version')).status, 401);
  });

  it('writes the build of the page files it sends into the page', async () => {
    assert.equal(metaIn(await (await get('/')).text()), `0.3.0 ${'b'.repeat(40)}`);
    onDisk = { version: '0.3.0', commit: null, ahead: null, label: '0.3.0' };
    assert.equal(metaIn(await (await get('/')).text()), '0.3.0', 'outside a clone: the version only');
    onDisk = { version: '0.3.0" onload="x', commit: '<b>', ahead: 0, label: '0.3.0" onload="x' };
    assert.equal(metaIn(await (await get('/')).text()), '', 'nothing that is not a version or a commit gets in');
  });

  it('leaves the page as it is on disk without a build to tell', async () => {
    assert.equal(metaIn((await call('GET', '/')).body), '');
  });
});
