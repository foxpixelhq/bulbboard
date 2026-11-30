// Findings sessions parked: one whole, the closed ones, and a new status.
import { findingView, findingsOfRepo, isLocalFinding, isOpenFinding, readFinding, setFindingStatus } from '../findings.ts';
import type { Action } from '../server.ts';
import type { ActionContext } from './context.ts';
import { refuse, respond } from './respond.ts';

export function findingActions(ctx: ActionContext): Record<string, Action> {
  const { settings, pollers, redactions } = ctx;
  return {
    /**
     * One finding whole (`file`): /api/state cuts each finding's evidence short. Or, with `repo`, the findings of a
     * local type (security) of that repo, whole and of every status: the one place they leave the server. `repo` is
     * a repo's path, a name or 'none' (the findings in no repo); a global view never asks, it has only counts.
     */
    'findings.read': {
      run: async (body) => {
        if (typeof body.repo === 'string') {
          if (!pollers.findings.snapshot.data) await pollers.findings.refresh();
          const all = pollers.findings.snapshot.data;
          if (!all) return refuse('failed', pollers.findings.snapshot.error ?? 'The findings folder was not read yet.');
          const known = ctx.repos().find((r) => r.path === body.repo || r.name === body.repo);
          const refs = body.repo === 'none' ? null : known ? [known.path, known.name] : [body.repo];
          return { status: 200, body: { ok: true, message: 'Read.', findings: findingsOfRepo(all.findings, refs) } };
        }
        const read = await readFinding(settings.findingsDir(), String(body.file ?? ''));
        if ('error' in read) return refuse('not-found', read.error);
        return { status: 200, body: { ok: true, message: 'Read.', finding: read } };
      },
    },
    /** The done and dropped findings, which /api/state only counts; evidence cut short, as there. Not the local ones: findings.read gives those. */
    'findings.closed': {
      run: async () => {
        if (!pollers.findings.snapshot.data) await pollers.findings.refresh();
        const read = pollers.findings.snapshot.data;
        if (!read) return refuse('failed', pollers.findings.snapshot.error ?? 'The findings folder was not read yet.');
        return { status: 200, body: { ok: true, message: 'Read.', items: read.findings.filter((f) => !isOpenFinding(f) && !isLocalFinding(f)).map(findingView) } };
      },
    },
    'findings.setStatus': {
      run: async (body) => {
        const error = await setFindingStatus(settings.findingsDir(), String(body.file ?? ''), String(body.status ?? ''), undefined, (where, hits) => redactions.record(where, hits));
        void pollers.findings.refresh();
        return error ? refuse('invalid', error) : respond({ ok: true, message: 'Saved.' });
      },
    },
  };
}
