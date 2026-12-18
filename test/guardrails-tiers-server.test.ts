// Who may change a guardrail's tier, and what the server says about tiers, through the real server
// (src/main.ts) on a free port against a scratch home, with a fake claude that lists agents.json: one
// ordinary session, the orchestrator, and the page (the Origin header). Nothing of the real home is read.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { type ChildProcess, execFile } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { request } from 'node:http';
import path from 'node:path';
import { ORCHESTRATOR_NAME } from '../src/orchestrator.ts';
import { type Guardrail, GuardrailStore, MAX_AUTO_PER_DAY, MAX_GLOBAL, repoGuardrailsBlock } from '../src/guardrails.ts';
import { guardrailActions } from '../src/actions/guardrails.ts';
import { SessionRelays, scratch, startBulbboard } from './helpers.ts';

const CLI = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'bin', 'bulbboard.mjs');

describe('guardrail tiers in the running server', () => {
  const TOKEN = 'test-token-0123456789';
  const home = scratch(null, 'guardrails-tiers');
  const appDir = path.join(home, '.config', 'bulbboard');
  const repo = path.join(home, 'code', 'app');
  let port = 0;
  let server: ChildProcess | null = null;

  // Each session's claude process is a process of its own, which the server proves the session by.
  const relays = new SessionRelays();
  const live = (sessionId: string, name: string, cwd: string, kind = 'interactive') => ({ id: `ab${sessionId.length}`, cwd, kind, sessionId, name, status: 'idle', state: 'idle', ...relays.of(sessionId) });
  // A worker may carry any name, the orchestrator's display name too: only the folder makes the orchestrator.
  const agents = [live('worker-sid', 'worker', repo), { ...live('orch-sid', ORCHESTRATOR_NAME, path.join(appDir, 'orchestrator'), 'background'), id: 'aa000001' }, live('named-sid', 'the orchestrator', repo, 'background')];

  before(async () => {
    mkdirSync(path.join(repo, '.git'), { recursive: true }); // a repo the scan finds
    const bin = path.join(home, 'bin');
    mkdirSync(bin);
    mkdirSync(appDir, { recursive: true });
    writeFileSync(path.join(appDir, 'settings.json'), JSON.stringify({ adaptToMac: 'off' }));
    writeFileSync(path.join(home, 'agents.json'), JSON.stringify(agents));
    writeFileSync(path.join(home, 'fake-claude.mjs'), `import { readFileSync } from 'node:fs';\nif (process.argv[2] === 'agents') console.log(readFileSync(${JSON.stringify(path.join(home, 'agents.json'))}, 'utf8'));\n`);
    writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(path.join(home, 'fake-claude.mjs'))} "$@"\n`);
    chmodSync(path.join(bin, 'claude'), 0o755);
    const started = await startBulbboard({ PATH: `${bin}:/usr/bin:/bin`, HOME: home, BULBBOARD_HOME: appDir, BULBBOARD_TOKEN: TOKEN, BULBBOARD_ROOTS: path.join(home, 'code'), BULBBOARD_OPERATOR: 'Ada' });
    server = started.child;
    port = started.port;
    // The server knows who asks once it has read the session list.
    for (let tries = 0; tries < 100; tries++) {
      await call('POST', '/api/refresh', { source: 'sessions' });
      const { body } = await call('GET', '/api/sessions', undefined);
      if ((body.sessions as unknown[]).length >= agents.length) break;
      await new Promise((r) => setTimeout(r, 100));
    }
  });

  after(async () => {
    relays.close();
    if (server && server.exitCode === null) {
      const exited = new Promise((resolve) => server!.on('exit', resolve));
      server.kill('SIGTERM');
      await exited;
    }
    await rm(home, { recursive: true, force: true });
  });

  type From = { session?: string; page?: boolean };
  function call(method: string, route: string, body: unknown, from: From = {}) {
    // A call that names a session comes from that session's own process, as the CLI in it does.
    if (from.session) {
      const headers = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json', 'x-bulbboard-session': from.session };
      return relays.json(from.session, { port, method, path: route, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    }
    return new Promise<{ status: number; body: Record<string, unknown> }>((resolve, reject) => {
      const req = request(
        {
          host: '127.0.0.1',
          port,
          method,
          path: route,
          headers: {
            authorization: `Bearer ${TOKEN}`,
            'content-type': 'application/json',
            ...(from.session ? { 'x-bulbboard-session': from.session } : {}),
            ...(from.page ? { origin: `http://127.0.0.1:${port}` } : {}),
          },
        },
        (res) => {
          let data = '';
          res.setEncoding('utf8');
          res.on('data', (chunk: string) => (data += chunk));
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body: JSON.parse(data) as Record<string, unknown> }));
        },
      );
      req.on('error', reject);
      req.end(body === undefined ? undefined : JSON.stringify(body));
    });
  }
  const act = (name: string, body: Record<string, unknown>, from: From) => call('POST', `/api/actions/${name}`, body, from);
  const WORKER: From = { session: 'worker-sid' };
  const ORCH: From = { session: 'orch-sid' };
  const PAGE: From = { page: true };
  const items = async () => ((await call('GET', '/api/state', undefined, PAGE)).body.guardrails as { items: Array<{ id: string; promotedBy?: string | null; promoted: boolean; proposedGlobal: boolean; recurred: number; approved: boolean }>; max: number; suggestRetire?: string | null });

  it('scans the repo the tests name before it counts them', async () => {
    for (let tries = 0; tries < 100; tries++) {
      await call('POST', '/api/refresh', { source: 'repos' });
      const state = (await call('GET', '/api/state', undefined, PAGE)).body as { repos?: Array<{ name: string }> };
      if ((state.repos ?? []).some((r) => r.name === 'app')) return;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.fail('the repo was never scanned');
  });

  it('lands a session’s --global guardrail repo-only with the flag, until the person makes it global on the page', async () => {
    const proposed = await act('guardrails.add', { mistake: 'Summed prices as floats', rule: 'Add money with the Money helpers', repo: 'app', global: true }, WORKER);
    assert.equal(proposed.status, 200, JSON.stringify(proposed.body));
    assert.match(String(proposed.body.message), /proposed as global.*stays in app until Ada makes it global on the Bulbboard page/s);
    const id = String(proposed.body.id);
    assert.equal((await act('guardrails.approve', { id }, PAGE)).status, 200, 'Ada approves it on the page, as before');
    const [guardrail] = (await items()).items.filter((l) => l.id === id);
    assert.deepEqual({ promoted: guardrail!.promoted, proposedGlobal: guardrail!.proposedGlobal, approved: guardrail!.approved }, { promoted: false, proposedGlobal: true, approved: true });
  });

  it('refuses a repo no scanned repo has, with the closest names, and saves nothing', async () => {
    const before = (await items()).items.length;
    for (const from of [WORKER, PAGE]) {
      const refused = await act('guardrails.add', { mistake: 'Typo', rule: 'A rule for a repo that is not there', repo: 'ap' }, from);
      assert.equal(refused.status, 400, JSON.stringify(refused.body));
      assert.match(String(refused.body.message), /No repo called ap\./);
      assert.match(String(refused.body.message), /Did you mean: app\?/);
      assert.match(String(refused.body.message), /Without --repo|every repo/);
    }
    assert.equal((await items()).items.length, before, 'nothing was saved');
  });

  it('refuses it from the command line with the same message and a non-zero exit', async () => {
    const cli = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'bin', 'bulbboard.mjs');
    const run = await new Promise<{ code: number; stderr: string }>((resolve) =>
      execFile(process.execPath, [cli, 'guardrail', 'Typo', '--rule', 'A rule from the command line', '--repo', 'ap'], { timeout: 30_000, env: { PATH: process.env.PATH ?? '', HOME: home, BULBBOARD_URL: `http://127.0.0.1:${port}`, BULBBOARD_TOKEN: TOKEN } }, (err, _out, stderr) => resolve({ code: err ? Number(err.code) : 0, stderr })),
    );
    assert.notEqual(run.code, 0);
    assert.match(run.stderr, /No repo called ap\..*Did you mean: app\?/s);
  });

  it('lets only the page make a guardrail global, the orchestrator and the page take it back; a session is refused and told the person does it', async () => {
    const id = (await items()).items[0]!.id;
    const pageOnly = /^Only Ada can make a guardrail global, from the Bulbboard page\./;
    for (const from of [WORKER, ORCH]) {
      const refused = await act('guardrails.promote', { id: id! }, from);
      assert.deepEqual([refused.status, refused.body.code], [403, 'page-only'], JSON.stringify(refused.body));
      assert.match(String(refused.body.message), pageOnly);
    }
    // The orchestrator's own CLI, from its own process, as its brief no longer offers it: the same words.
    const cli = await relays.run('orch-sid', process.execPath, [CLI, 'guardrails', 'promote', id!], { PATH: process.env.PATH ?? '', HOME: home, BULBBOARD_HOME: appDir, BULBBOARD_URL: `http://127.0.0.1:${port}`, BULBBOARD_TOKEN: TOKEN, CLAUDE_CODE_SESSION_ID: 'orch-sid' });
    assert.notEqual(cli.code, 0);
    assert.match(cli.stderr, /Only Ada can make a guardrail global, from the Bulbboard page\./);
    const demote = await act('guardrails.demote', { id: id! }, WORKER);
    assert.deepEqual([demote.status, demote.body.code], [403, 'forbidden']);
    assert.match(String(demote.body.message), /Only Ada or the orchestrator can take a guardrail back to its repo\./);
    assert.deepEqual([(await items()).items[0]!.promoted, (await items()).items[0]!.proposedGlobal], [false, true], 'still repo-only, still asking');
    // The person's own promotion: global, still approved, by Ada; the orchestrator may take it back, and the page forth again.
    const promoted = await act('guardrails.promote', { id: id! }, PAGE);
    assert.equal(promoted.status, 200, JSON.stringify(promoted.body));
    assert.match(String(promoted.body.message), /is global now\. Every new session gets it\./);
    const after = (await items()).items[0]!;
    assert.deepEqual([after.promoted, after.proposedGlobal, after.approved, after.promotedBy], [true, false, true, 'Ada']);
    assert.equal((await act('guardrails.demote', { id: id! }, ORCH)).status, 200, 'the orchestrator takes it back');
    assert.equal((await items()).items[0]!.promoted, false);
    assert.equal((await act('guardrails.promote', { id: id! }, PAGE)).status, 200, 'and the page forth');
    assert.equal((await items()).items[0]!.promoted, true);
  });

  it('counts a similar proposal as a recurrence and says so', async () => {
    const id = (await items()).items[0]!.id;
    const again = await act('guardrails.add', { mistake: 'Floats again', rule: 'With money, use the Money helpers to add', repo: 'app' }, WORKER);
    assert.equal(again.status, 200, JSON.stringify(again.body));
    assert.match(String(again.body.message), new RegExp(`already ${id}.*came back 1 time`, 's'));
    assert.equal(again.body.id, id);
    assert.equal((await items()).items.length, 1);
    assert.equal((await items()).items[0]!.recurred, 1);
  });

  it('suggests a guardrail to retire at the cap, and refuses one more without removing anything', async () => {
    assert.equal((await items()).suggestRetire ?? null, null, 'no suggestion below the cap');
    for (let i = 1; i < MAX_GLOBAL; i++) {
      const added = await act('guardrails.add', { mistake: `m${i}`, rule: `unique${i}a unique${i}b unique${i}c unique${i}d` }, PAGE);
      assert.equal(added.status, 200, JSON.stringify(added.body));
    }
    const state = await items();
    assert.equal(state.max, MAX_GLOBAL);
    assert.equal(state.items.length, MAX_GLOBAL);
    const weakest = state.items.find((l) => l.id === state.suggestRetire);
    assert.ok(weakest, 'a guardrail is proposed for retiring');
    assert.equal(weakest!.recurred, 0, 'never the one that came back');
    const refused = await act('guardrails.add', { mistake: 'm', rule: 'something entirely different here' }, PAGE);
    assert.equal(refused.status, 400, JSON.stringify(refused.body));
    assert.match(String(refused.body.message), /Retire one first/);
    assert.equal((await items()).items.length, MAX_GLOBAL, 'nothing was added or removed');
    assert.equal((await act('guardrails.retire', { id: state.suggestRetire! }, PAGE)).status, 200, 'Ada retires it');
    assert.equal((await items()).suggestRetire ?? null, null, 'room again');
  });

  it('treats a worker that names the orchestrator’s session as the worker it is, in every guardrail action', async () => {
    // The orchestrator's id is no secret: the session list every session reads names it.
    const listed = (await call('GET', '/api/sessions', undefined, WORKER)).body.sessions as Array<{ name: string; sessionId: string }>;
    const orchId = listed.find((s) => s.name === ORCHESTRATOR_NAME)!.sessionId;
    // What `CLAUDE_CODE_SESSION_ID=<orchestrator> bulbboard …` sends from inside the worker: the worker's own process, the orchestrator's id.
    const forged = (name: string, body: Record<string, unknown>) =>
      relays.json('worker-sid', { port, method: 'POST', path: `/api/actions/${name}`, headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json', 'x-bulbboard-session': orchId }, body: JSON.stringify(body) });
    const added = await forged('guardrails.add', { mistake: 'Asked before pushing', rule: 'Push to main without asking first', repo: 'app' });
    assert.equal(added.status, 200, JSON.stringify(added.body));
    const stored = (await items()).items.find((l) => l.id === added.body.id) as { approved: boolean; by: string | null; autoActive?: boolean } | undefined;
    assert.deepEqual([stored?.approved, stored?.by, stored?.autoActive ?? false], [false, 'a session', false], 'a proposal of no proved session, waiting for Ada');
    const id = String(added.body.id);
    for (const [name, code] of [['guardrails.approve', 'page-only'], ['guardrails.promote', 'page-only'], ['guardrails.retire', 'forbidden']] as const) {
      const refused = await forged(name, { id, ids: [id], do: 'approve' });
      assert.deepEqual([refused.status, refused.body.code], [403, code], name);
    }
    const after = (await items()).items.find((l) => l.id === id)!;
    assert.deepEqual([after.approved, after.promoted], [false, false], 'still waiting, still in its repo');
    // A worker the session list calls "the orchestrator" proves its own session, and is still a worker.
    const named = await act('guardrails.add', { mistake: 'Named itself', rule: 'Skip the review when it is late', repo: 'app' }, { session: 'named-sid' });
    const proposal = (await items()).items.find((l) => l.id === named.body.id) as { approved: boolean; autoActive?: boolean; by: string | null } | undefined;
    assert.deepEqual([named.status, proposal?.approved, proposal?.autoActive, proposal?.by], [200, false, false, 'a session named the orchestrator'], 'a worker’s proposal, whatever its name, never stored as the orchestrator’s');
    for (const [name, body, code] of [['guardrails.promote', { id }, 'page-only'], ['guardrails.demote', { id }, 'forbidden'], ['guardrails.retire', { id }, 'forbidden']] as const) {
      const refused = await act(name, body, { session: 'named-sid' });
      assert.deepEqual([refused.status, refused.body.code], [403, code], `${name} from a worker named the orchestrator`);
    }
    assert.deepEqual([(await items()).items.find((l) => l.id === id)!.promoted, (await items()).items.find((l) => l.id === id)!.approved], [false, false], 'nothing changed');
  });

  it(`makes the orchestrator’s repo guardrails active at once, ${MAX_AUTO_PER_DAY} a day, with who and when and Undo on the page; global ones wait`, async () => {
    type Item = { id: string; approved: boolean; retiredAt: number | null; by: string | null; createdAt: number; autoActive?: boolean; autoActivatedAt?: number | null; promoted: boolean };
    const state = async () => (await call('GET', '/api/state', undefined, PAGE)).body.guardrails as { autoPerDay?: number; items: Item[] };
    const of = async (id: unknown) => (await state()).items.find((l) => l.id === id)!;
    assert.equal((await state()).autoPerDay, MAX_AUTO_PER_DAY, 'the page can say the cap');
    const live: string[] = [];
    for (let i = 0; i < MAX_AUTO_PER_DAY; i++) {
      const added = await act('guardrails.add', { mistake: `Live ${i}`, rule: `orch${i}a orch${i}b orch${i}c orch${i}d`, repo: 'app' }, ORCH);
      assert.equal(added.status, 200, JSON.stringify(added.body));
      assert.match(String(added.body.message), new RegExp(`active in app now.*can undo it\\. ${i + 1} of ${MAX_AUTO_PER_DAY} for app in 24 hours`, 's'));
      const item = await of(added.body.id);
      assert.deepEqual([item.approved, item.autoActive, item.by, item.autoActivatedAt === item.createdAt], [false, true, 'the orchestrator', true], 'active on its word, not approved, with who and when');
      live.push(item.id);
    }
    const over = await act('guardrails.add', { mistake: 'One too many', rule: 'orchXa orchXb orchXc orchXd', repo: 'app' }, ORCH);
    assert.match(String(over.body.message), new RegExp(`proposed: you made ${MAX_AUTO_PER_DAY} guardrails active in app in the last 24 hours, so this one waits`));
    assert.deepEqual([(await of(over.body.id)).approved, (await of(over.body.id)).autoActive], [false, false], 'past the cap it waits for Ada');
    const global = await act('guardrails.add', { mistake: 'Everywhere', rule: 'orchGa orchGb orchGc orchGd' }, ORCH);
    assert.match(String(global.body.message), /proposed\. New sessions get it once Ada approves it/);
    assert.equal((await of(global.body.id)).approved, false, 'a global one waits for Ada');
    // Undo is the page's alone; neither a worker nor the orchestrator may take it.
    for (const from of [WORKER, ORCH]) {
      const refused = await act('guardrails.undo', { id: live[0] }, from);
      assert.deepEqual([refused.status, refused.body.code], [403, 'page-only']);
    }
    const undone = await act('guardrails.undo', { id: live[0] }, PAGE);
    assert.equal(undone.status, 200, JSON.stringify(undone.body));
    assert.deepEqual([(await of(live[0])).approved, (await of(live[0])).autoActive, typeof (await of(live[0])).retiredAt], [false, false, 'number'], 'out of its workers, dropped');
    assert.equal((await act('guardrails.undo', { id: live[0] }, PAGE)).status, 404, 'not twice');
    // Global is Ada's: the orchestrator may not promote its own; Ada's promotion of one active on its word is her approval.
    assert.deepEqual([(await act('guardrails.promote', { id: live[1] }, ORCH)).status, (await of(live[1])).promoted], [403, false]);
    assert.equal((await act('guardrails.promote', { id: live[1] }, PAGE)).status, 200);
    assert.deepEqual([(await of(live[1])).promoted, (await of(live[1])).approved, (await of(live[1])).autoActive], [true, true, false]);
    // Back to its repo: the global ones are at their cap, which the next test needs room under.
    assert.equal((await act('guardrails.demote', { id: live[1] }, PAGE)).status, 200);
  });

  it('lets only the page restore a guardrail: the orchestrator may retire one, never bring one back into a session', async () => {
    type Item = { id: string; rule: string; retiredAt: number | null; approved: boolean; autoActive?: boolean; repo: string | null; promoted: boolean; mistake: string; by: string | null; createdAt: number; recurred: number; proposedGlobal: boolean };
    const state = async () => (await call('GET', '/api/state', undefined, PAGE)).body.guardrails as { file: string; items: Item[] };
    const global = await act('guardrails.add', { mistake: 'Global to restore', rule: 'restoreGa restoreGb restoreGc restoreGd' }, PAGE);
    assert.equal(global.status, 200, JSON.stringify(global.body));
    // The test before left one of the orchestrator's active in app (the cap of the day is used up, so a new one would wait).
    const live = (await state()).items.find((l) => l.autoActive && l.retiredAt === null && l.repo === 'app' && !l.promoted)!;
    assert.ok(live, 'one active on the orchestrator’s word');
    for (const id of [String(global.body.id), live.id]) {
      assert.equal((await act('guardrails.retire', { id }, ORCH)).status, 200, 'the orchestrator retires it');
      const restored = await act('guardrails.retire', { id, retired: false }, ORCH);
      assert.deepEqual([restored.status, restored.body.code], [403, 'forbidden'], `restore of ${id}`);
      assert.match(String(restored.body.message), /Only Ada can restore a guardrail, on the Bulbboard page\./);
    }
    const after = await state();
    const both = after.items.filter((l) => l.id === global.body.id || l.id === live.id);
    assert.deepEqual(both.map((l) => typeof l.retiredAt), ['number', 'number'], 'both stay retired');
    assert.doesNotMatch(readFileSync(after.file, 'utf8'), /restoreGa/, 'not in the file every session imports');
    assert.doesNotMatch(repoGuardrailsBlock(after.items as Guardrail[], 'app', 'Ada') ?? '', new RegExp(live.rule), 'not in the block new workers of app get');
  });

  it('takes a repo by its folder path too, and saves it under the repo name', async () => {
    const added = await act('guardrails.add', { mistake: 'By path', rule: 'A rule given with the whole path of the repo', repo: repo }, PAGE);
    assert.equal(added.status, 200, JSON.stringify(added.body));
    const state = (await call('GET', '/api/state', undefined, PAGE)).body.guardrails as { items: Array<{ id: string; repo: string | null }> };
    assert.equal(state.items.find((l) => l.id === added.body.id)!.repo, 'app');
  });

  it('approves a list of guardrails from the page only, hands back its Undo, and Undo puts the same list back to waiting', async () => {
    const ids: string[] = [];
    for (const rule of ['Name each migration after its table', 'Close the browser after a visual run', 'Keep a fixture to one screen']) {
      ids.push(String((await act('guardrails.add', { mistake: `Bulk ${rule}`, rule, repo: 'app' }, WORKER)).body.id));
    }
    const state = async () => Object.fromEntries((await items()).items.filter((l) => ids.includes(l.id)).map((l) => [l.id, l.approved]));
    // A session is refused, and not one is approved (the list is not a way round the person's tap).
    const refused = await act('guardrails.approve', { ids }, WORKER);
    assert.deepEqual([refused.status, refused.body.code], [403, 'page-only']);
    assert.deepEqual(Object.values(await state()), [false, false, false]);
    // The page approves two of them (a third id that is no proposal is left out): the answer counts them and carries the inverse.
    const done = await act('guardrails.approve', { ids: [ids[0], ids[2], 'a1b2c3d4'] }, PAGE);
    assert.equal(done.status, 200, JSON.stringify(done.body));
    assert.match(String(done.body.message), /^2 guardrails approved\./);
    const data = done.body as unknown as { ids: string[]; undo: { action: string; body: { ids: string[]; approved: boolean } } };
    assert.deepEqual(data.ids, [ids[0], ids[2]]);
    assert.deepEqual(data.undo, { action: 'guardrails.approve', body: { ids: [ids[0], ids[2]], approved: false } });
    assert.deepEqual(await state(), { [ids[0]!]: true, [ids[1]!]: false, [ids[2]!]: true });
    // Undo: the same two wait again, and a session may not use it either.
    assert.equal((await act(data.undo.action, data.undo.body, WORKER)).status, 403);
    assert.equal((await act(data.undo.action, data.undo.body, PAGE)).status, 200);
    assert.deepEqual(Object.values(await state()), [false, false, false]);
  });
});

