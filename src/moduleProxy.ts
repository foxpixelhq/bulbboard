import { lookup as dnsLookup } from 'node:dns/promises';
import { appendFile, chmod, rename, stat } from 'node:fs/promises';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { CLI } from './brand.ts';

/**
 * The relay a module talks to its own server through (docs/modules.md, "Design in short"). The page
 * keeps connect-src 'self', so a module's page part cannot reach the network itself; it asks this
 * server, which relays the call only:
 * - to an origin the module lists in module.json ("connect") and the person allowed in Settings ›
 *   Modules (kept by the server, in module-approvals.json), for a module whose code they approved;
 * - over https, with no name and password in the address;
 * - to a name whose every address is public: none on this machine or its network, looked up here, and
 *   the connection goes to the address that was checked (pinnedLookup), so a name that changes its
 *   answer in between (DNS rebinding) still cannot lead inside;
 * - following a redirect only to an origin that passes the same checks, at most REDIRECTS times;
 * - for at most `timeoutMs` and `maxBytes` of answer.
 * Each call is logged: when, which module, the method, origin and path, the status and size, never the
 * query, the headers or the content.
 *
 * Who may ask is the server's part (src/server.ts): only the page, never a session or the CLI.
 */

export const PROXY_LIMITS = { maxBytes: 1024 * 1024, timeoutMs: 10_000 };
const REDIRECTS = 3;
/** The most origins a module may list. */
export const MAX_CONNECT = 4;
const METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']);
/** Request headers a module may set; any other is dropped. `x-` headers too, but not the ones proxies use to say who asked. */
const HEADERS = new Set(['accept', 'accept-language', 'authorization', 'content-type', 'if-match', 'if-none-match']);
/** x-<CLI>-*: the headers Bulbboard itself sends (sessionHeader in src/server.ts). */
const DROPPED_X = new RegExp(`^x-(forwarded|real-ip|${CLI})`);
const MAX_HEADERS = 20;

/** `page-only` is the server's (src/server.ts) and a module action's: the relay itself never asks who calls. */
export type Refusal = 'invalid' | 'page-only' | 'not-approved' | 'not-listed' | 'no-consent' | 'private-address' | 'redirect-outside' | 'too-large' | 'timeout' | 'failed';
export type ProxyAnswer = { ok: true; status: number; type: string | null; body: string } | { ok: false; code: Refusal; message: string };

/** One relayed call as the log keeps it: no query, no headers, no content. */
export interface CallEntry {
  at: string;
  module: string;
  method: string;
  /** The origin first asked; null when the address could not be read. */
  origin: string | null;
  path: string | null;
  /** The status of the last answer; null when none came. */
  status: number | null;
  bytes: number;
  ms: number;
  outcome: 'ok' | Refusal;
}

export type Address = { address: string; family: number };

export type Transport = (call: {
  url: URL;
  /** The address the name was checked to have; the connection goes there. */
  address: string;
  family: number;
  method: string;
  headers: Record<string, string>;
  body: Buffer | null;
  signal: AbortSignal;
}) => Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: AsyncIterable<Buffer | string>; abort: () => void }>;

export interface ProxyOptions {
  /** What module `id` lists and what the person allowed of it; null when it is not there or not approved as it is now. */
  allowed: (id: string) => Promise<{ listed: string[]; consented: string[] } | null>;
  /** Every address of a name; tests hand in their own. */
  lookup?: (host: string) => Promise<Address[]>;
  transport?: Transport;
  log?: (entry: CallEntry) => void | Promise<void>;
  now?: () => number;
  limits?: Partial<typeof PROXY_LIMITS>;
}

/** What a module asks to be relayed. Everything in it is checked here. */
export interface ProxyRequest {
  url?: unknown;
  method?: unknown;
  headers?: unknown;
  body?: unknown;
}

/**
 * Addresses no module may reach: this machine, private and shared networks, link-local (cloud metadata
 * at 169.254.169.254), multicast, documentation and reserved ranges, and IPv6 forms that carry an IPv4
 * address inside (compatible, mapped, translated, 6to4, NAT64, Teredo), which would otherwise hide one of the others.
 */
