// Hiding repos from the page and showing them again.
import type { Action } from '../server.ts';
import { type ActionContext, helpers } from './context.ts';
import { refuse, respond } from './respond.ts';

export function repoActions(ctx: ActionContext): Record<string, Action> {
  const { hiddenRepos, packages, repos } = ctx;
  const { findRepo } = helpers(ctx);
  return {
    /** Hidden repos leave the page's board and repo list, and their packages are not checked; nothing else changes for them. */
    'repos.hide': {
      pageOnly: 'hide repos',
      run: async (body) => {
        const found = findRepo(body.repo);
        if ('error' in found) return found.error;
        const hidden = await hiddenRepos.hide(found.repo.path);
        if ('error' in hidden) return refuse('invalid', hidden.error);
        return respond({ ok: true, message: `${found.repo.name} is hidden. Hidden repos are listed below the others, where you can show them again.` });
      },
    },
    'repos.show': {
      pageOnly: 'show hidden repos',
      run: async (body) => {
        if (!(await hiddenRepos.show(String(body.repo ?? '')))) return refuse('not-found', 'That repo is not hidden.');
        // Its packages went unchecked while it was hidden: check now if the last result is out of date.
        packages.ensureFresh(repos());
        return respond({ ok: true, message: 'Shown again.' });
      },
    },
  };
}
