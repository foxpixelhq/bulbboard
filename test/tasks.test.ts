// The orchestrator's task board: src/tasks.ts keeps the list on disk (worklist.json), in order, and
// follows the sessions its workers run in. The clock is the test's own, so "older than a week" is exact.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { demoMachine } from '../src/demo.ts';
import { type Task, type TaskResult, TaskStore, hasTask, sessionOfTask, taskOfSession, taskViews, workerLamp } from '../src/tasks.ts';
import { buildState } from '../src/state.ts';
import type { Write } from '../src/store.ts';
import { StoreFileError } from '../src/storeFile.ts';
import { background, lateWrite } from './helpers.ts';
import { sessionView } from '../src/state.ts';
import { NO_READING } from '../src/transcripts.ts';

const DAY = 24 * 60 * 60_000;
const T0 = Date.UTC(2026, 10, 12, 12, 0);

/** A store in a scratch folder with a clock the test moves. */
async function scratch(options: { write?: Write } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'bulbboard-tasks-'));
  const file = path.join(dir, 'worklist.json');
  const clock = { now: T0 };
  const open = () => TaskStore.load(file, { now: () => clock.now, write: options.write });
  return { dir, file, clock, open, done: () => rm(dir, { recursive: true, force: true }) };
}

const titles = (store: TaskStore, state?: Task['state']) => store.list().filter((t) => !state || t.state === state).map((t) => t.title);
const ok = (result: TaskResult): { task: Task } => {
  if ('error' in result) assert.fail(`refused: ${result.error}`);
  return result;
};
const refused = (result: object): string => {
  assert.ok('error' in result, 'should have been refused');
  return String((result as { error: string }).error);
};

