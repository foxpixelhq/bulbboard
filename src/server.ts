import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { type IncomingMessage, type Server, type ServerResponse, createServer as createHttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import path from 'node:path';
import { type WebSocket, WebSocketServer } from 'ws';
import { CLI, ENV_PREFIX } from './brand.ts';
import type { Build } from './build.ts';
import { lampStyles, unreadablePage, unreadableReason } from './icloud.ts';
import type { ModulesAnswer } from './modules.ts';
import type { ProxyAnswer } from './moduleProxy.ts';
import { vendorFiles } from './modulesDir.ts';
import { isRecord } from './parsers/errors.ts';
import type { InsideSession, PersonRefusal } from './personOnly.ts';
import { run } from './run.ts';
import type { Proof, ProofAnswer, Socket } from './sessionProof.ts';
import type { DashboardState, SessionsAnswer } from './state.ts';
import { parseVersion } from './updates.ts';

/** The core's own sources; the pollers registered at run time (src/hooks.ts: modules) come from ServerOptions.sources. */
export const SOURCES = ['sessions', 'repos', 'mcp', 'findings', 'tokens', 'checkup', 'setup'] as const;
export type RefreshTarget = { source: string; repo?: undefined } | { source: 'packages'; repo: string };

export interface ActionResponse {
  status: number;
  body: unknown;
}

/** Who is calling. The page sends its Origin; the CLI (and so any session) sends none. */
export interface Caller {
  /**
   * The person at the page: the request carries this server's own Origin and, for an action, its sender runs under
   * no live session (src/personOnly.ts). callerOf reads the header alone; handle() takes it back from a session.
   */
  fromPage: boolean;
  /**
   * The session the request comes from, proved by the process that sent it (src/sessionProof.ts): the
   * session it names, only when that session's claude process is the sender or one of its parents. null
   * for the page, for a call from outside any session, and for a request whose session was not proved.
   */
  sessionId: string | null;
  /** The session id the request names (X-Bulbboard-Session) and what became of it; null when it names none. The name alone grants nothing. */
  claim: { id: string; proof: Proof; why: string | null } | null;
}

export interface Action {
  /**
   * Set for actions only the person at the page may take, as the end of "Only <you> can …".
   * The page's Origin stops a session that uses the bulbboard CLI. A program that sends the request
   * itself can read the token file and send this server's Origin, so the server also refuses such a
   * request when its sender runs inside any live session (ServerOptions.personOnly, src/personOnly.ts).
   * A program started outside every session can still send it: docs/security-model.md has the layers
   * and what is left.
   */
  pageOnly?: string;
  run: (body: Record<string, unknown>, caller: Caller) => Promise<ActionResponse>;
}

export interface ServerOptions {
  token: string;
  publicDir: string;
  /** node_modules, for the terminal library the page loads. */
  modulesDir: string;
  /** Where @xterm/addon-fit is when it is not beside xterm (src/modulesDir.ts); left out, the same folder. */
  fitModulesDir?: string;
  /** May wait a moment: pollers that stood still while nobody asked run first (src/sources/poller.ts, Demand). */
  getState: () => DashboardState | Promise<DashboardState>;
  /** A state poll came from a page with its Update window open (UPDATE_WINDOW_HEADER): the restart by itself waits (src/restartBlockers.ts). */
  updateWindowSeen?: () => void;
  /** Flat session list for the CLI. */
  getSessions: () => SessionsAnswer;
  /**
   * Whether a request that names a session comes from inside it, by the process that sent it over `socket`
   * (src/sessionProof.ts). Asked only for a request that names one and uses who it is. Left out, no
   * request counts as a session's.
   */
  proveSession?: (claimed: string, socket: Socket) => Promise<ProofAnswer>;
  /**
   * The person-only routes' second check (src/personOnly.ts, PersonGate): a page-only action, the terminal socket,
   * a module's ticket and relay, and both steps of a token rotation are refused when their sender runs inside a
   * live session, or cannot be told. Left out, the Origin alone decides, as before.
   */
  personOnly?: {
    /** `inside`: what the server does with a sender found inside a session, for the log and the tile (PersonGate.check). */
    check: (what: string, socket: Socket, inside?: InsideSession) => Promise<PersonRefusal | null>;
    /** Logs a page-only action refused because it came without the page's Origin. */
    refusedOutsidePage: (what: string, socket: Socket) => Promise<void>;
  };
  /** The Mac app's menu bar lamp and Quit question (src/menubar.ts): small, and it wakes no poller. */
  getMenuBar?: () => unknown;
  /** How refusals name the person at the page. */
  operator: () => string;
  /** False when the target names something unknown, such as a repo that was never scanned. */
  refresh: (target: RefreshTarget) => boolean;
  /** The sources registered at run time besides SOURCES (src/hooks.ts): a module's pollers as `<id>.<name>`. */
  sources?: () => string[];
  /** POST /api/actions/<name>. Each action validates its own body. */
  actions: Record<string, Action>;
  /** A module's action `<id>.<verb>` (src/hooks.ts), asked when the table has none of that name. */
  moduleAction?: (name: string) => Action | undefined;
  /** GET /api/commands: the modules' verbs, for `bulbboard <module>`. */
  commands?: () => unknown[];
  /**
   * Makes and saves a new token, and returns it; POST /api/token/rotate then swaps the server to it, so
   * the old token and every link made from it stop working without a restart. Absent when the token
   * comes from <prefix>TOKEN (src/brand.ts), which a file cannot replace.
   */
  rotateToken?: () => Promise<string>;
  /** The clock token rotation (ROTATE_TICKET_MS, ROTATE_COOLDOWN_MS) goes by; tests hand in their own. */
  now?: () => number;
  /** The page was served; `via` is the mark of open.html's redirect (?open=<32 hex>), or null (src/launch.ts, forgetOpenFile). */
  pageLoaded?: (via: string | null) => void;
  /** Hands an authorised socket on /api/terminals/<id>/socket to the terminal; false if there is none. */
  connectTerminal: (id: string, socket: WebSocket) => boolean;
  /** Reads a page file; null when it is missing. An update hands in its frozen copy (src/updates.ts, FrozenPage). */
  readStatic?: (file: string) => Promise<Buffer | null>;
  /**
   * Why one of the page's own files could not be read, in words for the person at the page. Defaults to
   * src/icloud.ts on Bulbboard's folder (the one above publicDir): iCloud Drive, then macOS privacy.
   */
  explainUnreadable?: (file: string, error: unknown) => Promise<string>;
  /**
   * The build this server runs, which GET /api/version tells without the token, and the build of the
   * page files it sends now, written into the page. A page newer than the server it reaches can then
   * say so (public/version.js) instead of calling the server a stranger.
   */
  build?: { running: () => Build; page: () => Promise<Build> };
  /**
   * The person's modules (src/modules.ts): GET /api/modules lists them; POST /api/modules/<id>/code
   * gives the page a ticket for an approved one's code, which the page imports from
   * GET /api/modules/<id>/code?ticket=… (sendModule). Without this, no module is installed.
   */
  modules?: {
    list: () => Promise<ModulesAnswer>;
    /** An approved module's code and its SHA-256; null when it may not run or waits for approval. */
    code: (id: string) => Promise<{ text: string; hash: string } | null>;
    /**
     * POST /api/modules/<id>/fetch: the relay to a module's own server (src/moduleProxy.ts). Only the
     * page may ask; a session or the CLI is refused before this is called.
     */
    fetch?: (id: string, ask: Record<string, unknown>) => Promise<ProxyAnswer>;
    /** The clock tickets run out by; tests hand in their own. */
    now?: () => number;
  };
}

/** The status a relay refusal is answered with. */
const RELAY_STATUS: Record<Exclude<ProxyAnswer, { ok: true }>['code'], number> = {
  invalid: 400,
  'not-approved': 404,
  'not-listed': 403,
  'no-consent': 403,
  'private-address': 403,
  'redirect-outside': 403,
  'page-only': 403,
  'too-large': 502,
  timeout: 504,
  failed: 502,
};

/** The header a page's state poll carries while its Update window is open (public/app.js, poll); lower case, as Node gives headers. */
export const UPDATE_WINDOW_HEADER = 'x-bulbboard-update-window';

/** How long a module ticket holds: the page imports the code right after it got one. */
export const MODULE_TICKET_MS = 30_000;
/** More open tickets than this and the oldest go: the page asks for one per module, twenty at most. */
const MAX_TICKETS = 64;

export const SECURITY_HEADERS = {
  'Content-Security-Policy': [
    "default-src 'self'",
    // The page's own files only, a module's code among them: the page imports it from this server with
    // a ticket it got with the token (sendModule), so no blob: or eval is needed.
    "script-src 'self'",
    // The terminal library writes <style> elements for its own layout.
    "style-src 'self' 'unsafe-inline'",
    // Archivo comes with the page (public/archivo-*.woff2): nothing is asked of Google.
    "font-src 'self'",
    "img-src 'self' data:",
    "connect-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; '),
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

const MAX_BODY = 32 * 1024;
/** The WebSocket subprotocol a terminal socket asks for. */
const PROTOCOLS: readonly string[] = [CLI];
/**
 * After a token rotation, how long a terminal socket opened with the old token gets to take its close
 * frame (4401) before the server drops the connection. Until then it is closing, and terminals.ts writes
 * nothing it sends.
 */
export const ROTATE_GRACE_MS = 1000;
/**
 * A rotation needs a confirmation ticket (POST /api/token/rotate/ticket) given at most this long before:
 * the page asks for one when it shows its confirmation, the CLI right before it rotates. One use, and
 * only the newest holds: a confirmation against a rotation by accident and a request sent again, not a
 * lock against whoever holds the token (any holder gets a ticket with one more request).
 */
export const ROTATE_TICKET_MS = 2 * 60_000;
/**
 * After a rotation, another is refused for this long (429), from the page and the CLI alike: whoever
 * keeps getting hold of each new link cannot keep the person locked out in a loop. A terminal can still
 * stop Bulbboard and run `bulbboard token rotate`, which then replaces the file alone.
 */
export const ROTATE_COOLDOWN_MS = 5 * 60_000;

/** Who may rotate the token, as a refusal says it. */
const ROTATE_ONLY = (operator: string) => `Only ${operator} can rotate the token, from a terminal or the page, not from a session.`;

/** A wait in words: "40 seconds", "1 minute", "4 minutes". */
function waitText(seconds: number): string {
  if (seconds < 60) return `${seconds} second${seconds === 1 ? '' : 's'}`;
  const minutes = Math.ceil(seconds / 60);
  return `${minutes} minute${minutes === 1 ? '' : 's'}`;
}

/**
 * The server can start Claude Code sessions and terminals, so it only answers on 127.0.0.1, only to
 * requests whose Host is this server (no DNS rebinding), and every /api call and terminal socket
 * needs the token. Sockets also need an Origin of this server. Static files carry no data.
 */
export function createServer(options: ServerOptions): Server {
  /** The token the server holds now; POST /api/token/rotate replaces it. */
  let current = options.token;
  let expected = Buffer.from(current);
  const files = fixedFiles(options.publicDir, options.modulesDir, options.fitModulesDir);
  // The page that cannot load draws its lamps with these files; read now, while they can be, and kept.
  lampStyles(options.publicDir);
  const readStatic = options.readStatic ?? ((file: string) => readFile(file).catch(() => null));
  /** Module tickets: one use each, for one module and the code hash it was given for, for MODULE_TICKET_MS. */
  const tickets = new Map<string, { id: string; hash: string; until: number }>();
  const now = options.modules?.now ?? Date.now;
  const clock = options.now ?? Date.now;
  /** The one confirmation ticket for a rotation that holds now (ROTATE_TICKET_MS); null when none does. */
  let rotateTicket: { value: Buffer; until: number } | null = null;
  /** When the token was last rotated by this server; another waits ROTATE_COOLDOWN_MS. */
  let rotatedAt = Number.NEGATIVE_INFINITY;

  const server = createHttpServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) sendJson(res, 500, { error: 'Internal error' });
      else res.end();
    });
  });
  const sockets = new WebSocketServer({
    noServer: true,
    maxPayload: 64 * 1024,
    handleProtocols: (protocols) => PROTOCOLS.find((p) => protocols.has(p)) ?? false,
  });
  server.on('upgrade', (req, socket, head) => upgrade(req, socket, head));
  server.on('close', () => sockets.close());

  const explain = options.explainUnreadable ?? ((file: string, error: unknown) => unreadableReason(file, error, path.dirname(options.publicDir), run));

  /**
   * The first of these files the server cannot send, with the read error; null when it can send them all.
   * A file a frozen page left out but that reads from disk now is not counted: that stays Not found.
   */
  async function firstUnreadable(list: string[]): Promise<{ file: string; error: unknown } | null> {
    for (const file of list) {
      if ((await readStatic(file)) !== null) continue;
      const error = await readFile(file).then(
        () => null,
        (err: unknown) => err,
      );
      if (error) return { file, error };
    }
    return null;
  }

  function ownHost(req: IncomingMessage): boolean {
    const { port } = server.address() as AddressInfo;
    return req.headers.host === `127.0.0.1:${port}` || req.headers.host === `localhost:${port}`;
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!ownHost(req)) return sendJson(res, 403, { error: 'Unexpected Host header' });
    const url = new URL(req.url ?? '/', `http://${req.headers.host}`);

    if (!url.pathname.startsWith('/api/')) {
      const entry = files[url.pathname] ?? publicFile(options.publicDir, url.pathname);
      if (!entry || (req.method !== 'GET' && req.method !== 'HEAD')) return sendJson(res, 404, { error: 'Not found' });
      const page = url.pathname === '/';
      const body = await readStatic(entry.file);
      // The page is only as good as the files it loads; a failure among them would leave it blank.
      const failed = await firstUnreadable(body === null ? [entry.file] : page ? await staticFiles(options.publicDir, options.modulesDir, options.fitModulesDir) : []);
      // A file that is not there is Not found; one Bulbboard cannot read gets the reason instead.
      if (failed && (page || (failed.error as NodeJS.ErrnoException | null)?.code !== 'ENOENT')) {
        const reason = await explain(failed.file, failed.error);
        res.writeHead(503, { ...SECURITY_HEADERS, 'Content-Type': page ? 'text/html; charset=utf-8' : 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(req.method === 'HEAD' ? undefined : page ? unreadablePage(reason, lampStyles(options.publicDir)) : `${reason}\n`);
        return;
      }
      if (body === null) return sendJson(res, 404, { error: 'Not found' });
      if (page) options.pageLoaded?.(/^[0-9a-f]{32}$/.exec(url.searchParams.get('open') ?? '')?.[0] ?? null);
      const sent = page && options.build ? withBuild(body, await options.build.page()) : body;
      res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': entry.type, 'Cache-Control': 'no-cache' });
      res.end(req.method === 'HEAD' ? undefined : sent);
      return;
    }

    // The page proves the server before it sends the token (public/handshake.js), so this needs none.
    if (url.pathname === '/api/hello') return hello(req, url, res);
    // Which build runs, for a page that could not get on with this server (public/version.js); no token either.
    if (url.pathname === '/api/version' && req.method === 'GET' && options.build) return version(req, res, options.build.running());
    const moduleId = /^\/api\/modules\/([a-z][a-z0-9-]{0,39})\/code$/.exec(url.pathname)?.[1];
    // A module's code by its ticket, which stands in for the token: import() sends no header.
    if (req.method === 'GET' && moduleId) return sendModule(req, res, moduleId, url.searchParams.get('ticket'));

    if (!tokenMatches(bearer(req.headers.authorization))) {
      return sendJson(res, 401, { error: `Missing or wrong token. Open the link Bulbboard printed in the terminal, or run ${CLI} url.` });
    }
    const asked = callerOf(req.headers.origin, sessionHeader(req), (server.address() as AddressInfo).port);
    if (!asked) return sendJson(res, 403, { error: 'Requests from other sites are refused' });

    // Only an action uses which session asks, so only an action has it proved (proven); every other route
    // goes by `asked`, whose named session is refused: the token rotation refuses any request that names one,
    // and the module routes serve the page alone.
    if (req.method === 'GET' && url.pathname === '/api/state') {
      if (req.headers[UPDATE_WINDOW_HEADER] === 'open') options.updateWindowSeen?.();
      return sendJson(res, 200, await options.getState());
    }
    if (req.method === 'GET' && url.pathname === '/api/sessions') return sendJson(res, 200, options.getSessions());
    if (req.method === 'GET' && url.pathname === '/api/menubar' && options.getMenuBar) return sendJson(res, 200, options.getMenuBar());
    if (req.method === 'GET' && url.pathname === '/api/modules') {
      return sendJson(res, 200, options.modules ? await options.modules.list() : { dir: null, modules: [], problem: null });
    }
    if (req.method === 'GET' && url.pathname === '/api/commands') return sendJson(res, 200, { commands: options.commands?.() ?? [] });

    if (req.method === 'POST' && moduleId) return moduleTicket(req, res, moduleId, asked);

    if (req.method !== 'POST') return sendJson(res, 404, { error: 'Not found' });
    const text = await readBody(req);
    if (text === null) {
      // Answered before the body ended: the connection closes after it, and the rest goes nowhere.
      res.setHeader('Connection', 'close');
      return sendJson(res, 413, { error: 'Request body too large' });
    }
    let body: unknown;
    try {
      body = text.trim() === '' ? {} : JSON.parse(text);
    } catch {
      return sendJson(res, 400, { error: 'Body must be JSON' });
    }
    if (!isRecord(body)) return sendJson(res, 400, { error: 'Body must be a JSON object' });

    if (url.pathname === '/api/token/rotate/ticket') return rotateTicketFor(req, res, asked);
    if (url.pathname === '/api/token/rotate') return rotate(req, res, asked, body);

    if (url.pathname === '/api/refresh') {
      const sources = [...SOURCES, ...(options.sources?.() ?? [])];
      const target = toTarget(body, sources);
      if (!target) {
        return sendJson(res, 400, {
          error: `Expected {"source": ${sources.map((x) => `"${x}"`).join(' | ')}} or {"source": "packages", "repo": "<path>"}`,
        });
      }
      if (!options.refresh(target)) return sendJson(res, 404, { error: 'No scanned npm repo at that path' });
      return sendJson(res, 202, { accepted: true });
    }

    const relayId = /^\/api\/modules\/([a-z][a-z0-9-]{0,39})\/fetch$/.exec(url.pathname)?.[1];
    if (relayId) return relay(req, res, relayId, asked, body);

    const name = /^\/api\/actions\/([\w.-]+)$/.exec(url.pathname)?.[1];
    const action = name ? (Object.hasOwn(options.actions, name) ? options.actions[name] : options.moduleAction?.(name)) : undefined;
    if (action && name) {
      // A refusal names what only the person may do; the one sent for a sender that could not be told needs no name.
      const only = `Only ${options.operator()} can ${action.pageOnly ?? 'do that'}, from the Bulbboard page.`;
      if (action.pageOnly && !asked.fromPage) {
        void options.personOnly?.refusedOutsidePage(name, req.socket).catch(() => {});
        return sendJson(res, 403, { ok: false, code: 'page-only', message: only });
      }
      // The page's Origin is a header any program can send: it is the person only when the sender also runs under
      // no session, for every action, since every action reads fromPage as the person's word (guardrails.add's
      // approval, a decision confirmed, unmarked text to a session). A page-only action is refused to a session; any
      // other runs as if the session had sent it without the Origin, so it gets what its CLI gets. Where the sender
      // could not be told, both are refused for now (409), never run as either.
      let caller = asked;
      if (asked.fromPage) {
        const refusal = await personRefusal(name, req.socket, action.pageOnly ? 'refuse' : 'run-as-session');
        if (refusal && (action.pageOnly || refusal.kind === 'unsure')) return sendPersonRefusal(res, refusal, only);
        if (refusal) caller = { ...asked, fromPage: false };
      }
      const result = await action.run(body, await proven(caller, req.socket));
      return sendJson(res, result.status, result.body);
    }
    return sendJson(res, 404, { error: 'Not found' });
  }

  /**
   * The caller with the session it names proved or not (src/sessionProof.ts). The page names none, and one
   * that names a session is asked about by its process, never taken at its word.
   */
  async function proven(asked: Caller, socket: Socket): Promise<Caller> {
    if (asked.claim === null || asked.fromPage || !options.proveSession) return asked;
    const { proof, why } = await options.proveSession(asked.claim.id, socket).catch((): ProofAnswer => ({ proof: 'refused', why: 'the check failed' }));
    return { ...asked, sessionId: proof === 'proved' ? asked.claim.id : null, claim: { id: asked.claim.id, proof, why } };
  }

  /** Why the person-only route `what` is refused to the sender on `socket` (src/personOnly.ts); null when it may go on. */
  async function personRefusal(what: string, socket: Socket, inside: InsideSession = 'refuse'): Promise<PersonRefusal | null> {
    return options.personOnly ? options.personOnly.check(what, socket, inside) : null;
  }

  /** A person-only refusal: 403 from inside a session, 409 (ask again) when where it came from could not be told. */
  function personAnswer(refusal: PersonRefusal, only: string): { status: number; body: Record<string, unknown> } {
    if (refusal.kind === 'session') {
      return { status: 403, body: { ok: false, code: 'page-only', message: `${only} This request came from inside a Claude Code session, so it was refused.` } };
    }
    return {
      status: 409,
      body: { ok: false, code: 'busy', message: `Bulbboard could not tell that this request comes from outside every Claude Code session (${refusal.why}), so it did not run it: try again in a moment.` },
    };
  }

  function sendPersonRefusal(res: ServerResponse, refusal: PersonRefusal, only: string): void {
    const { status, body } = personAnswer(refusal, only);
    sendJson(res, status, body);
  }

  /**
   * Why this caller may not rotate the token now, as the answer to send; null when it may. Asked by both
   * steps of a rotation: the ticket and the rotation itself.
   */
  function rotateRefusal(caller: Caller): { status: number; body: Record<string, unknown>; retryAfter?: number } | null {
    // A request that names a session is refused whether or not that session was proved.
    if (caller.claim !== null) {
      return {
        status: 403,
        body: { ok: false, code: 'page-only', message: ROTATE_ONLY(options.operator()) },
      };
    }
    if (!options.rotateToken) {
      return {
        status: 409,
        body: { ok: false, code: 'token-from-environment', message: `This server takes its token from ${ENV_PREFIX}TOKEN; change that variable and restart it.` },
      };
    }
    const wait = rotatedAt + ROTATE_COOLDOWN_MS - clock();
    if (wait > 0) {
      const seconds = Math.ceil(wait / 1000);
      return {
        status: 429,
        retryAfter: seconds,
        body: {
          ok: false,
          code: 'rotate-too-soon',
          retryAfterSeconds: seconds,
          message:
            `The token was rotated less than ${ROTATE_COOLDOWN_MS / 60_000} minutes ago, so it is not rotated again yet: try again in ${waitText(seconds)}. ` +
            `If the new link leaked too, run ${CLI} stop and then ${CLI} token rotate in a terminal.`,
        },
      };
    }
    return null;
  }

  function sendRefusal(res: ServerResponse, refusal: NonNullable<ReturnType<typeof rotateRefusal>>): void {
    if (refusal.retryAfter !== undefined) res.setHeader('Retry-After', String(refusal.retryAfter));
    sendJson(res, refusal.status, refusal.body);
  }

  /**
   * POST /api/token/rotate/ticket: the confirmation a rotation needs, valid for ROTATE_TICKET_MS and one
   * use. Asking again replaces it. It needs the token like every /api call, so only a page or CLI that
   * holds the token gets one; the answer carries the ticket and nothing else.
   */
  async function rotateTicketFor(req: IncomingMessage, res: ServerResponse, caller: Caller): Promise<void> {
    const person = await personRefusal('the token rotation ticket', req.socket);
    if (person) return sendPersonRefusal(res, person, ROTATE_ONLY(options.operator()));
    const refusal = rotateRefusal(caller);
    if (refusal) return sendRefusal(res, refusal);
    const ticket = randomBytes(32).toString('hex');
    rotateTicket = { value: Buffer.from(ticket), until: clock() + ROTATE_TICKET_MS };
    sendJson(res, 200, { ticket, expiresInSeconds: ROTATE_TICKET_MS / 1000 });
  }

  /**
   * POST /api/token/rotate {ticket}: a new token, so a leaked page link stops working. The one code path
   * for the CLI (`bulbboard token rotate`) and the page (Settings). The file is written first and the
   * server switches right after, in the same turn: the CLI and the Mac app read the file, so they follow
   * by themselves, while a page keeps the old token in memory and needs a new link (bulbboard open).
   * Not for a session: one that rotated would lock the person out of their page. The new token is never
   * in the answer, so a leaked link that rotates does not get it: it is in the token file, which only you
   * can read.
   */
  async function rotate(req: IncomingMessage, res: ServerResponse, caller: Caller, body: Record<string, unknown>): Promise<void> {
    // Asked again here: the ticket's own step was asked too, but a ticket can be carried to another process.
    const person = await personRefusal('the token rotation', req.socket);
    if (person) return sendPersonRefusal(res, person, ROTATE_ONLY(options.operator()));
    const refusal = rotateRefusal(caller);
    if (refusal) return sendRefusal(res, refusal);
    // The ticket goes with its first use, before anything else waits: two requests with one ticket
    // rotate once.
    const held = rotateTicket;
    const offered = typeof body.ticket === 'string' ? Buffer.from(body.ticket) : null;
    const confirmed = held !== null && offered !== null && held.until > clock() && offered.length === held.value.length && timingSafeEqual(offered, held.value);
    if (confirmed) rotateTicket = null;
    if (!confirmed) {
      return sendJson(res, 409, {
        ok: false,
        code: 'not-confirmed',
        message: `A rotation needs a fresh confirmation: ask for a ticket (POST /api/token/rotate/ticket) and send it within ${ROTATE_TICKET_MS / 60_000} minutes, once.`,
      });
    }
    const before = rotatedAt;
    rotatedAt = clock();
    let next: string;
    try {
      next = await options.rotateToken!();
    } catch (err) {
      // Nothing was rotated: the limit does not hold the next try back.
      rotatedAt = before;
      throw err;
    }
    current = next;
    expected = Buffer.from(next);
    // Module tickets were given for the old token: none outlives it.
    tickets.clear();
    rotateTicket = null;
    // The token is checked once, at the upgrade: a terminal socket opened with the old one would keep
    // its PTY. Every open socket is closed (4401; the page and the Mac app open them again with the new
    // link) and dropped after ROTATE_GRACE_MS if the other side does not answer the close.
    for (const ws of sockets.clients) {
      ws.close(4401, 'Token rotated');
      setTimeout(() => ws.terminate(), ROTATE_GRACE_MS).unref();
    }
    sendJson(res, 200, { ok: true });
  }

  /**
   * POST /api/modules/<id>/code: a ticket for an approved module's code, to the page only. A session (the
   * CLI sends no Origin) gets none: what runs in the page is the page's business. POST, as a browser
   * always sends its Origin on one. The ticket holds for one GET of this module, of this code, for
   * MODULE_TICKET_MS.
   */
  async function moduleTicket(req: IncomingMessage, res: ServerResponse, id: string, caller: Caller): Promise<void> {
    if (!caller.fromPage) return sendJson(res, 403, { error: 'Only the Bulbboard page loads modules.' });
    const person = await personRefusal('a module ticket', req.socket);
    if (person) {
      const { status, body } = personAnswer(person, 'Only the Bulbboard page loads modules.');
      return sendJson(res, status, { error: body.message, code: body.code });
    }
    const code = options.modules ? await options.modules.code(id) : null;
    if (code === null) return sendJson(res, 404, { error: 'No such module, or it may not run (Settings › Modules says why).' });
    const at = now();
    for (const [key, t] of tickets) if (t.until <= at) tickets.delete(key);
    while (tickets.size >= MAX_TICKETS) tickets.delete(tickets.keys().next().value!);
    const ticket = randomBytes(32).toString('hex');
    tickets.set(ticket, { id, hash: code.hash, until: at + MODULE_TICKET_MS });
    return sendJson(res, 200, { ticket, url: `/api/modules/${id}/code?ticket=${ticket}` });
  }

  /**
   * POST /api/modules/<id>/fetch: a call of a module's page part to its own server, relayed by
   * src/moduleProxy.ts. Only the page may ask: a session, or anything else through the CLI, is refused
   * here, before anything is read or sent.
   */
  async function relay(req: IncomingMessage, res: ServerResponse, id: string, caller: Caller, body: Record<string, unknown>): Promise<void> {
    const only = `Only a module in the Bulbboard page, with ${options.operator()} at it, reaches a module's server; a session cannot.`;
    if (!caller.fromPage) return sendJson(res, 403, { ok: false, code: 'page-only', message: only });
    const person = await personRefusal('the module relay', req.socket);
    if (person) return sendPersonRefusal(res, person, only);
    if (!options.modules?.fetch) return sendJson(res, 404, { ok: false, code: 'not-approved', message: 'No module may reach a server here.' });
    const answer = await options.modules.fetch(id, body);
    return sendJson(res, answer.ok ? 200 : RELAY_STATUS[answer.code], answer);
  }

  /**
   * GET /api/modules/<id>/code?ticket=…: the module's code, as the page imports it. The ticket is used
   * up by asking, right or wrong; it must be for this module, not run out, and the code must still be the
   * one it was given for.
   */
  async function sendModule(req: IncomingMessage, res: ServerResponse, id: string, ticket: string | null): Promise<void> {
    const { port } = server.address() as AddressInfo;
    if (req.headers.origin !== undefined && !ownOrigin(req.headers.origin, port)) return sendJson(res, 403, { error: 'Requests from other sites are refused' });
    const held = ticket === null ? undefined : tickets.get(ticket);
    if (ticket !== null) tickets.delete(ticket);
    if (!held || held.id !== id || held.until <= now()) return sendJson(res, 403, { error: 'This module ticket is used, ran out or is for another module.' });
    const code = options.modules ? await options.modules.code(id) : null;
    if (code === null) return sendJson(res, 404, { error: 'No such module, or it may not run (Settings › Modules says why).' });
    if (code.hash !== held.hash) return sendJson(res, 409, { error: 'The module changed after the page asked for it.' });
    res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(code.text);
  }

  /**
   * GET /api/hello?nonce=<hex>&name=<CLI>: proof that this server holds the token, for a client that
   * holds it too and wants to know before it sends it. Without the token nobody can make the proof, and
   * it says nothing of the token: HMAC keeps its key even to someone who picks the nonces.
   */
  function hello(req: IncomingMessage, url: URL, res: ServerResponse): void {
    if (req.method !== 'GET') return sendJson(res, 404, { error: 'Not found' });
    const { port } = server.address() as AddressInfo;
    if (req.headers.origin !== undefined && !ownOrigin(req.headers.origin, port)) {
      return sendJson(res, 403, { error: 'Requests from other sites are refused' });
    }
    const nonce = url.searchParams.get('nonce') ?? '';
    if (!HELLO_NONCE.test(nonce)) return sendJson(res, 400, { error: 'Expected ?nonce= with 32 to 128 hex digits' });
    if (url.searchParams.get('name') !== CLI) return sendJson(res, 400, { error: `Expected ?name=${CLI}` });
    sendJson(res, 200, { proof: helloProof(current, port, nonce, CLI) });
  }

  /** GET /api/version: the version and commit this server runs. Not secret: the page files say as much. */
  function version(req: IncomingMessage, res: ServerResponse, build: Build): void {
    if (req.headers.origin !== undefined && !ownOrigin(req.headers.origin, (server.address() as AddressInfo).port)) {
      return sendJson(res, 403, { error: 'Requests from other sites are refused' });
    }
    sendJson(res, 200, { version: build.version, commit: build.commit });
  }

  function upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    // Node hands an upgrade's socket over without its own 'error' listener; a reset by the other side
    // (ECONNRESET) would otherwise throw and end the server.
    socket.on('error', () => socket.destroy());
    const refuse = (status: number, reason: string) => {
      socket.end(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    };
    if (!ownHost(req)) return refuse(403, 'Forbidden');
    // Browsers always send Origin on WebSocket requests; another site's page would send its own.
    if (!ownOrigin(req.headers.origin, (server.address() as AddressInfo).port)) return refuse(403, 'Forbidden');
    const id = /^\/api\/terminals\/([\w-]+)\/socket$/.exec(new URL(req.url ?? '/', 'http://x').pathname)?.[1];
    if (!id) return refuse(404, 'Not Found');
    // A page cannot set headers on a WebSocket, so the token travels as a second subprotocol: "t.<token>".
    const offered = (req.headers['sec-websocket-protocol'] ?? '').split(',').map((p) => p.trim());
    const token = offered.find((p) => p.startsWith('t.'))?.slice(2) ?? null;
    if (!PROTOCOLS.some((p) => offered.includes(p)) || !tokenMatches(token)) return refuse(401, 'Unauthorized');

    // A terminal is the person's: its sender must run outside every session (src/personOnly.ts). Not sure: 503,
    // which the page answers by opening the socket again.
    void personRefusal('a terminal socket', req.socket)
      .catch((): PersonRefusal => ({ kind: 'unsure', why: 'the check failed' }))
      .then((refusal) => {
        if (refusal) return refuse(refusal.kind === 'session' ? 403 : 503, refusal.kind === 'session' ? 'Forbidden' : 'Service Unavailable');
        sockets.handleUpgrade(req, socket, head, (ws) => {
          // ws reports a frame over maxPayload or a broken frame as 'error' and closes the socket itself.
          // Listening here covers every socket, also one refused below while the page's frame is on its way.
          ws.on('error', () => {});
          if (!options.connectTerminal(id, ws)) ws.close(4404, 'No such terminal');
        });
      });
  }

  function tokenMatches(given: string | null): boolean {
    if (given === null) return false;
    const buffer = Buffer.from(given);
    return buffer.length === expected.length && timingSafeEqual(buffer, expected);
  }

  return server;
}

