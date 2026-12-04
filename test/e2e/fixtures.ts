// The servers the Playwright page tests run against, one module for every harness (test/e2e/INVENTORY.md):
//
//   demoTest     the demo build (scripts/build-demo.ts, served by serveDemo): made-up data, every action
//                answered in the browser (public/demo.js). For what the page draws and does on its own. The state it
//                draws from is the build's or the test's own (the demoState option, app.demo.useState), and app.demo
//                records every action the page sends and can answer one differently.
//   serverTest   the real Bulbboard (src/main.ts) with an empty, made-up home: its token, its Host and Origin
//                checks, its actions and stores. Every test of an action or an authorisation rule runs here.
//   inServerTest the real server code (createServer, src/server.ts) in the test's own process, with a state the test
//                sets (R-in): its token, Host and Origin checks and /api/hello proof are Bulbboard's own, and the test
//                can stop it, bring it back, hold a request on its way, or put another program on its port.
//   route fixtures (state the real server cannot be brought to cheaply): test/visual/harness.ts openPage,
//                imported where needed, never copied.
//
// Each worker gets its own demo server and its own Bulbboard: its own loopback port, its own temp HOME and
// BULBBOARD_HOME, a fake `claude` first on PATH, and an environment built from nothing (no variable of the
// person's own reaches it). Every test, whatever the harness:
//   - a request the page makes to any origin but its own server (another site, another port here) is aborted and fails the test;
//   - the update actions (updates.check, apply, restart, rebuildApp: they fetch from origin and run code
//     from it) never reach the server: the page gets a stub answer and the test fails if it asked.
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { type IncomingMessage, type Server, type ServerResponse, createServer as createHttpServer } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import { fileURLToPath } from 'node:url';
import type { WebSocket } from 'ws';
import { type Page, test as base, expect } from '@playwright/test';
import { buildDemo, serveDemo } from '../../scripts/build-demo.ts';
import type { Build } from '../../src/build.ts';
import { type DemoState, demoState } from '../../src/demo.ts';
import { type Action, createServer } from '../../src/server.ts';
import type { DashboardState } from '../../src/state.ts';
import { type RunningBulbboard, SERVER_MODULES, noSessions, startBulbboard } from '../helpers.ts';

export { expect };

/** One action the demo page sent: its name (settings.update) and its body. */
export interface SentAction {
  action: string;
  body: Record<string, any>;
}

/**
 * The demo build's own answers, in the page: public/demo.js is swapped (for each test, by a route) for a module
 * that records every action the page sends and counts its reads of the state, then asks the real demo.js. The
 * record lives in the page, so a reload starts it again.
 */
export interface DemoHandle {
  /** The state demo-state.json answers with from the next load on; null puts the build's own back. */
  useState(state: DemoState | null): void;
  /** The actions the page sent since it loaded, in order; only those named `action` when given. */
  sent(action?: string): Promise<SentAction[]>;
  /** Answers every later `action` with `reply` ({ ok, body }, as demo.js answers) instead of the demo. */
  reply(action: string, reply: { ok: boolean; body: Record<string, unknown> }): Promise<void>;
  /** Answers the next `action` as failed, with `message`, once. */
  failNext(action: string, message: string): Promise<void>;
  /** Makes every later request for the API path `path` (`/api/refresh`) fail as a network error does, until the page loads again. */
  failPath(path: string): Promise<void>;
  /** Answers `path` again after `failPath`: the server is back (after a restart). */
  answerPath(path: string): Promise<void>;
  /**
   * Changes every state the page reads from now on, as `fn(state, arg)`. `fn` runs in the page, so it sees nothing
   * of the test but `arg`, which must be plain data.
   */
  tweakState<A = undefined>(fn: (state: any, arg: A) => void, arg?: A): Promise<void>;
  /** Takes back every change `tweakState` made: the states the page reads from now on are the demo's again. */
  untweak(): Promise<void>;
  /** How many times the page asked for the state since it loaded. */
  polls(): Promise<number>;
  /** The page asks for the state now, as when it is shown again; resolves once what it got is drawn. */
  pollNow(): Promise<void>;
}

/** The page under test and how to reach it on its harness. */
export interface App {
  page: Page;
  /** The demo build, the real Bulbboard (src/main.ts), or the real server code in the test's process (R-in). */
  harness: 'demo' | 'server' | 'in-process';
  /** What the demo build records and lets a test steer; on the real server every use of it throws. */
  demo: DemoHandle;
  /** http://127.0.0.1:<port>, exactly: the real server answers only its own Host. */
  origin: string;
  /** The address of the page at `view` (team for #/team), with `query`; the server's link carries the token. */
  url(view?: string, query?: Record<string, string>): string;
}

