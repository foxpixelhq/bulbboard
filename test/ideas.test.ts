// The Roadmap: src/ideas.ts keeps feature and business ideas for later on disk (ideas.json), apart from
// the task board, in order, in three columns; Move to plan turns an idea into a task (src/tasks.ts keeps the
// link back). The clock is the test's own.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type Idea, type IdeaResult, IdeaStore, MAX_IDEAS } from '../src/ideas.ts';
import { TaskStore } from '../src/tasks.ts';
import type { Write } from '../src/store.ts';
import { StoreFileError } from '../src/storeFile.ts';
import { lateWrite } from './helpers.ts';

const T0 = Date.UTC(2026, 10, 16, 12, 0);

async function scratch(options: { write?: Write; onScrub?: (where: string, hits: Record<string, number>) => void } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'bulbboard-ideas-'));
  const file = path.join(dir, 'ideas.json');
  const clock = { now: T0 };
  const open = () => IdeaStore.load(file, { now: () => clock.now, write: options.write, onScrub: options.onScrub });
  return { dir, file, clock, open, done: () => rm(dir, { recursive: true, force: true }) };
}

const ok = (result: IdeaResult): Idea => {
  if ('error' in result) assert.fail(`refused: ${result.error}`);
  return result.idea;
};
const refused = (result: object): string => {
  assert.ok('error' in result, 'should have been refused');
  return String((result as { error: string }).error);
};
const inColumn = (store: IdeaStore, column: Idea['column']) => store.list().filter((i) => i.column === column && i.plannedAt === null).map((i) => i.title);

