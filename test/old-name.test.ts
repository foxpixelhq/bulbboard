// The name before the rename: Switchboard is Bulbboard now, and nothing recognises the old one any more.
// It is written nowhere but where ALLOWED lists, and the gate below fails on any other `switchboard`, in
// any case, in a file of the repo or in its path (a GitHub link to the old repository included). Every
// home here is a scratch folder; nothing reads or writes the real ~/.config or ~/.claude.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import { CLI } from '../src/brand.ts';
import { type Caller, createServer, helloProof } from '../src/server.ts';
import type { DashboardState } from '../src/state.ts';
import { noSessions, scratch, SERVER_MODULES } from './helpers.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
/** The old repository's owner and the old name, written in parts: this file is in the tree the gate reads, and a link to it may not appear whole. */
const OLD_OWNER = ['dawid', 'flo'].join('');
const OLD = ['switch', 'board'].join('');

/** Where the old name may still be written, and why. `lines`: only lines that match it; else the whole file. */
interface Allowed {
  files: string[];
  why: string;
  lines?: RegExp;
}

const ALLOWED: Allowed[] = [
  {
    files: ['test/old-name.test.ts'],
    why: 'this gate, which names the word it keeps out',
  },
];

/** Every `path:line: text` in `files` (path to its text) that names the old name outside ALLOWED. */
export function oldNameHits(files: Map<string, string>, allowed: Allowed[] = ALLOWED): string[] {
  const hits: string[] = [];
  for (const [file, text] of files) {
    const rules = allowed.filter((a) => a.files.includes(file));
    if (/switchboard/i.test(file) && rules.length === 0) hits.push(`${file}: the path`);
    if (rules.some((a) => !a.lines)) continue;
    text.split('\n').forEach((line, i) => {
      if (!/switchboard/i.test(line)) return;
      if (rules.some((a) => a.lines!.test(line))) return;
      hits.push(`${file}:${i + 1}: ${line.trim().slice(0, 120)}`);
    });
  }
  return hits;
}

/** The repo's text files as git sees them (also new ones not yet added), path to text. Images are left out. */
function repoFiles(): Map<string, string> {
  const listed = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { cwd: ROOT, maxBuffer: 64 * 1024 * 1024 })
    .toString()
    .split('\0')
    .filter(Boolean);
  const files = new Map<string, string>();
  for (const file of listed) {
    const full = path.join(ROOT, file);
    if (!existsSync(full)) continue; // deleted in the working tree, not yet in the index
    const bytes = readFileSync(full);
    if (bytes.includes(0)) continue;
    files.set(file, bytes.toString('utf8'));
  }
  return files;
}

describe('the old name: the gate', () => {
  const files = repoFiles();

  it('names it nowhere but in the places ALLOWED lists', () => {
    assert.deepEqual(oldNameHits(files), [], 'say Bulbboard, and link foxpixelhq/bulbboard; an exception goes in ALLOWED, with why');
  });

  it('is red for one inserted Switchboard, in a file of its own or beside an allowed line, and for a link to the old repository', () => {
    const readme = files.get('README.md')!;
    assert.deepEqual(oldNameHits(new Map([['README.md', `${readme}\nSwitchboard\n`]])), [`README.md:${readme.split('\n').length + 1}: Switchboard`]);
    const brand = files.get('src/brand.ts')!;
    assert.equal(oldNameHits(new Map([['src/brand.ts', `${brand}\nexport const OLD = 'switchboard';\n`]])).length, 1, 'an allowed file allows only its lines');
    assert.deepEqual(oldNameHits(new Map([['src/switchboard.ts', '']])), ['src/switchboard.ts: the path']);
    const repo = `https://github.com/${OLD_OWNER}/pixel-${OLD}#readme`;
    const page = `https://${OLD_OWNER}.github.io/pixel-${OLD}/`;
    assert.deepEqual(oldNameHits(new Map([['docs/a.md', repo]])), [`docs/a.md:1: ${repo}`], 'no link to the old repository');
    assert.deepEqual(oldNameHits(new Map([['docs/a.md', page]])), [`docs/a.md:1: ${page}`], 'nor to its page');
  });

  it('lists only what is there, and says why for each', () => {
    for (const entry of ALLOWED) {
      assert.ok(entry.why.length > 30, `${entry.files.join(', ')}: says why`);
      for (const file of entry.files) {
        const text = files.get(file);
        assert.ok(text !== undefined, `${file} is in the repo`);
        const named = text.split('\n').some((line) => /switchboard/i.test(line) && (!entry.lines || entry.lines.test(line)));
        assert.ok(named, `${file} still names the old name, else it leaves ALLOWED`);
      }
    }
  });
});

