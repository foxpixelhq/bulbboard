// Guardrails new sessions start with: proposed, approved, retired, and their tier (a repo's workers, or every session).
import type { Action } from '../server.ts';
import { type ActionContext, helpers } from './context.ts';
import path from 'node:path';
import { MAX_AUTO_PER_DAY, closestNames } from '../guardrails.ts';
import { refuse, respond } from './respond.ts';
import { personWords } from './decisions.ts';
import type { Undo } from './bulk.ts';

export function guardrailActions(ctx: ActionContext): Record<string, Action> {
  const { settings, guardrails, repos } = ctx;
  const { callerName, taskAuthor, Operator } = helpers(ctx);
  const { quoteProof, whyNot, clock } = personWords(ctx);
  // The orchestrator by its proved session's folder (taskAuthor), never by a name: a session's name is its own to choose.
  const isTheOrchestrator = (caller: Parameters<typeof callerName>[0]) => taskAuthor(caller)?.kind === 'orchestrator';
  /** The answer to a promotion or a demotion that the store refused. */
  const tierRefusal = (error: string) => refuse(error === 'No guardrail has that id.' ? 'not-found' : 'invalid', error);

  return {
    /**
     * From the page a guardrail is active at once; so is one the orchestrator records with the person's own words from
     * the chat (`--quote`, checked as a decision's quote is: personWords), global ones too, and `--global` makes a repo
     * one global: what the person agreed in the chat waits on no click. Its rule is then their quoted words and its
     * mistake a fixed line, never the orchestrator's --rule or text. Without such words a repo guardrail from the
     * orchestrator is active at once within MAX_AUTO_PER_DAY for its repo, shown with who and when and with Undo on the
     * page; from any other session, and a global one from the orchestrator, it waits for approval on the page. Who is
     * the orchestrator is the server's proof of the calling process (src/sessionProof.ts), never the id the request
     * names; a worker's --quote is refused, since only the orchestrator relays the person's words.
     */
    'guardrails.add': {
      run: async (body, caller) => {
        const by = caller.fromPage ? settings.operator() : callerName(caller);
        const fromOrchestrator = isTheOrchestrator(caller);
        const quote = typeof body.quote === 'string' ? body.quote.trim() : '';
        if (quote !== '' && !fromOrchestrator) {
          return refuse('forbidden', caller.fromPage ? `The page writes the guardrail itself: ${settings.operator()}'s words from the chat (--quote) are relayed by the orchestrator only.` : `Only the orchestrator relays ${settings.operator()}'s words from the chat (--quote). Record it without --quote: it waits for ${settings.operator()}'s approval on the page.`);
        }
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
        // The person's words, found by Bulbboard in what they typed into the orchestrator; else why not, for the answer.
        const found = quote === '' ? null : await quoteProof(quote);
        const chat = found?.found ? { quote, at: found.at } : undefined;
        const unproved = found && !found.found ? ` Not active on ${settings.operator()}'s words: ${whyNot(found.why, false)}.` : '';
        // On the person's words the store keeps none of the orchestrator's own text (src/guardrails.ts AGREED_IN_CHAT).
        const added = await guardrails.add({ mistake: body.mistake, rule: body.rule, repo, by, approved: caller.fromPage, global: body.global === true, fromOrchestrator, chat });
        if ('error' in added) return refuse('invalid', added.error);
        const said = (g: { quoteAt?: number | null }) => `on ${settings.operator()}'s words typed at ${clock(g.quoteAt ?? 0)}; the page shows them beside it`;
        if ('similar' in added && chat && added.similar.quoteAt === chat.at) {
          const g = added.similar;
          return respond({ ok: true, message: `A guardrail like it is already ${g.id}: it is approved now ${said(g)}, and its rule is their words. ${g.repo === null || g.promoted ? 'Every new session' : `New workers in ${g.repo}`} start with it.`, id: g.id });
        }
        if ('similar' in added) {
          const n = added.similar.recurred;
          return respond({
            ok: true,
            message: `A guardrail like it is already ${added.similar.id}: it came back ${n} time${n === 1 ? '' : 's'}, so it is not added twice. If it keeps coming back, reword it.`,
            id: added.similar.id,
          });
        }
        const where = added.repo === null || added.promoted ? 'New sessions' : `New workers in ${added.repo}`;
        if (chat) return respond({ ok: true, message: `Guardrail ${added.id} is active now ${said(added)}; its rule is their words and none of your text is kept. ${where} start with it.`, id: added.id });
        if (added.autoActive) {
          const used = guardrails.autoActivatedToday(added.repo!);
          console.log(`Guardrail ${added.id} is active in ${added.repo} on the orchestrator's word, without approval (${used} of ${MAX_AUTO_PER_DAY} for ${added.repo} in 24 hours).`);
          return respond({
            ok: true,
            message:
              `Guardrail ${added.id} is active in ${added.repo} now: new workers there start with it. ` +
              `${Operator()} sees it on the Bulbboard page with who added it and when, and can undo it. ` +
              `${used} of ${MAX_AUTO_PER_DAY} for ${added.repo} in 24 hours.${added.proposedGlobal ? ` Global is ${settings.operator()}'s to make, on the Bulbboard page: it is proposed there.` : ''}${unproved}`,
            id: added.id,
          });
        }
        const capped = fromOrchestrator && added.repo !== null && !added.approved;
        const head = capped
          ? `Guardrail ${added.id} proposed: you made ${MAX_AUTO_PER_DAY} guardrails active in ${added.repo} in the last 24 hours, so this one waits.`
          : added.proposedGlobal
            ? `Guardrail ${added.id} proposed as global. It stays in ${added.repo} until ${settings.operator()} makes it global on the Bulbboard page.`
            : `Guardrail ${added.id} proposed.`;
        return respond({
          ok: true,
          message: added.approved ? `Guardrail ${added.id} saved. ${where} start with it.` : `${head} ${where} get it once ${settings.operator()} approves it on the Bulbboard page.${unproved}`,
          id: added.id,
        });
      },
    },
    'guardrails.approve': {
      pageOnly: 'approve guardrails',
      run: async (body) => {
        // A list (the page's Approve 2, with Undo): each is approved as one is, a global one the cap refuses is left
        // waiting and not counted. `approved: false` is the Undo, which puts the same list back to waiting.
        if (Array.isArray(body.ids)) {
          const wanted = body.ids.map(String);
          if (body.approved === false) {
            const back = await guardrails.unapprove(wanted);
            return respond({ ok: true, message: `${back.length} ${back.length === 1 ? 'guardrail' : 'guardrails'} back to waiting for approval.`, data: { ids: back, undo: null } });
          }
          const done: string[] = [];
          const waiting = new Set(guardrails.proposed().map((l) => l.id));
          let refused: string | null = null;
          for (const id of wanted.filter((i) => waiting.has(i))) {
            const approved = await guardrails.approve(id);
            if ('error' in approved) refused = approved.error;
            else done.push(id);
          }
          const undo: Undo | null = done.length > 0 ? { action: 'guardrails.approve', body: { ids: done, approved: false } } : null;
          const left = wanted.length - done.length;
          return respond({
            ok: true,
            message: `${done.length} ${done.length === 1 ? 'guardrail' : 'guardrails'} approved. New sessions start with ${done.length === 1 ? 'it' : 'them'}.${left > 0 ? ` ${left} not approved${refused ? `: ${refused}` : ''}` : ''}`,
            data: { ids: done, undo },
          });
        }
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
    /**
     * Make a repo guardrail global: it reaches every new session, so it is the person's tap on the page alone, as an
     * approval is. A session, the orchestrator included, asks with `guardrail --global`.
     */
    'guardrails.promote': {
      pageOnly: 'make a guardrail global',
      run: async (body) => {
        const changed = await guardrails.promote(String(body.id ?? ''), settings.operator());
        if ('error' in changed) return tierRefusal(changed.error);
        return respond({ ok: true, message: `Guardrail ${changed.id} is global now.${changed.approved ? ' Every new session gets it.' : ` It waits for ${settings.operator()} to approve it; until then it is in no session.`}` });
      },
    },
    /** Take a global repo guardrail back to its repo, which narrows who gets it: the orchestrator and the person only. */
    'guardrails.demote': {
      run: async (body, caller) => {
        if (!caller.fromPage && !isTheOrchestrator(caller)) {
          return refuse('forbidden', `Only ${settings.operator()} or the orchestrator can take a guardrail back to its repo.`);
        }
        const changed = await guardrails.demote(String(body.id ?? ''));
        if ('error' in changed) return tierRefusal(changed.error);
        return respond({ ok: true, message: `Guardrail ${changed.id} is back in ${changed.repo}: only its workers get it.` });
      },
    },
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