const BLOCKED = (() => {
  const list = new BlockList();
  for (const [net, bits] of [
    ['0.0.0.0', 8],
    ['10.0.0.0', 8],
    ['100.64.0.0', 10],
    ['127.0.0.0', 8],
    ['169.254.0.0', 16],
    ['172.16.0.0', 12],
    ['192.0.0.0', 24],
    ['192.0.2.0', 24],
    ['192.88.99.0', 24],
    ['192.168.0.0', 16],
    ['198.18.0.0', 15],
    ['198.51.100.0', 24],
    ['203.0.113.0', 24],
    ['224.0.0.0', 4],
    ['240.0.0.0', 4],
  ] as const)
    list.addSubnet(net, bits, 'ipv4');
  for (const [net, bits] of [
    // IPv4-compatible (::a.b.c.d, which takes in :: and ::1) and IPv4-translated (::ffff:0:a.b.c.d).
    ['::', 96],
    ['::ffff:0:0:0', 96],
    ['64:ff9b::', 96],
    ['64:ff9b:1::', 48],
    ['100::', 64],
    ['2001::', 32],
    ['2001:db8::', 32],
    ['2002::', 16],
    ['fc00::', 7],
    ['fe80::', 10],
    ['fec0::', 10],
    ['ff00::', 8],
  ] as const)
    list.addSubnet(net, bits, 'ipv6');
  return list;
})();

/** Whether an address is on this machine, its network or a special range; anything that is no address counts as one. */
export function privateAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 0) return true;
  // IPv4-mapped (::ffff:a.b.c.d) is refused whole: BlockList would match every IPv4 address to that range.
  if (family === 6 && /^::ffff:/i.test(address)) return true;
  return BLOCKED.check(address, family === 4 ? 'ipv4' : 'ipv6');
}

const bareHost = (hostname: string) => hostname.replace(/^\[|\]$/g, '');

/** A name that means this machine whatever DNS says. */
const localName = (host: string) => host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host === '';

/** "connect" in module.json: up to MAX_CONNECT https origins of names or public addresses, as origins. */
export function parseConnect(raw: unknown): { origins: string[] } | { reason: string } {
  if (raw === undefined) return { origins: [] };
  if (!Array.isArray(raw)) return { reason: '"connect" must be a list of https addresses, such as ["https://team.example.com"].' };
  if (raw.length > MAX_CONNECT) return { reason: `"connect" lists at most ${MAX_CONNECT} addresses.` };
  const origins: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') return { reason: '"connect" must be a list of https addresses.' };
    let url: URL;
    try {
      url = new URL(item);
    } catch {
      return { reason: `"connect": ${item} is not an address.` };
    }
    if (url.protocol !== 'https:') return { reason: `"connect": ${item} must start with https://.` };
    if (url.username || url.password || url.search || url.hash || url.pathname !== '/') {
      return { reason: `"connect": ${item} must be only https:// and a host (and a port), no path, query or name.` };
    }
    const host = bareHost(url.hostname);
    if (localName(host) || (isIP(host) !== 0 && privateAddress(host))) return { reason: `"connect": ${item} is on this machine or its network; a module may reach only public servers.` };
    if (!origins.includes(url.origin)) origins.push(url.origin);
  }
  return { origins };
}

/**
 * A lookup that answers with the address already checked: given to https.request, the connection goes
 * there whatever the name resolves to by then. The host name still goes into TLS, so the certificate
 * is checked against it.
 */
export function pinnedLookup(checked: Address) {
  return (_host: string, options: { all?: boolean } | number | undefined, callback: (...args: unknown[]) => void): void => {
    if (typeof options === 'object' && options?.all) callback(null, [{ address: checked.address, family: checked.family }]);
    else callback(null, checked.address, checked.family);
  };
}

/** https.request to the checked address. */
const httpsTransport: Transport = ({ url, address, family, method, headers, body, signal }) =>
  new Promise((resolve, reject) => {
    const req = httpsRequest(
      {
        host: url.hostname,
        servername: isIP(bareHost(url.hostname)) === 0 ? url.hostname : undefined,
        port: url.port || 443,
        method,
        path: `${url.pathname}${url.search}`,
        headers,
        signal,
        lookup: pinnedLookup({ address, family }) as never,
        // No pooled connection: one that went to another address must not be reused.
        agent: false,
      },
      (res) => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: res, abort: () => res.destroy() }),
    );
    req.on('error', reject);
    req.end(body ?? undefined);
  });