describe('TaskStore', () => {
  it('adds tasks in order, with ids that are never reused, and keeps them across a restart', async () => {
    const s = await scratch();
    try {
      const store = await s.open();
      assert.deepEqual(store.list(), []);
      const a = ok(await store.add({ title: 'Lamp wording', note: 'Words for each lamp' }));
      const b = ok(await store.add({ title: 'Task board' }));
      assert.deepEqual([a.task.id, b.task.id], ['t1', 't2']);
      assert.deepEqual(
        { state: a.task.state, order: a.task.order, note: a.task.note, worker: a.task.worker, addedAt: a.task.addedAt, startedAt: a.task.startedAt, finishedAt: a.task.finishedAt },
        { state: 'next', order: 1, note: 'Words for each lamp', worker: null, addedAt: T0, startedAt: null, finishedAt: null },
      );
      assert.equal(b.task.order, 2);

      // A cleared list does not hand out an id again.
      ok(await store.drop('t2'));
      s.clock.now = T0 + 8 * DAY;
      assert.equal(await store.clearFinished(), 1);
      assert.equal(ok(await store.add({ title: 'Another' })).task.id, 't3');

      const again = await s.open();
      assert.deepEqual(titles(again), ['Lamp wording', 'Another']);
      assert.equal(ok(await again.add({ title: 'After restart' })).task.id, 't4');
      const onDisk = JSON.parse(await readFile(s.file, 'utf8'));
      assert.equal(onDisk.tasks.length, 3);
      assert.equal(onDisk.nextId, 5);
    } finally {
      await s.done();
    }
  });

  it('puts a task first in To do with next, or right after another with after, and moves one before or after another', async () => {
    const s = await scratch();
    try {
      const store = await s.open();
      for (const title of ['one', 'two', 'three']) ok(await store.add({ title }));
      ok(await store.add({ title: 'urgent', position: { next: true } }));
      assert.deepEqual(titles(store), ['urgent', 'one', 'two', 'three']);
      ok(await store.add({ title: 'between', position: { after: 't1' } }));
      assert.deepEqual(titles(store), ['urgent', 'one', 'between', 'two', 'three']);
      assert.match(refused(await store.add({ title: 'lost', position: { after: 't99' } })), /No task t99/);

      ok(await store.move('t3', { before: 't1' }));
      assert.deepEqual(titles(store), ['urgent', 'three', 'one', 'between', 'two']);
      ok(await store.move('t3', { after: 't2' }));
      assert.deepEqual(titles(store), ['urgent', 'one', 'between', 'two', 'three']);
      assert.deepEqual(
        store.list().map((t) => t.order),
        [1, 2, 3, 4, 5],
        'order is the position in the list',
      );
      assert.match(refused(await store.move('t1', { before: 't1' })), /itself/);
      assert.match(refused(await store.move('t1', { before: 't99' })), /No task t99/);
      assert.match(refused(await store.move('t99', { before: 't1' })), /No task t99/);

      ok(await store.start('t2', { worker: 'app-one' }));
      assert.match(refused(await store.move('t2', { before: 't1' })), /Only tasks in To do/);
      assert.match(refused(await store.move('t1', { before: 't2' })), /Only tasks in To do/);

      const again = await s.open();
      assert.deepEqual(titles(again), titles(store), 'the order survives a restart');
    } finally {
      await s.done();
    }
  });

  it('starts a task with its worker, model, effort and branch, and finishes it with the release', async () => {
    const s = await scratch();
    try {
      const store = await s.open();
      ok(await store.add({ title: 'Task board' }));
      s.clock.now = T0 + 5 * 60_000;
      const started = ok(await store.start('t1', { worker: 'bulbboard-board', model: 'opus', effort: 'high', branch: 'worktree-task-board' })).task;
      assert.deepEqual(
        { state: started.state, worker: started.worker, model: started.model, effort: started.effort, branch: started.branch, startedAt: started.startedAt },
        { state: 'in-progress', worker: 'bulbboard-board', model: 'opus', effort: 'high', branch: 'worktree-task-board', startedAt: T0 + 5 * 60_000 },
      );
      s.clock.now = T0 + HOUR;
      const finished = ok(await store.finish('t1', { release: '0.13.0' })).task;
      assert.deepEqual({ state: finished.state, release: finished.release, finishedAt: finished.finishedAt, startedAt: finished.startedAt }, { state: 'done', release: '0.13.0', finishedAt: T0 + HOUR, startedAt: T0 + 5 * 60_000 });
      assert.match(refused(await store.finish('t1', {})), /already done/);
      assert.match(refused(await store.start('t1', { worker: 'x' })), /already done/);
      assert.match(refused(await store.drop('t1')), /already done/);
    } finally {
      await s.done();
    }
  });

  it('edits a title and a note, checks them as add does, and keeps an older long note until it is the one changed', async () => {
    const s = await scratch();
    try {
      const store = await s.open();
      const t1 = ok(await store.add({ title: 'Old title', note: 'Old note' })).task.id;
      assert.deepEqual([ok(await store.edit(t1, { title: 'New title' })).task.title, store.get(t1)?.note], ['New title', 'Old note']);
      assert.equal(ok(await store.edit(t1, { note: 'New note' })).task.note, 'New note');
      assert.match(refused(await store.edit('t99', { title: 'x' })), /No task t99/);
      assert.match(refused(await store.edit(t1, { title: '  ' })), /title/i);
      assert.match(refused(await store.edit(t1, { note: 'n'.repeat(241) })), /240.*--details/);
      assert.deepEqual([store.get(t1)?.title, store.get(t1)?.note], ['New title', 'New note'], 'a refusal changes nothing');
      // A note saved before the limit (up to 600) loads as it is, and a title edit leaves it alone.
      const long = 'l'.repeat(500);
      await writeFile(s.file, JSON.stringify({ nextId: 2, tasks: [{ id: 't1', title: 'Old', note: long, state: 'next', order: 1, worker: null, model: null, effort: null, branch: null, release: null, addedAt: T0, startedAt: null, finishedAt: null }] }));
      const again = await s.open();
      assert.equal(again.get('t1')?.note, long);
      assert.equal(ok(await again.edit('t1', { title: 'Renamed' })).task.note, long);
      assert.match(refused(await again.edit('t1', { note: long })), /240/, 'but writing it again is refused');
    } finally {
      await s.done();
    }
  });

  it('refuses what makes no sense, with the reason', async () => {
    const s = await scratch();
    try {
      const store = await s.open();
      assert.match(refused(await store.add({ title: '   ' })), /title/i);
      assert.match(refused(await store.add({ title: 'x'.repeat(121) })), /120/);
      assert.match(refused(await store.add({ title: 'ok', note: 'n'.repeat(241) })), /240.*--details/);
      ok(await store.add({ title: 'one' }));
      ok(await store.add({ title: 'two' }));
      assert.match(refused(await store.start('t1', { worker: 'not a name!' })), /name/);
      assert.match(refused(await store.start('t1', { worker: '' })), /worker/i);
      ok(await store.start('t1', { worker: 'w-1' }));
      assert.match(refused(await store.start('t2', { worker: 'w-1' })), /already works on t1/);
      assert.match(refused(await store.finish('t2', { release: 'soon' })), /X\.Y\.Z/);
      assert.match(refused(await store.start('t99', { worker: 'w-2' })), /No task t99/);
      ok(await store.drop('t2'));
      assert.match(refused(await store.drop('t2')), /already dropped/);
      assert.match(refused(await store.start('t2', { worker: 'w-2' })), /dropped/);
      // A title is one line, however it came.
      assert.equal(ok(await store.add({ title: 'two\nlines\tof   text' })).task.title, 'two lines of text');
    } finally {
      await s.done();
    }
  });

  it('writes in the order the changes were made, even when an earlier write lands late', async () => {
    const late = lateWrite();
    const s = await scratch({ write: late.write });
    try {
      const store = await s.open();
      late.holdNext();
      const first = store.add({ title: 'first' });
      const second = store.add({ title: 'second' });
      await Promise.all([first, second]);
      const again = await s.open();
      assert.deepEqual(titles(again), ['first', 'second']);
    } finally {
      await s.done();
    }
  });

  it('refuses a file it cannot read, and ignores entries that are not tasks', async () => {
    const s = await scratch();
    try {
      await writeFile(s.file, '{ not json');
      await assert.rejects(s.open(), StoreFileError);
      assert.equal(await readFile(s.file, 'utf8'), '{ not json', 'the broken file is left as it is');
      await writeFile(
        s.file,
        JSON.stringify({
          nextId: 9,
          tasks: [
            { id: 't3', title: 'Kept', note: '', state: 'next', order: 1, worker: null, model: null, effort: null, branch: null, release: null, addedAt: T0, startedAt: null, finishedAt: null },
            { id: 'bad', title: 'No', state: 'next' },
            { id: 't4', title: 'Unknown state', note: '', state: 'maybe', order: 2, addedAt: T0 },
            'nonsense',
          ],
        }),
      );
      const store = await s.open();
      assert.deepEqual(titles(store), ['Kept']);
      assert.equal(ok(await store.add({ title: 'New' })).task.id, 't9', 'the counter in the file is kept');
    } finally {
      await s.done();
    }
  });
});