const HELLO_NONCE = /^[0-9a-f]{32,128}$/;

/** In public/index.html; the server fills in the build of the page files it sends. */
const BUILD_META = '<meta name="bulbboard-build" content="" />';
const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

/** The page with "<version> <commit>" (or the version alone) in its build meta; empty for anything else. */
export function withBuild(html: Buffer, build: Build): Buffer {
  const fits = parseVersion(build.version) !== null && (build.commit === null || COMMIT.test(build.commit));
  const content = fits ? [build.version, build.commit].filter(Boolean).join(' ') : '';
  return Buffer.from(html.toString('utf8').replace(BUILD_META, `<meta name="bulbboard-build" content="${content}" />`));
}

/**
 * What /api/hello answers, and what public/handshake.js expects: HMAC-SHA256 under the token of the
 * name, the port and the client's nonce, in hex. The port is in it so that a program on another port
 * cannot pass on the answer of a Bulbboard it reaches elsewhere.
 */
export function helloProof(token: string, port: number, nonce: string, name: string): string {
  return createHmac('sha256', token).update(`${name}-hello:${port}:${nonce}`).digest('hex');
}

/** The session a CLI call comes from: X-Bulbboard-Session. */
export function sessionHeader(req: Pick<IncomingMessage, 'headers'>): string | string[] | undefined {
  return req.headers[`x-${CLI}-session`];
}

