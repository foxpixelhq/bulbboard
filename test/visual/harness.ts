// The page without a server: every request it makes is answered here with page.route, from the files
// in public/ and node_modules (as src/server.ts sends them, with its security headers) and from a
// fixture (fixtures.ts) for /api/state. /api/hello answers with the real proof (helloProof), so the
// page's handshake runs as it does against Bulbboard. Terminal sockets play a recorded screen, or a
// stream of output for the performance budget. Archivo comes from public/ like the rest of the page;
// a request anywhere else is aborted and counted (offPage), so a test can say the page made none.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { type Page, type Route, type WebSocketRoute, expect } from '@playwright/test';
import type { AgentMatrixResult } from '../../src/agentMatrix.ts';
import type { ModulesAnswer } from '../../src/modules.ts';
import { unreadablePage } from '../../src/icloud.ts';
import { CLI } from '../../src/brand.ts';
import { SECURITY_HEADERS, helloProof, withBuild } from '../../src/server.ts';
import { vendorFiles, xtermModuleDirs } from '../../src/modulesDir.ts';
import { type Fixture, NOW, PAGE_BUILD } from './fixtures.ts';

const ROOT = path.resolve(import.meta.dirname, '../..');
/** The page's files; BULBBOARD_PUBLIC points at another copy, to set a change beside what was before it. */
const PUBLIC = process.env.BULBBOARD_PUBLIC ?? path.join(ROOT, 'public');
export const PORT = 4747;
export const ORIGIN = `http://127.0.0.1:${PORT}`;
export const TOKEN = 'visual-test-token';

export const VIEWS = ['board', 'tasks', 'decisions', 'inbox', 'activity', 'health'] as const;
export type View = (typeof VIEWS)[number] | 'terminal' | 'agents' | 'team' | 'roadmap' | 'notes';

export const WIDTHS = { phone: { width: 320, height: 640 }, tablet: { width: 768, height: 1024 }, desktop: { width: 1440, height: 900 } } as const;
export type Width = keyof typeof WIDTHS;

/** How the server behaves. */
export interface Backend {
  /** What /api/state answers; left out for the failure states. */
  fixture?: Fixture;
  /** What the agents.matrix action answers, when it is not the fixture's (a test's own agents and skills). */
  matrix?: AgentMatrixResult;
  /** /api/hello: the right proof, no answer at all (Bulbboard not running), or a wrong proof (another program on the port). */
  hello?: 'ok' | 'down' | 'impostor';
  /** The page itself answers 503 with this reason (src/icloud.ts, unreadablePage), as when its files cannot be read. */
  unreadable?: string;
  /** What a terminal socket sends: the fixture's recorded screen once, or a line of output every `streamMs`. */
  terminal?: { streamMs: number } | 'screen';
  /** Close each of the first `count` terminal sockets with `code` right after its screen, as the server does for a page too far behind (1013). */
  drop?: { code: number; count: number };
  /** What /api/version answers, when it is not the page's own build: a server restarted on other files. A function, so a test can change it. */
  serverBuild?: () => { version: string; commit: string | null };
  /**
   * Answer every poll (true), or only the first and hold the rest unanswered (false, the default), so the
   * page stays as it was first drawn while the checks run: a poll that lands while axe holds the page's
   * thread could miss its proof's freshness (handshake.js) and put the status screen up.
   */
  polls?: boolean;
  /**
   * The person's modules (src/modules.ts): what GET /api/modules lists and each one's code, for which
   * POST /api/modules/<id>/code gives the page a ticket, only for an approved one. None installed when
   * left out, as for most people.
   */
  modules?: { list: ModulesAnswer; code: Record<string, string> };
  /** Actions that fail, by name, with the message each answers: how a failed action looks (orch-board.spec.ts). */
  fails?: Record<string, string>;
}

/** Where a person's modules live, as the server says it: none installed. */
export const NO_MODULES: ModulesAnswer = { dir: '/Users/ada/.config/bulbboard/modules', modules: [], problem: null };