describe('clearing finished tasks', () => {
  it('removes done and dropped tasks older than a week, and nothing else', async () => {
    const s = await scratch();
    try {
      const store = await s.open();
      for (const title of ['old done', 'old dropped', 'fresh done', 'edge', 'open', 'running']) ok(await store.add({ title }));
      ok(await store.start('t6', { worker: 'w-6' }));
      ok(await store.finish('t1', {}));
      ok(await store.drop('t2'));
      s.clock.now = T0 + 3 * DAY;
      ok(await store.finish('t3', {}));
      s.clock.now = T0 + 2 * DAY;
      ok(await store.finish('t4', {}));
      // t1 and t2 finished at T0; t4 at T0 + 2 days. Now is T0 + 7 days + 1 ms: t1 and t2 are older than a week, t4 is not.
      s.clock.now = T0 + 7 * DAY + 1;
      assert.equal(await store.clearFinished(), 2);
      assert.deepEqual(titles(store).sort(), ['edge', 'fresh done', 'open', 'running']);
      // Exactly a week is not older than a week.
      s.clock.now = T0 + 2 * DAY + 7 * DAY;
      assert.equal(await store.clearFinished(), 0);
      s.clock.now += 1;
      assert.equal(await store.clearFinished(), 1);
      assert.deepEqual(titles(await s.open()).sort(), ['fresh done', 'open', 'running']);
    } finally {
      await s.done();
    }
  });
});

const live = (name: string, extra: Parameters<typeof background>[0] = {}) => background({ name, id: name.slice(0, 8).padEnd(8, '0'), ...extra });
const view = (s: ReturnType<typeof background>, over: Partial<ReturnType<typeof sessionView>> = {}) => ({ ...sessionView(s, NO_READING, null), ...over });

