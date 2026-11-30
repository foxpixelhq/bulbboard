// The page asks the server on its port to prove it holds the token before it sends the token there
// (public/handshake.js, /api/hello in src/server.ts), and keeps the token only in memory. Run in Node
// against the real server, a program that took the port, and one that hands the question on to a
// Bulbboard on another port. The page itself, in a browser, is test/e2e/handshake.spec.ts.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { type IncomingMessage, type Server, createServer as createHttpServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
// @ts-expect-error: plain JavaScript served to the page, without types.
import { PROOF_FRESH_MS, proveServer, statusVoidsProof, tokenGate } from '../public/handshake.js';
import { CLI } from '../src/brand.ts';
import { createServer, helloProof } from '../src/server.ts';
import { xtermModuleDirs } from '../src/modulesDir.ts';
import type { DashboardState } from '../src/state.ts';
import { noSessions } from './helpers.ts';

const TOKEN = 'test-token-0123456789';
/** xterm's files, found the way Node finds them: a git worktree has no node_modules of its own. */
const MODULES = xtermModuleDirs(import.meta.url, fileURLToPath(new URL('..', import.meta.url)));
const prove = proveServer as (token: string, origin: string) => Promise<string>;

/** The page's one way to send the token (public/handshake.js). */
interface Gate {
  send<T>(use: (token: string, signal: AbortSignal) => T | Promise<T>, options?: { abortable?: boolean }): Promise<T>;
  distrust(): void;
  cutOff(): void;
  age(): number;
}
const gateOf = tokenGate as (token: string, origin: string, options?: { fetchImpl?: typeof fetch; wall?: () => number; mono?: () => number }) => Gate;
/** How old a proof may be when the token goes out on it. */
const FRESH_MS = PROOF_FRESH_MS as number;

const bulbboard = createServer({
  token: TOKEN,
  publicDir: fileURLToPath(new URL('../public', import.meta.url)),
  modulesDir: MODULES.xterm,
  fitModulesDir: MODULES.fit,
  getState: () => ({ generatedAt: 1 }) as unknown as DashboardState,
  getSessions: noSessions,
  operator: () => 'Ada',
  refresh: () => true,
  actions: {},
  connectTerminal: () => false,
});

/** Every request a stand-in on another port got, so a test can show the token never reached it. */
const seen: Array<{ url: string; headers: IncomingMessage['headers'] }> = [];
let answer: (req: IncomingMessage) => Promise<{ status: number; body: string }> = async () => ({ status: 200, body: '{}' });
const standIn = createHttpServer((req, res) => {
  seen.push({ url: req.url ?? '', headers: req.headers });
  void answer(req).then(({ status, body }) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(body));
});

const portOf = (server: Server) => (server.address() as AddressInfo).port;
let origin = '';
let standInOrigin = '';

before(async () => {
  await new Promise<void>((r) => bulbboard.listen(0, '127.0.0.1', r));
  await new Promise<void>((r) => standIn.listen(0, '127.0.0.1', r));
  origin = `http://127.0.0.1:${portOf(bulbboard)}`;
  standInOrigin = `http://127.0.0.1:${portOf(standIn)}`;
});
after(() => {
  for (const server of [bulbboard, standIn]) {
    server.closeAllConnections();
    server.close();
  }
});

/** GET on the real server, as a program would send it. */
function get(pathname: string, headers: Record<string, string> = {}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: portOf(bulbboard), path: pathname, headers: { host: `127.0.0.1:${portOf(bulbboard)}`, ...headers } }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

const tokenIn = (r: { url: string; headers: IncomingMessage['headers'] }) => r.url.includes(TOKEN) || JSON.stringify(r.headers).includes(TOKEN);

describe('/api/hello', () => {
  it('answers HMAC-SHA256 under the token of its port and the nonce, without the token', async () => {
    const nonce = 'ab'.repeat(24);
    const res = await get(`/api/hello?nonce=${nonce}&name=bulbboard`);
    assert.equal(res.status, 200);
    assert.deepEqual(JSON.parse(res.body), { proof: helloProof(TOKEN, portOf(bulbboard), nonce, CLI) });
    assert.notEqual(helloProof(TOKEN, portOf(bulbboard) + 1, nonce, CLI), helloProof(TOKEN, portOf(bulbboard), nonce, CLI));
  });

  it('refuses a missing or odd nonce, another site and another Host', async () => {
    assert.equal((await get('/api/hello')).status, 400);
    assert.equal((await get('/api/hello?nonce=short')).status, 400);
    assert.equal((await get(`/api/hello?nonce=${'zz'.repeat(24)}`)).status, 400);
    assert.equal((await get(`/api/hello?nonce=${'ab'.repeat(24)}`, { origin: 'https://evil.example' })).status, 403);
    assert.equal((await get(`/api/hello?nonce=${'ab'.repeat(24)}`, { host: 'evil.example' })).status, 403);
  });
});

