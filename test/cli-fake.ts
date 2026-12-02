// The fake Bulbboard server the CLI tests (cli*.test.ts) talk to: bin/bulbboard.mjs runs as a real process
// against it, and what it answers is what a test puts in `fake`. Each cli*.test.ts file starts its own.
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { type IncomingMessage, type ServerResponse, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './helpers.ts';

const CLI = fileURLToPath(new URL('../bin/bulbboard.mjs', import.meta.url));
export const readFixture = (name: string) => readFile(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

export interface FakeSession {
  name: string;
  id: string;
  activity: string;
  live: boolean;
  kind: string;
  startedAt: number | null;
  repo: string;
  contextTokens: number | null;
  usage?: { newTokens: number; model: string | null; context: number | null; today: number; signals: string[] } | null;
  waitingOn?: string | null;
  waitingFor?: string | null;
  fresh?: boolean;
  asked?: boolean;
  askedTo?: 'orchestrator' | 'person' | null;
  limit?: { text: string; resetsAt: number | null } | null;
  apiError?: string | null;
  inBackground?: string | null;
  agents?: number;
  shells?: number;
  workWords?: string;
  where?: string | null;
  whereBlock?: string | null;
  queued?: { since: number; why: string; kind: string } | null;
  endedAtLimit?: { window: string; usedPercent: number; resetsAt: number } | null;
}

/**
 * What the fake server answers, and what a test sets for it. One object, so a test file can assign to it
 * (an imported `let` cannot be assigned); beforeEach in each file puts every field back (resetFake).
 */
export const fake = {
  /** Each GET /api/sessions returns the next list in `script`; the last one repeats. */
  script: [] as FakeSession[][],
  /** What GET /api/sessions says besides the list: the room for new sessions and the starts the queue gave up on. */
  room: undefined as Record<string, unknown> | undefined,
  queueFailed: [] as Array<Record<string, unknown>>,
  /** Why the server cannot read sessions (GET /api/sessions `problem`); null when it can. */
  problem: null as string | null,
  /** How many GET /api/sessions answer as a server that has not read the session list yet (`listed: false`, no sessions). */
  unreadRounds: 0,
  /** How late each of the next GET /api/sessions answers comes, in ms: a server (or a lsof) slow under load. */
  lateAnswers: [] as number[],
  /** What GET /api/state answers. */
  state: {} as Record<string, unknown>,
  /** What tasks.details answers: the hidden details of any task, or none. */
  taskDetailsText: null as string | null,
  /** While set, tasks.details is refused with this status (403: a worker; 409: busy). */
  taskDetailsFailure: null as { status: number; message: string } | null,
  /** While set, every ideas.* action from inside a session is refused with this message (403: the server's answer to a worker session). */
  ideasRefusal: null as string | null,
  /** Where the fake server listens, once startFake has run. */
  url: '',
};
/** Sessions the fake server takes `sessions.send` for; it refuses every other. */
export const accepting = new Set<string>();
export const posted: Array<{ path: string; body: unknown; headers: IncomingMessage['headers'] }> = [];

const server = createServer((req, res) => {
  let text = '';
  req.on('data', (c) => (text += c));
  req.on('end', () => {
    if (req.headers.authorization !== 'Bearer t0k') {
      res.writeHead(401).end('{}');
      return;
    }
    res.setHeader('Content-Type', 'application/json');
    const late = req.url === '/api/sessions' ? (fake.lateAnswers.shift() ?? 0) : 0;
    if (late > 0) {
      setTimeout(() => answer(req, res, text), late);
      return;
    }
    answer(req, res, text);
  });
});

function answer(req: IncomingMessage, res: ServerResponse, text: string): void {
  if (req.url === '/api/sessions' && fake.unreadRounds > 0) {
    fake.unreadRounds--;
    res.end(JSON.stringify({ sessions: [], listed: false, room: fake.room, queueFailed: fake.queueFailed, problem: fake.problem }));
    return;
  }
  if (req.url === '/api/sessions') {
    const sessions = fake.script.length > 1 ? fake.script.shift()! : (fake.script[0] ?? []);
    res.end(JSON.stringify({ sessions, room: fake.room, queueFailed: fake.queueFailed, problem: fake.problem }));
    return;
  }
  if (req.url === '/api/state') {
    res.end(JSON.stringify(fake.state));
    return;
  }
  if (req.url === '/api/commands') {
    // A module's own words, with terminal control sequences in them: the CLI prints none of their control characters.
    res.end(JSON.stringify({ commands: [{ module: 'tally', verb: 'add', usage: '<text>  count one more item\u001b[8m', pageOnly: false }, { module: 'tally', verb: 'clear', usage: null, pageOnly: true }] }));
    return;
  }
  posted.push({ path: req.url ?? '', body: JSON.parse(text || '{}'), headers: req.headers });
  if (req.url === '/api/actions/tally.add') {
    res.end(JSON.stringify({ ok: true, message: 'Counted.\u001b]52;c;cGF3bmVk\u0007', lines: ['milk\u001b[2J\r', 'eggs\u202e'] }));
    return;
  }
  if (req.url === '/api/actions/reviews.start') {
    res.end(
      JSON.stringify({
        ok: true,
        message: 'Review 2026-11-10-feature started as review-feature: Staff engineer on sonnet.',
        id: '2026-11-10-feature',
        name: 'review-feature',
        details: ['The report will be at /h/reviews/2026-11-10-feature/report.md.'],
      }),
    );
    return;
  }
  if (req.url === '/api/actions/tasks.details') {
    if (fake.taskDetailsFailure) {
      res.writeHead(fake.taskDetailsFailure.status).end(JSON.stringify({ ok: false, message: fake.taskDetailsFailure.message }));
      return;
    }
    res.end(JSON.stringify({ ok: true, message: 'Details of t1.', details: fake.taskDetailsText }));
    return;
  }
  if (req.url?.startsWith('/api/actions/ideas.') && fake.ideasRefusal && req.headers['x-bulbboard-session']) {
    res.writeHead(403).end(JSON.stringify({ ok: false, code: 'forbidden', message: fake.ideasRefusal }));
    return;
  }
  if (req.url === '/api/actions/anchor.get') {
    res.end(JSON.stringify({ ok: true, message: 'Anchor.', text: 'THE ANCHOR\nDecisions in force (1)' }));
    return;
  }
  if (req.url === '/api/actions/sessions.read') {
    res.end(JSON.stringify({ ok: true, message: 'worker, idle.', text: '⏺ done\n❯' }));
    return;
  }
  if (req.url === '/api/actions/sessions.send' && accepting.has((posted.at(-1)?.body as { session?: string }).session ?? '')) {
    res.end(JSON.stringify({ ok: true, message: 'Sent.' }));
    return;
  }
  if (req.url === '/api/actions/sessions.send') {
    res.writeHead(409).end(JSON.stringify({ ok: false, code: 'busy', message: 'worker is working. Send it when it is idle.' }));
    return;
  }
  if (req.url === '/api/actions/agents.matrix') {
    res.end(JSON.stringify(matrixAnswer));
    return;
  }
  res.end(JSON.stringify({ ok: true, message: 'Started worker in the background.', id: 'abcd1234', name: 'app-1' }));
}

/** What agents.matrix answers: a small matrix by hand. */
const matrixColumns = [
  { id: 'orchestrator', label: 'Orchestrator', kind: 'orchestrator' },
  { id: '/h/app', label: 'app', kind: 'repo' },
];
const matrixRow = (name: string, origin: string, cells: Array<{ uses: number; available: boolean }>, extra: Record<string, unknown> = {}) => ({
  name,
  description: `${name} does things.`,
  origin,
  origins: [origin],
  model: null,
  tools: null,
  total: cells.reduce((sum, c) => sum + c.uses, 0),
  elsewhere: 0,
  lastUsed: null,
  cells,
  ...extra,
});
export const matrixAnswer = {
  ok: true,
  message: 'Read.',
  agents: {
    kind: 'agents',
    columns: matrixColumns,
    rows: [
      matrixRow('Explore', 'built in', [{ uses: 3, available: true }, { uses: 0, available: true }], { lastUsed: Date.now() - 2 * 86_400_000, model: 'haiku', tools: 'Read' }),
      matrixRow('council', 'project app', [{ uses: 0, available: false }, { uses: 0, available: true }]),
    ],
  },
  skills: { kind: 'skills', columns: matrixColumns, rows: [matrixRow('bulbboard-park-finding', 'user', [{ uses: 0, available: true }, { uses: 5, available: true }])] },
  scan: { files: 4, filesRead: 1, bytesRead: 2_000_000, windowDays: 30, ms: 12 },
};

/** Starts the fake server; a test file calls it in its own `before`. */
export async function startFake(): Promise<void> {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  fake.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
export const stopFake = (): void => void server.close();

/** Puts back what a test set, so none depends on another's order or leftovers; a test file calls it in its own `beforeEach`. */
export function resetFake(): void {
  fake.script = [];
  fake.room = undefined;
  fake.queueFailed = [];
  fake.problem = null;
  fake.unreadRounds = 0;
  fake.lateAnswers = [];
  fake.state = {};
  fake.taskDetailsText = null;
  fake.taskDetailsFailure = null;
  fake.ideasRefusal = null;
  accepting.clear();
  posted.length = 0;
}

/** The home of the CLI tests, made once per file: what `bulbboard open` builds or writes lands there, never in yours. */
let testHome: string | null = null;

/**
 * The environment the CLI runs with: the fake server, and a HOME and a data folder of the tests' own unless a
 * test names others, and no Xcode tools. A HOME or data folder in the real home is refused before anything runs: a command that
 * writes under homedir() (open builds ~/Applications/Bulbboard.app) would act on the machine of the person running the tests.
 */
export function cliEnv(env: Record<string, string> = {}): Record<string, string> {
  const home = (testHome ??= scratch(null, 'cli-home'));
  // A developer folder without the tools: macOS's swiftc stand-in then counts as no compiler (src/macApp.ts toolsProblem),
  // so no CLI test builds or opens the Mac app.
  const merged: Record<string, string> = { PATH: process.env.PATH ?? '', BULBBOARD_URL: fake.url, BULBBOARD_TOKEN: 't0k', BULBBOARD_POLL_SECONDS: '0', HOME: home, DEVELOPER_DIR: path.join(home, 'no-developer-tools'), ...env };
  merged.BULBBOARD_HOME ??= path.join(merged.HOME!, '.config', 'bulbboard');
  const real = path.resolve(homedir());
  for (const name of ['HOME', 'BULBBOARD_HOME'] as const) {
    const dir = path.resolve(merged[name] || real);
    if (dir === real || dir.startsWith(`${real}${path.sep}`)) throw new Error(`A CLI test may not run with ${name} in the real home (${dir}): give it a scratch folder.`);
  }
  return merged;
}

/** Runs the CLI; one that has not exited after 30 s is stopped and fails the test, instead of holding the run. */
export function cli(args: string[], env: Record<string, string> = {}, cwd?: string): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    // A real home is refused as a rejection, before anything runs.
    const full = cliEnv(env);
    execFile(
      process.execPath,
      [CLI, ...args],
      { cwd, timeout: 30_000, env: full },
      (err, stdout, stderr) => {
        if (err?.killed) return reject(new Error(`bulbboard ${args.join(' ')} did not exit within 30 s; it printed: ${stdout}${stderr}`.trim()));
        resolve({ code: err ? Number(err.code) : 0, stdout, stderr });
      },
    );
  });
}

export const session = (extra: Partial<FakeSession>): FakeSession => ({
  name: 'worker',
  id: 'aaaa1111',
  activity: 'idle',
  live: true,
  kind: 'background',
  startedAt: 1,
  repo: 'app',
  contextTokens: 120_400,
  ...extra,
});

/**
 * A port nothing listens on, ever: tcpmux, below the ports the system hands out. A port found free with
 * listen(0) and closed again could be taken by a parallel test file (all of them run as you) before the CLI
 * looks at it.
 */
export const NOTHING_LISTENS = 1;