describe('the old name: not recognised on the wire', () => {
  const TOKEN = 'old-name-wire-token-0123456789';
  const callers: Array<Caller | null> = [];
  const server = createServer({
    token: TOKEN,
    publicDir: fileURLToPath(new URL('../public', import.meta.url)),
    ...SERVER_MODULES,
    getState: () => ({ generatedAt: 1, repos: [] }) as unknown as DashboardState,
    getSessions: () => noSessions(),
    getMenuBar: () => ({ lamp: 'busy', badge: '' }),
    operator: () => 'Ada',
    refresh: () => true,
    actions: {
      'probe.caller': {
        run: async (_body, caller) => {
          callers.push(caller);
          return { status: 200, body: { ok: true, message: 'ok' } };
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

  const get = (pathname: string, headers: Record<string, string> = {}, method = 'GET'): Promise<{ status: number; body: string }> =>
    new Promise((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, method, path: pathname, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (c: string) => (text += c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: text }));
      });
      req.on('error', reject);
      req.end(method === 'POST' ? '{}' : undefined);
    });

  it('a terminal socket takes the subprotocol of the name only', async () => {
    const open = (protocols: string[]): Promise<string> =>
      new Promise((resolve) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/api/terminals/term-1/socket`, protocols, { origin: `http://127.0.0.1:${port}` });
        let chosen = '';
        ws.on('open', () => (chosen = ws.protocol));
        ws.on('unexpected-response', (_req, res) => resolve(`refused ${res.statusCode}`));
        ws.on('close', (code) => resolve(`${chosen} closed ${code}`));
        ws.on('error', () => resolve('error'));
      });
    assert.equal(await open([CLI, `t.${TOKEN}`]), `${CLI} closed 4404`, 'accepted, then told there is no such terminal');
    assert.equal(await open(['other', `t.${TOKEN}`]), 'refused 401');
    assert.equal(await open([`t.${TOKEN}`]), 'refused 401', 'the token alone is not enough');
  });

  it('a CLI call names its session in X-Bulbboard-Session, and no other session header names it', async () => {
    const auth = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' };
    callers.length = 0;
    await get('/api/actions/probe.caller', { ...auth, [`x-${CLI}-session`]: 'new-1' }, 'POST');
    await get('/api/actions/probe.caller', { ...auth, 'x-other-session': 'other-1' }, 'POST');
    await get('/api/actions/probe.caller', auth, 'POST');
    assert.deepEqual(
      // The session the request names, under the one header; this server has no proof, so none counts as proved.
      callers.map((c) => [c?.claim?.id ?? null, c?.sessionId]),
      [['new-1', null], [null, null], [null, null]],
    );
  });

  it('/api/hello proves the token under the name the client asks for, and answers 400 to a client that names none or another', async () => {
    const nonce = 'cd'.repeat(16);
    const proof = async (query: string) => JSON.parse((await get(`/api/hello?nonce=${nonce}${query}`)).body).proof as string;
    const byHand = (label: string) => createHmac('sha256', TOKEN).update(`${label}-hello:${port}:${nonce}`).digest('hex');
    assert.equal(await proof(`&name=${CLI}`), byHand(CLI));
    assert.equal(await proof(`&name=${CLI}`), helloProof(TOKEN, port, nonce, CLI));
    assert.equal((await get(`/api/hello?nonce=${nonce}`)).status, 400, 'without a name');
    assert.equal((await get(`/api/hello?nonce=${nonce}&name=other`)).status, 400);
  });
});

describe('the old name: the CLI', () => {
  it('names its session in X-Bulbboard-Session only', async (t) => {
    const seen: Record<string, string | string[] | undefined>[] = [];
    const server = createHttpServer((req, res) => {
      seen.push(req.headers);
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ sessions: [] }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const home = scratch(t, 'old-name-header');
    try {
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const env = { PATH: process.env.PATH ?? '', HOME: home, BULBBOARD_HOME: home, BULBBOARD_URL: url, BULBBOARD_TOKEN: 'tok', CLAUDE_CODE_SESSION_ID: 'sess-1' };
      await new Promise<void>((resolve) => execFile(process.execPath, [path.join(ROOT, 'bin', `${CLI}.mjs`), 'sessions'], { env, timeout: 30_000 }, () => resolve()));
      assert.ok(seen.length > 0, 'the CLI called the server');
      for (const headers of seen) {
        assert.equal(headers[`x-${CLI}-session`], 'sess-1');
        assert.deepEqual(
          Object.keys(headers).filter((name) => /^x-.+-session$/.test(name)),
          [`x-${CLI}-session`],
          'no session header under another name',
        );
      }
    } finally {
      server.close();
    }
  });

  it('reads the data folder and the variables of its own name only', async (t) => {
    const home = scratch(t, 'old-name-env');
    mkdirSync(path.join(home, '.config', 'bulbboard'), { recursive: true });
    writeFileSync(path.join(home, '.config', 'bulbboard', 'token'), 'tok-0123456789abcdefghij\n');
    const run = (env: Record<string, string>) =>
      new Promise<string>((resolve) => execFile(process.execPath, [path.join(ROOT, 'bin', `${CLI}.mjs`), 'url'], { env: { PATH: process.env.PATH ?? '', HOME: home, ...env }, timeout: 30_000 }, (_err, stdout, stderr) => resolve(`${stdout}${stderr}`)));
    assert.match(await run({ BULBBOARD_PORT: '4999' }), /^http:\/\/127\.0\.0\.1:4999\//, 'the variable of the name is read');
    assert.match(await run({ OTHER_PORT: '4999' }), /^http:\/\/127\.0\.0\.1:4747\//, 'one of another prefix is not');
  });
});

describe('the old name: a module (docs/modules.md)', () => {
  it('gets its API as the setup argument, so the name it gives it does not matter: the page sets no global under the name', () => {
    assert.match(readFileSync(path.join(ROOT, 'docs', 'modules.md'), 'utf8'), /not a global \(there is no `window\.bulbboard`\)/);
    const global = new RegExp(String.raw`\b(?:window|globalThis|self)\s*(?:\.\s*|\[\s*['"\x60])${CLI}\b`);
    const pages = readdirSync(path.join(ROOT, 'public'), { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.js'));
    assert.ok(pages.includes('modules.js'));
    for (const file of pages) assert.doesNotMatch(readFileSync(path.join(ROOT, 'public', file), 'utf8'), global, file);
  });
});