/** The Origin this server's page sends: browsers write it exactly so, in lower case and without a slash. */
function ownOrigin(origin: string | undefined, port: number): boolean {
  return origin === `http://127.0.0.1:${port}` || origin === `http://localhost:${port}`;
}

/**
 * Who sent an /api request, from its headers; null for another site, which is refused. A browser always
 * sends Origin on POST and on cross-site requests, and another site's page sends its own; the CLI sends
 * none. So the page is exactly this server's Origin (a header, not a proof: an action asks where its sender
 * runs before it believes it, in handle()), and any other Origin is another site. A session the request
 * names is only a claim here, refused until the server proves it by the process that sent the request
 * (proven, src/sessionProof.ts).
 */
export function callerOf(origin: string | undefined, session: string | string[] | undefined, port: number): Caller | null {
  const fromPage = ownOrigin(origin, port);
  if (origin !== undefined && !fromPage) return null;
  const named = typeof session === 'string' && /^[\w-]{1,80}$/.test(session) ? session : null;
  return { fromPage, sessionId: null, claim: named === null ? null : { id: named, proof: 'refused', why: 'not checked' } };
}

/** The page and the terminal library's files, by URL. */
function fixedFiles(publicDir: string, modulesDir: string, fitModulesDir = modulesDir): Record<string, { file: string; type: string }> {
  const vendor = vendorFiles({ xterm: modulesDir, fit: fitModulesDir });
  return {
    '/': { file: path.join(publicDir, 'index.html'), type: 'text/html; charset=utf-8' },
    '/vendor/xterm.mjs': { file: vendor['xterm.mjs'], type: 'text/javascript; charset=utf-8' },
    '/vendor/xterm.css': { file: vendor['xterm.css'], type: 'text/css; charset=utf-8' },
    '/vendor/addon-fit.mjs': { file: vendor['addon-fit.mjs'], type: 'text/javascript; charset=utf-8' },
  };
}