/** A real Bulbboard of one worker. */
export interface RealServer {
  origin: string;
  /** Its HOME: where the fake `claude` keeps `agents.json` (what `claude agents` lists) and `stopped.log` (the ids `claude stop` was run for). */
  home: string;
  /** Its BULBBOARD_HOME: the token, the settings and every store. */
  appDir: string;
  /** The token as it is now (a test may rotate it): read from the token file. */
  token(): string;
  /** Everything the server printed. */
  output(): string;
}

/**
 * What a Mac says it is (`test.use({ userAgent: MAC_USER_AGENT })`): the page names its palette key ⌘K and Meta+K on a Mac and Ctrl K
 * elsewhere (public/app.js PALETTE_KEY), and Playwright's own Desktop Chrome is not a Mac. For the tests of keys the Mac app's people press.
 */
export const MAC_USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

/** The update actions: they fetch from the clone's origin and run code from it. */
export const UPDATE_ACTIONS = /^\/api\/actions\/updates\.(check|apply|restart|rebuildApp)$/;
/** What the page gets instead of an update action: a refusal it can show. */
const UPDATE_STUB = { ok: false, error: 'The update actions are stubbed in the page tests.' };

/** A temp folder of this run, under the OS temp folder; checked, so no fixture can write the person's own. */
export function tempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), `bulbboard-e2e-${prefix}-`)));
  if (!dir.startsWith(`${realpathSync(tmpdir())}${path.sep}`)) throw new Error(`${dir} is not under the temp folder`);
  return dir;
}

/** The environment of a test Bulbboard, from nothing: a temp home and data folder, the fake claude first on PATH. */
export function serverEnv(home: string): Record<string, string> {
  return {
    PATH: `${path.join(home, 'bin')}:/usr/bin:/bin`,
    HOME: home,
    BULBBOARD_HOME: path.join(home, '.config', 'bulbboard'),
    BULBBOARD_ROOTS: path.join(home, 'code'),
    BULBBOARD_OPERATOR: 'Ada',
    TMPDIR: `${path.join(home, 'tmp')}/`,
    LANG: 'en_US.UTF-8',
    TZ: 'UTC',
    // git (2.35.2 and newer) treats every repo as owned by someone else, as it is in the CI container, so every run
    // of a real server needs the safe.directory of prepareHome, not only the container's (an older git ignores this).
    GIT_TEST_ASSUME_DIFFERENT_OWNER: '1',
  };
}

/**
 * Makes `home`: the folders, settings that keep the server to itself, a setup guide and tour already seen, and a
 * `claude` that lists no session. A file of `files` that is null is left out (`'.config/bulbboard/guide.json': null`
 * is a first start).
 */
