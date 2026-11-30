// The relay a module talks to its own server through (src/moduleProxy.ts, docs/modules.md): only to an
// address the module lists and the person allowed, https only, never to an address on this machine or
// its network (checked after the name is looked up), no redirect off the list, a cap on size and time,
// and a log of each call without its query, headers or content. The transport here is plain HTTP to a
// server on 127.0.0.1, so the checks before it are what is tested; pinnedLookup is what makes the real
// one connect to the address that was checked.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { type IncomingMessage, type Server, createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { CLI } from '../src/brand.ts';
import { type CallEntry, type Transport, createCallLog, createProxy, parseConnect, pinnedLookup, privateAddress } from '../src/moduleProxy.ts';

const PUBLIC = '93.184.216.34';
const NAMES: Record<string, Array<{ address: string; family: number }>> = {
  'team.example.com': [{ address: PUBLIC, family: 4 }],
  'files.example.com': [{ address: '93.184.216.35', family: 4 }],
  'elsewhere.example.net': [{ address: '93.184.216.36', family: 4 }],
  'inside.example.com': [{ address: '10.0.0.5', family: 4 }],
  'loop.example.com': [{ address: '127.0.0.1', family: 4 }],
  'v6loop.example.com': [{ address: '::1', family: 6 }],
  'v4compat.example.com': [{ address: '::7f00:1', family: 6 }],
  'mixed.example.com': [
    { address: PUBLIC, family: 4 },
    { address: '192.168.1.20', family: 4 },
  ],
};