/** The agents.matrix answer for a state that has no agents of its own: the three columns and no rows. */
export const NO_MATRIX: AgentMatrixResult = {
  agents: { kind: 'agents', columns: [{ id: 'orchestrator', label: 'Orchestrator', kind: 'orchestrator' }, { id: 'reviews', label: 'Reviews', kind: 'reviews' }], rows: [] },
  skills: { kind: 'skills', columns: [{ id: 'orchestrator', label: 'Orchestrator', kind: 'orchestrator' }, { id: 'reviews', label: 'Reviews', kind: 'reviews' }], rows: [] },
  scan: { files: 0, filesRead: 0, bytesRead: 0, windowDays: 30, ms: 0 },
};

/** Files the page loads, by URL path, as src/server.ts maps them. */
function staticFile(pathname: string): { file: string; type: string } | null {
  // Found the way Node finds them, as the server does: a git worktree uses the main checkout's node_modules.
  const files: Record<string, string> = vendorFiles(xtermModuleDirs(import.meta.url, ROOT));
  const vendor = Object.fromEntries(Object.entries(files).map(([name, file]) => [`/vendor/${name}`, file]));
  const types: Record<string, string> = { html: 'text/html; charset=utf-8', mjs: 'text/javascript; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', svg: 'image/svg+xml', woff2: 'font/woff2' };
  if (pathname === '/') return { file: path.join(PUBLIC, 'index.html'), type: types.html! };
  // The Mac app's loading screen, which the app hands out itself; here it is served like the page.
  if (pathname === '/loading.html') return { file: path.join(PUBLIC, 'loading.html'), type: types.html! };
  if (vendor[pathname]) return { file: vendor[pathname], type: types[pathname.split('.').pop()!]! };
  const flat = /^\/([\w-]+)\.(js|css|svg|woff2)$/.exec(pathname);
  return flat ? { file: path.join(PUBLIC, `${flat[1]}.${flat[2]}`), type: types[flat[2]!]! } : null;
}

const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({ status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, body: JSON.stringify(body) });

/** What one open page did with modules: the tickets given, and the modules approved since it opened. */
interface ModuleTrail {
  tickets: Map<string, string>;
  approved: Set<string>;
}