describe('the sessions a task follows', () => {
  it('says what a worker is doing in the words of the lamps', () => {
    const lamp = (s: ReturnType<typeof background>, over: Partial<ReturnType<typeof sessionView>> = {}) => workerLamp(view(s, over));
    assert.equal(lamp(live('w', { activity: 'busy', status: 'busy' })), 'busy');
    assert.equal(lamp(live('w', { activity: 'waiting', status: 'waiting' }), { fresh: false }), 'waiting');
    assert.equal(lamp(live('w', { activity: 'waiting', status: 'waiting' }), { fresh: true }), 'idle', 'a worker that never got its task waits for no one');
    assert.equal(lamp(live('w', { activity: 'idle' })), 'idle');
    assert.equal(lamp(live('w', { activity: 'idle' }), { activity: 'limited' }), 'limited');
    assert.equal(lamp(live('w', { activity: 'idle' }), { activity: 'interrupted' }), 'idle');
    assert.equal(lamp(live('w', { activity: 'idle' }), { endedAtLimit: { window: 'fiveHour', usedPercent: 100, resetsAt: 1, endedAt: 0 } }), 'limited');
    assert.equal(lamp(live('w', { activity: 'busy' }), { waitingOn: { sessionId: 'x', what: 'CI', since: 1, until: 2 } }), 'others');
    assert.equal(lamp(live('w', { live: false, activity: 'stopped' })), 'stopped');
  });

  it('follows the session of the worker by name: a live one first, else the newest, else no session', () => {
    const store = [task({ id: 't1', worker: 'w-1', state: 'in-progress' }), task({ id: 't2', worker: 'gone', state: 'in-progress' }), task({ id: 't3', state: 'next' })];
    const sessions = [
      view(live('w-1', { live: false, activity: 'stopped', startedAt: 9 })),
      view(live('w-1', { id: 'bbbb2222', sessionId: 'bbbb2222-0000-4000-8000-000000000000', activity: 'busy', startedAt: 5 })),
    ];
    const views = taskViews(store, sessions);
    assert.deepEqual(
      views.map((t) => [t.id, t.session]),
      [
        ['t1', 'busy'],
        ['t2', 'off'],
        ['t3', null],
      ],
    );
  });

  it('turns a task that waits on you into waiting-for-you, and back, saving only when something changed', async () => {
    const writes: string[] = [];
    const s = await scratch({ write: async (_file: string, text: string) => void writes.push(text) });
    try {
      const store = await s.open();
      ok(await store.add({ title: 'Board' }));
      ok(await store.add({ title: 'Docs' }));
      ok(await store.start('t1', { worker: 'w-1' }));
      const working = [view(live('w-1', { activity: 'busy' }))];
      assert.equal(await store.sync(working), true, 'the first sight of the session records its id on the task');
      writes.length = 0;
      assert.equal(await store.sync(working), false);
      assert.equal(writes.length, 0, 'nothing changed, nothing written');

      const waiting = [view(live('w-1', { activity: 'waiting', status: 'waiting' }), { fresh: false })];
      assert.equal(await store.sync(waiting), true);
      assert.equal(store.list()[0]!.state, 'waiting-for-you');
      assert.equal(JSON.parse(writes.at(-1)!).tasks[0].state, 'waiting-for-you');
      assert.equal(await store.sync(waiting), false, 'already says so');
      assert.equal(await store.sync([view(live('w-1', { activity: 'waiting', status: 'waiting' }), { fresh: true })]), true, 'a worker that never got its task waits for no one: back to in-progress');
      assert.equal(store.list()[0]!.state, 'in-progress');
      assert.equal(await store.sync(waiting), true);

      assert.equal(await store.sync(working), true);
      assert.equal(store.list()[0]!.state, 'in-progress');
      // A worker that is gone leaves the task as it is: the orchestrator closes it.
      assert.equal(await store.sync([]), false);
      assert.equal(store.list()[0]!.state, 'in-progress');
      // Done and next tasks do not follow a session.
      ok(await store.finish('t1', {}));
      assert.equal(await store.sync(waiting), false);
      assert.equal(store.list()[0]!.state, 'done');
      assert.equal(store.list()[1]!.state, 'next');
    } finally {
      await s.done();
    }
  });
});

describe('Calls for you', () => {
  it('names the task a waiting worker works on', () => {
    const machine = demoMachine(T0);
    const waiting = machine.inputs.sessions.data!.sessions.find((x) => x.live && x.activity === 'waiting' && x.name && x.kind === 'background' && !x.fresh)!;
    assert.ok(waiting, 'the demo has a waiting worker');
    const tasks = [task({ id: 't7', title: 'Idempotency keys', worker: waiting.name, state: 'waiting-for-you' }), task({ id: 't8', title: 'Not this one', worker: 'other', state: 'in-progress' })];
    // A second worker waiting on no task, so the cards that must not name t7 are there to look at.
    const second = { ...waiting, id: 'bbbbbbb9', sessionId: 'bbbbbbb9-0000-4000-8000-000000000000', name: 'second-waiter' };
    const sessions = { ...machine.inputs.sessions, data: { ...machine.inputs.sessions.data!, sessions: [...machine.inputs.sessions.data!.sessions, second] } };
    const state = buildState({ ...machine.inputs, sessions, tasks });
    const need = state.needsYou.find((n) => n.kind === 'waiting' && n.sessionId === waiting.sessionId);
    assert.ok(need && need.kind === 'waiting');
    assert.deepEqual(need.task, { id: 't7', title: 'Idempotency keys' });
    const others = state.needsYou.filter((n) => n.kind === 'waiting' && n.sessionId !== waiting.sessionId);
    assert.ok(others.some((n) => n.kind === 'waiting' && n.sessionId === second.sessionId), 'the second worker waits too');
    for (const n of others) assert.equal(n.kind === 'waiting' && (n.task ?? null), null);
    assert.equal(state.tasks.items.find((t) => t.id === 't7')!.session, 'waiting');
  });
});