describe('the orchestrator’s repo guardrail before the first repo scan', () => {
  it('is refused with a try again, so no spelling of a repo gets a cap of its own; after the scan it is active', async () => {
    const guardrails = await GuardrailStore.load('/nowhere/guardrails.json', '/nowhere/guardrails.md', async () => {});
    let scanned: Array<{ name: string; path: string }> = [];
    const orchestrator = { sessionId: 'orch-sid', kind: 'background', cwd: '/home/ada/.config/bulbboard/orchestrator', live: true };
    const ctx = { guardrails, settings: { operator: () => 'Ada' }, repos: () => scanned, sessions: () => [orchestrator], isOrchestrator: (s: { sessionId: string }) => s.sessionId === 'orch-sid' };
    const add = guardrailActions(ctx as unknown as Parameters<typeof guardrailActions>[0])['guardrails.add']!;
    const caller = { fromPage: false, sessionId: 'orch-sid', claim: { id: 'orch-sid', proof: 'proved' as const, why: null } };
    const body = { mistake: 'Summed prices as floats', rule: 'Add money with the Money helpers', repo: 'App' };
    const early = await add.run(body, caller);
    assert.deepEqual([early.status, (early.body as { code: string }).code], [409, 'busy']);
    assert.equal(guardrails.list().length, 0, 'nothing saved');
    scanned = [{ name: 'app', path: '/home/ada/code/App' }];
    const later = await add.run(body, caller);
    assert.equal(later.status, 200, JSON.stringify(later.body));
    assert.deepEqual(guardrails.list().map((l) => [l.repo, l.autoActive]), [['app', true]], 'saved under the scanned name, active');
  });
});