function prepareHome(home: string, env: Record<string, string>, files: Record<string, string | null> = {}): void {
  for (const dir of ['bin', 'code', 'tmp']) mkdirSync(path.join(home, dir), { recursive: true });
  mkdirSync(env.BULBBOARD_HOME!, { recursive: true });
  // No update check, no Mac-size tuning that reads this machine, and no notifications: a test server never reaches the
  // person's Notification Center (the server also refuses by itself, as startBulbboard marks it a test home).
  writeFileSync(path.join(env.BULBBOARD_HOME!, 'settings.json'), JSON.stringify({ checkForUpdates: 'off', adaptToMac: 'off', notifications: 'off' }));
  // The server runs from this clone and asks its git for the version (src/updates.ts), with this scratch folder as HOME, so
  // the global git config of whoever runs the tests is not read. In the CI container (PR #37) the clone belongs to another
  // user than root, and git refuses it ("detected dubious ownership"): the global config of the scratch HOME trusts this
  // clone, and only it. Not the GIT_CONFIG_* variables: the server's own git commands set those (src/gitSafe.ts) and replace ours.
  writeFileSync(path.join(env.HOME!, '.gitconfig'), `[safe]\n\tdirectory = ${realpathSync(fileURLToPath(new URL('../..', import.meta.url)))}\n`);
  // Without guide.json a start is a first start, and the page opens the setup guide over whatever a test opens.
  writeFileSync(path.join(env.BULBBOARD_HOME!, 'guide.json'), JSON.stringify({ status: 'finished', tour: 'seen' }));
  // `claude agents` lists what `agents.json` holds (none, unless a test wrote it); `claude stop <id>` and `claude rm <id>` are logged
  // (stopped.log, removed.log) and take the session off that list, as the real ones do; `claude --bg --resume <conversation>`
  // is logged (resumed.log) and lists the conversation again as a new session.
  writeFileSync(
    path.join(home, 'fake-claude.cjs'),
    `const fs = require('node:fs');
const file = process.env.HOME + '/agents.json';
const list = () => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : []);
if (process.argv[2] === 'agents') console.log(JSON.stringify(list()));
if (process.argv[2] === 'stop') {
  fs.appendFileSync(process.env.HOME + '/stopped.log', process.argv[3] + '\\n');
  fs.writeFileSync(file, JSON.stringify(list().filter((s) => s.id !== process.argv[3])));
}
if (process.argv[2] === 'rm') {
  fs.appendFileSync(process.env.HOME + '/removed.log', process.argv[3] + '\\n');
  fs.writeFileSync(file, JSON.stringify(list().filter((s) => s.id !== process.argv[3])));
  console.log('removed ' + process.argv[3]);
}
// \`claude --bg --resume <conversation> [-n <name>]\`: the conversation runs on as a new background session, listed from now on.
if (process.argv[2] === '--bg' && process.argv[3] === '--resume') {
  const conversation = process.argv[4];
  const named = process.argv.indexOf('-n');
  const name = named > 0 ? process.argv[named + 1] : conversation;
  const id = 'e' + require('node:crypto').randomBytes(4).toString('hex').slice(1);
  fs.appendFileSync(process.env.HOME + '/resumed.log', conversation + '\\n');
  fs.writeFileSync(file, JSON.stringify([...list(), { pid: 999990, id, sessionId: conversation, name, kind: 'background', cwd: process.cwd(), startedAt: Date.now(), status: 'idle', state: 'done' }]));
  console.log('backgrounded · ' + id + ' · ' + name);
}
`,
  );
  // Files a test needs in the home before the server starts (a store it reads at start), by path below HOME. One under
  // bin/ is a program the server runs instead of the system's (bin is first on its PATH), so it can be run.
  for (const [relative, text] of Object.entries(files)) {
    if (text === null) {
      rmSync(path.join(home, relative), { force: true });
      continue;
    }
    mkdirSync(path.dirname(path.join(home, relative)), { recursive: true });
    writeFileSync(path.join(home, relative), text, { mode: relative.startsWith('bin/') ? 0o755 : 0o644 });
  }
  writeFileSync(path.join(home, 'bin', 'claude'), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(path.join(home, 'fake-claude.cjs'))} "$@"\n`);
  chmodSync(path.join(home, 'bin', 'claude'), 0o755);
}

/** What a test does in the server's home before the server starts (`bulbboard setup`), with the server's environment. */
export type BeforeStart = (home: string, env: Record<string, string>) => void;

/** Starts a real Bulbboard in a new temp home, hands it to `use`, and stops it and removes the home after. */
async function runServer(
  use: (server: RealServer) => Promise<void>,
  homeFiles: (home: string) => Record<string, string | null> = () => ({}),
  beforeStart: BeforeStart | null = null,
): Promise<void> {
  const home = tempDir('home');
  const env = serverEnv(home);
  prepareHome(home, env, homeFiles(home));
  let running: RunningBulbboard | null = null;
  try {
    beforeStart?.(home, env);
    running = await startBulbboard(env);
    const live = running;
    const tokenFile = path.join(env.BULBBOARD_HOME!, 'token');
    // The server says it runs once it listens; the state to wait for is an answer to a request, so a page that opens
    // first thing never meets a port that nobody holds (ERR_CONNECTION_REFUSED).
    const origin = `http://127.0.0.1:${live.port}`;
    for (let tries = 0; ; tries++) {
      if (await fetch(`${origin}/`).then(() => true, () => false)) break;
      if (live.child.exitCode !== null || tries >= 300) throw new Error(`Bulbboard does not answer on ${origin} (exit code ${live.child.exitCode}):\n${live.output()}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    await use({ origin, home, appDir: env.BULBBOARD_HOME!, token: () => readFileSync(tokenFile, 'utf8').trim(), output: () => live.output() });
    // A server that ended on its own during the test is the reason of a "connection refused" in it: say so, with what it printed.
    if (live.child.exitCode !== null || live.child.signalCode !== null) {
      throw new Error(`Bulbboard ended during the test (exit code ${live.child.exitCode}, signal ${live.child.signalCode}):\n${live.output()}`);
    }
  } finally {
    await running?.stop();
    rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  }
}

interface Guarded {
  /** Requests the page tried anywhere but its own server, and update actions, each aborted or stubbed. */
  blocked: string[];
  /** Lets the page reach `origin`: the server of its harness, and nothing else on this machine either. */
  allow(origin: string): void;
}

interface WorkerFixtures {
  demo: { origin: string; /** The folder of the built page. */ dir: string };
  bulbboard: RealServer;
}

/**
 * Every test: a request to any origin but the page's own server (another site, or another port on this machine,
 * such as another worker's Bulbboard) aborted, the update actions stubbed, and the test failed if either was asked for.
 */
const guarded = base.extend<{ guard: Guarded; scratch: (prefix: string) => string }, WorkerFixtures>({
  /** A new folder under the temp folder for this test (`scratch('open')`), removed after it, also when it fails. */
  scratch: async ({}, use) => {
    const made: string[] = [];
    await use((prefix) => {
      const dir = tempDir(prefix);
      made.push(dir);
      return dir;
    });
    for (const dir of made) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  },
  guard: [
    async ({ context }, use) => {
      const blocked: string[] = [];
      const allowed = new Set<string>();
      await context.route(
        (url) => !allowed.has(url.origin),
        (route) => {
          blocked.push(`not the page's own server: ${route.request().url()}`);
          return route.abort('blockedbyclient');
        },
      );
      await context.route(
        (url) => allowed.has(url.origin) && UPDATE_ACTIONS.test(url.pathname),
        (route) => {
          blocked.push(`update action: ${new URL(route.request().url()).pathname}`);
          return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(UPDATE_STUB) });
        },
      );
      await use({ blocked, allow: (origin) => void allowed.add(origin) });
      expect(blocked, 'the page kept to this machine and asked for no update').toEqual([]);
    },
    { auto: true },
  ],
  demo: [
    async ({}, use) => {
      const dir = tempDir('demo');
      const built = await buildDemo(path.join(dir, 'demo'));
      const server = await serveDemo(0, built);
      await use({ origin: server.url.replace(/\/$/, ''), dir: built });
      server.close();
      rmSync(dir, { recursive: true, force: true });
    },
    { scope: 'worker' },
  ],
  bulbboard: [async ({}, use) => runServer(use), { scope: 'worker' }],
});

