// a task keeps the ids of every session that worked on it (src/tasks.ts), so its token totals and its
// session list outlive the sessions leaving Claude Code's list. Only numbers and ids, never transcript text.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { TaskStore } from '../src/tasks.ts';
import { TokenLedger, type SessionTokens, localDate, newTokens } from '../src/tokens.ts';
import { taskSessionRows, taskUsages } from '../src/tokenUse.ts';
import { scratch as tmpScratch } from './helpers.ts';

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 10, 12, 12, 0);
const NOW = Date.parse('2026-11-11T12:00:00');

async function scratch() {
  const dir = await mkdtemp(path.join(tmpdir(), 'bulbboard-task-sessions-'));
  const file = path.join(dir, 'worklist.json');
  const clock = { now: T0 };
  return { file, clock, open: () => TaskStore.load(file, { now: () => clock.now }), done: () => rm(dir, { recursive: true, force: true }) };
}

const ws = (sessionId: string, name: string | null, startedAt: number | null, live = true) => ({ sessionId, name, live, activity: 'busy', fresh: false, startedAt });

describe('TaskStore session ids', () => {
  it('records the session of a start, then a second id when the worker is woken or switches model under the same name', async () => {
    const s = await scratch();
    try {
      const store = await s.open();
      await store.add({ title: 'Board' });
      await store.start('t1', { worker: 'w-1' });
      assert.equal(await store.sync([ws('aaaa1111', 'w-1', T0)]), true);
      assert.equal(await store.sync([ws('aaaa1111', 'w-1', T0)]), false, 'the same id is not added twice');
      // the first session is gone; a woken one carries the name under a new id; another worker's session is not the task's
      s.clock.now = T0 + 60_000;
      await store.sync([ws('bbbb2222', 'w-1', T0 + 30_000), ws('zzzz9999', 'other', T0)]);
      const kept = store.list()[0]!.sessions!;
      assert.deepEqual(kept.map((x) => [x.sessionId, x.worker]), [['aaaa1111', 'w-1'], ['bbbb2222', 'w-1']]);
      assert.equal(kept[1]!.at, T0 + 60_000);
      assert.deepEqual((await s.open()).list()[0]!.sessions, kept, 'kept across a restart');
    } finally {
      await s.done();
    }
  });

  it('records the session id given at the start, once, without a sessions poll', async () => {
    const s = await scratch();
    try {
      const store = await s.open();
      await store.add({ title: 'Board' });
      await store.start('t1', { worker: 'w-1', sessionId: 'aaaa1111' });
      assert.deepEqual(store.list()[0]!.sessions!.map((x) => [x.sessionId, x.worker]), [['aaaa1111', 'w-1']]);
      await store.sync([ws('aaaa1111', 'w-1', T0)]);
      assert.equal(store.list()[0]!.sessions!.length, 1, 'the poll finds it there already');
      assert.deepEqual((await s.open()).list()[0]!.sessions!.map((x) => x.sessionId), ['aaaa1111'], 'kept across a restart');
    } finally {
      await s.done();
    }
  });

  it('reads a list written before session ids existed', async () => {
    const s = await scratch();
    try {
      const old = { id: 't1', title: 'Old', note: '', state: 'in-progress', worker: 'w-1', sessionId: null, addedAt: T0, startedAt: T0, finishedAt: null, repo: null, model: null, effort: null, branch: null, release: null };
      await writeFile(s.file, JSON.stringify({ nextId: 2, tasks: [old] }));
      const store = await s.open();
      assert.equal(store.list()[0]!.title, 'Old');
      assert.equal(store.list()[0]!.sessions, undefined);
    } finally {
      await s.done();
    }
  });

  it('backfills once from what is still known, and says which tasks had nothing to recover', async () => {
    const s = await scratch();
    try {
      const base = { note: '', addedAt: T0 - 3 * DAY, repo: null, model: null, effort: null, branch: null, release: null, sessionId: null };
      const file = {
        nextId: 5,
        tasks: [
          { ...base, id: 't1', title: 'Running', state: 'in-progress', worker: 'w-run', startedAt: T0 - DAY, finishedAt: null },
          { ...base, id: 't2', title: 'Done, session still listed', state: 'done', worker: 'w-done', startedAt: T0 - 2 * DAY, finishedAt: T0 - DAY },
          { ...base, id: 't3', title: 'Done, session gone', state: 'done', worker: 'w-gone', startedAt: T0 - 2 * DAY, finishedAt: T0 - DAY },
          { ...base, id: 't4', title: 'Adopted', state: 'done', worker: null, sessionId: 'adopted1', startedAt: T0 - 2 * DAY, finishedAt: T0 - DAY },
        ],
      };
      await writeFile(s.file, JSON.stringify(file));
      const store = await s.open();
      assert.equal(await store.sync([]), false, 'with no sessions listed nothing is decided yet');
      assert.equal(store.backfillResult(), null);
      const listed = [ws('run00001', 'w-run', T0 - DAY), ws('done0001', 'w-done', T0 - 2 * DAY, false), ws('late0001', 'w-done', T0 - 3_600_000, false)];
      assert.equal(await store.sync(listed), true);
      const ids = (id: string) => store.list().find((t) => t.id === id)!.sessions?.map((x) => x.sessionId);
      assert.deepEqual(ids('t1'), ['run00001']);
      assert.deepEqual(ids('t2'), ['done0001'], 'a session of the name that started after the task finished is not its');
      assert.equal(ids('t3'), undefined);
      assert.deepEqual(ids('t4'), ['adopted1']);
      assert.deepEqual(store.backfillResult(), { tasks: 4, joined: 3, unrecovered: ['t3'] });
      assert.equal(store.backfillResult(), null, 'said once');
      // never again: a finished task does not collect sessions later, and the flag is in the file
      await store.sync([...listed, ws('next0001', 'w-gone', T0 - DAY, false)]);
      assert.equal(ids('t3'), undefined);
      assert.equal(JSON.parse(await readFile(s.file, 'utf8')).sessionsBackfilled, true);
      assert.equal((await s.open()).backfillResult(), null);
    } finally {
      await s.done();
    }
  });
});