describe('IdeaStore', () => {
  it('adds ideas with the fields the Roadmap shows, ids never given out again, and keeps them across a restart', async () => {
    const s = await scratch();
    try {
      const store = await s.open();
      assert.deepEqual(store.list(), []);
      const a = ok(await store.add({ title: 'Team plan', note: 'Per seat, with a shared board.', kind: 'business', repo: { name: 'app', path: '/code/app' }, by: 'page' }));
      const b = ok(await store.add({ title: 'Light theme for the Mac app', by: 'orchestrator' }));
      assert.deepEqual([a.id, b.id], ['i1', 'i2']);
      assert.deepEqual(
        { ...a },
        {
          id: 'i1',
          title: 'Team plan',
          note: 'Per seat, with a shared board.',
          kind: 'business',
          column: 'ideas',
          order: 1,
          repo: { name: 'app', path: '/code/app' },
          addedBy: 'page',
          addedAt: T0,
          movedAt: null,
          plannedAt: null,
          taskId: null,
        },
      );
      assert.deepEqual({ kind: b.kind, column: b.column, repo: b.repo, addedBy: b.addedBy, order: b.order }, { kind: 'feature', column: 'ideas', repo: null, addedBy: 'orchestrator', order: 2 });

      // A dropped idea's id is not handed out again, also after a restart.
      ok(await store.drop('i2'));
      const again = await s.open();
      assert.deepEqual(again.list().map((i) => i.id), ['i1']);
      assert.equal(ok(await again.add({ title: 'Third', by: 'page' })).id, 'i3');
    } finally {
      await s.done();
    }
  });

  it('puts an idea last in the column it is added to, and keeps each column in order', async () => {
    const s = await scratch();
    try {
      const store = await s.open();
      ok(await store.add({ title: 'one', by: 'page' }));
      ok(await store.add({ title: 'two', column: 'later', by: 'page' }));
      ok(await store.add({ title: 'three', by: 'page' }));
      ok(await store.add({ title: 'four', column: 'next-up', by: 'page' }));
      ok(await store.add({ title: 'five', column: 'later', by: 'page' }));
      assert.deepEqual(inColumn(store, 'ideas'), ['one', 'three']);
      assert.deepEqual(inColumn(store, 'later'), ['two', 'five']);
      assert.deepEqual(inColumn(store, 'next-up'), ['four']);
    } finally {
      await s.done();
    }
  });

  it('refuses what is not an idea: no title, a title over 120 characters, a long note, another kind or column', async () => {
    const s = await scratch();
    try {
      const store = await s.open();
      assert.match(refused(await store.add({ title: '  \n ', by: 'page' })), /Give the idea a title/);
      assert.match(refused(await store.add({ title: 'x'.repeat(121), by: 'page' })), /at most 120 characters/);
      ok(await store.add({ title: 'x'.repeat(120), by: 'page' }));
      assert.match(refused(await store.add({ title: 'ok', note: 'n'.repeat(241), by: 'page' })), /at most 240 characters \(241 given\)/);
      assert.match(refused(await store.add({ title: 'ok', kind: 'bug', by: 'page' })), /feature or a business idea/);
      assert.match(refused(await store.add({ title: 'ok', column: 'done', by: 'page' })), /A column is ideas, later, next-up/);
      assert.equal(store.list().length, 1, 'only the good one was kept');
    } finally {
      await s.done();
    }
  });

  it('keeps a title on one line and takes a secret out of a title and a note before anything is kept', async () => {
    const hits: string[] = [];
    const s = await scratch({ onScrub: (where) => void hits.push(where) });
    try {
      const store = await s.open();
      const key = ['sk', 'ant', 'api03', 'A'.repeat(40)].join('-');
      const idea = ok(await store.add({ title: `Two\nlines${String.fromCharCode(0x2028)}here ${key}`, note: `see ${key}`, by: 'page' }));
      assert.doesNotMatch(idea.title, new RegExp(`[\\n${String.fromCharCode(0x2028)}]`));
      assert.doesNotMatch(JSON.stringify(idea), /sk-ant/);
      assert.ok(hits.includes('an idea title') && hits.includes('an idea note'));
      assert.doesNotMatch(await readFile(s.file, 'utf8'), /sk-ant/);
    } finally {
      await s.done();
    }
  });

  it('moves an idea to the end of a column, or before or after another idea, and says when it moved', async () => {
    const s = await scratch();
    try {
      const store = await s.open();
      const a = ok(await store.add({ title: 'a', by: 'page' }));
      const b = ok(await store.add({ title: 'b', by: 'page' }));
      const c = ok(await store.add({ title: 'c', by: 'page' }));
      const d = ok(await store.add({ title: 'd', column: 'later', by: 'page' }));
      s.clock.now = T0 + 1000;

      const moved = ok(await store.move(a.id, { to: 'later' }));
      assert.deepEqual([moved.column, moved.movedAt], ['later', T0 + 1000]);
      assert.deepEqual(inColumn(store, 'later'), ['d', 'a'], 'last in the column');

      ok(await store.move(c.id, { before: b.id }));
      assert.deepEqual(inColumn(store, 'ideas'), ['c', 'b']);
      ok(await store.move(c.id, { after: b.id }));
      assert.deepEqual(inColumn(store, 'ideas'), ['b', 'c']);
      // Next to an idea of another column: it goes to that column, in that place.
      ok(await store.move(b.id, { before: d.id }));
      assert.deepEqual([inColumn(store, 'later'), inColumn(store, 'ideas')], [['b', 'd', 'a'], ['c']]);

      // The list keeps one running order, 1 first.
      assert.deepEqual(store.list().map((i) => i.order), [1, 2, 3, 4]);
      const again = await s.open();
      assert.deepEqual(inColumn(again, 'later'), ['b', 'd', 'a']);
    } finally {
      await s.done();
    }
  });

  it('refuses a move to nowhere: an unknown idea, itself, a column that is none', async () => {
    const s = await scratch();
    try {
      const store = await s.open();
      const a = ok(await store.add({ title: 'a', by: 'page' }));
      assert.match(refused(await store.move('i9', { to: 'later' })), /No idea i9/);
      assert.match(refused(await store.move(a.id, { before: 'i9' })), /No idea i9/);
      assert.match(refused(await store.move(a.id, { after: a.id })), /cannot move before or after itself/);
      assert.match(refused(await store.move(a.id, { to: 'done' as never })), /A column is/);
      assert.equal(store.get(a.id)?.movedAt, null, 'nothing moved');
    } finally {
      await s.done();
    }
  });

  it('plans an idea into a task last in To do that keeps the idea’s id, and marks the idea planned with the task’s', async () => {
    const s = await scratch();
    try {
      const ideas = await s.open();
      const tasks = await TaskStore.load(path.join(s.dir, 'worklist.json'), { now: () => s.clock.now });
      await tasks.add({ title: 'Already planned' });
      const idea = ok(await ideas.add({ title: 'Windows support', note: 'WSL first.', kind: 'business', repo: { name: 'app', path: '/code/app' }, column: 'next-up', by: 'page' }));
      s.clock.now = T0 + 5000;

      const planned = ok(
        await ideas.plan(idea.id, async (i) => {
          const added = await tasks.add({ title: i.title, note: i.note, repo: i.repo, idea: i.id });
          return 'error' in added ? added : { taskId: added.task.id };
        }),
      );
      assert.deepEqual([planned.taskId, planned.plannedAt], ['t2', T0 + 5000]);
      const task = tasks.get('t2')!;
      assert.deepEqual({ title: task.title, note: task.note, state: task.state, repo: task.repo, idea: task.idea, order: task.order }, { title: 'Windows support', note: 'WSL first.', state: 'next', repo: { name: 'app', path: '/code/app' }, idea: 'i1', order: 2 });

      // Planned: it left the columns, and it cannot be planned or moved again.
      assert.deepEqual(inColumn(ideas, 'next-up'), []);
      assert.match(refused(await ideas.plan(idea.id, async () => ({ taskId: 't9' }))), /already on the plan as t2/);
      assert.match(refused(await ideas.move(idea.id, { to: 'later' })), /already on the plan as t2/);
      assert.equal(tasks.list().length, 2, 'one idea made one task');

      // Both links survive a restart.
      const again = await s.open();
      assert.deepEqual([again.get('i1')?.taskId, again.get('i1')?.plannedAt], ['t2', T0 + 5000]);
      const tasksAgain = await TaskStore.load(path.join(s.dir, 'worklist.json'));
      assert.equal(tasksAgain.get('t2')?.idea, 'i1');
    } finally {
      await s.done();
    }
  });

  it('plans nothing when the task cannot be made, and never makes two tasks of one idea planned at once', async () => {
    const s = await scratch();
    try {
      const store = await s.open();
      const idea = ok(await store.add({ title: 'a', by: 'page' }));
      assert.match(refused(await store.plan(idea.id, async () => ({ error: 'There are already 500 tasks.', code: 'invalid' as const }))), /500 tasks/);
      assert.equal(store.get(idea.id)?.plannedAt, null, 'still an idea');
      assert.match(refused(await store.plan('i9', async () => ({ taskId: 't1' }))), /No idea i9/);

      let made = 0;
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      const make = async () => {
        made++;
        await held;
        return { taskId: 't1' };
      };
      const first = store.plan(idea.id, make);
      const second = await store.plan(idea.id, make);
      assert.match(refused(second), /being moved to the plan already/);
      release();
      ok(await first);
      assert.equal(made, 1);
    } finally {
      await s.done();
    }
  });

  it('is not planned when the save fails after the task was made, and plans cleanly on a retry', async () => {
    let failing = false;
    const s = await scratch({
      write: async (file, text) => {
        if (failing) throw new Error('disk full');
        await writeFile(file, text);
      },
    });
    try {
      const store = await s.open();
      const idea = ok(await store.add({ title: 'a', by: 'page' }));
      const before = await readFile(s.file, 'utf8');
      failing = true;
      await assert.rejects(store.plan(idea.id, async () => ({ taskId: 't1' })), /disk full/);
      assert.equal(await readFile(s.file, 'utf8'), before, 'the file is as it was');
      assert.deepEqual([store.get(idea.id)?.plannedAt, store.get(idea.id)?.taskId], [null, null], 'in memory too: not planned, so the page does not claim a task the file does not know');
      assert.deepEqual(inColumn(store, 'ideas'), ['a'], 'still in its column');
      // The id is free again: nothing is stuck "being planned".
      failing = false;
      ok(await store.plan(idea.id, async () => ({ taskId: 't1' })));
      assert.equal((await s.open()).get(idea.id)?.taskId, 't1');
    } finally {
      await s.done();
    }
  });

  it('neither moves nor drops an idea while it is being moved to the plan, and does both once it is done', async () => {
    const s = await scratch();
    try {
      const store = await s.open();
      const idea = ok(await store.add({ title: 'a', by: 'page' }));
      ok(await store.add({ title: 'b', by: 'page' }));
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      const planning = store.plan(idea.id, async () => {
        await held;
        return { taskId: 't1' };
      });
      assert.match(refused(await store.drop(idea.id)), /being moved to the plan right now/);
      assert.match(refused(await store.move(idea.id, { to: 'later' })), /being moved to the plan right now/);
      assert.equal(ok(await store.move('i2', { to: 'later' })).column, 'later', 'another idea moves meanwhile');
      release();
      ok(await planning);
      assert.equal(store.get(idea.id)?.taskId, 't1', 'the drop did not take it away from under the plan');
      assert.equal(ok(await store.drop(idea.id)).id, 'i1', 'and it can be dropped afterwards');
    } finally {
      await s.done();
    }
  });

  it('drops an idea, planned or not, and refuses one that is not there', async () => {
    const s = await scratch();
    try {
      const store = await s.open();
      const a = ok(await store.add({ title: 'a', by: 'page' }));
      ok(await store.add({ title: 'b', by: 'page' }));
      ok(await store.plan('i2', async () => ({ taskId: 't7' })));
      assert.equal(ok(await store.drop(a.id)).id, 'i1');
      assert.equal(ok(await store.drop('i2')).id, 'i2', 'a planned idea can be dropped too');
      assert.deepEqual(store.list(), []);
      assert.match(refused(await store.drop('i1')), /No idea i1/);
    } finally {
      await s.done();
    }
  });

  it('refuses a new idea past the most, until some are dropped', async () => {
    const s = await scratch({ write: async () => {} });
    try {
      const store = await s.open();
      for (let n = 0; n < MAX_IDEAS; n++) ok(await store.add({ title: `idea ${n}`, by: 'page' }));
      assert.match(refused(await store.add({ title: 'one more', by: 'page' })), new RegExp(`already ${MAX_IDEAS} ideas`));
      ok(await store.drop('i1'));
      ok(await store.add({ title: 'one more', by: 'page' }));
    } finally {
      await s.done();
    }
  });

  it('writes atomically: through the store’s own writer a private file renamed over the old one, no temp file left, and changes land in the order they were made', async () => {
    // The default writer: a temp file renamed away, never a half file.
    const own = await scratch();
    try {
      const store = await own.open();
      for (let n = 0; n < 5; n++) ok(await store.add({ title: `idea ${n}`, note: 'n'.repeat(200), by: 'page' }));
      assert.deepEqual(await readdir(own.dir), ['ideas.json'], 'nothing left beside the file');
      assert.equal((await stat(own.file)).mode & 0o777, 0o600, 'private to the user, as the task board is');
      const saved = JSON.parse(await readFile(own.file, 'utf8')) as { nextId: number; ideas: Array<{ title: string }> };
      assert.deepEqual([saved.nextId, saved.ideas.length], [6, 5]);
      const before = (await stat(own.file)).ino;
      ok(await store.add({ title: 'one more', by: 'page' }));
      assert.notEqual((await stat(own.file)).ino, before, 'a new file renamed over the old one, not a rewrite in place');
    } finally {
      await own.done();
    }
    // Writes that finish out of order: an earlier write that lands late does not win.
    const late = lateWrite();
    const s = await scratch({ write: late.write });
    try {
      const store = await s.open();
      late.holdNext();
      const first = store.add({ title: 'first', by: 'page' });
      const second = store.add({ title: 'second', by: 'page' });
      await Promise.all([first, second]);
      assert.deepEqual((await s.open()).list().map((i) => i.title), ['first', 'second']);
      assert.deepEqual(await readdir(s.dir), ['ideas.json'], 'written through a temp file that was renamed away');
      JSON.parse(await readFile(s.file, 'utf8'));
    } finally {
      await s.done();
    }
  });

  it('leaves the file as it was when a write fails, and refuses a file it cannot read', async () => {
    const s = await scratch();
    try {
      const store = await s.open();
      ok(await store.add({ title: 'kept', by: 'page' }));
      const before = await readFile(s.file, 'utf8');
      const broken = await IdeaStore.load(s.file, {
        write: async () => {
          throw new Error('disk full');
        },
      });
      await assert.rejects(broken.add({ title: 'lost', by: 'page' }), /disk full/);
      assert.equal(await readFile(s.file, 'utf8'), before);

      await writeFile(s.file, '{ not json');
      await assert.rejects(s.open(), StoreFileError);
      assert.equal(await readFile(s.file, 'utf8'), '{ not json', 'the broken file is left as it is');
    } finally {
      await s.done();
    }
  });

  it('ignores entries that are no ideas and cuts what is longer than a stored idea may be', async () => {
    const s = await scratch();
    try {
      const good = { id: 'i4', title: 'T'.repeat(200), note: 'N'.repeat(300), kind: 'feature', column: 'later', addedAt: T0, addedBy: 'orchestrator' };
      await writeFile(
        s.file,
        JSON.stringify({
          nextId: 2,
          ideas: [
            good,
            { ...good, id: 'x1' },
            { ...good, id: 'i5', column: 'done' },
            { ...good, id: 'i6', kind: 'bug' },
            { ...good, id: 'i7', title: '' },
            { ...good, id: 'i8', addedAt: 'yesterday' },
            { ...good, id: 'i9', plannedAt: T0, taskId: null },
            'nonsense',
          ],
        }),
      );
      const store = await s.open();
      assert.deepEqual(store.list().map((i) => i.id), ['i4', 'i9']);
      const idea = store.get('i4')!;
      assert.deepEqual([idea.title.length, idea.note.length, idea.column, idea.addedBy], [120, 240, 'later', 'orchestrator']);
      assert.equal(store.get('i9')?.plannedAt, null, 'planned means a plan time and a task together');
      // The next id is above every id kept, whatever nextId says.
      assert.equal(ok(await store.add({ title: 'new', by: 'page' })).id, 'i10');
    } finally {
      await s.done();
    }
  });
});