const query = (q: Record<string, string>) => new URLSearchParams({ lang: 'en-US', ...q }).toString();

/** The demo's answers, recorded (DemoHandle): `answer` of public/demo.js, wrapped. */
const recorder = (delays: Record<string, number>, answers: Record<string, unknown>) => `import * as demo from './demo-answers.js';
export const sent = [];
export const replies = ${JSON.stringify(answers)};
export const failures = {};
export const failing = new Set();
export const tweaks = [];
export let polls = 0;
const delays = ${JSON.stringify(delays)};
export async function answer(path, init = {}) {
  if (path === '/api/state') polls++;
  if (delays[path]) await new Promise((resolve) => setTimeout(resolve, delays[path]));
  if (failing.has(path)) throw new TypeError('Failed to fetch');
  if (path.startsWith('/api/actions/')) {
    const action = path.slice('/api/actions/'.length);
    sent.push({ action, body: JSON.parse(init.body ?? '{}') });
    if (action in failures) {
      const message = failures[action];
      delete failures[action];
      return { ok: false, body: { ok: false, message } };
    }
    if (action in replies) return structuredClone(replies[action]);
  }
  const reply = await demo.answer(path, init);
  if (path === '/api/state') for (const tweak of tweaks) tweak(reply.body);
  return reply;
}
`;

const notOnTheDemo = (): never => {
  throw new Error('app.demo is for the demo build: this page runs on the real server');
};