function task(extra: Partial<Task>): Task {
  return {
    id: 't1',
    title: 'A task',
    note: '',
    state: 'next',
    order: 1,
    worker: null,
    sessionId: null,
    repo: null,
    model: null,
    effort: null,
    branch: null,
    release: null,
    addedAt: T0,
    startedAt: null,
    finishedAt: null,
    addedBy: null,
    changes: [],
    ...extra,
  };
}

const HOUR = 60 * 60_000;

describe('a task’s repo and session', () => {
  const app = { name: 'app', path: '/code/app' };
  const web = { name: 'web', path: '/code/web' };

  it('keeps a repo given on add, takes the worker’s on start, and loads tasks written before either', async () => {
    const s = await scratch();
    try {
      await writeFile(
        s.file,
        JSON.stringify({ nextId: 2, tasks: [{ id: 't1', title: 'Old', note: '', state: 'next', order: 1, worker: null, model: null, effort: null, branch: null, release: null, addedAt: T0, startedAt: null, finishedAt: null }] }),
      );
      const store = await s.open();
      assert.deepEqual([store.get('t1')!.repo, store.get('t1')!.sessionId], [null, null], 'an older task is still valid, with no repo');
      const added = ok(await store.add({ title: 'In app', repo: app })).task;
      assert.deepEqual(added.repo, app);
      ok(await store.start('t1', { worker: 'w1', repo: web }));
      ok(await store.start(added.id, { worker: 'w2' }));
      const again = await s.open();
      assert.deepEqual(again.get('t1')!.repo, web, 'the worker’s repo, kept on disk');
      assert.deepEqual(again.get(added.id)!.repo, app, 'a start that knows no repo leaves the given one');
      await writeFile(s.file, JSON.stringify({ tasks: [{ id: 't5', title: 'Odd repo', note: '', state: 'next', order: 1, addedAt: T0, repo: { name: 'x', path: 'relative/path' }, sessionId: '../../etc' }] }));
      const odd = (await s.open()).get('t5')!;
      assert.deepEqual([odd.repo, odd.sessionId], [null, null], 'a repo that is no full path and an id that is no id are dropped, the task kept');
    } finally {
      await s.done();
    }
  });

  it('adopts a session as a task in progress joined to it, before Next, once', async () => {
    const s = await scratch();
    try {
      const store = await s.open();
      ok(await store.add({ title: 'Planned' }));
      const adopted = ok(await store.adopt({ title: 'Faster export', note: '', sessionId: 'abc-123', worker: null, repo: app })).task;
      assert.deepEqual(
        { state: adopted.state, worker: adopted.worker, sessionId: adopted.sessionId, repo: adopted.repo, startedAt: adopted.startedAt },
        { state: 'in-progress', worker: null, sessionId: 'abc-123', repo: app, startedAt: T0 },
      );
      assert.deepEqual(titles(store), ['Faster export', 'Planned'], 'with what runs, before Next');
      assert.match(refused(await store.adopt({ title: 'Again', sessionId: 'abc-123', worker: null, repo: null })), /already on the plan as t2/);
      const named = ok(await store.adopt({ title: 'Named', sessionId: 'def-456', worker: 'docs-1', repo: null })).task;
      assert.equal(named.worker, 'docs-1', 'a worker name it can carry');
      assert.match(refused(await store.adopt({ title: 'Same worker', sessionId: 'ghi-789', worker: 'docs-1', repo: null })), /already on the plan/);
      const odd = ok(await store.adopt({ title: 'Odd name', sessionId: 'jkl-000', worker: 'has spaces/and slashes', repo: null })).task;
      assert.equal(odd.worker, null, 'a name that is no worker name is left out; the id joins it');
      assert.match(refused(await store.adopt({ title: 'Bad', sessionId: '../x', worker: null, repo: null })), /not a session id/);
      assert.match(refused(await store.adopt({ title: '  ', sessionId: 'mno-111', worker: null, repo: null })), /title/);
    } finally {
      await s.done();
    }
  });

  it('follows a task’s session by id before its name, shows its steps only while it is live, and knows which sessions have a task', () => {
    const steps = { done: 2, total: 5, current: 'Writing tests' };
    const live = { sessionId: 'abc-123', name: null, live: true, activity: 'busy', fresh: false, startedAt: 1, steps };
    const other = { sessionId: 'zzz', name: 'w1', live: true, activity: 'idle', fresh: false, startedAt: 2, steps: null };
    const tasks: Task[] = [
      task({ id: 't1', state: 'in-progress', sessionId: 'abc-123', worker: 'w1' }),
      task({ id: 't2', state: 'in-progress', worker: 'w1' }),
      task({ id: 't3', state: 'done', sessionId: 'gone' }),
    ];
    assert.equal(sessionOfTask([other, live], tasks[0]!), live, 'the id wins over the name');
    const views = taskViews(tasks, [other, live]);
    assert.deepEqual(views.map((v) => [v.id, v.session, v.steps]), [['t1', 'busy', steps], ['t2', 'idle', null], ['t3', 'off', null]]);
    assert.equal(taskViews(tasks, [{ ...live, live: false }])[0]!.steps, null, 'no steps from a session that ended');
    assert.equal(taskOfSession(tasks, { name: null, sessionId: 'abc-123' })?.id, 't1');
    assert.equal(hasTask(tasks, { name: null, sessionId: 'gone' }), true, 'a finished task still holds its session');
    assert.equal(hasTask(tasks, { name: 'w9', sessionId: 'free' }), false);
    assert.equal(hasTask(tasks, { name: 'w1', sessionId: 'free' }), true, 'by its name as a worker');
  });
});

