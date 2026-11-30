// The age-out, the pin and Clear unpinned in the real server (src/main.ts), on a free port against a scratch
// home, with a fake claude on PATH: who may pin and clear, what the orchestrator is told when decisions age out,
// the ceiling and its way out, and what the anchor shows. Nothing here reads the real ~/.claude or ~/.config/bulbboard.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { MAX_ACTIVE, MAX_PINNED, RECENT_KEPT } from '../src/decisions.ts';
import type { DashboardState } from '../src/state.ts';
import { projectFolder } from '../src/transcripts.ts';
import { SessionRelays, startBulbboard } from './helpers.ts';

describe('the age-out, pins and Clear unpinned in the running server', () => {
  const TOKEN = 'test-token-0123456789';
  const home = mkdtempSync(path.join(tmpdir(), 'bulbboard-decisions-age-server-'));
  const appDir = path.join(home, '.config', 'bulbboard');
  const repo = path.join(home, 'code', 'app');
  let port = 0;
  let server: ChildProcess | null = null;
  // Each session's claude process is a process of its own, which the server proves the session by.
  const relays = new SessionRelays();
  const sessions = [
    { cwd: path.join(appDir, 'orchestrator'), kind: 'background', id: 'ab0000or', name: 'bulbboard-orchestrator', sessionId: 'orchestrator-sid', status: 'idle', state: 'done', ...relays.of('orchestrator-sid') },
    { cwd: repo, kind: 'background', id: 'ab000001', name: 'w1', sessionId: 'worker-sid', status: 'busy', state: 'running', ...relays.of('worker-sid') },
  ];

  before(async () => {
    const bin = path.join(home, 'bin');
    mkdirSync(bin);
    mkdirSync(repo, { recursive: true });
    mkdirSync(appDir, { recursive: true });
    writeFileSync(path.join(appDir, 'settings.json'), JSON.stringify({ adaptToMac: 'off' }));
    writeFileSync(path.join(home, 'fake-claude.cjs'), `const args = process.argv.slice(2);\nif (args[0] === 'agents') console.log(${JSON.stringify(JSON.stringify(sessions))});\n`);
    writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(path.join(home, 'fake-claude.cjs'))} "$@"\n`);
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
    // Who calls is told by the session list, so the tests begin once it has been read.
    for (let tries = 0; tries < 150; tries++) {
      if (JSON.stringify((await call('GET', '/api/sessions')).body).includes('worker-sid')) return;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('The sessions were never listed.');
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
  const orchestrator = (name: string, body: unknown) => call('POST', `/api/actions/${name}`, body, { session: 'orchestrator-sid' });
  const worker = (name: string, body: unknown) => call('POST', `/api/actions/${name}`, body, { session: 'worker-sid' });
  const outside = (name: string, body: unknown) => call('POST', `/api/actions/${name}`, body);
  const page = (name: string, body: unknown) => call('POST', `/api/actions/${name}`, body, { page: true });
  const state = async () => (await call('GET', '/api/state')).body as unknown as DashboardState;
  type Row = { id: string; pinned: boolean; retiredAt: number | null; retiredReason: string | null; retiredBatch: string | null; confirmedAt: number | null };
  const onDisk = () => (JSON.parse(readFileSync(path.join(appDir, 'decisions.json'), 'utf8')) as { items: Row[] }).items;
  const inForce = async () => (await state()).decisions.items.filter((d) => d.retiredAt === null).map((d) => d.id);
  const text = (r: { body: Record<string, unknown> }) => String(r.body.message);

  it('tells the page the numbers the page and the CLI show', async () => {
    const { decisions } = await state();
    assert.deepEqual([decisions.recentKept, decisions.maxPinned, decisions.max], [RECENT_KEPT, MAX_PINNED, MAX_ACTIVE]);
  });

  it('only the page pins, unpins, clears and undoes; the orchestrator, a worker and the CLI are refused and nothing changes', async () => {
    assert.equal((await page('decisions.add', { text: 'Up to 4 workers at a time' })).status, 200);
    for (const [name, body] of [['decisions.pin', { id: 'd1' }], ['decisions.clear', { ids: ['d1'] }], ['decisions.undoClear', { batch: 'b1' }], ['decisions.confirmAll', { ids: ['d1'] }], ['decisions.undoConfirmAll', { batch: 'b1' }]] as const) {
      for (const refused of [await orchestrator(name, body), await worker(name, body), await outside(name, body)]) {
        assert.equal(refused.status, 403, `${name}: ${JSON.stringify(refused.body)}`);
        assert.match(text(refused), /Only Ada can .*, from the Bulbboard page/);
      }
    }
    assert.deepEqual([onDisk()[0]!.pinned, onDisk()[0]!.retiredAt], [false, null]);
  });

  it('the page pins a decision: it is stored, and the orchestrator cannot retire it', async () => {
    const pinned = await page('decisions.pin', { id: 'd1' });
    assert.equal(pinned.status, 200, JSON.stringify(pinned.body));
    assert.match(text(pinned), /d1 is pinned/);
    assert.equal((await state()).decisions.items[0]!.pinned, true);
    assert.equal(onDisk()[0]!.pinned, true);
    const retire = await orchestrator('decisions.retire', { id: 'd1' });
    assert.equal(retire.status, 400);
    assert.match(text(retire), /d1 is pinned.*Ask them to unpin or retire it on the page/);
    assert.equal((await worker('decisions.retire', { id: 'd1' })).status, 403);
    // Nor can it drop it by writing a decision that replaces it.
    const replace = await orchestrator('decisions.add', { text: 'Up to 9 workers at a time', replaces: 'd1' });
    assert.equal(replace.status, 400);
    assert.match(text(replace), /d1 is pinned.*only they replace it/);
    assert.deepEqual(await inForce(), ['d1']);
    assert.equal((await page('decisions.pin', { id: 'd9' })).status, 404);
  });

  /** What Ada typed into the orchestrator, where Claude Code would write it: a quote from it confirms a decision at once. */
  const typed = (words: string) => {
    const folder = path.join(home, '.claude', 'projects', projectFolder(path.join(appDir, 'orchestrator')));
    mkdirSync(folder, { recursive: true });
    appendFileSync(
      path.join(folder, 'orchestrator-sid.jsonl'),
      `${JSON.stringify({ type: 'user', timestamp: new Date(Date.now() - 3_600_000).toISOString(), origin: { kind: 'human' }, promptSource: 'typed', message: { role: 'user', content: words } })}\n`,
    );
  };

  it('a new decision past the newest RECENT_KEPT moves the oldest unpinned one to history by age, waiting or not, and the orchestrator is told which', async () => {
    for (let i = 2; i <= RECENT_KEPT + 1; i++) assert.equal((await page('decisions.add', { text: i === 2 ? 'Standing order 2 `x`' : `Standing order ${i}` })).status, 200);
    assert.equal((await inForce()).length, RECENT_KEPT + 1, 'the pinned one and the newest');
    // One that waits for Confirm counts like any other: it is recorded, and the oldest unpinned one makes room.
    const waits = await orchestrator('decisions.add', { text: 'Never touch the release tags' });
    assert.equal(waits.status, 200, JSON.stringify(waits.body));
    assert.deepEqual(waits.body.aged, ['d2']);
    assert.match(text(waits), /Moved to history by age: d2 "Standing order 2 'x'"\./);
    assert.match(text(waits), /tell Ada.*restore it or pin it on the Decisions page\. Do not write it again\./);
    typed('Never touch the release tags without my say-so.');
    const added = await orchestrator('decisions.add', { text: 'Never touch the release tags without a yes', quote: 'Never touch the release tags without my say-so.' });
    assert.equal(added.status, 200, JSON.stringify(added.body));
    assert.match(text(added), /Confirmed/);
    assert.deepEqual(added.body.aged, ['d3']);
    const rows = (await state()).decisions.items;
    const d2 = rows.find((d) => d.id === 'd2')!;
    assert.deepEqual([d2.retiredAt !== null, d2.retiredReason, d2.retiredBatch !== null], [true, 'aged', true]);
    assert.deepEqual(onDisk().find((d) => d.id === 'd2')!.retiredReason, 'aged');
    assert.ok((await inForce()).includes('d1'), 'the pinned one stays');
    assert.ok((await inForce()).includes(String(waits.body.id)), 'the waiting one is in force');
    assert.equal((await inForce()).length, RECENT_KEPT + 1);
  });

  it('the anchor puts the pinned decision first, then the waiting one, and names how many aged out', async () => {
    const anchor = await orchestrator('anchor.get', {});
    assert.equal(anchor.status, 200, JSON.stringify(anchor.body));
    const out = String(anchor.body.text);
    assert.match(out, /pinned first, then waiting for confirmation, then the newest/);
    assert.match(out, /2 older decisions moved to history by age \(only \d+ that Ada has not pinned stay in force, older waiting ones going first; pinned ones never age out\): d3, d2\./);
    const at = (id: string) => out.indexOf(`- ${id} (`);
    assert.ok(at('d1') > 0 && at('d1') < at(`d${RECENT_KEPT + 2}`) && at(`d${RECENT_KEPT + 2}`) < at('d4'), 'd1 (pinned), the waiting one, then the confirmed ones');
    assert.match(out, /- d1 \([^)]*\) \[pinned\]/);
  });

  it('a restored aged-out decision displaces the oldest unpinned one, and the page is told', async () => {
    const restored = await page('decisions.retire', { id: 'd2', retired: false });
    assert.equal(restored.status, 200, JSON.stringify(restored.body));
    assert.deepEqual(restored.body.aged, ['d4']);
    assert.match(text(restored), /d2 is in force again\. Moved to history by age: d4 "Standing order 4"/);
    const inf = await inForce();
    assert.ok(inf.includes('d2') && !inf.includes('d4'));
  });

  it('Clear unpinned retires the shown, confirmed, unpinned decisions only, and Undo restores that batch', async () => {
    const shown = (await state()).decisions.items.filter((d) => d.retiredAt === null && d.confirmedAt !== null).map((d) => d.id);
    assert.ok(shown.includes('d1'), 'the page may even send a pinned id: the server leaves it');
    const cleared = await page('decisions.clear', { ids: shown });
    assert.equal(cleared.status, 200, JSON.stringify(cleared.body));
    const ids = cleared.body.ids as string[];
    assert.equal(ids.length, RECENT_KEPT - 1, 'all unpinned in force but the waiting one');
    assert.ok(!ids.includes('d1'));
    assert.match(text(cleared), new RegExp(`^${RECENT_KEPT - 1} decisions retired\\. They stay under Retired\\.$`));
    const left = await inForce();
    assert.ok(left.includes('d1'), 'pinned');
    assert.ok(left.includes(`d${RECENT_KEPT + 2}`), 'waiting');
    assert.equal(left.length, 2);
    const batch = String(cleared.body.batch);
    assert.deepEqual(new Set(onDisk().filter((d) => d.retiredReason === 'cleared').map((d) => d.retiredBatch)), new Set([batch]));
    const undone = await page('decisions.undoClear', { batch });
    assert.equal(undone.status, 200, JSON.stringify(undone.body));
    assert.deepEqual([...(undone.body.ids as string[])].sort(), [...ids].sort());
    assert.equal((await inForce()).length, RECENT_KEPT + 1);
    assert.equal((await page('decisions.undoClear', { batch })).status, 404, 'a second Undo finds nothing');
    assert.equal((await page('decisions.clear', { ids: ['d1'] })).status, 200, 'nothing to clear is an answer, not an error');
    assert.deepEqual(onDisk().filter((d) => d.retiredReason === 'cleared'), []);
  });

  it('Undo restores what fits and the answer says how many stay retired; Pin brings an aged-out decision back without displacing one', async () => {
    const shown = (await state()).decisions.items.filter((d) => d.retiredAt === null && d.confirmedAt !== null && !d.pinned).map((d) => d.id);
    assert.equal(shown.length, RECENT_KEPT - 1);
    const cleared = await page('decisions.clear', { ids: shown });
    assert.equal((cleared.body.ids as string[]).length, RECENT_KEPT - 1);
    assert.equal((await page('decisions.add', { text: 'Written after the clear' })).status, 200);
    const undone = await page('decisions.undoClear', { batch: cleared.body.batch });
    assert.equal(undone.status, 200, JSON.stringify(undone.body));
    assert.equal(undone.body.left, 1);
    assert.equal((undone.body.ids as string[]).length, RECENT_KEPT - 2, 'beside the waiting one and the new one');
    assert.match(text(undone), new RegExp(`^${RECENT_KEPT - 2} decisions in force again\\. 1 stays retired: ${RECENT_KEPT} unpinned ones are in force\\. Retire some and press Undo again`));
    const again = await page('decisions.undoClear', { batch: cleared.body.batch });
    assert.equal(again.status, 400, 'no room: refused, and the batch is kept');
    assert.match(text(again), /Undo does not fit/);
    // Pin on the one that aged out earlier (d3).
    const before = (await inForce()).length;
    const pinned = await page('decisions.pin', { id: 'd3' });
    assert.equal(pinned.status, 200, JSON.stringify(pinned.body));
    assert.match(text(pinned), /d3 is pinned and back in force/);
    assert.deepEqual(pinned.body.aged, []);
    assert.equal((await inForce()).length, before + 1, 'nothing was displaced');
    assert.deepEqual(onDisk().filter((d) => d.id === 'd3').map((d) => [d.pinned, d.retiredAt, d.retiredReason]), [[true, null, null]]);
  });

  it('the orchestrator is never refused for room: past any number of waiting decisions each add is recorded and the oldest moves to history', async () => {
    const before = (await state()).decisions.items.length;
    for (let i = 0; i < RECENT_KEPT + 3; i++) {
      const added = await orchestrator('decisions.add', { text: `Waits ${i}` });
      assert.equal(added.status, 200, JSON.stringify(added.body));
      assert.ok((await inForce()).includes(String(added.body.id)));
    }
    const rows = (await state()).decisions.items;
    assert.equal(rows.length, before + RECENT_KEPT + 3, 'every one was written down');
    assert.equal(rows.filter((d) => d.retiredAt === null && !d.pinned).length, RECENT_KEPT);
    assert.ok((await inForce()).includes('d1'), 'the pinned one stays');
    // A pin is not refused for room either, and the person can still write one.
    const unpinned = rows.find((d) => d.retiredAt === null && !d.pinned)!;
    assert.equal((await page('decisions.pin', { id: unpinned.id })).status, 200);
    assert.equal((await page('decisions.add', { text: 'The person can still write one' })).status, 200);
  });

  it('Confirm all confirms the waiting ones among the shown ids in one batch, and its Undo puts them back', async () => {
    const waiting = (await state()).decisions.items.filter((d) => d.retiredAt === null && d.confirmedAt === null).map((d) => d.id);
    assert.ok(waiting.length > 2);
    const shown = waiting.slice(0, -1);
    const late = waiting.at(-1)!;
    const done = await page('decisions.confirmAll', { ids: [...shown, 'd1'] });
    assert.equal(done.status, 200, JSON.stringify(done.body));
    assert.deepEqual(done.body.ids, shown, 'only the waiting ones shown; the pinned d1 and the late one are left');
    assert.match(text(done), new RegExp(`^${shown.length} decisions confirmed\\.$`));
    const batch = String(done.body.batch);
    assert.deepEqual(onDisk().filter((d) => (d as unknown as { confirmedBatch: string | null }).confirmedBatch === batch).map((d) => d.id), shown, 'on disk, one batch');
    assert.equal((await state()).decisions.items.find((d) => d.id === late)!.confirmedAt, null);
    const empty = await page('decisions.confirmAll', { ids: [] });
    assert.deepEqual([empty.status, empty.body.ids, empty.body.batch], [200, [], null]);
    const undone = await page('decisions.undoConfirmAll', { batch });
    assert.equal(undone.status, 200, JSON.stringify(undone.body));
    assert.deepEqual(undone.body.ids, shown);
    assert.deepEqual((await state()).decisions.items.filter((d) => d.retiredAt === null && d.confirmedAt === null).map((d) => d.id), waiting);
    assert.equal((await page('decisions.undoConfirmAll', { batch })).status, 404, 'a second Undo finds nothing');
  });

});
