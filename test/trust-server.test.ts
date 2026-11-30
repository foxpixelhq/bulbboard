// Granting Claude Code folder trust through the server (src/actions/trust.ts): only a click on the page
// may grant it. The CLI (and so every session using it), a request that carries a session id even with
// the page's Origin, and a folder the page does not list are all refused, and ~/.claude.json stays as it was.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ActionContext } from '../src/actions/context.ts';
import { trustActions } from '../src/actions/trust.ts';
import { createServer } from '../src/server.ts';
import { type StateInputs, buildState } from '../src/state.ts';
import { type NeededFolder, TrustWatch } from '../src/trust.ts';
import { scratch, SERVER_MODULES } from './helpers.ts';

const TOKEN = 'test-token-0123456789';

async function setup(t: { after(fn: () => void): void }) {
  const home = realpathSync(scratch(t, 'trust-server'));
  const repo = path.join(home, 'Developer', 'app');
  mkdirSync(repo, { recursive: true });
  execFileSync('git', ['init', '-q', repo]);
  const outside = path.join(home, 'elsewhere');
  mkdirSync(outside);
  const file = path.join(home, '.claude.json');
  const before = `${JSON.stringify({ numStartups: 1, projects: {} }, null, 2)}\n`;
  writeFileSync(file, before, { mode: 0o600 });
  const folders: NeededFolder[] = [{ folder: repo, kind: 'repo', name: 'app', root: path.join(home, 'Developer') }];
  const trust = new TrustWatch({ file, home, backupDir: path.join(home, '.config', 'bulbboard', 'trust-backups'), folders: () => folders, grant: { verifyAfterMs: 5 } });
  const ctx = { trust, settings: { operator: () => 'Ada' } } as unknown as ActionContext;
  const server = createServer({
    token: TOKEN,
    publicDir: fileURLToPath(new URL('../public', import.meta.url)),
    ...SERVER_MODULES,
    getState: () => ({}) as never,
    getSessions: () => ({}) as never,
    operator: () => 'Ada',
    refresh: () => true,
    actions: trustActions(ctx),
    connectTerminal: () => false,
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const port = (server.address() as AddressInfo).port;
  const grant = async (body: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/actions/trust.grant`, {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as { ok?: boolean; code?: string; message?: string } };
  };
  return { home, repo, outside, file, before, trust, page: `http://127.0.0.1:${port}`, grant };
}

describe('trust.grant', () => {
  it("names the reviews folder for a review refused in a folder under it, so one Trust serves every later review", async (t) => {
    const home = realpathSync(scratch(t, 'trust-reviews'));
    const reviews = path.join(home, '.config', 'bulbboard', 'reviews');
    const one = path.join(reviews, 'r12-review');
    mkdirSync(one, { recursive: true });
    const file = path.join(home, '.claude.json');
    writeFileSync(file, '{"projects": {}}\n', { mode: 0o600 });
    const folders: NeededFolder[] = [{ folder: reviews, kind: 'reviews', name: 'Reviews', root: null }];
    // On the real clock: the refused starts are listed newest first by the order they came in, whether the
    // two calls below land in one millisecond or in two ('TrustWatch refused starts' pins both).
    const trust = new TrustWatch({ file, home, backupDir: path.join(home, 'b'), folders: () => folders, grant: { verifyAfterMs: 5 } });
    trust.refusedStart(one, 'review-r12');
    trust.refusedStart(path.join(home, '.config', 'bulbboard', 'reviews-other'), 'not-under');
    const refused = (await trust.view()).refused;
    assert.deepEqual(refused.map((r) => [r.folder, r.names]), [[path.join(home, '.config', 'bulbboard', 'reviews-other'), ['not-under']], [reviews, ['review-r12']]]);
    const granted = await trust.grant([reviews]);
    assert.equal(granted.ok, true, JSON.stringify(granted));
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).projects, { [reviews]: { hasTrustDialogAccepted: true } });
  });

  it('is refused to the CLI and so to every session using it', async (t) => {
    const s = await setup(t);
    const cli = await s.grant({ folder: s.repo });
    assert.equal(cli.status, 403);
    assert.equal(cli.body.code, 'page-only');
    const session = await s.grant({ folder: s.repo }, { 'x-bulbboard-session': 'abc-123' });
    assert.equal(session.status, 403);
    assert.equal(readFileSync(s.file, 'utf8'), s.before);
  });

  it("is refused to a session that sends the page's Origin with its session id", async (t) => {
    const s = await setup(t);
    const forged = await s.grant({ folder: s.repo }, { origin: s.page, 'x-bulbboard-session': 'abc-123' });
    assert.equal(forged.status, 403);
    assert.equal(forged.body.code, 'forbidden');
    assert.equal(readFileSync(s.file, 'utf8'), s.before);
  });

  it('refuses a folder the page does not list, so a repo or a session cannot name its own', async (t) => {
    const s = await setup(t);
    for (const folder of [s.outside, s.home, path.join(s.repo, '..'), '/']) {
      const res = await s.grant({ folder }, { origin: s.page });
      assert.equal(res.status, 404, folder);
      assert.match(res.body.message ?? '', /only the folders its page lists/);
    }
    for (const body of [{}, { folder: 'relative' }, { folders: [42] }, { folders: [] }]) {
      assert.equal((await s.grant(body, { origin: s.page })).status, 400, JSON.stringify(body));
    }
    assert.equal(readFileSync(s.file, 'utf8'), s.before);
  });

  it('bounds one request: at most 200 folders, each path under 4096 characters', async (t) => {
    const s = await setup(t);
    const page = { origin: s.page };
    const folders = (n: number) => Array.from({ length: n }, (_, i) => `/elsewhere/f${i}`);
    const long = (n: number) => `/${'a'.repeat(n - 1)}`;
    // Over the bound: refused as a bad request, before any folder is looked at.
    for (const body of [{ folders: folders(201) }, { folder: long(4096) }, { folders: [s.repo, long(4096)] }]) {
      const res = await s.grant(body, page);
      assert.equal(res.status, 400, JSON.stringify(body).slice(0, 60));
      assert.equal(res.body.code, 'invalid');
    }
    // At the bound: past the shape check, so the answer is the list's (not found), not a bad request.
    for (const body of [{ folders: folders(200) }, { folder: long(4095) }]) {
      const res = await s.grant(body, page);
      assert.equal(res.status, 404, JSON.stringify(body).slice(0, 60));
      assert.equal(res.body.code, 'not-found');
    }
    assert.equal(readFileSync(s.file, 'utf8'), s.before);
  });

  it('refuses a listed folder that leads to the home folder', async (t) => {
    const s = await setup(t);
    const link = path.join(s.home, 'Developer', 'evil');
    execFileSync('ln', ['-s', s.home, link]);
    const trust = new TrustWatch({ file: s.file, home: s.home, backupDir: path.join(s.home, 'b'), folders: () => [{ folder: link, kind: 'repo', name: 'evil', root: null }] });
    const granted = await trust.grant([link]);
    assert.equal(granted.ok, false);
    assert.match(!granted.ok ? granted.message : '', /home folder is never trusted/);
    assert.equal(readFileSync(s.file, 'utf8'), s.before);
  });

  it('trusts a listed folder for a click on the page, and only that entry changes', async (t) => {
    const s = await setup(t);
    const res = await s.grant({ folder: s.repo }, { origin: s.page });
    assert.equal(res.status, 200, res.body.message);
    const after = JSON.parse(readFileSync(s.file, 'utf8'));
    assert.deepEqual(after, { numStartups: 1, projects: { [s.repo]: { hasTrustDialogAccepted: true } } });
    const view = await s.trust.view();
    assert.deepEqual([view.folders[0]!.trusted, view.folders[0]!.by], [true, 'own']);
  });

  it('trusts a folder a start was refused in, which the page lists under Calls for you', async (t) => {
    const s = await setup(t);
    s.trust.refusedStart(s.outside, 'worker-1');
    const view = await s.trust.view();
    assert.deepEqual(view.refused.map((r) => [r.folder, r.names]), [[s.outside, ['worker-1']]]);
    const res = await s.grant({ folders: [s.outside] }, { origin: s.page });
    assert.equal(res.status, 200, res.body.message);
    assert.deepEqual((await s.trust.view()).refused, [], 'the Calls for you entry goes once the folder is trusted');
  });
});

describe('TrustWatch refused starts', () => {
  it('lists them newest first by the order they came in, also within one millisecond and for a folder refused again', async (t) => {
    const home = realpathSync(scratch(t, 'trust-order'));
    const [a, b, c] = ['a', 'b', 'c'].map((n) => path.join(home, n));
    for (const f of [a, b, c]) mkdirSync(f!);
    const file = path.join(home, '.claude.json');
    writeFileSync(file, '{"projects": {}}\n', { mode: 0o600 });
    // A clock that stands still: every refusal lands in the same millisecond, as back to back ones do.
    const trust = new TrustWatch({ file, home, backupDir: path.join(home, 'b'), folders: () => [], now: () => 1_000 });
    const order = async () => (await trust.view()).refused.map((r) => [path.basename(r.folder), r.names]);
    trust.refusedStart(a!, 'one');
    trust.refusedStart(b!, 'two');
    trust.refusedStart(c!, 'three');
    assert.deepEqual(await order(), [['c', ['three']], ['b', ['two']], ['a', ['one']]]);
    trust.refusedStart(a!, 'four');
    assert.deepEqual(await order(), [['a', ['one', 'four']], ['c', ['three']], ['b', ['two']]], 'a folder refused again moves to the top');
  });
});

describe('Calls for you for a start refused as untrusted', () => {
  it('names each folder and the sessions that could not start there, and only while refused starts are untrusted', async () => {
    const snap = <T>(data: T) => ({ data, updatedAt: 1, attemptedAt: 1, error: null, running: false });
    const trust = (refused: unknown[]) => ({ file: '/h/.claude.json', error: null, folders: [], refused });
    const inputs = (t: unknown) =>
      ({
        roots: [],
        repos: snap([]),
        hiddenRepos: [],
        sessions: snap({ sessions: [], skipped: 0 }),
        mcp: snap({ servers: [], unparsed: [] }),
        findings: snap(null),
        tokensSource: snap(null),
        packages: {} as never,
        orchestratorDir: '/h/.config/bulbboard/orchestrator',
        terminals: [],
        fleet: { maxBackground: 4, busy: false },
        limits: { fiveHour: null, sevenDay: null, readAt: null },
        pause: { paused: false, window: null, usedPercent: null, resetsAt: null, resumed: false },
        settings: { values: { pauseAtFiveHour: 90, pauseAtWeek: 90 }, restartNeeded: [], specs: [] },
        setup: null,
        checkup: null,
        tokens: null,
        guardrails: { file: '', max: 40, items: [] },
        operator: 'Ada',
        trust: t,
      }) as unknown as StateInputs;
    const ft = { folder: '/code/new', real: '/code/new', key: '/code/new', trusted: false, by: null, from: null, refused: null };
    const state = buildState(inputs(trust([{ folder: '/code/new', names: ['new-1'], at: 5, trust: ft }])));
    assert.deepEqual(
      state.needsYou.filter((n) => n.kind === 'untrusted'),
      [{ kind: 'untrusted', folders: [{ folder: '/code/new', names: ['new-1'], at: 5, trust: ft }], weight: 'blocking' }],
    );
    assert.equal(state.trust?.file, '/h/.claude.json');
    assert.deepEqual(buildState(inputs(trust([]))).needsYou.filter((n) => n.kind === 'untrusted'), []);
    assert.equal(buildState(inputs(undefined)).trust, null);
  });
});