describe('the module relay', () => {
  let upstream: Server;
  let port = 0;
  /** What the upstream server was asked: method, host, path, a header and the body. */
  const seen: Array<{ method: string; host: string; path: string; auth: string | undefined; cookie: string | undefined; body: string }> = [];
  /** The x-api-key each request upstream came with. */
  const apiKeys: Array<string | undefined> = [];
  const xHeaders: string[][] = [];
  const handlers: Record<string, (req: IncomingMessage, res: import('node:http').ServerResponse) => void> = {};
  const logged: CallEntry[] = [];
  const consent: Record<string, string[]> = { team: ['https://team.example.com', 'https://files.example.com'] };
  const listed: Record<string, string[]> = { team: ['https://team.example.com', 'https://files.example.com', 'https://pending.example.com'] };
  let clock = 1000;

  /** Plain HTTP to the server on 127.0.0.1, whatever address was checked; what the relay asked is kept. */
  const transported: Array<{ url: string; address: string }> = [];
  const transport: Transport = ({ url, address, method, headers, body, signal }) =>
    new Promise((resolve, reject) => {
      transported.push({ url: url.href, address });
      const req = request({ host: '127.0.0.1', port, method, path: `${url.pathname}${url.search}`, headers: { ...headers, host: url.host }, signal }, (res) =>
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body: res, abort: () => res.destroy() }),
      );
      req.on('error', reject);
      req.end(body ?? undefined);
    });

  const proxy = (limits?: { maxBytes?: number; timeoutMs?: number }) =>
    createProxy({
      allowed: async (id) => (listed[id] ? { listed: listed[id]!, consented: consent[id] ?? [] } : null),
      lookup: async (host) => NAMES[host] ?? [],
      transport,
      log: (entry) => {
        logged.push(entry);
      },
      now: () => (clock += 5),
      ...(limits ? { limits } : {}),
    });

  before(async () => {
    upstream = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        seen.push({ method: req.method ?? '', host: String(req.headers.host), path: req.url ?? '', auth: req.headers.authorization, cookie: req.headers.cookie, body });
        apiKeys.push(req.headers['x-api-key'] as string | undefined);
        xHeaders.push(Object.keys(req.headers).filter((k) => k.startsWith('x-')).sort());
        const handler = handlers[(req.url ?? '').split('?')[0]!];
        if (handler) return handler(req, res);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ hello: 'team' }));
      });
    });
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
    port = (upstream.address() as AddressInfo).port;
  });
  after(() => upstream.close());
  const reset = () => {
    seen.length = 0;
    apiKeys.length = 0;
    xHeaders.length = 0;
    transported.length = 0;
    logged.length = 0;
  };

  it('sends on a module’s own x- headers, never the ones proxies and Bulbboard use to say who asked', async () => {
    reset();
    const headers = { 'x-api-key': 'k1', 'x-forwarded-for': '1.2.3.4', 'x-real-ip': '1.2.3.4', [`x-${CLI}-session`]: 's1' };
    await proxy().fetch('team', { url: 'https://team.example.com/api/items', headers });
    assert.deepEqual(xHeaders, [['x-api-key']]);
  });

  it('relays a call to an address the module lists and the person allowed, to the address it checked', async () => {
    reset();
    const answer = await proxy().fetch('team', { url: 'https://team.example.com/api/items?secret=1', method: 'POST', headers: { authorization: 'Bearer abc', cookie: 'sid=1', 'content-type': 'application/json' }, body: '{"a":1}' });
    assert.deepEqual(answer, { ok: true, status: 200, type: 'application/json', body: '{"hello":"team"}' });
    assert.deepEqual(transported, [{ url: 'https://team.example.com/api/items?secret=1', address: PUBLIC }]);
    assert.deepEqual(seen, [{ method: 'POST', host: 'team.example.com', path: '/api/items?secret=1', auth: 'Bearer abc', cookie: undefined, body: '{"a":1}' }], 'a cookie is not sent on');
    // The log has where and how it went, never the query, the headers or the content.
    assert.deepEqual(logged, [{ at: logged[0]!.at, module: 'team', method: 'POST', origin: 'https://team.example.com', path: '/api/items', status: 200, bytes: 16, ms: 5, outcome: 'ok' }]);
    assert.ok(!JSON.stringify(logged).includes('secret') && !JSON.stringify(logged).includes('abc') && !JSON.stringify(logged).includes('hello'));
  });

  it('refuses an address the module does not list, and one it lists that the person did not allow', async () => {
    reset();
    const off = await proxy().fetch('team', { url: 'https://elsewhere.example.net/x' });
    assert.deepEqual([off.ok, !off.ok && off.code], [false, 'not-listed']);
    const pending = await proxy().fetch('team', { url: 'https://pending.example.com/x' });
    assert.deepEqual([pending.ok, !pending.ok && pending.code], [false, 'no-consent']);
    const other = await proxy().fetch('stranger', { url: 'https://team.example.com/x' });
    assert.deepEqual([other.ok, !other.ok && other.code], [false, 'not-approved'], 'a module that is not approved, or not there');
    assert.deepEqual(transported, [], 'nothing went out');
    assert.deepEqual(
      logged.map((e) => [e.module, e.origin, e.status, e.outcome]),
      [
        ['team', 'https://elsewhere.example.net', null, 'not-listed'],
        ['team', 'https://pending.example.com', null, 'no-consent'],
        ['stranger', 'https://team.example.com', null, 'not-approved'],
      ],
    );
  });

  it('refuses plain http, a name and password in the address, and a method or URL it does not know', async () => {
    reset();
    for (const url of ['http://team.example.com/x', 'https://me:pw@team.example.com/x', 'ftp://team.example.com/x', 'not a url', 42]) {
      const answer = await proxy().fetch('team', { url });
      assert.equal(answer.ok, false, String(url));
      assert.equal(!answer.ok && answer.code, 'invalid', String(url));
    }
    const verb = await proxy().fetch('team', { url: 'https://team.example.com/x', method: 'TRACE' });
    assert.equal(!verb.ok && verb.code, 'invalid');
    assert.deepEqual(transported, []);
  });

  it('refuses an allowed name that leads to this machine or its network, also when only one of its addresses does', async () => {
    reset();
    listed.team!.push('https://inside.example.com', 'https://loop.example.com', 'https://v6loop.example.com', 'https://v4compat.example.com', 'https://mixed.example.com');
    consent.team!.push('https://inside.example.com', 'https://loop.example.com', 'https://v6loop.example.com', 'https://v4compat.example.com', 'https://mixed.example.com');
    try {
      for (const host of ['inside', 'loop', 'v6loop', 'v4compat', 'mixed']) {
        const answer = await proxy().fetch('team', { url: `https://${host}.example.com/x` });
        assert.deepEqual([answer.ok, !answer.ok && answer.code], [false, 'private-address'], host);
      }
      const unknown = await proxy().fetch('team', { url: 'https://team.example.com/x'.replace('team', 'nowhere') });
      assert.equal(!unknown.ok && unknown.code, 'not-listed');
      assert.deepEqual(transported, [], 'nothing went out');
    } finally {
      listed.team!.splice(3);
      consent.team!.splice(2);
    }
  });

  it('follows a redirect within the list and refuses one off it', async () => {
    reset();
    handlers['/moved'] = (_req, res) => {
      res.writeHead(302, { location: 'https://files.example.com/here' });
      res.end();
    };
    handlers['/away'] = (_req, res) => {
      res.writeHead(307, { location: 'https://elsewhere.example.net/steal' });
      res.end();
    };
    handlers['/inside'] = (_req, res) => {
      res.writeHead(301, { location: 'https://10.0.0.1/admin' });
      res.end();
    };
    const moved = await proxy().fetch('team', { url: 'https://team.example.com/moved', headers: { authorization: 'Bearer abc', 'x-api-key': 'k1' } });
    assert.deepEqual(moved, { ok: true, status: 200, type: 'application/json', body: '{"hello":"team"}' });
    assert.deepEqual(
      transported.map((t) => t.url),
      ['https://team.example.com/moved', 'https://files.example.com/here'],
    );
    assert.equal(seen[1]?.auth, undefined, 'the authorization stays with the address it was given for');
    assert.deepEqual(apiKeys, ['k1', undefined], 'so does an x- header, which may hold a key');
    transported.length = 0;
    const away = await proxy().fetch('team', { url: 'https://team.example.com/away' });
    assert.deepEqual([away.ok, !away.ok && away.code], [false, 'redirect-outside']);
    const inside = await proxy().fetch('team', { url: 'https://team.example.com/inside' });
    assert.deepEqual([inside.ok, !inside.ok && inside.code], [false, 'redirect-outside']);
    assert.deepEqual(
      transported.map((t) => t.url),
      ['https://team.example.com/away', 'https://team.example.com/inside'],
      'the address off the list was never asked',
    );
  });

  it('stops an answer larger than the limit, said in advance or not, and one that takes too long', async () => {
    reset();
    handlers['/big'] = (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain', 'content-length': '5000' });
      res.end('x'.repeat(5000));
    };
    handlers['/stream'] = (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain' });
      for (let i = 0; i < 10; i++) res.write('y'.repeat(500));
      res.end();
    };
    handlers['/slow'] = (_req, res) => {
      setTimeout(() => {
        res.writeHead(200);
        res.end('late');
      }, 300).unref();
    };
    for (const where of ['/big', '/stream']) {
      const answer = await proxy({ maxBytes: 1000 }).fetch('team', { url: `https://team.example.com${where}` });
      assert.deepEqual([answer.ok, !answer.ok && answer.code], [false, 'too-large'], where);
    }
    const ok = await proxy({ maxBytes: 5000 }).fetch('team', { url: 'https://team.example.com/stream' });
    assert.equal(ok.ok && ok.body.length, 5000, 'at the limit it goes through');
    const slow = await proxy({ timeoutMs: 50 }).fetch('team', { url: 'https://team.example.com/slow' });
    assert.deepEqual([slow.ok, !slow.ok && slow.code], [false, 'timeout']);
    assert.deepEqual(
      logged.map((e) => e.outcome),
      ['too-large', 'too-large', 'ok', 'timeout'],
    );
  });
});

