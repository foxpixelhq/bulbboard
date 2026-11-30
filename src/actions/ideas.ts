// The Roadmap: feature and business ideas for later, apart from the task board (src/ideas.ts). The page
// (New idea, the move buttons, Move to plan) and the orchestrator (`bulbboard ideas`) keep it; every other
// caller, a worker session or the CLI outside a session, is refused and pointed to the findings inbox:
// what a session notices while it works (a bug, tech debt, a missing test) is a finding, never an idea.
import { PARK_FINDING } from '../brand.ts';
import type { Action, ActionResponse, Caller } from '../server.ts';
import { COLUMN_WORDS, type Idea, type IdeaAuthor, type IdeaPlace, isColumn } from '../ideas.ts';
import type { TaskAuthor } from '../tasks.ts';
import { type ActionContext, helpers, text } from './context.ts';
import { refuse, respond } from './respond.ts';
import { keepsPlan } from './tasks.ts';

/** An idea's author, as it is stored: only the page and the orchestrator have one. */
const authorOfIdea = (by: TaskAuthor): IdeaAuthor | null => (by.kind === 'page' ? 'page' : by.kind === 'orchestrator' ? 'orchestrator' : null);

const where = (idea: Idea): string => COLUMN_WORDS[idea.column];

/** What a worker that tries to add to the Roadmap reads: a session acts on it, so it names the findings skill. */
export const ideasRefusal = (operator: string, what: string): string =>
  `Only ${operator} and the orchestrator can ${what}. The Roadmap holds feature and business ideas for later, and a worker does not add to it: park what you noticed (a bug, tech debt, a missing test, anything outside your task) in the findings inbox with the ${PARK_FINDING} skill.`;

export function ideaActions(ctx: ActionContext): Record<string, Action> {
  const { ideas, tasks, settings } = ctx;
  const { findRepo, taskAuthor, notYet } = helpers(ctx);

  /** The caller as an author of the Roadmap, or the refusal: a worker is pointed to the findings inbox. */
  const authorOf = (caller: Caller, what: string): { by: TaskAuthor; as: IdeaAuthor } | { error: ActionResponse } => {
    const by = taskAuthor(caller);
    if (!by) return { error: notYet(caller) };
    const as = keepsPlan(by) ? authorOfIdea(by) : null;
    if (!as) {
      return {
        error: refuse('forbidden', ideasRefusal(settings.operator(), what)),
      };
    }
    return { by, as };
  };

  return {
    /** A new idea: last in its column (Ideas unless `column` says Later or Next up). */
    'ideas.add': {
      run: async (body, caller) => {
        const who = authorOf(caller, 'add an idea');
        if ('error' in who) return who.error;
        let repo = null;
        if (text(body.repo) !== null) {
          const found = findRepo(text(body.repo));
          if ('error' in found) return found.error;
          repo = { name: found.repo.name, path: found.repo.path };
        }
        const added = await ideas.add({ title: body.title, note: body.note, kind: body.kind, column: body.column, repo, by: who.as });
        if ('error' in added) return refuse(added.code, added.error);
        return respond({ ok: true, message: `Added ${added.idea.id}: ${added.idea.title} (${where(added.idea)}).`, data: { id: added.idea.id } });
      },
    },
    /**
     * An idea changes column, or its place in one: `to` puts it last in that column, `before` or `after`
     * puts it next to another idea (in that idea's column).
     */
    'ideas.move': {
      run: async (body, caller) => {
        const who = authorOf(caller, 'move an idea');
        if ('error' in who) return who.error;
        const to = text(body.to);
        const before = text(body.before);
        const after = text(body.after);
        if ([to, before, after].filter((v) => v !== null).length !== 1) return refuse('invalid', 'Say where: --to <ideas|later|next-up>, or --before <id>, or --after <id>; one of them.');
        if (to !== null && !isColumn(to)) return refuse('invalid', `A column is ideas, later or next-up, not ${JSON.stringify(to.slice(0, 40))}.`);
        const place: IdeaPlace = isColumn(to) ? { to } : before !== null ? { before } : { after: after! };
        const moved = await ideas.move(String(body.id ?? ''), place);
        if ('error' in moved) return refuse(moved.code, moved.error);
        return respond({ ok: true, message: `${moved.idea.id} is in ${where(moved.idea)}.` });
      },
    },
    /**
     * Move to plan: the idea becomes a task last in To do, which keeps the idea's id (the link back), and
     * the idea is marked planned. The page's and the orchestrator's: a worker never plans.
     */
    'ideas.plan': {
      run: async (body, caller) => {
        const who = authorOf(caller, 'move an idea to the plan');
        if ('error' in who) return who.error;
        const planned = await ideas.plan(String(body.id ?? ''), async (idea) => {
          // A task this idea made before (its save failed after the task was made) is the one: no second task.
          const made = tasks.list().find((t) => t.idea === idea.id);
          if (made) return { taskId: made.id };
          const added = await tasks.add({ title: idea.title, note: idea.note, repo: idea.repo, by: who.by, idea: idea.id });
          return 'error' in added ? added : { taskId: added.task.id };
        });
        if ('error' in planned) return refuse(planned.code, planned.error);
        const todo = tasks.list().filter((t) => t.state === 'next');
        return respond({
          ok: true,
          message: `${planned.idea.id} is on the plan as ${planned.idea.taskId}: ${todo.findIndex((t) => t.id === planned.idea.taskId) + 1} of ${todo.length} in To do.`,
          data: { id: planned.idea.id, taskId: planned.idea.taskId },
        });
      },
    },
    /** An idea is removed from the Roadmap. */
    'ideas.drop': {
      run: async (body, caller) => {
        const who = authorOf(caller, 'drop an idea');
        if ('error' in who) return who.error;
        const dropped = await ideas.drop(String(body.id ?? ''));
        if ('error' in dropped) return refuse(dropped.code, dropped.error);
        return respond({ ok: true, message: `${dropped.idea.id} is dropped: ${dropped.idea.title}.` });
      },
    },
  };
}
