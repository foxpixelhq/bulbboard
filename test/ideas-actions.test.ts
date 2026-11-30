// Move to plan at the action, with the real stores: a save that fails after the task was made leaves the idea
// an idea, and asking again finds that task by the idea's id instead of making a second one (src/actions/ideas.ts).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ideaActions } from '../src/actions/ideas.ts';
import type { ActionContext } from '../src/actions/context.ts';
import { IdeaStore } from '../src/ideas.ts';
import { TaskStore } from '../src/tasks.ts';

const PAGE = { fromPage: true, sessionId: null, claim: null };

describe('ideas.plan', () => {
  it('makes one task of an idea even when the first save failed: the retry finds the task by the idea’s id', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'bulbboard-ideas-actions-'));
    try {
      let failing = false;
      const ideas = await IdeaStore.load(path.join(dir, 'ideas.json'), {
        write: async (file, text) => {
          if (failing) throw new Error('disk full');
          await writeFile(file, text);
        },
      });
      const tasks = await TaskStore.load(path.join(dir, 'tasks.json'));
      const ctx = { ideas, tasks, settings: { operator: () => 'Ada' }, sessions: () => [], repos: () => [], isOrchestrator: () => false } as unknown as ActionContext;
      const plan = ideaActions(ctx)['ideas.plan']!;

      const added = await ideas.add({ title: 'Team plan', note: 'Per seat.', by: 'page' });
      assert.ok('idea' in added);
      const before = await readFile(path.join(dir, 'ideas.json'), 'utf8');

      failing = true;
      await assert.rejects(plan.run({ id: 'i1' }, PAGE), /disk full/);
      assert.equal(ideas.get('i1')?.plannedAt, null, 'still an idea');
      assert.equal(await readFile(path.join(dir, 'ideas.json'), 'utf8'), before);
      assert.deepEqual(tasks.list().map((t) => [t.id, t.title, t.idea]), [['t1', 'Team plan', 'i1']], 'the task was made before the save failed');

      failing = false;
      const retried = await plan.run({ id: 'i1' }, PAGE);
      assert.equal(retried.status, 200);
      assert.equal(ideas.get('i1')?.taskId, 't1', 'planned as the task that is there');
      assert.deepEqual(tasks.list().map((t) => t.id), ['t1'], 'no second task');
      assert.equal((await IdeaStore.load(path.join(dir, 'ideas.json'))).get('i1')?.taskId, 't1', 'and saved');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