describe('fields modules keep on a task', () => {
  it('keeps them under each module’s id across a restart, also for a module not installed, through every change', async () => {
    const s = await scratch();
    try {
      const store = await s.open();
      const added = ok(await store.add({ title: 'Refund limits', modules: { notes: { estimate: '  M  ', empty: '' }, billing: { plan: 'pro' } } }));
      assert.deepEqual(added.task.modules, { notes: { estimate: 'M' }, billing: { plan: 'pro' } }, 'trimmed, empty ones left out');
      const plain = ok(await store.add({ title: 'Plain' }));
      assert.equal('modules' in plain.task, false, 'a task without module fields is as it always was');
      const adopted = ok(await store.adopt({ title: 'Running', sessionId: 'sess-1', worker: 'w1', repo: null, modules: { notes: { estimate: 'L' } } }));
      assert.deepEqual(adopted.task.modules, { notes: { estimate: 'L' } });
      // The core reads none of them; starting, syncing and finishing leave them as they are.
      ok(await store.start(added.task.id, { worker: 'w2' }));
      await store.sync([]);
      ok(await store.finish(added.task.id, { release: '1.2.3' }));
      // Fields written by a module that is not installed, or by a newer one, put in the file by hand.
      const raw = JSON.parse(await readFile(s.file, 'utf8'));
      const plainAt = raw.tasks.findIndex((t: { id: string }) => t.id === plain.task.id);
      raw.tasks[plainAt].modules = { future: { anything: 'kept' }, 'Bad Id': { x: 'dropped' }, notes: { estimate: 42, note: 'kept too' } };
      await writeFile(s.file, JSON.stringify(raw));
      const again = await s.open();
      assert.deepEqual(again.get(added.task.id)?.modules, { notes: { estimate: 'M' }, billing: { plan: 'pro' } });
      assert.equal(again.get(added.task.id)?.state, 'done');
      assert.deepEqual(again.get(plain.task.id)?.modules, { future: { anything: 'kept' }, notes: { note: 'kept too' } });
      assert.deepEqual(again.get(adopted.task.id)?.modules, { notes: { estimate: 'L' } });
      // The state passes them on as they are, for the page.
      const view = taskViews(again.list(), []).find((t) => t.id === added.task.id);
      assert.deepEqual(view?.modules, { notes: { estimate: 'M' }, billing: { plan: 'pro' } });
    } finally {
      await s.done();
    }
  });

  it('refuses module fields that are not text under a module id and a field name, with the reason', async () => {
    const s = await scratch();
    try {
      const store = await s.open();
      const tooMany = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`m${i}`, { a: 'x' }]));
      const cases: Array<[unknown, RegExp]> = [
        ['text', /Module fields are an object/],
        [{ 'Not An Id': { a: 'x' } }, /is not a module id/],
        [{ notes: 'M' }, /The fields of module notes are an object/],
        [{ notes: { 'bad key': 'x' } }, /is not a field name of module notes/],
        [{ notes: { estimate: 7 } }, /The field estimate of module notes is text/],
        [{ notes: { estimate: 'x'.repeat(201) } }, /at most 200 characters/],
        [tooMany, /at most 8 modules/],
        [{ notes: Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`f${i}`, 'x'])) }, /at most 8 fields/],
      ];
      for (const [modules, reason] of cases) assert.match(refused(await store.add({ title: 'T', modules })), reason, JSON.stringify(modules));
      assert.match(refused(await store.adopt({ title: 'T', sessionId: 's', worker: null, repo: null, modules: 'text' })), /Module fields are an object/);
      assert.deepEqual(store.list(), [], 'nothing was added');
    } finally {
      await s.done();
    }
  });
});