async function answer(route: Route, backend: Backend, polled: { state: number; offPage: string[]; modules: ModuleTrail }): Promise<void> {
  const url = new URL(route.request().url());
  // Nothing may leave the page: what tries is aborted and kept for offPage.
  if (url.origin !== ORIGIN) {
    polled.offPage.push(url.href);
    return route.abort();
  }

  if (!url.pathname.startsWith('/api/')) {
    if (backend.unreadable !== undefined && url.pathname === '/') {
      return route.fulfill({ status: 503, headers: { ...SECURITY_HEADERS, 'Content-Type': 'text/html; charset=utf-8' }, body: unreadablePage(backend.unreadable) });
    }
    const entry = staticFile(url.pathname);
    if (!entry) return json(route, 404, { error: 'Not found' });
    const body = await readFile(entry.file);
    // The server writes its build into the page (withBuild), which the page compares with /api/version.
    const sent = url.pathname === '/' ? withBuild(body, PAGE_BUILD) : body;
    return route.fulfill({ status: 200, headers: { ...SECURITY_HEADERS, 'Content-Type': entry.type, 'Cache-Control': 'no-cache' }, body: sent });
  }
  // Bulbboard not running: nothing on the port answers.
  if (backend.hello === 'down') return route.abort('connectionrefused');
  if (url.pathname === '/api/version') return json(route, 200, backend.serverBuild?.() ?? { version: PAGE_BUILD.version, commit: PAGE_BUILD.commit });

  if (url.pathname === '/api/hello') {
    const nonce = url.searchParams.get('nonce') ?? '';
    return json(route, 200, { proof: backend.hello === 'impostor' ? '0'.repeat(64) : helloProof(TOKEN, PORT, nonce, CLI) });
  }
  const moduleId = /^\/api\/modules\/([a-z][a-z0-9-]*)\/code$/.exec(url.pathname)?.[1];
  // As src/server.ts: a module's code by GET with its ticket, once, which stands in for the token.
  if (moduleId && route.request().method() === 'GET') {
    const ticket = url.searchParams.get('ticket') ?? '';
    const forId = polled.modules.tickets.get(ticket);
    polled.modules.tickets.delete(ticket);
    const code = backend.modules?.code[moduleId];
    if (forId !== moduleId || code === undefined) return json(route, 403, { error: 'This module ticket is used, ran out or is for another module.' });
    return route.fulfill({ status: 200, headers: { ...SECURITY_HEADERS, 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store' }, body: code });
  }
  if (route.request().headers().authorization !== `Bearer ${TOKEN}`) return json(route, 401, { error: 'Missing or wrong token.' });
  if (url.pathname === '/api/modules' && route.request().method() === 'GET') return json(route, 200, listedModules(backend, polled.modules));
  if (moduleId) {
    // As src/server.ts: a ticket by POST, to the page's own Origin only, for an approved module.
    if (route.request().method() !== 'POST' || route.request().headers().origin !== ORIGIN) return json(route, 403, { error: 'Only the Bulbboard page loads modules.' });
    const listed = listedModules(backend, polled.modules).modules.find((m) => m.id === moduleId);
    if (!listed?.ok || !listed.approved || backend.modules?.code[moduleId] === undefined) return json(route, 404, { error: 'No such module, or it may not run.' });
    const ticket = `ticket-${moduleId}-${polled.modules.tickets.size + 1}`;
    polled.modules.tickets.set(ticket, moduleId);
    return json(route, 200, { ticket, url: `/api/modules/${moduleId}/code?ticket=${ticket}` });
  }
  const fixture = backend.fixture;
  if (!fixture) return route.abort('connectionrefused');
  if (url.pathname === '/api/state') {
    polled.state += 1;
    // Held: never answered, so the page asks no more until the test ends.
    if (polled.state > 1 && !backend.polls) return;
    return json(route, 200, fixture.state);
  }
  if (url.pathname === '/api/refresh') return json(route, 202, { accepted: true });
  const action = /^\/api\/actions\/([\w.]+)$/.exec(url.pathname)?.[1];
  const body = JSON.parse(route.request().postData() || '{}') as Record<string, string>;
  if (action && backend.fails?.[action] !== undefined) return json(route, 200, { ok: false, message: backend.fails[action] });
  switch (action) {
    case 'findings.read': {
      // As the server: with a repo, the local findings (security) of that repo, whole.
      if (body.repo !== undefined) {
        const known = fixture.state.repos.find((r) => r.path === body.repo || r.name === body.repo);
        const refs = known ? [known.path, known.name] : [body.repo];
        const mine = fixture.extras.localFindings.filter((f) => (body.repo === 'none' ? f.repo === null : f.repo !== null && refs.includes(f.repo)));
        return json(route, 200, { ok: true, message: 'Read.', findings: mine });
      }
      const finding = fixture.state.findings?.items.find((f) => f.file === body.file);
      return json(route, 200, finding ? { ok: true, message: 'Read.', finding: { ...finding, evidenceCut: false } } : { ok: false, message: 'That finding no longer exists.' });
    }
    case 'findings.closed':
      return json(route, 200, { ok: true, message: 'Read.', items: [] });
    case 'agents.matrix':
      return json(route, 200, { ok: true, message: 'Read.', ...(backend.matrix ?? fixture.extras.agents ?? NO_MATRIX) });
    case 'agents.remove': {
      // As src/agentRemoval.ts answers a delete it allows; the page only shows what it says.
      const matrix = backend.matrix ?? fixture.extras.agents ?? NO_MATRIX;
      const source = [...matrix.agents.rows, ...matrix.skills.rows].flatMap((r) => r.sources).find((s) => s.id === body.id);
      if (!source?.removal.allowed) return json(route, 403, { ok: false, code: 'forbidden', message: source && !source.removal.allowed ? source.removal.reason : 'No such id.' });
      const name = source.removal.target.split('/').pop() ?? '';
      return json(route, 200, { ok: true, message: 'Moved.', from: source.removal.target, archived: `~/.config/bulbboard/archive/agents-and-skills/20261114-102030-agents-${name.replace(/\.md$/, '')}-3fa2c1/${name}`, undo: 'undo-1' });
    }
    case 'sessions.read':
      return json(route, 200, { ok: true, message: 'Read.', text: fixture.extras.reads[body.id ?? ''] ?? '' });
    case 'reviews.read': {
      const text = fixture.extras.reports[body.id ?? ''];
      return json(route, 200, text ? { ok: true, message: 'Read.', text } : { ok: false, message: 'No report yet.' });
    }
    case 'modules.approve': {
      // As src/modules.ts: only the manifest and code the page showed, by their hashes.
      const listed = listedModules(backend, polled.modules).modules.find((m) => m.id === body.id);
      if (!listed?.ok || listed.manifestHash !== body.manifest || listed.codeHash !== body.code) {
        return json(route, 409, { ok: false, code: 'busy', message: 'The module changed since this page listed it. Look at it again before you approve it.' });
      }
      polled.modules.approved.add(listed.id);
      return json(route, 200, { ok: true, message: `Approved ${listed.name}. It runs now and each time the page loads, until its code changes.` });
    }
    case 'guardrails.approve':
    case 'reviews.seen': {
      // As the server answers a list: how many it changed, and the inverse the page's Undo sends. The state stays as it was.
      const ids = Array.isArray(body.ids) ? (body.ids as string[]) : [];
      const approve = action === 'guardrails.approve';
      const undone = String(approve ? body.approved : body.seen) === 'false';
      return json(route, 200, { ok: true, message: `${ids.length} ${undone ? 'back' : 'done'}.`, ids, undo: !undone && ids.length ? { action, body: approve ? { ids, approved: false } : { ids, seen: false } } : null });
    }
    case 'queue.editBegin': {
      // As src/startQueue.ts hands a waiting start's text out for its edit.
      const entry = fixture.state.fleet.queue.find((e) => e.key === body.key);
      if (!entry?.editable) return json(route, 404, { ok: false, code: 'not-found', message: 'Nothing is queued under that name.' });
      return json(route, 200, { ok: true, message: `Editing ${entry.name}. It keeps its place in the queue.`, edit: { name: entry.name, prompt: `Fix ${entry.name}: the checkout total is wrong when a coupon and a gift card are used together.`, model: 'sonnet', effort: '' } });
    }
    case 'setup.plan':
      // As src/actions/guide.ts plans them on a Mac: the app's own item only for a browser. The items agree with the setup
      // report the page also gets: the Setup chip counts from them, so a machine the report calls set up has nothing to set up.
      return json(route, 200, {
        ok: true,
        message: 'Planned.',
        items: (fixture?.state.setup?.statusLine === 'none' ? SETUP_PLAN : fixture?.name === 'health-crowd' ? crowdPlan(fixture.state) : SETUP_DONE).filter((i) => i.id !== 'app' || (body as Record<string, unknown>).inApp !== true),
      });
    case 'guide.folders':
      return json(route, 200, { ok: true, message: '2 folders found.', folders: GUIDE_FOLDERS, proposed: [GUIDE_FOLDERS[0]!.path], advice: null, gitName: 'Ada' });
    case 'queue.editSave':
      return json(route, 200, { ok: true, name: 'storefront-fix', message: 'Saved storefront-fix. It waits in the same place.' });
    case 'queue.editCancel':
      return json(route, 200, { ok: true, message: 'Left storefront-fix as it was.' });
    default:
      return json(route, 200, { ok: true, message: 'Done.' });
  }
}

/** The setup guide's change lists on a Mac with part of the setup done, in the made-up home of "ada". */
const SETUP_PLAN = (
  [
    ['statusline', 'connect', 'Plan usage and the pause', 'Shows how much of your plan is used and pauses work before the limit.', 'Set statusLine in /Users/ada/.claude/settings.json to Bulbboard’s.', true, false],
    ['guardrails', 'connect', 'Guardrails in every new session', 'Every new session starts with the guardrails you approved.', '/Users/ada/.claude/CLAUDE.md imports the guardrails already.', false, true],
    ['skill', 'connect', 'Findings', 'Sessions park what they notice outside their task instead of fixing it there.', 'Copy bulbboard-park-finding to /Users/ada/.claude/skills.', true, false],
    ['council', 'connect', 'Council review and analysis', 'Any session can ask a council to review finished work or analyse a plan first.', 'Copy the council skills to /Users/ada/.claude/skills.', true, false],
    ['cli', 'connect', `The ${CLI} command`, 'Run Bulbboard from your own terminal.', `/Users/ada/.local/bin/${CLI} runs this install.`, false, true],
    ['trust', 'connect', 'Trust for Bulbboard’s own folders', 'The orchestrator and reviews start without Claude Code’s trust question.', 'Trust /Users/ada/.config/bulbboard/orchestrator and /Users/ada/.config/bulbboard/reviews in /Users/ada/.claude.json.', true, false],
    ['app', 'start', 'The Mac app', 'A window with the page and a lamp on the menu bar, so no browser tab is needed.', 'Build /Users/ada/Applications/Bulbboard.app from mac/Bulbboard.swift with swiftc. About 20 s, nothing is downloaded.', true, false],
    ['login', 'start', 'Start at login', 'Bulbboard runs whenever you are logged in.', '/Users/ada/Library/LaunchAgents/com.bulbboard.server.plist starts Bulbboard at login.', false, true],
  ] as const
).map(([id, step, label, why, detail, canApply, canUndo]) => ({
  id, step, label, why, detail, unavailable: null, canApply, canUndo,
  undoDetail: canUndo ? `Take back what Bulbboard wrote for ${label.toLowerCase()}.` : '',
}));
/** The same items on a Mac where the setup is done: nothing left to set up, each change still has its Undo. */
const SETUP_DONE = SETUP_PLAN.map((i) => ({ ...i, canApply: false, canUndo: true }));
/**
 * The items as the server plans them for Health's crowded Mac (fixtures.ts, healthCrowd): plan usage, findings and the
 * trust of Bulbboard's own folders can be made, as its report says, so Health's top tiles have their buttons.
 */
const crowdPlan = (state: Fixture['state']) =>
  SETUP_DONE.map((i) => ({
    ...i,
    canApply:
      (i.id === 'statusline' && state.setup?.statusLine !== 'bulbboard' && state.setup?.statusLine !== 'wrapped') ||
      (i.id === 'skill' && !(state.setup?.skill && state.setup.claudeMd)) ||
      (i.id === 'trust' && (state.trust?.folders ?? []).some((f) => f.kind !== 'repo' && !f.trusted)),
  }));
const GUIDE_FOLDERS = [
  { path: '/Users/ada/Developer', repos: 7, chosen: true, risk: null },
  { path: '/Users/ada/Documents/Code', repos: 2, chosen: false, risk: null },
];

/** The modules as the server lists them now: those approved since the page opened among them. */
function listedModules(backend: Backend, trail: ModuleTrail): ModulesAnswer {
  const list = backend.modules?.list ?? NO_MODULES;
  return { ...list, modules: list.modules.map((m) => (m.ok && trail.approved.has(m.id) ? { ...m, approved: true } : m)) };
}

/**
 * A terminal socket: its recorded screen, then quiet, or a numbered line of output every `streamMs`.
 * Like claude after a resize, it draws its screen again whenever the page sends a new size, so what
 * shows does not depend on whether the screen came before or after the page fitted the terminal.
 */
function terminal(ws: WebSocketRoute, backend: Backend, sent: { at: number; sockets: number }): void {
  sent.sockets += 1;
  const id = /\/api\/terminals\/([\w-]+)\/socket$/.exec(ws.url())?.[1] ?? '';
  const screen = backend.fixture?.extras.screens[id] ?? '';
  // Home the cursor and clear the screen (not the scrollback: clearing that while xterm scrolls
  // leaves its view at the top on some runs), then the screen.
  const draw = () => {
    sent.at = Date.now();
    ws.send(JSON.stringify({ t: 'o', d: `\x1b[H\x1b[2J${screen}` }));
  };
  ws.onMessage((message) => {
    if (JSON.parse(String(message)).t === 'r') draw();
  });
  draw();
  if (backend.drop && sent.sockets <= backend.drop.count) {
    void ws.close({ code: backend.drop.code });
    return;
  }
  const mode = backend.terminal ?? 'screen';
  if (mode === 'screen') return;
  let n = 0;
  const timer = setInterval(() => {
    n += 1;
    ws.send(JSON.stringify({ t: 'o', d: `\x1b[2m${String(n).padStart(6)}\x1b[0m  compiling src/module-${n % 97}.ts … ok\r\n` }));
  }, mode.streamMs);
  ws.onClose(() => clearInterval(timer));
}

export interface OpenOptions extends Backend {
  view?: View;
  /** The page opens with the token in its link, as bulbboard open does; false for a reload without it. */
  token?: boolean;
  /** Wait for the board (true), or only for the page to load (the failure states). */
  ready?: boolean;
  /** The page's query, such as ?modules=off. */
  search?: string;
  /** Another page of public/ than the board (loading.html, the Mac app's loading screen). */
  file?: 'loading.html';
}

/** Opens the page at NOW on the frozen clock, served by `backend`, and waits until it shows the view. */
export async function openPage(page: Page, options: OpenOptions = {}): Promise<void> {
  await page.clock.setFixedTime(NOW);
  const polled = { state: 0, offPage: [] as string[], modules: { tickets: new Map<string, string>(), approved: new Set<string>() } };
  const sent = { at: 0, sockets: 0 };
  terminalOutput.set(page, sent);
  requestsOffPage.set(page, polled.offPage);
  await page.route('**/*', (route) => answer(route, options, polled));
  await page.routeWebSocket(/\/api\/terminals\/[\w-]+\/socket$/, (ws) => terminal(ws, options, sent));
  const route = options.view ? `/${options.view}` : '';
  const hash = options.token === false ? (route ? `#${route}` : '') : `#${route ? `${route}&` : ''}token=${TOKEN}`;
  await page.goto(`${ORIGIN}/${options.file ?? ''}${options.search ?? ''}${options.file ? '' : hash}`);
  if (options.ready !== false && options.unreadable === undefined) {
    // The status screen closes once the first state is drawn.
    await expect(page.getByRole('dialog')).toHaveCount(0);
  }
  await settle(page);
}

/** Requests each page tried to make anywhere but Bulbboard's own origin (all aborted). */
const requestsOffPage = new WeakMap<Page, string[]>();

/** What `page` asked of anything but Bulbboard so far: nothing, from a page that keeps to itself. */
export const offPage = (page: Page): string[] => [...(requestsOffPage.get(page) ?? [])];

/** When each page's terminals were last sent a screen. */
const terminalOutput = new WeakMap<Page, { at: number; sockets: number }>();

/** How many terminal sockets `page` has opened so far. */
export const terminalSockets = (page: Page): number => terminalOutput.get(page)?.sockets ?? 0;
/** Terminals count as quiet this long after their last screen. */
const QUIET_MS = 250;

/**
 * Fonts loaded, the terminals' rows unchanged for five frames in a row (xterm draws on frames, after a
 * fit or new output), and two more frames drawn: what is measured or captured is what the person sees.
 */
export async function settle(page: Page): Promise<void> {
  // A screen drawn in answer to the page's last resize is on its way until the terminals are quiet.
  const sent = terminalOutput.get(page);
  if (sent && !(await page.evaluate(() => document.hidden))) {
    await expect.poll(() => Date.now() - sent.at, { message: 'terminal output to stop', intervals: [50], timeout: 10_000 }).toBeGreaterThan(QUIET_MS);
  }
  await page.evaluate(async () => {
    await document.fonts.ready;
    const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    const rows = () => [...document.querySelectorAll('.xterm-rows')].map((r) => `${r.textContent}|${r.closest('.xterm')?.querySelector('.xterm-viewport')?.scrollTop}`).join('\n');
    // Up to 300 frames (about five seconds); a terminal fed a stream never holds still.
    for (let same = 0, last = rows(), n = 0; same < 5 && n < 300; n++) {
      await frame();
      const now = rows();
      same = now === last ? same + 1 : 0;
      last = now;
    }
    await frame();
    await frame();
  });
}