/** The page on the demo build. poll=manual unless the test asks: the demo does not ask again by itself. */
export const demoTest = guarded.extend<{ app: App; demoState: DemoState | null; demoDelays: Record<string, number>; demoReplies: Record<string, { ok: boolean; body: Record<string, unknown> }> }>({
  /** The state the page draws from: the build's own (null), or this one (`test.use({ demoState })` for a describe). */
  demoState: [null, { option: true }],
  /** How long the demo takes to answer an API path (`{ '/api/state': 2000 }`): a slow network, from the first load on. */
  demoDelays: [{}, { option: true }],
  /** What an action answers from the first load on (`{ 'setup.plan': { ok: true, body: { items } } }`), where `app.demo.reply` comes too late: the page is up already. */
  demoReplies: [{}, { option: true }],
  app: async ({ page, demo, guard, demoState, demoDelays, demoReplies }, use) => {
    guard.allow(demo.origin);
    let state = demoState;
    // Page routes come before the guard's: only the demo's state and its answers are swapped, the rest is the build.
    await page.route(`${demo.origin}/demo-state.json`, (route) => (state ? route.fulfill({ contentType: 'application/json', body: JSON.stringify(state) }) : route.fallback()));
    await page.route(`${demo.origin}/demo.js`, (route) => route.fulfill({ contentType: 'text/javascript', body: recorder(demoDelays, demoReplies) }));
    await page.route(`${demo.origin}/demo-answers.js`, (route) => route.fulfill({ contentType: 'text/javascript', body: readFileSync(path.join(demo.dir, 'demo.js'), 'utf8') }));
    // The module the page itself loads (app.js: import('./demo.js')): the same address, so the same instance.
    const module = '/demo.js';
    const polls = () => page.evaluate((url) => import(url).then((m) => m.polls as number), module);
    const handle: DemoHandle = {
      useState: (next) => void (state = next),
      sent: (action) => page.evaluate(([url, name]) => import(url!).then((m) => (m.sent as SentAction[]).filter((s) => !name || s.action === name)), [module, action] as const),
      reply: (action, reply) => page.evaluate(([url, name, value]) => import(url as string).then((m) => void (m.replies[name as string] = value)), [module, action, reply] as const),
      failNext: (action, message) => page.evaluate(([url, name, text]) => import(url!).then((m) => void (m.failures[name!] = text!)), [module, action, message] as const),
      failPath: (path) => page.evaluate(([url, name]) => import(url!).then((m) => void m.failing.add(name!)), [module, path] as const),
      answerPath: (path) => page.evaluate(([url, name]) => import(url!).then((m) => void m.failing.delete(name!)), [module, path] as const),
      tweakState: (fn, arg) =>
        page.evaluate(([url, source, value]) => import(url as string).then((m) => void m.tweaks.push((state: unknown) => (0, eval)(`(${source})`)(state, value))), [module, String(fn), arg] as const),
      untweak: () => page.evaluate((url) => import(url).then((m) => void (m.tweaks.length = 0)), module),
      polls,
      async pollNow() {
        const before = await polls();
        await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
        await expect.poll(polls, 'the page asked for the state again').toBeGreaterThan(before);
        await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      },
    };
    await use({
      page,
      harness: 'demo',
      demo: handle,
      origin: demo.origin,
      url: (view = 'repos', q = {}) => `${demo.origin}/?${query({ poll: 'manual', ...q })}#/${view}`,
    });
  },
});

const serverApp = (page: Page, server: RealServer, guard: Guarded): App => {
  guard.allow(server.origin);
  return {
    page,
    harness: 'server',
    demo: new Proxy({} as DemoHandle, { get: notOnTheDemo }),
    origin: server.origin,
    url: (view = 'repos', q = {}) => `${server.origin}/?${query(q)}#/${view}&token=${server.token()}`,
  };
};

/** The page on the real Bulbboard of this worker, opened with its token as `bulbboard open` does. */
export const serverTest = guarded.extend<{ app: App }>({
  app: async ({ page, bulbboard, guard }, use) => use(serverApp(page, bulbboard, guard)),
});

/**
 * The page on a real Bulbboard of this test alone: for a test that changes what every other test relies on,
 * such as rotating the token (another rotation then waits five minutes).
 */
export const ownServerTest = guarded.extend<{
  app: App;
  server: RealServer;
  homeFiles: { of: (home: string) => Record<string, string | null> };
  beforeStart: { run: BeforeStart | null };
}>({
  /** The files the server's home holds when it starts, by path below the home (`test.use({ homeFiles: { of } })`): a store it reads at start; null leaves one out. */
  homeFiles: [{ of: () => ({}) }, { option: true }],
  /** Run in the home after its files are written and before the server starts (`test.use({ beforeStart: { run } })`). */
  beforeStart: [{ run: null }, { option: true }],
  server: async ({ homeFiles, beforeStart }, use) => runServer(use, homeFiles.of, beforeStart.run),
  app: async ({ page, server, guard }, use) => use(serverApp(page, server, guard)),
});

// ---------------------------------------------------------------------------------------------------------
// R-in: the real server code (src/server.ts) in this process, on a port the test controls
// ---------------------------------------------------------------------------------------------------------

/** One request, or terminal socket, that reached the port: what, with which token, and which program held the port. */
export interface Asked {
  method: string;
  /** The path and query, as the page asked. */
  url: string;
  auth: string | undefined;
  origin: string | undefined;
  /** A terminal socket's protocol header, which carries the token (t.<token>); '' for a request. */
  protocol: string;
  upgrade: boolean;
  /** Bulbboard, or the other program that took its port. */
  by: 'bulbboard' | 'other';
  /** When it arrived (Date.now() of the test's process). */
  at: number;
}