describe('TaskStore: who wrote each task, and proposals', () => {
  const orchestrator = { kind: 'orchestrator' } as const;
  const page = { kind: 'page' } as const;
  const w1 = { kind: 'session', sessionId: 'w1-conv', name: 'w1' } as const;

  it('keeps who added a task and who moved it to each state, across a restart', async () => {
    const s = await scratch();
    try {
      const store = await s.open();
      ok(await store.add({ title: 'Planned', by: orchestrator }));
      ok(await store.start('t1', { worker: 'w1' }, orchestrator));
      s.clock.now = T0 + 1000;
      ok(await store.finish('t1', {}, page));
      ok(await store.adopt({ title: 'Adopted', sessionId: 'w2-conv', worker: 'w2', repo: null, by: page }));
      ok(await store.add({ title: 'Doomed', by: page }));
      ok(await store.drop('t3', orchestrator));
      const again = await s.open();
      const [t1, t2, t3] = ['t1', 't2', 't3'].map((id) => again.get(id)!);
      assert.deepEqual(t1!.addedBy, orchestrator);
      assert.deepEqual(t1!.changes, [
        { to: 'in-progress', by: orchestrator, at: T0 },
        { to: 'done', by: page, at: T0 + 1000 },
      ]);
      assert.deepEqual([t2!.addedBy, t2!.changes], [page, []]);
      assert.deepEqual(t3!.changes, [{ to: 'dropped', by: orchestrator, at: T0 + 1000 }]);
    } finally {
      await s.done();
    }
  });

  it('keeps a proposal out of Next until it is accepted, and will not start or finish it before', async () => {
    const s = await scratch();
    try {
      const store = await s.open();
      ok(await store.add({ title: 'One', by: orchestrator }));
      const proposal = ok(await store.add({ title: 'From a worker', by: w1, proposal: true }));
      assert.equal(proposal.task.state, 'proposed');
      assert.deepEqual(titles(store, 'next'), ['One']);
      assert.match(refused(await store.start('t2', { worker: 'w9' }, orchestrator)), /proposal.*accept/i);
      assert.match(refused(await store.finish('t2', {}, orchestrator)), /proposal/i);
      assert.match(refused(await store.accept('t1', page)), /not a proposal/i);
      ok(await store.add({ title: 'Two', by: orchestrator }));
      const accepted = ok(await store.accept('t2', page, { next: true }));
      assert.equal(accepted.task.state, 'next');
      assert.deepEqual(titles(store, 'next'), ['From a worker', 'One', 'Two']);
      assert.deepEqual(accepted.task.addedBy, w1);
      assert.deepEqual(accepted.task.changes, [{ to: 'next', by: page, at: T0 }]);
      ok(await store.accept((ok(await store.add({ title: 'Last', by: w1, proposal: true }))).task.id, orchestrator));
      assert.deepEqual(titles(store, 'next'), ['From a worker', 'One', 'Two', 'Last'], 'accepted without a place: last in To do');
      // A proposal can be dropped; clearing finished tasks keeps one that is still open.
      ok(await store.add({ title: 'Never mind', by: w1, proposal: true }));
      ok(await store.drop('t5', w1));
      s.clock.now = T0 + 8 * DAY;
      ok(await store.add({ title: 'Later idea', by: w1, proposal: true }));
      await store.clearFinished();
      assert.deepEqual(titles(store, 'proposed'), ['Later idea']);
    } finally {
      await s.done();
    }
  });

  it('loads tasks written before authors as having none, and leaves out an author it cannot read', async () => {
    const s = await scratch();
    try {
      await writeFile(
        s.file,
        JSON.stringify({
          nextId: 3,
          tasks: [
            { id: 't1', title: 'Old', note: '', state: 'next', addedAt: T0 },
            {
              id: 't2',
              title: 'Odd',
              note: '',
              state: 'done',
              addedAt: T0,
              addedBy: { kind: 'boss' },
              changes: [{ to: 'done', by: 'me', at: T0 }, { to: 'done', by: { kind: 'session', sessionId: 'x y', name: null }, at: T0 }, { to: 'nowhere', by: { kind: 'page' }, at: T0 }],
            },
          ],
        }),
      );
      const store = await s.open();
      assert.deepEqual(store.list().map((t) => [t.id, t.addedBy, t.changes]), [['t1', null, []], ['t2', null, []]]);
      ok(await store.start('t1', { worker: 'w1' }, orchestrator));
    } finally {
      await s.done();
    }
  });
});