describe('proveServer', () => {
  it('trusts the Bulbboard that holds the token, and no server with another one', async () => {
    assert.equal(await prove(TOKEN, origin), 'ok');
    assert.equal(await prove('another-token-0123456789', origin), 'impostor');
  });

  it('sends nothing of the token to a program that took the port', async () => {
    seen.length = 0;
    answer = async () => ({ status: 200, body: JSON.stringify({ proof: '00'.repeat(32) }) });
    assert.equal(await prove(TOKEN, standInOrigin), 'impostor');
    answer = async () => ({ status: 401, body: '{}' });
    assert.equal(await prove(TOKEN, standInOrigin), 'impostor');
    answer = async () => ({ status: 200, body: 'not json' });
    assert.equal(await prove(TOKEN, standInOrigin), 'impostor');
    assert.equal(seen.length, 3);
    assert.ok(seen.every((r) => r.url.startsWith('/api/hello?nonce=') && !tokenIn(r)));
    assert.equal(new Set(seen.map((r) => r.url)).size, 3, 'a fresh nonce each time');
  });

  it('does not pass a program that hands the question on to a Bulbboard on another port', async () => {
    seen.length = 0;
    answer = async (req) => {
      const relayed = await fetch(`${origin}${req.url}`);
      return { status: relayed.status, body: await relayed.text() };
    };
    assert.equal(await prove(TOKEN, standInOrigin), 'impostor');
    assert.ok(seen.length === 1 && !tokenIn(seen[0]!));
  });

  it('says when nothing answers, and asks nothing at localhost', async () => {
    const closed = createHttpServer();
    await new Promise<void>((r) => closed.listen(0, '127.0.0.1', r));
    const free = portOf(closed);
    await new Promise((r) => closed.close(r));
    assert.equal(await prove(TOKEN, `http://127.0.0.1:${free}`), 'down');

    seen.length = 0;
    assert.equal(await prove(TOKEN, `http://localhost:${portOf(standIn)}`), 'host');
    assert.equal(seen.length, 0);
  });

  it('does not trust an answer with an error status, even when it carries the right proof', async () => {
    // A server that holds the token but says 500 has not answered the question: nothing is trusted on its word.
    for (const status of [400, 500, 503]) {
      answer = async (req) => {
        const nonce = new URL(req.url ?? '', 'http://x').searchParams.get('nonce') ?? '';
        return { status, body: JSON.stringify({ proof: helloProof(TOKEN, portOf(standIn), nonce, CLI) }) };
      };
      assert.equal(await prove(TOKEN, standInOrigin), 'impostor', `status ${status}`);
    }
    // The same stand-in with a 200 is trusted, so it was the status that decided.
    answer = async (req) => {
      const nonce = new URL(req.url ?? '', 'http://x').searchParams.get('nonce') ?? '';
      return { status: 200, body: JSON.stringify({ proof: helloProof(TOKEN, portOf(standIn), nonce, CLI) }) };
    };
    assert.equal(await prove(TOKEN, standInOrigin), 'ok');
  });

  it('asks nothing when the page has no WebCrypto, so the token is not sent on trust', async () => {
    const asked: string[] = [];
    const fetchImpl = (async (url: string) => {
      asked.push(url);
      return new Response(JSON.stringify({ proof: '00' }));
    }) as typeof fetch;
    const without = proveServer as (token: string, origin: string, fetchImpl: typeof fetch, cryptoImpl: unknown) => Promise<string>;
    // `.catch` turns a crash into a value, so a page that goes on anyway fails the assertion with what it did.
    const outcome = (cryptoImpl: unknown) => without(TOKEN, origin, fetchImpl, cryptoImpl).catch((err: Error) => `threw ${err.message}`);
    assert.equal(await outcome(null), 'unsupported', 'no crypto object');
    assert.equal(await outcome({ getRandomValues: crypto.getRandomValues.bind(crypto) }), 'unsupported', 'no subtle');
    assert.equal(await outcome({ subtle: crypto.subtle }), 'unsupported', 'no getRandomValues');
    assert.deepEqual(asked, [], 'no question left the page');
  });
});