/** What the in-process Bulbboard is started with, besides its token, its files and its state. */
export interface InServerOptions {
  /** The build it runs and writes into the page; null: a Bulbboard from before servers told their build. */
  build?: Build | null;
  /** Its token rotation (POST /api/token/rotate); without it the server refuses one. */
  rotateToken?: () => Promise<string>;
  /** Hands a terminal socket the server let in to its terminal; false: there is none. */
  connectTerminal?: (id: string, socket: WebSocket) => boolean;
}

/** Requests (and terminal sockets) the port leaves unanswered for now: they reached it, Bulbboard has not seen them yet. */
export interface Hold {
  /** How many it holds or held. */
  count(): number;
  /** The held ones whose connection closed before they were answered, by url: the page gave up on them. */
  dropped: string[];
  /** Hands the ones still open to Bulbboard, which answers them; holds none from now on. */
  release(): void;
  /** Ends the connection of each one still held, unanswered, as a connection that fails does; holds none from now on. */
  cut(): void;
}

/** A program that takes Bulbboard's port: what it answers a request and a terminal socket. */
export interface Program {
  request(req: IncomingMessage, res: ServerResponse): void;
  upgrade?(req: IncomingMessage, socket: Duplex): void;
}

/** The real server code in the test's process (R-in). */
export interface InServer {
  origin: string;
  port: number;
  /** The token it holds, and the page's link carries. */
  token: string;
  /** What /api/state answers, asked again for each poll: set it to change what the page gets next. */
  state: () => unknown;
  /** Every request and terminal socket that reached the port, in order, whichever program held it. */
  asked: Asked[];
  /** The page's address at `view`, with `query`, and the token in the link, as `bulbboard open` gives it. */
  url(view?: string, query?: Record<string, string>): string;
  /**
   * Holds each request (or terminal socket) whose path and query `which` matches, from now on: it reaches the port
   * and waits, unanswered. With `answer`, Bulbboard answers it at once and only its answer waits, with its connection
   * to close after it, so the page's next request opens a new one (to whatever holds the port by then).
   */
  hold(which: (url: string) => boolean, how?: { answer?: boolean }): Hold;
  /** Runs `then` once, as soon as Bulbboard has sent its whole answer to the next request whose path and query `which` matches. */
  onAnswered(which: (url: string) => boolean, then: () => void): void;
  /** How many requests Bulbboard received and has not answered yet, held ones aside: 0 when none is on its way back. */
  unanswered(): number;
  /** Whatever holds the port quits, Bulbboard or another program: every connection ends, and nothing listens there. */
  stop(): Promise<void>;
  /** Bulbboard runs on the port again, with `options` (another build, a token rotation), as after a restart. */
  start(options?: InServerOptions): Promise<void>;
  /**
   * Bulbboard quits and `program` takes the port: by default one that knows the protocol and not the token, so it
   * answers every question with a made-up proof. A connection a hold keeps stays open, as one does for a server
   * that exits while it answers; every other one ends. `start` gives the port back to Bulbboard.
   */
  handOver(program?: Program): Promise<void>;
  /**
   * A Bulbboard from before the proof this page asks for, that kept running while a pull brought newer page files: it
   * sends the page files on disk (written with `page`, or as they are with null), answers /api/version with `told` (or
   * 401 like every other call when it is too old to tell), and every other call 401. For `handOver`.
   */
  olderBulbboard(told: { version: string; commit: string | null } | null, page: Build | null): Promise<Program>;
}

/**
 * The demo with a second session that calls, as the page draws two: the oldest in the call slot, the other in the Inbox,
 * where its screen is read and its terminal opened. A lone call is in the slot only, with no line of its own in the Inbox.
 */
export function withSecondCall(state: DemoState): DemoState {
  const call = state.needsYou.find((n) => n.kind === 'waiting' && n.weight === 'blocking');
  if (call) state.needsYou.push({ ...call, sessionId: 'dddd4444-0000-4000-8000-000000000000', id: 'dddd4444', name: 'second-call' } as typeof call);
  return state;
}

/** The demo machine as the in-process server serves it: no terminal tabs unless asked. */
export const machine = (terminals = false): DemoState => {
  const state = withSecondCall(demoState(Date.now()));
  return terminals ? state : { ...state, terminals: [] };
};

/** The build an in-process Bulbboard runs and writes into its page, unless the test starts it with another. */
export const IN_BUILD: Build = { version: '0.3.0', commit: 'c'.repeat(40), ahead: 0, label: '0.3.0' };
const IN_TOKEN = 'in-process-token-0123456789';
const PUBLIC = fileURLToPath(new URL('../../public', import.meta.url));