describe('TaskStore: the spec of a task', () => {
  const SPEC = 'Problem: Nobody can share the plan.\nDiscovery:\n- Nothing exports it.\nSolution: Export the open tasks.\nRequirements:\n- A file.\n- Open tasks only.\n- A test.';
  const PAGE = { via: 'page', quote: null, messageAt: null } as const;

  it('keeps a spec on its task across a restart; accepting binds it to the version shown, and other words void it', async () => {
    const s = await scratch();
    try {
      const store = await s.open();
      ok(await store.add({ title: 'Export' }));
      const written = ok(await store.setSpec('t1', SPEC, 'orchestrator'));
      const hash = written.task.spec!.hash;
      assert.deepEqual(
        { ...written.task.spec, hash: 'h' },
        { problem: 'Nobody can share the plan.', discovery: ['Nothing exports it.'], solution: 'Export the open tasks.', requirements: ['A file.', 'Open tasks only.', 'A test.'], hash: 'h', at: T0, by: 'orchestrator', accepted: null },
      );
      assert.match(refused(await store.acceptSpec('t1', 'stale', PAGE)), /changed since it was shown/);
      s.clock.now = T0 + 1000;
      const accepted = ok(await store.acceptSpec('t1', hash, { via: 'chat', quote: 'tak', messageAt: T0 + 500 }));
      assert.deepEqual(accepted.task.spec!.accepted, { hash, at: T0 + 1000, via: 'chat', quote: 'tak', messageAt: T0 + 500 });
      assert.deepEqual((await s.open()).get('t1')!.spec, accepted.task.spec, 'kept in the file');

      // The same words again change nothing; other words are a new version, not accepted.
      assert.equal(ok(await store.setSpec('t1', SPEC, 'orchestrator')).task.spec!.accepted?.hash, hash);
      const changed = ok(await store.setSpec('t1', SPEC.replace('A test.', 'Two tests.'), 'orchestrator'));
      assert.notEqual(changed.task.spec!.hash, hash);
      assert.equal(changed.task.spec!.accepted, null, 'an edit after the accept voids it');
      assert.match(refused(await store.acceptSpec('t1', hash, PAGE)), /changed since it was shown/, 'the old version cannot be accepted');
      assert.equal((await s.open()).get('t1')!.spec!.accepted, null);

      assert.match(refused(await store.setSpec('t1', 'Problem: only', 'orchestrator')), /has no Discovery/);
      assert.match(refused(await store.acceptSpec('t9', hash, PAGE)), /No task t9/);
      ok(await store.add({ title: 'No spec' }));
      assert.match(refused(await store.acceptSpec('t2', hash, PAGE)), /has no spec/);
      // One reply accepts one spec: the message that accepted t1's earlier version cannot accept another task's.
      ok(await store.add({ title: 'Another spec' }));
      const other = ok(await store.setSpec('t3', SPEC, 'orchestrator')).task.spec!.hash;
      const t1 = ok(await store.acceptSpec('t1', changed.task.spec!.hash, { via: 'chat', quote: 'tak', messageAt: T0 + 2000 }));
      assert.equal(t1.task.spec!.accepted?.messageAt, T0 + 2000);
      assert.match(refused(await store.acceptSpec('t3', other, { via: 'chat', quote: 'tak', messageAt: T0 + 2000 })), /already accepted the spec of t1; one reply accepts one spec/);
      ok(await store.acceptSpec('t3', other, { via: 'chat', quote: 'tak', messageAt: T0 + 3000 }));
      ok(await store.drop('t2'));
      assert.match(refused(await store.setSpec('t2', SPEC, 'orchestrator')), /dropped: a spec is written before the work/);
    } finally {
      await s.done();
    }
  });

  it('starts no worker on a task whose spec is not accepted; one without a spec starts as before', async () => {
    const s = await scratch();
    try {
      const store = await s.open();
      ok(await store.add({ title: 'With a spec' }));
      ok(await store.add({ title: 'A fix' }));
      const hash = ok(await store.setSpec('t1', SPEC, 'orchestrator')).task.spec!.hash;
      assert.match(refused(await store.start('t1', { worker: 'w1' })), /spec that is not accepted yet/);
      assert.match(store.problemStarting('t1', 'w1')?.error ?? '', /Nothing starts before/);
      ok(await store.start('t2', { worker: 'w2' }));
      ok(await store.acceptSpec('t1', hash, PAGE));
      assert.equal(ok(await store.start('t1', { worker: 'w1' })).task.state, 'in-progress');
    } finally {
      await s.done();
    }
  });
});