/** Every file on disk the server may send: the fixed ones and public/'s flat .js, .css, .svg and .woff2 files. */
export async function staticFiles(publicDir: string, modulesDir: string, fitModulesDir = modulesDir): Promise<string[]> {
  const names = await readdir(publicDir).catch(() => [] as string[]);
  const flat = names.filter((name) => PUBLIC_NAME.test(name)).map((name) => path.join(publicDir, name));
  return [...Object.values(fixedFiles(publicDir, modulesDir, fitModulesDir)).map((f) => f.file), ...flat];
}

const PUBLIC_TYPES: Record<string, string> = {
  js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  svg: 'image/svg+xml',
  woff2: 'font/woff2',
};
/** A file of public/ the server sends: a plain name with one of PUBLIC_TYPES' extensions. */
const PUBLIC_NAME = /^[\w-]+\.(js|css|svg|woff2)$/;

/** A flat file in public/ by plain name only, so no path can climb out of the folder. */
function publicFile(dir: string, pathname: string): { file: string; type: string } | null {
  const match = /^\/([\w-]+)\.(js|css|svg|woff2)$/.exec(pathname);
  return match ? { file: path.join(dir, `${match[1]}.${match[2]}`), type: PUBLIC_TYPES[match[2]!]! } : null;
}

function bearer(header: string | undefined): string | null {
  return /^Bearer (\S+)$/.exec(header ?? '')?.[1] ?? null;
}

function toTarget(raw: Record<string, unknown>, sources: readonly string[]): RefreshTarget | null {
  const source = sources.find((x) => x === raw.source);
  if (source) return { source };
  if (raw.source === 'packages' && typeof raw.repo === 'string') return { source: 'packages', repo: raw.repo };
  return null;
}

/**
 * The request body as text; null as soon as it passes MAX_BODY (or says it will), without waiting for
 * the rest: what is still coming is read and dropped, never kept, and the 413 closes the connection.
 */
function readBody(req: IncomingMessage): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const chunks: string[] = [];
    let size = 0;
    const tooLarge = () => {
      req.off('data', onData);
      req.off('end', onEnd);
      chunks.length = 0;
      // Flowing with no data listener: the rest is read off the socket and dropped.
      req.resume();
      resolve(null);
    };
    const onData = (chunk: string) => {
      size += chunk.length;
      if (size > MAX_BODY) tooLarge();
      else chunks.push(chunk);
    };
    const onEnd = () => resolve(chunks.join(''));
    if (Number(req.headers['content-length']) > MAX_BODY) return tooLarge();
    req.setEncoding('utf8');
    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', reject);
  });
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(body));
}