/** The two things the page asks this server to do as it draws the demo machine: read a waiting session's screen, open a terminal. */
const IN_ACTIONS: Record<string, Action> = {
  'sessions.read': { run: async () => ({ status: 200, body: { ok: true, message: 'Read.', text: '> Shall I go on?' } }) },
  'terminals.open': { run: async () => ({ status: 200, body: { ok: true, message: 'Opened.' } }) },
};

/** The program that takes a port it does not own: it knows the protocol and not the token, so it makes up a proof. */
export const portTaker: Program = {
  request: (_req, res) => void res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ proof: '00'.repeat(32), generatedAt: 1 })),
  upgrade: (_req, socket) => void socket.destroy(),
};

/** Listens on `port`, once the program before has let go of it (its listening socket can take a moment to close). */
async function listenOn(server: Server, port: number): Promise<void> {
  for (let tries = 0; ; tries++) {
    try {
      return await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => {
          server.off('error', reject);
          resolve();
        });
      });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EADDRINUSE' || tries === 40) throw err;
      await new Promise((r) => setTimeout(r, 25));
    }
  }
}

interface HoldState {
  which: (url: string) => boolean;
  answer: boolean;
  released: boolean;
  count: number;
  dropped: string[];
  waiting: Array<() => void>;
  sockets: Set<Socket>;
}

