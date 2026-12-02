// `bulbboard auto-merge`: GitHub's auto-merge for one of the owner's pull requests (src/autoMerge.ts). Only the
// orchestrator (and the person on the page) may ask; a worker, or a command outside every session, is refused.
import { type AutoMergeDeps, enableAutoMerge, logText, parsePr, readLog } from '../autoMerge.ts';
import { readOrigin } from '../pushBranch.ts';
import type { Action } from '../server.ts';
import { type ActionContext, helpers, text } from './context.ts';
import { refuse, respond } from './respond.ts';

export function autoMergeActions(ctx: ActionContext): Record<string, Action> {
  const { settings, tasks, run } = ctx;
  const { findRepo, taskAuthor, notYet } = helpers(ctx);
  const deps = (): AutoMergeDeps | null => ctx.autoMerge ?? null;
  return {
    'automerge.enable': {
      run: async (body, caller) => {
        const by = taskAuthor(caller);
        if (by === null) return notYet(caller);
        if (by.kind !== 'orchestrator' && by.kind !== 'page') {
          return refuse('forbidden', `Only the orchestrator turns auto-merge on, and only with this command; ${settings.operator()} merges otherwise.`);
        }
        const d = deps();
        if (d === null) return refuse('failed', 'Auto-merge is not available in this server.');
        const found = findRepo(body.repo);
        if ('error' in found) return found.error;
        const taskId = text(body.task);
        if (taskId === null || !/^t\d{1,9}$/.test(taskId)) return refuse('invalid', 'Name the task whose milestone gate the pull request passed: --task t12.');
        if (tasks.get(taskId) === null) return refuse('not-found', `No task ${taskId} on the board.`);
        const origin = await readOrigin(found.repo.path, run);
        const repo = 'failed' in origin ? null : origin.repos.fetch.length === 1 ? origin.repos.fetch[0] : null;
        if (!repo) return refuse('invalid', `origin of ${found.repo.name} is not one github.com repo, so it has no pull request Bulbboard can turn auto-merge on for.`);
        const pr = parsePr(text(body.pr) ?? '', repo);
        if (typeof pr !== 'number') return refuse('invalid', pr.error);
        return respond(await enableAutoMerge({ repo, repoPath: found.repo.path, pr, task: taskId, by: by.kind }, d));
      },
    },
    'automerge.list': {
      run: async () => {
        const d = deps();
        if (d === null) return refuse('failed', 'Auto-merge is not available in this server.');
        return respond({ ok: true, message: logText(await readLog(d.logFile)) });
      },
    },
  };
}
