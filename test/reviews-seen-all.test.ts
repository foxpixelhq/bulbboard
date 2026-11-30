// Mark all as read in the Inbox, in the real server (src/main.ts) against a scratch home: reviews.seen with
// a list marks the reviews that wait on the person and nothing else, and the same list with seen:false
// is the page's Undo. Nothing here reads the real ~/.claude or ~/.config/bulbboard.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type ReviewRecord, readReviews, writeRecord } from '../src/review.ts';
import { startBulbboard, type RunningBulbboard } from './helpers.ts';

describe('reviews.seen with a list, in the running server', () => {
  const TOKEN = 'test-token-0123456789';
  const home = mkdtempSync(path.join(tmpdir(), 'bulbboard-seen-all-'));
  const appDir = path.join(home, '.config', 'bulbboard');
  const reviews = path.join(appDir, 'reviews');
  /** Claude Code's folder, moved by CLAUDE_CONFIG_DIR: the server reads its transcripts there, never in ~/.claude. */
  const configDir = path.join(home, 'cc');
  let server: RunningBulbboard | null = null;

  const record = (id: string, extra: Partial<ReviewRecord> = {}): ReviewRecord => ({
    id,
    title: `branch ${id} of app`,
    createdAt: Date.now() - 3_600_000,
    target: { kind: 'ref', repo: '/r', mode: 'branch', label: id, base: 'a', head: 'b', baseLabel: 'main', files: 1 },
    preset: 'code',
    seats: [{ role: 'staff-engineer', name: 'Staff engineer', model: 'sonnet' }],
    depth: 'medium',
    context: 'none',
    lang: 'en',
    focus: [],
    coordinatorModel: 'sonnet',
    backend: 'session',
    session: { name: `review-${id}`, id: `ab00${id.length}${id}` },
    status: 'started',
    error: null,
    seenAt: null,
    ...extra,
  });
  // Three stopped without a report (they wait on the person), one that runs, one queued, one read already.
  const WAITING = ['one', 'two', 'three'].map((n) => `2026-11-10-${n}`);
  const D = (name: string) => `2026-11-10-${name}`;
  const READ_AT = 1_700_000_000_000;

  before(async () => {
    const bin = path.join(home, 'bin');
    mkdirSync(bin);
    mkdirSync(reviews, { recursive: true });
    writeFileSync(path.join(appDir, 'settings.json'), JSON.stringify({ adaptToMac: 'off' }));
    for (const id of WAITING) await writeRecord(reviews, record(id));
    await writeRecord(reviews, record(D('running'), { session: { name: 'review-running', id: 'ab00run1' } }));
    await writeRecord(reviews, record(D('queued'), { status: 'queued', session: null }));
    await writeRecord(reviews, record(D('read'), { seenAt: READ_AT }));
    // Read once, then woken: it runs again, and Undo must not touch it.
    await writeRecord(reviews, record(D('woken'), { seenAt: READ_AT, session: { name: 'review-woken', id: 'ab00wok1' } }));
    // A finished review whose coordinator's transcript is in Claude Code's folder named by CLAUDE_CONFIG_DIR.
    await writeRecord(reviews, record(D('authored'), { session: { name: 'review-authored', id: 'ab00aut1' } }));
    const authored = realpathSync(path.join(reviews, D('authored')));
    writeFileSync(path.join(authored, 'report.md'), '# R\n');
    writeFileSync(path.join(authored, 'result.json'), JSON.stringify({ verdict: 'accept', summary: 'ok', must: 0, should: 0, consider: 0, findings: [] }));
    const transcripts = path.join(configDir, 'projects', authored.replace(/[^A-Za-z0-9]/g, '-'));
    mkdirSync(transcripts, { recursive: true });
    const wrote = (file: string) => JSON.stringify({ type: 'assistant', isSidechain: false, message: { role: 'assistant', content: [{ type: 'tool_use', id: `t-${file}`, name: 'Write', input: { file_path: path.join(authored, file), content: 'x' } }] } });
    writeFileSync(path.join(transcripts, 'conv-1.jsonl'), `${wrote('report.md')}\n${wrote('result.json')}\n`);
    const live = [{ pid: 2, cwd: path.join(reviews, D('running')), kind: 'background', id: 'ab00run1', name: 'review-running', sessionId: 'run-sid', status: 'busy', state: 'running', startedAt: Date.now() - 60_000 },
      { pid: 3, cwd: path.join(reviews, D('woken')), kind: 'background', id: 'ab00wok1', name: 'review-woken', sessionId: 'wok-sid', status: 'busy', state: 'running', startedAt: Date.now() - 60_000 },
    ];
    writeFileSync(path.join(home, 'fake-claude.cjs'), `const args = process.argv.slice(2);\nif (args[0] === 'agents') console.log(${JSON.stringify(JSON.stringify(live))});\n`);
    writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(path.join(home, 'fake-claude.cjs'))} "$@"\n`);
    chmodSync(path.join(bin, 'claude'), 0o755);
    server = await startBulbboard({ PATH: `${bin}:/usr/bin:/bin`, HOME: home, CLAUDE_CONFIG_DIR: configDir, BULBBOARD_HOME: appDir, BULBBOARD_TOKEN: TOKEN, BULBBOARD_ROOTS: path.join(home, 'code') });
    // The review that runs must be known as running before anything is marked.
    await until('the running review is listed', async () => ((await state()).reviews.items.find((r) => r.id === D('running'))?.status === 'running' ? true : null));
  });

  after(async () => {
    await server?.stop();
    await rm(home, { recursive: true, force: true });
  });

  async function call(route: string, body?: unknown, fromPage = true) {
    const headers: Record<string, string> = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' };
    if (fromPage) headers.origin = `http://127.0.0.1:${server!.port}`;
    const res = await fetch(`http://127.0.0.1:${server!.port}${route}`, { method: body === undefined ? 'GET' : 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  }
  const state = async () => (await call('/api/state')).body as unknown as { reviews: { items: Array<{ id: string; status: string; seenAt: number | null }> } };
  const seen = async () => Object.fromEntries((await readReviews(reviews)).map((f) => [f.record.id, f.record.seenAt]));
  async function until<T>(what: string, check: () => Promise<T | null>): Promise<T> {
    for (let tries = 0; tries < 150; tries++) {
      const found = await check();
      if (found) return found;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`Never happened: ${what} ${JSON.stringify(await state().then((s) => s.reviews).catch((e) => String(e))).slice(0, 600)}`);
  }

  it("counts a finished review's verdict from the transcripts in the folder CLAUDE_CONFIG_DIR names", async () => {
    const view = await until('the authored review is read', async () => (await state()).reviews.items.find((r) => r.id === D('authored') && r.status !== 'started') ?? null);
    assert.equal(view.status, 'done', JSON.stringify(view));
  });

  it('is for the page alone', async () => {
    const refused = await call('/api/actions/reviews.seen', { ids: WAITING }, false);
    assert.equal(refused.status, 403, JSON.stringify(refused.body));
    assert.deepEqual(Object.values(await seen()).filter((v) => v !== null), [READ_AT, READ_AT]);
  });

  it('marks the reviews that wait on the person and leaves a running, a queued and a read one alone', async () => {
    const all = [...WAITING, D('running'), D('queued'), D('read'), D('no-such-review')];
    const marked = await call('/api/actions/reviews.seen', { ids: all });
    assert.equal(marked.status, 200, JSON.stringify(marked.body));
    assert.equal(marked.body.message, '3 reviews marked as read.');
    assert.deepEqual([...((marked.body.ids as string[]))].sort(), [...WAITING].sort());
    // The server hands back its own inverse, so the page's Undo works after a reload too.
    assert.deepEqual(marked.body.undo, { action: 'reviews.seen', body: { ids: marked.body.ids, seen: false } });
    const after = await seen();
    for (const id of WAITING) assert.notEqual(after[id], null, `${id} is read`);
    assert.equal(after[D('running')], null, 'a running review is never marked');
    assert.equal(after[D('queued')], null, 'a queued review is never marked');
    assert.equal(after[D('read')], READ_AT, 'a review read before keeps its time');
  });

  it('marks the same ones as unread again for Undo, and only those it was given', async () => {
    const undone = await call('/api/actions/reviews.seen', { ids: [...WAITING], seen: false });
    assert.equal(undone.body.message, '3 reviews marked as unread.');
    const after = await seen();
    for (const id of WAITING) assert.equal(after[id], null, `${id} is unread again`);
    assert.equal(after[D('read')], READ_AT, 'a review that was not in the list stays read');
  });

  it('does not mark a review that runs as unread through Undo', async () => {
    await until('the woken review runs', async () => ((await state()).reviews.items.find((r) => r.id === D('woken'))?.status === 'running' ? true : null));
    const undone = await call('/api/actions/reviews.seen', { ids: [D('woken'), D('read')], seen: false });
    assert.equal(undone.body.message, '1 review marked as unread.');
    assert.equal((await seen())[D('woken')], READ_AT, 'a running review keeps its read time');
    assert.equal((await seen())[D('read')], null);
    await writeRecord(reviews, record(D('read'), { seenAt: READ_AT }));
  });

  it('still marks one review by its id', async () => {
    const one = await call('/api/actions/reviews.seen', { id: WAITING[0] });
    assert.equal(one.body.message, 'Marked as read.');
    assert.notEqual((await seen())[WAITING[0]!], null);
    assert.equal((await seen())[WAITING[1]!], null);
  });
});

describe('reviews.seen with a list while the session list is unknown', () => {
  const TOKEN = 'test-token-0123456789';
  const home = mkdtempSync(path.join(tmpdir(), 'bulbboard-seen-null-'));
  const appDir = path.join(home, '.config', 'bulbboard');
  const reviews = path.join(appDir, 'reviews');
  const id = '2026-11-10-running';
  let server: RunningBulbboard | null = null;

  before(async () => {
    const bin = path.join(home, 'bin');
    mkdirSync(bin);
    mkdirSync(reviews, { recursive: true });
    writeFileSync(path.join(appDir, 'settings.json'), JSON.stringify({ adaptToMac: 'off' }));
    await writeRecord(reviews, {
      id,
      title: 'branch running of app',
      createdAt: Date.now() - 3_600_000,
      target: { kind: 'ref', repo: '/r', mode: 'branch', label: id, base: 'a', head: 'b', baseLabel: 'main', files: 1 },
      preset: 'code',
      seats: [{ role: 'staff-engineer', name: 'Staff engineer', model: 'sonnet' }],
      depth: 'medium',
      context: 'none',
      lang: 'en',
      focus: [],
      coordinatorModel: 'sonnet',
      backend: 'session',
      session: { name: 'review-running', id: 'ab00run1' },
      status: 'started',
      error: null,
      seenAt: null,
    });
    // claude agents always fails, so the session list is never known.
    writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\necho broken >&2\nexit 1\n');
    chmodSync(path.join(bin, 'claude'), 0o755);
    server = await startBulbboard({ PATH: `${bin}:/usr/bin:/bin`, HOME: home, BULBBOARD_HOME: appDir, BULBBOARD_TOKEN: TOKEN, BULBBOARD_ROOTS: path.join(home, 'code') });
  });

  after(async () => {
    await server?.stop();
    await rm(home, { recursive: true, force: true });
  });

  it('refuses the list and marks nothing, in either direction', async () => {
    for (const body of [{ ids: [id] }, { ids: [id], seen: false }]) {
      const res = await fetch(`http://127.0.0.1:${server!.port}/api/actions/reviews.seen`, {
        method: 'POST',
        headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json', origin: `http://127.0.0.1:${server!.port}` },
        body: JSON.stringify(body),
      });
      assert.notEqual(res.status, 200, 'refused');
      assert.match(String(((await res.json()) as { message?: string; error?: string }).message ?? ''), /not read yet/);
    }
    assert.equal((await readReviews(reviews))[0]!.record.seenAt, null);
  });
});