/** Starts the in-process Bulbboard on a free port; `use` gets it, and every server, connection and hold ends after. */
async function runInServer(use: (server: InServer) => Promise<void>): Promise<void> {
  const holds: HoldState[] = [];
  const connections = new Set<Socket>();
  /** Connections a hold keeps open through a hand-over. */
  const kept = new Set<Socket>();
  let bulbboard: Server | null = null;
  let other: Server | null = null;
  /** Servers the page never reaches: the files an older Bulbboard sends. */
  const behind: Server[] = [];
  const answered: Array<{ which: (url: string) => boolean; then: () => void }> = [];
  /** Requests Bulbboard is answering (not held). */
  let open = 0;

  const record = (req: IncomingMessage, upgrade: boolean, by: Asked['by']): void => {
    const h = req.headers;
    self.asked.push({ method: req.method ?? 'GET', url: req.url ?? '', auth: h.authorization, origin: h.origin, protocol: String(h['sec-websocket-protocol'] ?? ''), upgrade, by, at: Date.now() });
  };
  const track = (server: Server) =>
    server.on('connection', (socket: Socket) => {
      connections.add(socket);
      socket.on('close', () => connections.delete(socket));
    });
  const close = async (server: Server | null): Promise<void> => {
    if (!server) return;
    server.closeAllConnections();
    for (const socket of connections) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
  };

  function makeBulbboard(options: InServerOptions, recorded = true): Server {
    const build = options.build === undefined ? IN_BUILD : options.build;
    const server = createServer({
      token: self.token,
      publicDir: PUBLIC,
      ...SERVER_MODULES,
      getState: () => ({ ...(self.state() as object), generatedAt: Date.now() }) as DashboardState,
      getSessions: noSessions,
      operator: () => 'Ada',
      refresh: () => true,
      actions: IN_ACTIONS,
      connectTerminal: options.connectTerminal ?? (() => false),
      ...(options.rotateToken ? { rotateToken: options.rotateToken } : {}),
      ...(build ? { build: { running: () => build, page: async () => build } } : {}),
    });
    track(server);
    if (!recorded) return server;
    // A request or socket upgrade that a hold matches waits here, before the server's own handler sees it.
    const emit = server.emit.bind(server) as (event: string, ...args: unknown[]) => boolean;
    server.emit = ((event: string, ...args: unknown[]) => {
      if (event !== 'request' && event !== 'upgrade') return emit(event, ...args);
      const req = args[0] as IncomingMessage;
      record(req, event === 'upgrade', 'bulbboard');
      const after = event === 'request' ? answered.findIndex((a) => a.which(req.url ?? '')) : -1;
      if (after !== -1) (args[1] as ServerResponse).once('finish', answered.splice(after, 1)[0]!.then);
      const hold = holds.find((h) => !h.released && h.which(req.url ?? ''));
      if (!hold && event === 'request') {
        open += 1;
        (args[1] as ServerResponse).once('close', () => void (open -= 1));
      }
      if (!hold) return emit(event, ...args);
      hold.count++;
      hold.sockets.add(req.socket);
      kept.add(req.socket);
      let closed = false;
      req.socket.on('close', () => {
        closed = true;
        hold.dropped.push(req.url ?? '');
      });
      if (event === 'upgrade') {
        // Nothing reads a held socket, so the page ending its side would go unnoticed: end this side too.
        const socket = args[1] as Duplex;
        socket.on('end', () => socket.destroy()).resume();
      } else if (hold.answer) {
        const res = args[1] as ServerResponse;
        res.setHeader('Connection', 'close');
        const end = res.end.bind(res) as (...a: unknown[]) => ServerResponse;
        res.end = ((...a: unknown[]) => {
          // Released before Bulbboard got to its answer: the answer goes at once, as nothing holds it any more.
          if (hold.released) return end(...a);
          hold.waiting.push(() => void end(...a));
          return res;
        }) as ServerResponse['end'];
        return emit(event, ...args);
      }
      hold.waiting.push(() => void (closed || emit(event, ...args)));
      return true;
    }) as Server['emit'];
    return server;
  }

  const self: InServer = {
    origin: '',
    port: 0,
    token: IN_TOKEN,
    state: () => machine(),
    asked: [],
    url: (view = 'repos', q = {}) => `${self.origin}/?${query(q)}#/${view}&token=${self.token}`,
    hold(which, how = {}) {
      const hold: HoldState = { which, answer: how.answer ?? false, released: false, count: 0, dropped: [], waiting: [], sockets: new Set() };
      holds.push(hold);
      return {
        count: () => hold.count,
        dropped: hold.dropped,
        release() {
          hold.released = true;
          for (const socket of hold.sockets) kept.delete(socket);
          for (const go of hold.waiting.splice(0)) go();
        },
        cut() {
          hold.released = true;
          hold.waiting.length = 0;
          for (const socket of hold.sockets) socket.destroy();
        },
      };
    },
    onAnswered(which, then) {
      answered.push({ which, then });
    },
    unanswered: () => open,
    async stop() {
      await close(bulbboard);
      await close(other);
      bulbboard = null;
      other = null;
    },
    async start(options = {}) {
      await close(bulbboard);
      await close(other);
      other = null;
      bulbboard = makeBulbboard(options);
      await listenOn(bulbboard, self.port);
      self.port = (bulbboard.address() as AddressInfo).port;
      self.origin = `http://127.0.0.1:${self.port}`;
    },
    async handOver(program = portTaker) {
      const quitting = bulbboard;
      bulbboard = null;
      // Another program before it lets go first: one at a time on a port.
      await close(other);
      other = null;
      for (const socket of connections) if (!kept.has(socket)) socket.destroy();
      quitting?.close();
      other = createHttpServer((req, res) => {
        record(req, false, 'other');
        program.request(req, res);
      });
      track(other);
      other.on('upgrade', (req: IncomingMessage, socket: Duplex) => {
        record(req, true, 'other');
        (program.upgrade ?? portTaker.upgrade!)(req, socket);
      });
      await listenOn(other, self.port);
    },
    async olderBulbboard(told, page) {
      const files = makeBulbboard({ build: page }, false);
      behind.push(files);
      await listenOn(files, 0);
      const from = `http://127.0.0.1:${(files.address() as AddressInfo).port}`;
      return {
        request(req, res) {
          const url = new URL(req.url ?? '/', 'http://x');
          const json = (status: number, body: unknown) => void res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
          if (url.pathname === '/api/version' && told) return json(200, told);
          if (url.pathname.startsWith('/api/')) return json(401, { error: 'Missing or wrong token. Open the link Bulbboard printed in the terminal, or run bulbboard url.' });
          void fetch(`${from}${req.url}`)
            .then(async (upstream) => void res.writeHead(upstream.status, { 'Content-Type': upstream.headers.get('content-type') ?? 'application/octet-stream' }).end(Buffer.from(await upstream.arrayBuffer())))
            .catch(() => void res.writeHead(502).end());
        },
      };
    },
  };

  try {
    await self.start();
    await use(self);
  } finally {
    for (const hold of holds) hold.released = true;
    for (const socket of [...connections, ...kept]) socket.destroy();
    await close(other);
    await close(bulbboard);
    for (const server of behind) await close(server);
  }
}

/**
 * The page on the real server code in this process (R-in), drawing the demo machine unless the test sets another
 * state: for what only a server the test controls can show, such as a program that took its port, a server that goes
 * and comes back, or an older build. Each test has its own server and port.
 */
export const inServerTest = guarded.extend<{ app: App; inServer: InServer }>({
  inServer: async ({}, use) => runInServer(use),
  app: async ({ page, inServer, guard }, use) => {
    guard.allow(inServer.origin);
    await use({ page, harness: 'in-process', demo: new Proxy({} as DemoHandle, { get: notOnTheDemo }), origin: inServer.origin, url: (view, q) => inServer.url(view, q) });
  },
});