const systemLookup = async (host: string): Promise<Address[]> => (await dnsLookup(host, { all: true, verbatim: true })).map((a) => ({ address: a.address, family: a.family }));

class Refused extends Error {
  readonly code: Refusal;
  constructor(code: Refusal, message: string) {
    super(message);
    this.code = code;
  }
}

/** The request's headers a module may send on; anything else is dropped. */
function cleanHeaders(raw: unknown): Record<string, string> {
  const kept: Record<string, string> = {};
  if (raw === undefined || raw === null) return kept;
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Refused('invalid', 'headers must be an object of names and texts.');
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length > MAX_HEADERS) throw new Refused('invalid', `At most ${MAX_HEADERS} headers.`);
  for (const [name, value] of entries) {
    const key = name.toLowerCase();
    if (typeof value !== 'string' || /[\r\n\0]/.test(value) || !/^[a-z0-9-]{1,64}$/.test(key)) throw new Refused('invalid', `The header ${name} is not a name and a text on one line.`);
    if (HEADERS.has(key) || (key.startsWith('x-') && !DROPPED_X.test(key))) kept[key] = value;
  }
  return kept;
}

export function createProxy(options: ProxyOptions) {
  const lookup = options.lookup ?? systemLookup;
  const transport = options.transport ?? httpsTransport;
  const now = options.now ?? Date.now;
  const limits = { ...PROXY_LIMITS, ...options.limits };

  /** An address the module may go to now: listed, allowed, https and public. The address to connect to. */
  async function check(url: URL, allowed: { listed: string[]; consented: string[] }, redirect: boolean): Promise<Address> {
    const off = (code: Refusal, message: string) => new Refused(redirect ? 'redirect-outside' : code, redirect ? `It redirected to ${url.origin}, which is not an address you allowed for it.` : message);
    if (url.protocol !== 'https:') throw redirect ? off('invalid', '') : new Refused('invalid', 'A module reaches its server only over https.');
    if (url.username || url.password) throw redirect ? off('invalid', '') : new Refused('invalid', 'No name or password in the address; send them in a header.');
    if (!allowed.listed.includes(url.origin)) throw off('not-listed', `${url.origin} is not an address the module lists in its module.json ("connect").`);
    if (!allowed.consented.includes(url.origin)) throw off('no-consent', `You have not allowed ${url.origin} for this module; Settings › Modules can.`);
    const host = bareHost(url.hostname);
    if (localName(host)) throw off('private-address', `${url.hostname} is on this machine.`);
    const found = isIP(host) !== 0 ? [{ address: host, family: isIP(host) }] : await lookup(host).catch(() => [] as Address[]);
    if (found.length === 0) throw redirect ? off('failed', '') : new Refused('failed', `${url.hostname} could not be found.`);
    const inside = found.find((a) => privateAddress(a.address));
    if (inside) throw off('private-address', `${url.hostname} leads to ${inside.address}, on this machine or its network; a module may reach only public servers.`);
    return found[0]!;
  }

  /** The answer's body as text, stopped past the limit. */
  async function readBody(answer: Awaited<ReturnType<Transport>>): Promise<Buffer> {
    const said = Number(answer.headers['content-length']);
    if (Number.isFinite(said) && said > limits.maxBytes) {
      answer.abort();
      throw new Refused('too-large', `The answer is larger than ${limits.maxBytes} bytes.`);
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of answer.body) {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      size += buf.length;
      if (size > limits.maxBytes) {
        answer.abort();
        throw new Refused('too-large', `The answer is larger than ${limits.maxBytes} bytes.`);
      }
      chunks.push(buf);
    }
    return Buffer.concat(chunks);
  }

  return {
    /** Relays one call of module `id`; never throws. */
    async fetch(id: string, ask: ProxyRequest): Promise<ProxyAnswer> {
      const started = now();
      let first: URL | null = null;
      let status: number | null = null;
      let bytes = 0;
      const method = ask.method === undefined ? 'GET' : typeof ask.method === 'string' ? ask.method.toUpperCase() : '';
      const finish = async (answer: ProxyAnswer): Promise<ProxyAnswer> => {
        const entry: CallEntry = {
          at: new Date(started).toISOString(),
          module: id,
          method: METHODS.has(method) ? method : '?',
          origin: first?.origin ?? null,
          path: first?.pathname ?? null,
          status,
          bytes,
          ms: Math.max(0, now() - started),
          outcome: answer.ok ? 'ok' : answer.code,
        };
        await Promise.resolve(options.log?.(entry)).catch(() => undefined);
        return answer;
      };
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), limits.timeoutMs);
      try {
        try {
          first = typeof ask.url === 'string' ? new URL(ask.url) : null;
        } catch {
          first = null;
        }
        if (!first) throw new Refused('invalid', 'Give the address to call as text: https://….');
        if (!METHODS.has(method)) throw new Refused('invalid', `The method must be one of ${[...METHODS].join(', ')}.`);
        if (ask.body !== undefined && ask.body !== null && typeof ask.body !== 'string') throw new Refused('invalid', 'The body must be text (JSON.stringify it).');
        const headers = cleanHeaders(ask.headers);
        const allowed = await options.allowed(id);
        if (!allowed) throw new Refused('not-approved', `The module ${id} is not installed, or waits for your approval.`);
        let url = first;
        let verb = method;
        let body: Buffer | null = typeof ask.body === 'string' && verb !== 'GET' && verb !== 'HEAD' ? Buffer.from(ask.body) : null;
        for (let hop = 0; ; hop++) {
          const address = await check(url, allowed, hop > 0);
          const answer = await transport({ url, address: address.address, family: address.family, method: verb, headers: { ...headers, 'user-agent': 'Bulbboard-module' }, body, signal: controller.signal });
          status = answer.status;
          const location = answer.headers.location;
          if ([301, 302, 303, 307, 308].includes(answer.status) && typeof location === 'string') {
            answer.abort();
            if (hop >= REDIRECTS) throw new Refused('failed', `More than ${REDIRECTS} redirects.`);
            let next: URL;
            try {
              next = new URL(location, url);
            } catch {
              throw new Refused('failed', 'It redirected to something that is no address.');
            }
            // The credentials stay with the origin they were given for: the authorization, and any x- header (an API key, say).
            if (next.origin !== url.origin) for (const key of Object.keys(headers)) if (key === 'authorization' || key.startsWith('x-')) delete headers[key];
            if (answer.status === 303 || ((answer.status === 301 || answer.status === 302) && verb === 'POST')) {
              verb = 'GET';
              body = null;
              delete headers['content-type'];
            }
            url = next;
            continue;
          }
          const text = await readBody(answer);
          bytes = text.length;
          const type = answer.headers['content-type'];
          return await finish({ ok: true, status: answer.status, type: typeof type === 'string' ? type : null, body: text.toString('utf8') });
        }
      } catch (err) {
        if (err instanceof Refused) return finish({ ok: false, code: err.code, message: err.message });
        if (controller.signal.aborted) return finish({ ok: false, code: 'timeout', message: `No answer within ${Math.round(limits.timeoutMs / 1000) || limits.timeoutMs / 1000} seconds.` });
        return finish({ ok: false, code: 'failed', message: `The call failed: ${err instanceof Error ? err.message : String(err)}` });
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

/**
 * The call log: one JSON line per call in `file` (module-calls.jsonl, private), moved to `<file>.1`
 * once it passes `maxBytes`, and the latest `keep` calls of each module in memory for Settings ›
 * Modules.
 */
export function createCallLog(file: string, { maxBytes = 256 * 1024, keep = 20 }: { maxBytes?: number; keep?: number } = {}) {
  const latest = new Map<string, CallEntry[]>();
  let writing: Promise<unknown> = Promise.resolve();
  return {
    add(entry: CallEntry): Promise<void> {
      const list = [entry, ...(latest.get(entry.module) ?? [])].slice(0, keep);
      latest.set(entry.module, list);
      const done = writing.then(async () => {
        const size = await stat(file).then(
          (s) => s.size,
          () => 0,
        );
        if (size > maxBytes) await rename(file, `${file}.1`).catch(() => undefined);
        await appendFile(file, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
        await chmod(file, 0o600).catch(() => undefined);
      });
      writing = done.catch(() => undefined);
      return done.catch(() => undefined);
    },
    /** The latest calls of module `id`, newest first. */
    recent(id: string): CallEntry[] {
      return [...(latest.get(id) ?? [])];
    },
  };
}