describe('the addresses a module may list', () => {
  it('takes https origins of names and public addresses, at most four', () => {
    assert.deepEqual(parseConnect(['https://Team.Example.com', 'https://team.example.com:8443/']), { origins: ['https://team.example.com', 'https://team.example.com:8443'] });
    assert.deepEqual(parseConnect(undefined), { origins: [] });
    for (const bad of [
      ['http://team.example.com'],
      ['https://team.example.com/api'],
      ['https://team.example.com?x=1'],
      ['https://me@team.example.com'],
      ['https://localhost'],
      ['https://app.localhost'],
      ['https://127.0.0.1'],
      ['https://10.1.2.3'],
      ['https://[::1]'],
      ['https://[fe80::1]'],
      ['https://a.example.com', 'https://b.example.com', 'https://c.example.com', 'https://d.example.com', 'https://e.example.com'],
      'https://team.example.com',
      [42],
    ]) {
      assert.ok('reason' in parseConnect(bad), JSON.stringify(bad));
    }
  });

  it('knows the addresses of this machine, its network and the special ranges', () => {
    for (const a of ['127.0.0.1', '10.0.0.1', '172.16.5.4', '192.168.0.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255', '::', '::1', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', '::ffff:8.8.8.8', 'ff02::1', '::7f00:1', '::127.0.0.1', '0:0:0:0:0:0:a00:1', '::8.8.8.8', '::ffff:0:7f00:1', '::ffff:0:10.0.0.1', '0:0:0:0:ffff:0:808:808', 'not-an-ip']) {
      assert.equal(privateAddress(a), true, a);
    }
    for (const a of ['93.184.216.34', '8.8.8.8', '2606:2800:220:1:248:1893:25c8:1946']) assert.equal(privateAddress(a), false, a);
  });

  it('connects to the address that was checked, whatever the name says later', () => {
    const lookup = pinnedLookup({ address: PUBLIC, family: 4 });
    const one: unknown[] = [];
    lookup('team.example.com', {}, (...args: unknown[]) => one.push(args));
    assert.deepEqual(one, [[null, PUBLIC, 4]]);
    const all: unknown[] = [];
    lookup('team.example.com', { all: true }, (...args: unknown[]) => all.push(args));
    assert.deepEqual(all, [[null, [{ address: PUBLIC, family: 4 }]]]);
  });
});

describe('the call log', () => {
  it('appends a line per call, keeps the latest per module, and starts a new file past its size', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'bulbboard-calls-'));
    try {
      const file = path.join(dir, 'module-calls.jsonl');
      const log = createCallLog(file, { maxBytes: 400, keep: 2 });
      const entry = (n: number): CallEntry => ({ at: `2026-11-14T00:00:0${n}.000Z`, module: n % 2 ? 'team' : 'other', method: 'GET', origin: 'https://team.example.com', path: '/x', status: 200, bytes: n, ms: 1, outcome: 'ok' });
      for (let n = 1; n <= 6; n++) await log.add(entry(n));
      assert.deepEqual(
        log.recent('team').map((e) => e.bytes),
        [5, 3],
        'newest first, two kept',
      );
      assert.ok(statSync(file).size <= 400 + 200);
      assert.ok(statSync(`${file}.1`).size > 0, 'the older lines moved to .1');
      assert.equal(statSync(file).mode & 0o777, 0o600);
      const lines = readFileSync(file, 'utf8').trim().split('\n');
      assert.deepEqual(JSON.parse(lines.at(-1)!), entry(6));
      writeFileSync(file, '');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