describe('statusVoidsProof', () => {
  it('voids the proof for a refused token only, not for an error the server answered', () => {
    const voids = statusVoidsProof as (status: number) => boolean;
    for (const status of [401, 403]) assert.equal(voids(status), true, `${status}`);
    for (const status of [200, 204, 400, 404, 409, 422, 500, 503]) assert.equal(voids(status), false, `${status}`);
  });
});

describe('tokenGate', () => {
  /** A gate on `where` whose clocks the test moves; `answered` runs when an answer to /api/hello arrives. */
  function gateAt(where: string, answered: (pass: (ms: number) => void, clock: { wall: number; mono: number }) => unknown = () => {}) {
    const clock = { wall: 1_800_000_000_000, mono: 1_000 };
    const pass = (ms: number) => {
      clock.wall += ms;
      clock.mono += ms;
    };
    const hellos: string[] = [];
    const g = gateOf(TOKEN, where, {
      fetchImpl: (async (url: string, init?: RequestInit) => {
        hellos.push(url);
        const res = await fetch(url, init);
        await answered(pass, clock);
        return res;
      }) as typeof fetch,
      wall: () => clock.wall,
      mono: () => clock.mono,
    });
    return { g, hellos, clock, pass };
  }

  it('hands out the token only after a proof, a new one for each request that does not share one under way', async () => {
    const { g, hellos } = gateAt(origin);
    const used: string[] = [];
    assert.equal(await g.send((token) => (used.push(token), 'sent')), 'sent');
    await g.send((token) => used.push(token));
    assert.equal(hellos.length, 2, 'one proof each');
    await Promise.all([g.send((token) => used.push(token)), g.send((token) => used.push(token))]);
    assert.equal(hellos.length, 3, 'requests at the same time share the proof under way');
    assert.deepEqual(used, [TOKEN, TOKEN, TOKEN, TOKEN]);
    assert.ok(hellos.every((url) => url.startsWith(`${origin}/api/hello?nonce=`) && !url.includes(TOKEN)));
  });

  it('takes no proof that came back later than PROOF_FRESH_MS after its question, and gives up when none comes back in time', async () => {
    // Every answer reaches the page only after a proof stays good, as on a page under heavy load.
    const late = gateAt(origin, (pass) => pass(FRESH_MS + 1));
    let used = 0;
    await assert.rejects(late.g.send(() => used++), /^Error: slow$/);
    assert.equal(used, 0);
    assert.ok(late.hellos.length > 1, 'it tried again');

    // Only the first answer is late: the token goes out after the second.
    let first = true;
    const once = gateAt(origin, (pass) => {
      if (first) pass(FRESH_MS + 1);
      first = false;
    });
    await once.g.send(() => used++);
    assert.equal(used, 1);
    assert.equal(once.hellos.length, 2);

    // A proof just inside the limit is good.
    const inTime = gateAt(origin, (pass) => pass(FRESH_MS));
    await inTime.g.send(() => used++);
    assert.equal(used, 2);
    assert.equal(inTime.hellos.length, 1);
  });

  it('hands the token to nothing when the server cannot prove it holds it', async () => {
    seen.length = 0;
    answer = async () => ({ status: 200, body: JSON.stringify({ proof: '00'.repeat(32) }) });
    const { g } = gateAt(standInOrigin);
    let used = 0;
    await assert.rejects(g.send(() => used++), /^Error: impostor$/);
    assert.equal(used, 0);
    assert.ok(seen.length === 1 && !tokenIn(seen[0]!));
    assert.equal(g.age(), Infinity);
  });

  it('counts no proof whose question left before a request failed', async () => {
    let release = () => {};
    let hold: Promise<void> | null = new Promise<void>((r) => (release = r));
    const { g, hellos } = gateAt(origin, async () => {
      const held = hold;
      hold = null;
      await held;
    });
    const used: string[] = [];
    const sent = g.send((token) => used.push(token));
    await until(() => hellos.length === 1, 'the first question');
    // Another request fails while this proof is on its way: the page asks again.
    g.distrust();
    release();
    await sent;
    assert.equal(hellos.length, 2);
    assert.deepEqual(used, [TOKEN]);

    // A request that fails says so to the gate by itself.
    await assert.rejects(
      g.send(() => Promise.reject(new Error('connection reset'))),
      /connection reset/,
    );
    assert.equal(g.age(), Infinity);
  });

  it('cuts off the requests on their way', async () => {
    const { g, hellos } = gateAt(origin);
    let signal: AbortSignal | undefined;
    const pending = g.send(
      (_token, s) =>
        new Promise((_resolve, reject) => {
          signal = s;
          s.addEventListener('abort', () => reject(s.reason));
        }),
    );
    await until(() => signal !== undefined, 'the request to be on its way');
    g.cutOff();
    await assert.rejects(pending);
    assert.equal(signal!.aborted, true);
    assert.equal(g.age(), Infinity);
    // The next request gets a signal of its own, not the one that was cut off.
    const next = await g.send((_token, s) => s.aborted);
    assert.equal(next, false);
    assert.equal(hellos.length, 2);
  });

  it('says how long ago the server last proved itself, on the clock that saw more (a Mac that slept stops performance.now())', async () => {
    const { g, clock, pass } = gateAt(origin);
    assert.equal(g.age(), Infinity, 'nothing proven yet');
    await g.send(() => 1);
    assert.equal(g.age(), 0);
    pass(500);
    assert.equal(g.age(), 500);
    clock.wall += 3_600_000;
    assert.equal(g.age(), 3_600_500, 'asleep for an hour');
    clock.wall -= 7_200_000;
    assert.equal(g.age(), Infinity, 'a clock that went back says nothing');
    await g.send(() => 1);
    g.distrust();
    assert.equal(g.age(), Infinity, 'nothing proven since a request failed');
  });

  it('counts the monotonic clock alone: a tab that was frozen moves it and not the wall clock, or the other way round', async () => {
    const { g, clock } = gateAt(origin);
    await g.send(() => 1);
    clock.mono += FRESH_MS + 1;
    assert.equal(g.age(), FRESH_MS + 1, 'only performance.now() moved');
    await g.send(() => 1);
    clock.wall += FRESH_MS + 7;
    assert.equal(g.age(), FRESH_MS + 7, 'only Date.now() moved');
    await g.send(() => 1);
    clock.mono -= 10;
    assert.equal(g.age(), Infinity, 'a monotonic clock that went back says nothing');
  });

  it('asks again when a clock moves the wrong way while the proof is on its way', async () => {
    for (const move of [(c: { wall: number; mono: number }) => (c.mono -= 5_000), (c: { wall: number; mono: number }) => (c.wall -= 5_000), (c: { wall: number; mono: number }) => (c.mono += FRESH_MS + 1)]) {
      let first = true;
      const { g, hellos } = gateAt(origin, (_pass, clock) => {
        if (first) move(clock);
        first = false;
      });
      let used = 0;
      await g.send(() => used++);
      assert.equal(used, 1);
      assert.equal(hellos.length, 2, 'the first proof did not count');
    }
    // A clock that stays back: no proof is ever fresh enough, and the token goes nowhere.
    const { g } = gateAt(origin, (_pass, clock) => (clock.mono -= 5_000));
    let used = 0;
    await assert.rejects(g.send(() => used++), /^Error: slow$/);
    assert.equal(used, 0);
  });

  it('keeps a write on its way when it cuts off the reads, and still asks a proof for the next one', async () => {
    const { g, hellos } = gateAt(origin);
    let read: AbortSignal | undefined;
    let write: AbortSignal | undefined;
    const reading = g.send((_t, s) => new Promise((_ok, no) => ((read = s), s.addEventListener('abort', () => no(s.reason)))));
    let finish = () => {};
    const writing = g.send((_t, s) => new Promise<string>((ok) => ((write = s), (finish = () => ok('done')))), { abortable: false });
    await until(() => read !== undefined && write !== undefined, 'both requests to be on their way');
    g.cutOff();
    await assert.rejects(reading);
    assert.equal(read!.aborted, true);
    assert.equal(write!.aborted, false, 'the write is not cut off');
    finish();
    assert.equal(await writing, 'done');
    const before = hellos.length;
    await g.send(() => 1, { abortable: false });
    assert.equal(hellos.length, before + 1, 'the next write needs a proof of its own');
  });

  it('tells a proof that came too late from one a failure elsewhere voided, and blames no one for either', async () => {
    // Too old, every time: 'slow', and nothing counts as failed (the proof stays the last one, if stale).
    const late = gateAt(origin, (pass) => pass(FRESH_MS + 1));
    await assert.rejects(late.g.send(() => 1), /^Error: slow$/);
    assert.notEqual(late.g.age(), Infinity, 'it was not made to forget the proof');
    // A failure elsewhere voids each proof before this request can use it: 'unsettled'.
    let gate: Gate | undefined;
    const busy = gateAt(origin, () => gate!.distrust());
    gate = busy.g;
    await assert.rejects(busy.g.send(() => 1), /^Error: unsettled$/);
  });
});

/** Waits until `check` is true, polling every 50 ms. */
async function until(check: () => boolean, what: string, limitMs = 15_000): Promise<void> {
  const end = Date.now() + limitMs;
  while (!check()) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}
