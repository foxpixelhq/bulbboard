// The server's checks at their edges: header shapes, methods, the hello proof and the security headers.
// Each case closes a gap that scripts/mutation-check.ts found in test/server.test.ts.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import { createServer } from '../src/server.ts';
import type { DashboardState } from '../src/state.ts';
import { noSessions, SERVER_MODULES } from './helpers.ts';

const TOKEN = 'edge-token-0123456789';
const ran: string[] = [];
const refreshed: unknown[] = [];

const server = createServer({
  token: TOKEN,
  publicDir: fileURLToPath(new URL('../public', import.meta.url)),
  ...SERVER_MODULES,
  getState: () => ({ generatedAt: 1, repos: [] }) as unknown as DashboardState,
  getSessions: () => noSessions(),
  getMenuBar: () => ({ lamp: 'busy', badge: '2' }),
  operator: () => 'Ada',
  refresh: (target) => {
    refreshed.push(target);
    return true;
  },
  actions: {
    'sessions.stop': {
      run: async () => {
        ran.push('stop');
        return { status: 200, body: { ok: true, message: 'Stopped' } };
      },
    },
  },
  connectTerminal: () => false,
});
let port = 0;

before(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
});
after(() => {
  server.closeAllConnections();
  server.close();
});

function send(method: string, pathname: string, headers: Record<string, string> = {}, body?: string): Promise<{ status: number; headers: Record<string, unknown>; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, method, path: pathname, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c: string) => (text += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: text }));
    });
    req.on('error', reject);
    req.end(body);
  });
}
const auth = { authorization: `Bearer ${TOKEN}` };

describe('the token header', () => {
  it('is read only as "Bearer <token>" and nothing before it', async () => {
    assert.equal((await send('GET', '/api/state', auth)).status, 200);
    assert.equal((await send('GET', '/api/state', { authorization: `Basic Bearer ${TOKEN}` })).status, 401);
    assert.equal((await send('GET', '/api/state', { authorization: `xBearer ${TOKEN}` })).status, 401);
  });
});

describe('methods', () => {
  it('runs an action for POST only', async () => {
    const before = ran.length;
    assert.equal((await send('PUT', '/api/actions/sessions.stop', auth, '{}')).status, 404);
    assert.equal((await send('DELETE', '/api/actions/sessions.stop', auth)).status, 404);
    assert.equal(ran.length, before);
    assert.equal((await send('POST', '/api/actions/sessions.stop', auth, '{}')).status, 200);
    assert.equal(ran.length, before + 1);
  });

  it('serves the page files to GET and HEAD only', async () => {
    assert.equal((await send('GET', '/app.js')).status, 200);
    assert.equal((await send('POST', '/app.js', {}, '{}')).status, 404);
    assert.equal((await send('DELETE', '/app.js')).status, 404);
  });

  it('asks for a repo when a refresh names packages', async () => {
    const answer = await send('POST', '/api/refresh', auth, '{"source":"packages"}');
    assert.equal(answer.status, 400);
    assert.deepEqual(refreshed, []);
  });
});

describe('/api/hello', () => {
  const nonce = 'a'.repeat(32);

  it('answers GET with a proof for a nonce of 32 to 128 hex digits only', async () => {
    assert.equal((await send('GET', `/api/hello?nonce=${nonce}&name=bulbboard`)).status, 200);
    assert.equal((await send('GET', `/api/hello?nonce=${'a'.repeat(31)}&name=bulbboard`)).status, 400);
    assert.equal((await send('GET', `/api/hello?nonce=${'a'.repeat(129)}&name=bulbboard`)).status, 400);
    assert.equal((await send('GET', '/api/hello')).status, 400);
    assert.equal((await send('GET', `/api/hello?nonce=${nonce}`)).status, 400, 'a client that names no product is refused');
  });

  it('answers no other method', async () => {
    assert.equal((await send('POST', `/api/hello?nonce=${nonce}`, {}, '{}')).status, 404);
    assert.equal((await send('PUT', `/api/hello?nonce=${nonce}`, {}, '{}')).status, 404);
  });
});

describe('security headers', () => {
  it('forbid framing, sniffing and referrers, on the page and on the API', async () => {
    for (const answer of [await send('GET', '/api/state', auth), await send('GET', '/app.js')]) {
      assert.match(String(answer.headers['content-security-policy']), /frame-ancestors 'none'/);
      assert.equal(answer.headers['x-content-type-options'], 'nosniff');
      assert.equal(answer.headers['referrer-policy'], 'no-referrer');
    }
  });
});

describe('terminal sockets', () => {
  const open = (protocols: string[]): Promise<string> =>
    new Promise((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/api/terminals/term-1/socket`, protocols, { origin: `http://127.0.0.1:${port}` });
      ws.on('unexpected-response', (_req, res) => resolve(`refused ${res.statusCode}`));
      ws.on('close', (code) => resolve(`closed ${code}`));
      ws.on('error', () => resolve('error'));
    });

  it('want the bulbboard protocol, not just the token', async () => {
    assert.equal(await open(['bulbboard', `t.${TOKEN}`]), 'closed 4404', 'accepted, then told there is no such terminal');
    assert.equal(await open([`t.${TOKEN}`]), 'refused 401');
  });
});