describe('task sessions that left the list', () => {
  const tokens = (n: number, model = 'opus-5-5'): SessionTokens => ({ input: n, cacheCreation: 0, output: 0, cacheRead: 1, replies: 1, model, context: 10, maxOutput: 0, byDay: { [localDate(NOW)]: n } });
  const rec = (sessionId: string, worker: string | null, at: number) => ({ sessionId, worker, at });
  const finished = { id: 't1', worker: 'w5', sessionId: null, startedAt: NOW - 9 * DAY, finishedAt: NOW - 8 * DAY, sessions: [rec('s1', 'w5', NOW - 9 * DAY), rec('s2', 'w5', NOW - 8.5 * DAY)] };

  it("keeps a finished task's totals when none of its sessions is listed any more", () => {
    const usage = taskUsages([finished], [], new Map([['s1', tokens(100)], ['s2', tokens(40, 'sonnet-5-5')]]), NOW).get('t1')!;
    assert.equal(usage.newTokens, 140);
    assert.deepEqual(usage.sessions, { known: 2, of: 2 });
  });

  it('lists the sessions with name, short id, model and tokens, listed or not; null tokens where no transcript is left', () => {
    const rows = taskSessionRows(finished, [], new Map([['s1', tokens(100)]]));
    assert.deepEqual(rows.map((r) => [r.name, r.id, r.model, r.newTokens, r.listed]), [['w5', 's1', 'opus-5-5', 100, false], ['w5', 's2', null, null, false]]);
    const live = taskSessionRows({ ...finished, sessions: [rec('abcdef123456', 'w5', NOW)] }, [{ sessionId: 'abcdef123456', name: 'w5', startedAt: NOW }], new Map());
    assert.deepEqual([live[0]!.id, live[0]!.listed], ['abcdef12', true]);
  });

  it("reads a tracked session's transcript although it is older than the session window, and an untracked one not", async () => {
    const dir = tmpScratch(null, 'task-sessions');
    mkdirSync(path.join(dir, '-p'), { recursive: true });
    const line = `${JSON.stringify({ type: 'assistant', timestamp: new Date(NOW - 90 * DAY).toISOString(), message: { id: 'm1', model: 'claude-opus-5-5', usage: { input_tokens: 70, output_tokens: 0 } } })}\n`;
    for (const id of ['kept', 'dropped']) {
      const file = path.join(dir, '-p', `${id}.jsonl`);
      writeFileSync(file, line);
      utimesSync(file, new Date(NOW - 90 * DAY), new Date(NOW - 90 * DAY));
    }
    const ledger = new TokenLedger(dir, 14, 30);
    ledger.track(['kept']);
    await ledger.update(NOW);
    assert.equal(newTokens(ledger.sessions().get('kept')!), 70);
    assert.equal(ledger.sessions().has('dropped'), false);
  });
});
