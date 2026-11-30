// The Roadmap in the real server (src/main.ts), on a free port against a scratch home, with a fake claude
// on PATH: ideas written through the actions land in ideas.json and the state, in order, in their columns;
// Move to plan makes a task in To do that keeps the idea's id; only the page and the orchestrator add, move,
// plan and drop, and any other session, or the CLI outside a session, is pointed to the findings inbox.
// Nothing here reads the real ~/.claude.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { type ChildProcess, execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DashboardState } from '../src/state.ts';
import { SessionRelays, startBulbboard } from './helpers.ts';
// @ts-expect-error: plain JavaScript served to the page, without types.
import { IDEA_ZONES, moveBody, moveOf, zoneOf } from '../public/idea-moves.js';

describe('the Roadmap in the running server', () => {
  const TOKEN = 'test-token-0123456789';
  const home = mkdtempSync(path.join(tmpdir(), 'bulbboard-ideas-server-'));
  const appDir = path.join(home, '.config', 'bulbboard');
  const repo = path.join(home, 'code', 'app');
  const agentsFile = path.join(home, 'agents.json');
  let port = 0;
  let server: ChildProcess | null = null;
  // Each session's claude process is a process of its own, which the server proves the session by.
  const relays = new SessionRelays();
  const orchestratorSession = { cwd: path.join(appDir, 'orchestrator'), kind: 'background', id: 'ab0000or', name: 'bulbboard-orchestrator', sessionId: 'orchestrator-sid', status: 'idle', state: 'done', ...relays.of('orchestrator-sid') };
  const workerSession = { id: 'ab000001', cwd: repo, kind: 'background', sessionId: 'w1-conv', name: 'w1', status: 'busy', state: 'running', ...relays.of('w1-conv') };

  before(async () => {
    execFileSync('git', ['init', '-q', repo]);
    const bin = path.join(home, 'bin');
    mkdirSync(bin);
    mkdirSync(appDir, { recursive: true });
    writeFileSync(path.join(appDir, 'settings.json'), JSON.stringify({ adaptToMac: 'off' }));
    writeFileSync(agentsFile, JSON.stringify([workerSession]));
    writeFileSync(
      path.join(home, 'fake-claude.mjs'),
      `import { readFileSync } from 'node:fs';
const args = process.argv.slice(2);
if (args[0] === 'agents') console.log(JSON.stringify([${JSON.stringify(orchestratorSession)}, ...JSON.parse(readFileSync(${JSON.stringify(agentsFile)}, 'utf8'))]));
`,
    );
    writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(path.join(home, 'fake-claude.mjs'))} "$@"\n`);
    chmodSync(path.join(bin, 'claude'), 0o755);
    const started = await startBulbboard({
      PATH: `${bin}:/usr/bin:/bin`,
      HOME: home,
      BULBBOARD_HOME: appDir,
      BULBBOARD_TOKEN: TOKEN,
      BULBBOARD_ROOTS: path.join(home, 'code'),
      BULBBOARD_OPERATOR: 'Ada',
    });
    server = started.child;
    port = started.port;
    assert.notEqual(port, 4747);
    // Who calls is told by the session list, so the tests begin once it has been read.
    await until('the orchestrator and the worker are listed', async () => {
      const text = JSON.stringify((await call('GET', '/api/sessions')).body);
      return text.includes('orchestrator-sid') && text.includes('w1-conv') ? true : null;
    });
    // ideas.add and ideas.plan name the repo "app": it counts once the repo scan has listed it, which a loaded Mac finishes late.
    await until('the repo scan lists app', async () => ((await board()).repos.some((r) => r.name === 'app') ? true : null));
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

  function call(method: string, route: string, body?: unknown, from: { session?: string; page?: boolean } = {}) {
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
  /** The orchestrator, through the CLI. */
  const act = (name: string, body: unknown) => call('POST', `/api/actions/${name}`, body, { session: 'orchestrator-sid' });
  /** The Bulbboard page, by its Origin. */
  const page = (name: string, body: unknown) => call('POST', `/api/actions/${name}`, body, { page: true });
  /** A worker session through the CLI. */
  const worker = (name: string, body: unknown) => call('POST', `/api/actions/${name}`, body, { session: 'w1-conv' });
  /** The CLI outside any session. */
  const outside = (name: string, body: unknown) => call('POST', `/api/actions/${name}`, body);
  const board = async () => (await call('GET', '/api/state')).body as unknown as DashboardState;
  const onDisk = () => (JSON.parse(readFileSync(path.join(appDir, 'ideas.json'), 'utf8')) as { ideas: Array<{ id: string; title: string; column: string; addedBy: string; taskId: string | null }> }).ideas;
  const column = async (name: string) => (await board()).ideas.items.filter((i) => i.column === name && i.plannedAt === null).map((i) => i.title);

  async function until<T>(what: string, check: () => Promise<T | null>): Promise<T> {
    for (let tries = 0; tries < 150; tries++) {
      const found = await check();
      if (found) return found;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`Never happened: ${what}`);
  }

  it('starts with an empty Roadmap in the state, and keeps ideas of the orchestrator and the page in ideas.json, in order', async () => {
    assert.deepEqual((await board()).ideas, { items: [] });
    const first = await act('ideas.add', { title: 'Team plan', note: 'Per seat.', kind: 'business' });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.id, 'i1');
    assert.match(String(first.body.message), /^Added i1: Team plan \(Ideas\)\.$/);
    const second = await page('ideas.add', { title: 'Light theme', column: 'later' });
    assert.match(String(second.body.message), /Added i2: Light theme \(Later\)/);
    const third = await act('ideas.add', { title: 'Windows support', column: 'next-up', repo: 'app', kind: 'feature' });
    assert.equal(third.status, 200, JSON.stringify(third.body));

    const state = await board();
    assert.deepEqual(state.ideas.items.map((i) => [i.id, i.column, i.kind, i.addedBy]), [['i1', 'ideas', 'business', 'orchestrator'], ['i2', 'later', 'feature', 'page'], ['i3', 'next-up', 'feature', 'orchestrator']]);
    assert.equal(state.ideas.items[2]!.repo?.name, 'app');
    assert.deepEqual(onDisk().map((i) => [i.id, i.column]), [['i1', 'ideas'], ['i2', 'later'], ['i3', 'next-up']]);
    assert.equal((await act('ideas.add', { title: 'Nowhere', repo: 'no-such-repo' })).status, 404);
    assert.equal((await act('ideas.add', { title: '   ' })).status, 400);
    assert.equal((await act('ideas.add', { title: 'x', kind: 'bug' })).status, 400);
    assert.equal((await act('ideas.add', { title: 'x', column: 'done' })).status, 400);
  });

  it('refuses a worker session and the CLI outside a session, and points them to the findings inbox', async () => {
    for (const [who, call] of [['a worker session', worker], ['the CLI outside a session', outside]] as const) {
      for (const [name, body] of [['ideas.add', { title: 'Sneaked in' }], ['ideas.move', { id: 'i1', to: 'later' }], ['ideas.plan', { id: 'i1' }], ['ideas.drop', { id: 'i1' }]] as const) {
        const refused = await call(name, body);
        assert.equal(refused.status, 403, `${who}: ${name}: ${JSON.stringify(refused.body)}`);
        assert.match(String(refused.body.message), /Only Ada and the orchestrator can/);
        assert.match(String(refused.body.message), /findings inbox/);
        assert.match(String(refused.body.message), /bulbboard-park-finding/);
      }
    }
    const state = await board();
    assert.deepEqual(state.ideas.items.map((i) => i.id), ['i1', 'i2', 'i3'], 'nothing was added, moved, planned or dropped');
    assert.equal(state.tasks.items.length, 0);
  });

  it('moves an idea to another column or to a place in one, from the page and the orchestrator, and refuses what makes no sense', async () => {
    assert.match(String((await page('ideas.move', { id: 'i1', to: 'later' })).body.message), /i1 is in Later/);
    assert.deepEqual(await column('later'), ['Light theme', 'Team plan'], 'last in the column');
    assert.equal((await act('ideas.move', { id: 'i1', before: 'i2' })).status, 200);
    assert.deepEqual(await column('later'), ['Team plan', 'Light theme']);
    assert.equal((await act('ideas.move', { id: 'i1', after: 'i3' })).status, 200);
    assert.deepEqual([await column('later'), await column('next-up')], [['Light theme'], ['Windows support', 'Team plan']]);
    assert.deepEqual(onDisk().map((i) => [i.id, i.column]), [['i2', 'later'], ['i3', 'next-up'], ['i1', 'next-up']]);

    for (const [body, status, words] of [
      [{ id: 'i1' }, 400, /Say where/],
      [{ id: 'i1', to: 'later', before: 'i2' }, 400, /one of them/],
      [{ id: 'i1', to: 'someday' }, 400, /A column is ideas, later or next-up/],
      [{ id: 'i9', to: 'later' }, 404, /No idea i9/],
      [{ id: 'i1', before: 'i9' }, 404, /No idea i9/],
      [{ id: 'i1', before: 'i1' }, 400, /itself/],
    ] as const) {
      const refused = await act('ideas.move', body);
      assert.equal(refused.status, status, JSON.stringify(body));
      assert.match(String(refused.body.message), words);
    }
  });

  it('moves an idea to the plan: a task last in To do with the idea’s id, the idea marked planned with the task’s, once', async () => {
    await act('tasks.add', { title: 'Already planned' });
    const planned = await page('ideas.plan', { id: 'i3' });
    assert.equal(planned.status, 200, JSON.stringify(planned.body));
    assert.equal(planned.body.taskId, 't2');
    assert.match(String(planned.body.message), /^i3 is on the plan as t2: 2 of 2 in To do\.$/);

    const state = await board();
    const task = state.tasks.items.find((t) => t.id === 't2')!;
    assert.deepEqual([task.title, task.state, task.repo?.name, task.idea, task.addedBy], ['Windows support', 'next', 'app', 'i3', { kind: 'page' }]);
    assert.deepEqual(state.tasks.items.filter((t) => t.state === 'next').map((t) => t.id), ['t1', 't2'], 'last in To do');
    const idea = state.ideas.items.find((i) => i.id === 'i3')!;
    assert.deepEqual([idea.taskId, typeof idea.plannedAt], ['t2', 'number']);
    assert.deepEqual(await column('next-up'), ['Team plan'], 'it left the column');
    assert.equal(onDisk().find((i) => i.id === 'i3')!.taskId, 't2');
    assert.equal((JSON.parse(readFileSync(path.join(appDir, 'worklist.json'), 'utf8')) as { tasks: Array<{ id: string; idea?: string }> }).tasks.find((t) => t.id === 't2')!.idea, 'i3', 'the link back is on the task, in the file');

    for (const again of [await page('ideas.plan', { id: 'i3' }), await act('ideas.move', { id: 'i3', to: 'later' })]) {
      assert.equal(again.status, 400);
      assert.match(String(again.body.message), /already on the plan as t2/);
    }
    assert.equal((await board()).tasks.items.length, 2, 'one idea, one task');
    assert.equal((await act('ideas.plan', { id: 'i9' })).status, 404);
  });

  it('plans one idea into one task even when it is asked twice at once', async () => {
    const [a, b] = await Promise.all([act('ideas.plan', { id: 'i2' }), page('ideas.plan', { id: 'i2' })]);
    assert.deepEqual([a.status, b.status].sort(), [200, 400]);
    const tasks = (await board()).tasks.items.filter((t) => t.idea === 'i2');
    assert.equal(tasks.length, 1);
  });

  it('drops an idea, and keeps its id out of use', async () => {
    const dropped = await act('ideas.drop', { id: 'i1' });
    assert.equal(dropped.status, 200);
    assert.match(String(dropped.body.message), /i1 is dropped: Team plan/);
    assert.equal((await act('ideas.drop', { id: 'i1' })).status, 404);
    assert.deepEqual((await board()).ideas.items.map((i) => i.id), ['i2', 'i3']);
    assert.equal((await page('ideas.add', { title: 'After the drop' })).body.id, 'i4');
  });

  // docs/task-board.md ("The Roadmap"), the map public/idea-moves.js holds: every zone pair, as the page drags it. An allowed
  // move is the CLI's own action and lands where it says (the status, the store, the state, and for the plan the task in
  // To do); a refused one is refused by that same command in the very words the page says. A worker sends none of them.
  it('carries out every move of the Roadmap’s table with the CLI’s action and refuses the rest in the CLI’s words, the page’s alone', async () => {
    type Seen = { id: string; column: string; plannedAt: number | null; taskId: string | null };
    const zones = (IDEA_ZONES as [string, string][]).map(([id]) => id);
    const idea = async (id: unknown): Promise<Seen> => (await board()).ideas.items.find((i) => i.id === id) as unknown as Seen;
    const stored = (id: string) => JSON.parse(readFileSync(path.join(appDir, 'ideas.json'), 'utf8')).ideas.find((i: { id: string }) => i.id === id) as Seen;
    let n = 0;
    /** An idea in a zone, as the page makes it: added to a column; on the plan once it was moved there. */
    const made = async (zone: string) => {
      n += 1;
      const id = String((await page('ideas.add', { title: `${zone} ${n}`, column: zone === 'plan' ? 'ideas' : zone })).body.id);
      if (zone === 'plan') assert.equal((await page('ideas.plan', { id })).status, 200);
      return id;
    };
    const anchors: Record<string, string> = {};
    for (const zone of zones.filter((z: string) => z !== 'plan')) anchors[zone] = await made(zone);
    const seen = { allowed: 0, refused: 0 };
    for (const from of zones) {
      for (const to of zones) {
        const row = `${from} → ${to}`;
        const id = await made(from);
        const before = await idea(id);
        assert.equal(zoneOf(before), from, `${row}: made in its zone`);
        const move = moveOf(before, to as 'ideas') as { ok: true; action: string } | { ok: false; why: string; cli: string };
        if (move.ok) {
          seen.allowed += 1;
          const body = moveBody(before, to as 'ideas', move, { after: anchors[to] ?? null, before: null });
          assert.equal((await worker(move.action, body)).status, 403, `${row}: not a worker's`);
          assert.deepEqual(await idea(id), before, `${row}: the worker's try changed nothing`);
          const sent = await page(move.action, body);
          assert.equal(sent.status, 200, `${row}: ${JSON.stringify(sent.body)}`);
          const after = await idea(id);
          assert.equal(zoneOf(after), to, `${row}: in its new zone in the state`);
          assert.equal(zoneOf(stored(id)), to, `${row}: and in the store`);
          if (to === 'plan') {
            const task = (await board()).tasks.items.find((t) => t.idea === id);
            assert.deepEqual([task?.state, task?.id], ['next', after.taskId], `${row}: a task in To do that names the idea`);
          } else {
            const order = (await board()).ideas.items.filter((i) => i.column === to && i.plannedAt === null).map((i) => i.id);
            assert.equal(order[order.indexOf(anchors[to]!) + 1], id, `${row}: right after the idea it landed after`);
          }
        } else {
          seen.refused += 1;
          const refused = await page(move.cli, move.cli === 'ideas.plan' ? { id } : { id, to });
          assert.equal(refused.status, 400, `${row}: refused by ${move.cli}`);
          assert.equal(refused.body.message, move.why, `${row}: in the CLI's words`);
          assert.deepEqual(await idea(id), before, `${row}: nothing changed in the state`);
          assert.deepEqual(stored(id), { ...stored(id), column: before.column, plannedAt: before.plannedAt, taskId: before.taskId }, `${row}: nor in the store`);
        }
      }
    }
    assert.deepEqual(seen, { allowed: 12, refused: 4 }, 'every row ran');
  });
});
