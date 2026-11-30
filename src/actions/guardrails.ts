// Guardrails new sessions start with: proposed, approved, retired, and their tier (a repo's workers, or every session).
import type { Action } from '../server.ts';
import { type ActionContext, helpers } from './context.ts';
import path from 'node:path';
import { MAX_AUTO_PER_DAY, closestNames } from '../guardrails.ts';
import { refuse, respond } from './respond.ts';

export function guardrailActions(ctx: ActionContext): Record<string, Action> {
  const { settings, guardrails, repos } = ctx;
  const { callerName, taskAuthor, Operator } = helpers(ctx);
  // The orchestrator by its proved session's folder (taskAuthor), never by a name: a session's name is its own to choose.
  const isTheOrchestrator = (caller: Parameters<typeof callerName>[0]) => taskAuthor(caller)?.kind === 'orchestrator';
  async function changeTier(body: Record<string, unknown>, caller: Parameters<typeof callerName>[0], up: boolean) {
    if (!caller.fromPage && !isTheOrchestrator(caller)) {
      return refuse('forbidden', `Only ${settings.operator()} or the orchestrator can change a guardrail's tier.`);
    }
    const changed = await (up ? guardrails.promote(String(body.id ?? ''), caller.fromPage ? settings.operator() : callerName(caller), caller.fromPage) : guardrails.demote(String(body.id ?? '')));
    if ('error' in changed) return refuse(changed.error === 'No guardrail has that id.' ? 'not-found' : 'invalid', changed.error);
    return respond({
      ok: true,
      message: up ? `Guardrail ${changed.id} is global now.${changed.approved ? ' Every new session gets it.' : ` It waits for ${settings.operator()} to approve it on the Bulbboard page; until then it is in no session.`}` : `Guardrail ${changed.id} is back in ${changed.repo}: only its workers get it.`,
    });
  }

  return {
    /**
     * From the page a guardrail is active at once; so is a repo guardrail from the orchestrator, within
     * MAX_AUTO_PER_DAY for its repo, shown with who and when and with Undo on the page. From any other session,
     * and a global one from the orchestrator, it waits for approval on the page. Who is the orchestrator is the
     * server's proof of the calling process (src/sessionProof.ts), never the id the request names.
     */
    'guardrails.add': {
      run: async (body, caller) => {
        const by = caller.fromPage ? settings.operator() : callerName(caller);
        const fromOrchestrator = isTheOrchestrator(caller);
        // A repo guardrail reaches the workers of the scanned repo it names (by name or folder name); a name no repo has reaches nobody.
        let repo: unknown = body.repo;
        const typed = typeof repo === 'string' ? repo.trim() : '';
        const known = repos();
        // Before the first scan a repo cannot be checked, and spellings of one repo would each have a cap of their own.
        if (fromOrchestrator && typed !== '' && known.length === 0) {
          return refuse('busy', 'Bulbboard has not scanned the repos yet, so it cannot tell which repo that is. Try again in a moment.');
        }
        if (typed !== '' && known.length > 0) {
          const found = known.find((r) => r.path === typed || r.path === typed.replace(/\/+$/, '')) ?? known.find((r) => r.name === typed || path.basename(r.path) === typed);
          if (!found) {
            const near = closestNames(typed, known.flatMap((r) => [r.name, path.basename(r.path)]));
            return refuse('invalid', `No repo called ${typed}. ${near.length > 0 ? `Did you mean: ${near.join(', ')}?` : 'Bulbboard knows no repo with a name like it.'} A guardrail for a repo that does not exist would reach no worker; leave the repo out (--repo) for a guardrail in every repo.`);
          }
          repo = found.name;
        }
        const added = await guardrails.add({ mistake: body.mistake, rule: body.rule, repo, by, approved: caller.fromPage, global: body.global === true, fromOrchestrator });
        if ('error' in added) return refuse('invalid', added.error);
        if ('similar' in added) {
          const n = added.similar.recurred;
          return respond({
            ok: true,
            message: `A guardrail like it is already ${added.similar.id}: it came back ${n} time${n === 1 ? '' : 's'}, so it is not added twice. If it keeps coming back, reword it.`,
            id: added.similar.id,
          });
        }
        const where = added.repo === null ? 'New sessions' : `New workers in ${added.repo}`;
        if (added.autoActive) {
          const used = guardrails.autoActivatedToday(added.repo!);
          console.log(`Guardrail ${added.id} is active in ${added.repo} on the orchestrator's word, without approval (${used} of ${MAX_AUTO_PER_DAY} for ${added.repo} in 24 hours).`);
          return respond({
            ok: true,
            message:
              `Guardrail ${added.id} is active in ${added.repo} now: new workers there start with it. ` +
              `${Operator()} sees it on the Bulbboard page with who added it and when, and can undo it. ` +
              `${used} of ${MAX_AUTO_PER_DAY} for ${added.repo} in 24 hours.${added.proposedGlobal ? ` Global needs ${settings.operator()}'s approval: promote it to ask.` : ''}`,
            id: added.id,
          });
        }
        const capped = fromOrchestrator && added.repo !== null && !added.approved;
        const head = capped
          ? `Guardrail ${added.id} proposed: you made ${MAX_AUTO_PER_DAY} guardrails active in ${added.repo} in the last 24 hours, so this one waits.`
          : added.proposedGlobal
            ? `Guardrail ${added.id} proposed as global. It stays in ${added.repo} until the orchestrator promotes it.`
            : `Guardrail ${added.id} proposed.`;
        return respond({
          ok: true,
          message: added.approved ? `Guardrail ${added.id} saved. ${where} start with it.` : `${head} ${where} get it once ${settings.operator()} approves it on the Bulbboard page.`,
          id: added.id,
        });
      },
    },
    'guardrails.approve': {
      pageOnly: 'approve guardrails',
      run: async (body) => {
        const approved = await guardrails.approve(String(body.id ?? ''));
        if ('error' in approved) return refuse('invalid', approved.error);
        return respond({ ok: true, message: 'Approved. New sessions start with it.' });
      },
    },
    /**
     * Undo on the page of a guardrail the orchestrator made active: it leaves its repo's workers and is dropped.
     */
    'guardrails.undo': {
      pageOnly: 'undo a guardrail the orchestrator made active',
      run: async (body) => {
        const undone = await guardrails.undoAutoActive(String(body.id ?? ''));
        if (!undone) return refuse('not-found', 'No guardrail with that id is active on the orchestrator’s word now: it was approved, undone or retired since.');
        return respond({ ok: true, message: `Undone. New workers in ${undone.repo} no longer start with it.`, data: { ids: [undone.id] } });
      },
    },
    /** Promote a repo guardrail to global, or take it back to its repo: the orchestrator and the person only. */
    'guardrails.promote': { run: (body, caller) => changeTier(body, caller, true) },
    'guardrails.demote': { run: (body, caller) => changeTier(body, caller, false) },
    'guardrails.retire': {
      run: async (body, caller) => {
        if (!caller.fromPage && !isTheOrchestrator(caller)) {
          return refuse('forbidden', `Only ${settings.operator()} or the orchestrator can retire guardrails.`);
        }
        const retired = body.retired !== false;
        // A restore makes a guardrail active again, a global one in every session: that is the person's tap, as an approval is.
        if (!retired && !caller.fromPage) return refuse('forbidden', `Only ${settings.operator()} can restore a guardrail, on the Bulbboard page.`);
        if (!(await guardrails.setRetired(String(body.id ?? ''), retired))) return refuse('not-found', 'No guardrail has that id.');
        return respond({ ok: true, message: retired ? 'Retired. New sessions no longer get it.' : 'Restored.' });
      },
    },
  };
}
