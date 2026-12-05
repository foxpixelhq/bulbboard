// The register of the person's standing orders and decisions (src/decisions.ts). Only the page and the
// orchestrator write to it, as for the task board: a worker session, or the CLI outside any session,
// is refused. Who calls is taskAuthor's answer, from the request's Origin and session id and the session
// list, never from the body. Correcting a decision's text is the page's alone.
//
// A decision the person makes in the conversation is confirmed at once: when its --quote is whole sentences of a
// message the person typed into the orchestrator in the last 24 hours (their quoted words are then the text in force;
// the orchestrator's own text only when it says the same words, else a note), or when its --reply is the person's first message after the orchestrator's message that showed
// it, --shown being those words of the orchestrator's, which are then the decision's text exactly as the person saw
// them (the orchestrator's own text only a note) (src/quoteCheck.ts). Bulbboard reads the transcripts itself; the
// orchestrator's word is never the proof, and only the orchestrator may relay a reply. Any other decision the
// orchestrator writes is a question that waits for the person under Open questions, until they confirm it on the page
// or the orchestrator relays their reply (decisions.confirmReply).
import path from 'node:path';
import type { Action, ActionResponse, Caller } from '../server.ts';
import { type Decision, ORCHESTRATOR, RECENT_KEPT } from '../decisions.ts';
import { untrusted } from '../fence.ts';
import { ASSENTS, MIN_QUOTE_CHARS, QUOTE_WINDOW_MS, type QuoteCheck, type ShownReplyCheck, latestReplies, quoteInTranscripts, reviewReports, shownReplyInTranscripts } from '../quoteCheck.ts';
import { SESSION_ID, type TaskAuthor } from '../tasks.ts';
import { projectFolder } from '../transcripts.ts';
import { type ActionContext, helpers } from './context.ts';
import { refuse, respond } from './respond.ts';
import { keepsPlan } from './tasks.ts';

/** Why a quote or a reply did not confirm a decision. */
type Unproved = Exclude<QuoteCheck | ShownReplyCheck, { found: true }>['why'];

/**
 * The orchestrator's transcripts that may hold the person's words: every orchestrator session the session
 * list knows, and the ones it handed off from in the window. Only by session id, in the orchestrator's
 * own transcript folder: never another file there. Read for a decision's quote and a spec's accepting reply.
 */
export function orchestratorTranscripts(ctx: Pick<ActionContext, 'briefing' | 'handoff'>): string[] {
  const { briefing, handoff } = ctx;
  const folder = path.join(briefing.projectsDir, projectFolder(briefing.orchestratorDir));
  const since = Date.now() - QUOTE_WINDOW_MS;
  const ids = new Set<string>();
  for (const s of briefing.sessions() ?? []) if (briefing.isOrchestrator(s)) ids.add(s.sessionId);
  for (const r of handoff.view().recent) if (r.at >= since) ids.add(r.oldSessionId);
  return [...ids].filter((id) => SESSION_ID.test(id)).map((id) => path.join(folder, `${id}.jsonl`));
}

/**
 * The check of the person's words that the orchestrator relays from the chat, one for every record that rests on them
 * (a decision, a guardrail, a change of Claude Code's configuration acknowledged): `quoteProof` finds whole sentences of
 * a message the person typed into the orchestrator in the last 24 hours (src/quoteCheck.ts, findQuote), `replyProof`
 * the person's reply right after the orchestrator's message that showed it (findShownReply), neither in text a worker
 * or a reviewer wrote; `whyNot` says why one did not confirm.
 */
export function personWords(ctx: ActionContext) {
  const { settings, briefing, typedLedger } = ctx;
  const transcripts = () => orchestratorTranscripts(ctx);
  /**
   * What workers and reviewers wrote that Bulbboard can read: their reports on the board, the title and
   * note of a task a session added (not the page or the orchestrator, which often copy the person's
   * words), the reports of the latest reviews, and the latest replies of every session but the
   * orchestrator. A quote that stands in one may have been pasted from it.
   */
  const workerText = async (): Promise<string[]> => {
    const board = ctx.tasks.list().flatMap((t) => [
      ...(t.addedBy !== null && keepsPlan(t.addedBy) ? [] : [t.title, t.note]),
      ...(t.outcome ? [t.outcome.changed, t.outcome.tests, t.outcome.notDone, t.outcome.decide] : []),
    ]);
    const others = (briefing.sessions() ?? [])
      .filter((s) => !briefing.isOrchestrator(s) && SESSION_ID.test(s.sessionId))
      .map((s) => path.join(briefing.projectsDir, projectFolder(s.cwd), `${s.sessionId}.jsonl`));
    const [reviews, replies] = await Promise.all([reviewReports(ctx.paths.reviews), latestReplies(others, Date.now() - QUOTE_WINDOW_MS)]);
    return [...board, ...reviews, ...replies];
  };
  const clock = (at: number) => new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  const you = () => settings.operator();
  const ledger = () => ({ now: Date.now(), typedByBulbboard: (t: string) => typedLedger.has(t), ledgerUnreadable: typedLedger.untrustedUntil() !== null });
  /** Whole sentences the person typed into the orchestrator (src/quoteCheck.ts, findQuote). */
  const quoteProof = (quote: string) => quoteInTranscripts(quote, transcripts(), { ...ledger(), workerText });
  /** The person's reply right after the orchestrator's message that showed the decision (findShownReply). */
  const replyProof = (reply: string, shown: string) => shownReplyInTranscripts(reply, shown, transcripts(), { ...ledger(), workerText });

  /** Why a quote or a reply did not confirm. */
  const whyNot = (why: Unproved, byReply: boolean): string => {
    const until = typedLedger.untrustedUntil();
    const reasons: Record<Unproved, string> = {
      'no-quote': `there is neither --quote with ${you()}'s own words nor --reply with ${you()}'s reply to your message that showed it`,
      'too-short': `the quote is under ${MIN_QUOTE_CHARS} characters, and so short a quote never confirms; for a short yes give --reply with --shown`,
      'worker-text': byReply
        ? '--shown also stands in text a worker or a reviewer wrote (a report, a task note, a review, a recent reply), so it may have been copied from there; put the decision to them in your own words'
        : 'the quote also stands in text a worker or a reviewer wrote (a report, a task note, a review, a recent reply), so it may have been pasted',
      'ledger-unreadable': `Bulbboard could not read its record of what it typed into you, so no ${byReply ? 'reply' : 'quote'} confirms by itself until ${until === null ? 'it can' : clock(until)}`,
      'not-found': byReply
        ? `${you()} has typed nothing to you since your message that showed it`
        : `the quote is not whole sentences of a message ${you()} typed to you in the last 24 hours (not a question; a paste, a tool result and text Bulbboard typed in do not count)`,
      'too-long': 'a reply that confirms is a few words; a longer message is an answer to discuss, or quote its whole sentences with --quote',
      asks: 'the reply asks a question',
      'not-assent': `the reply is not a plain yes (${ASSENTS.map((a) => `"${a}"`).join(', ')}, at the start or the end of a reply of a few words): it may answer something else`,
      negation: 'the reply starts with a no',
      condition: `the reply holds a condition or a "but" (such as "ale", "tylko", "if")`,
      'not-first': `the reply is not, whole and as typed, the first message ${you()} typed to you after your message that showed it (one typed while you were still working, a paste and text Bulbboard typed in do not count)`,
      'shown-too-short': `--shown is under ${MIN_QUOTE_CHARS} characters: copy the words of your message that carry the decision`,
      'not-shown': `--shown is not whole sentences of your last message before a reply ${you()} typed in the last 24 hours (only the message they answered counts)`,
    };
    return reasons[why];
  };
  return { quoteProof, replyProof, whyNot, clock, you };
}

export function decisionActions(ctx: ActionContext): Record<string, Action> {
  const { decisions, settings } = ctx;
  const { taskAuthor, notYet } = helpers(ctx);
  const { quoteProof, replyProof, whyNot, clock, you } = personWords(ctx);

  const unmarked = `Bulbboard cannot tell a paste Claude Code left unmarked from typing; it checked the workers' reports and task notes, the review reports and the latest replies of every session.`;
  /** What the orchestrator is told about a decision confirmed from the conversation. */
  const confirmedNote = (d: Decision): string =>
    d.confirmedBy === 'reply'
      ? ` Confirmed: "${d.quote}" is the first message ${you()} typed to you, at ${clock(d.quoteAt!)}, after your message that showed it. What is in force is the words ${you()} saw, as you showed them (--shown)${d.note === null ? '' : '; your own text is kept only as a note beside them'}.`
      : ` Confirmed: the quote is whole sentences of what ${you()} typed to you at ${clock(d.quoteAt!)}. ${d.note === null ? `Your text says the same words, so it is in force as you wrote it.` : `What is in force is ${you()}'s quoted words; your own text is kept only as a note beside them.`} ${unmarked}`;
  /** What happens to one that is not confirmed: it is a question for the person, under Open questions. */
  const waitsNote = (id: string): string =>
    `It waits under Open questions as a question for ${you()}: ${you()} confirms it on the page, or you put it to ${you()} in your own words and, after their yes, run ${'`'}decisions confirm ${id} --reply "<their reply, whole>" --shown "<the words of your message that showed it>"${'`'}. Until then the anchor says it is not confirmed.`;

  /** The caller when it may write to the register, else the refusal. */
  const writer = (caller: Caller, what: string): { by: TaskAuthor } | { error: ActionResponse } => {
    const by = taskAuthor(caller);
    if (!by) return { error: notYet(caller) };
    if (!keepsPlan(by)) {
      return { error: refuse('forbidden', `Only ${settings.operator()} and the orchestrator can ${what}. A worker does not write the register of ${settings.operator()}'s decisions.`) };
    }
    return { by };
  };

  /** What aged out, said to whoever made the change: the ids with a few words each, and the way back. */
  const agedNote = (aged: Decision[], toOrchestrator: boolean): string => {
    if (aged.length === 0) return '';
    const you = settings.operator();
    // The words of a decision the orchestrator wrote may come from a worker: shown as data, never loose.
    const shown = aged.slice(0, 5).map((d) => `${d.id} "${untrusted(d.text.length > 60 ? `${d.text.slice(0, 59)}…` : d.text)}"`);
    const more = aged.length > shown.length ? ` and ${aged.length - shown.length} more` : '';
    return ` Moved to history by age: ${shown.join(', ')}${more}. Only ${RECENT_KEPT} decisions that ${you} has not pinned stay in force, older waiting ones going first${toOrchestrator ? `; if a standing order of ${you}'s is among those, tell ${you}: they restore it or pin it on the Decisions page. Do not write it again.` : '; Restore brings one back, Pin keeps it.'}`;
  };

  return {
    /** `bulbboard decision "<text>" [--quote ...] [--repo ...] [--replaces <id>]`. */
    'decisions.add': {
      run: async (body, caller) => {
        const who = writer(caller, 'record a decision');
        if ('error' in who) return who.error;
        const fromPage = who.by.kind === 'page';
        const byReply = body.reply !== undefined && body.reply !== null && body.reply !== '';
        // A reply to the orchestrator's words is relayed by the orchestrator alone; on the page the person writes
        // the decision itself.
        if (fromPage && (byReply || (body.shown !== undefined && body.shown !== null && body.shown !== ''))) {
          return refuse('invalid', 'The page writes the decision itself: a reply to the orchestrator\'s words (--reply, --shown) is relayed by the orchestrator only.');
        }
        if (byReply && body.quote !== undefined && body.quote !== null && body.quote !== '') {
          return refuse('invalid', `Give either --quote (whole sentences ${you()} typed) or --reply with --shown (${you()}'s reply to your message that showed it), not both.`);
        }
        if (byReply && (typeof body.shown !== 'string' || body.shown.trim() === '')) {
          return refuse('invalid', `--reply goes with --shown: the words of your message that put this decision to ${you()}, copied exactly as you wrote them.`);
        }
        // Why the quote or the reply did not confirm, for the answer: none given unless the proof says otherwise.
        const proof: { why: Unproved } = { why: 'no-quote' };
        const added = await decisions.add({
          text: body.text,
          quote: byReply ? body.reply : body.quote,
          shown: byReply ? body.shown : undefined,
          repo: body.repo,
          replaces: body.replaces,
          by: fromPage ? settings.operator() : ORCHESTRATOR,
          // What the person writes on the page is theirs; the orchestrator's is confirmed when Bulbboard finds the
          // person's words (a quote, or a reply to what it showed) in what they typed into it; else it waits.
          confirmed: fromPage,
          byPage: fromPage,
          quoteProof: async (quote, shown) => {
            const found = shown === null ? await quoteProof(quote) : await replyProof(quote, shown);
            if (found.found) return found.at;
            proof.why = found.why;
            return null;
          },
        });
        if ('error' in added) return refuse(added.code, added.error);
        const note = added.replaces ? `, replacing ${added.replaces}` : '';
        const outcome =
          added.confirmedBy === 'page'
            ? ''
            : added.confirmedBy !== null && added.quoteAt !== null
              ? confirmedNote(added)
              : ` Not confirmed: ${whyNot(proof.why, byReply)}. ${waitsNote(added.id)}`;
        const sentence = /[.!?…]$/.test(added.text) ? added.text : `${added.text}.`;
        return respond({
          ok: true,
          message: `Recorded ${added.id}${note}: ${sentence}${outcome}${agedNote(added.aged, !fromPage)}`,
          data: { id: added.id, confirmed: added.confirmedAt !== null, confirmedBy: added.confirmedBy, aged: added.aged.map((d) => d.id) },
        });
      },
    },
    /**
     * `bulbboard decisions confirm <id> --reply ... --shown ...`: the person's yes in the conversation to a
     * decision that waits under Open questions, relayed by the orchestrator alone (a worker, the CLI outside any
     * session and the page are refused: the page has Confirm). Bulbboard finds the reply itself, as for one
     * written with --reply (findShownReply).
     */
    'decisions.confirmReply': {
      run: async (body, caller) => {
        const by = taskAuthor(caller);
        if (!by) return notYet(caller);
        if (by.kind !== 'orchestrator') {
          return refuse('forbidden', `Only the orchestrator relays ${you()}'s reply to a decision; on the page ${you()} presses Confirm. A worker does not confirm ${you()}'s decisions.`);
        }
        const proof: { why: Unproved } = { why: 'no-quote' };
        const done = await decisions.confirmByReply(String(body.id ?? ''), { reply: body.reply, shown: body.shown }, async (reply, shown) => {
          const found = await replyProof(reply, shown);
          if (found.found) return found.at;
          proof.why = found.why;
          return null;
        });
        if ('unproved' in done) return refuse('invalid', `Not confirmed: ${whyNot(proof.why, true)}. ${waitsNote(String(body.id))}`);
        if ('error' in done) return refuse(done.code, done.error);
        return respond({ ok: true, message: `${done.id} is confirmed.${confirmedNote(done)}`, data: { id: done.id, confirmedBy: done.confirmedBy } });
      },
    },
    /** Retires a decision, or with `retired: false` restores it. It stays in the history either way. */
    'decisions.retire': {
      run: async (body, caller) => {
        const who = writer(caller, 'retire a decision');
        if ('error' in who) return who.error;
        const retired = body.retired !== false;
        const changed = await decisions.setRetired(String(body.id ?? ''), retired, { byPage: who.by.kind === 'page' });
        if ('error' in changed) return refuse(changed.code, changed.error);
        return respond({
          ok: true,
          message: `${retired ? `${changed.id} is retired. It stays in the history.` : `${changed.id} is in force again.`}${agedNote(changed.aged, who.by.kind !== 'page')}`,
          data: { aged: changed.aged.map((d) => d.id) },
        });
      },
    },
    /** The page's Confirm: only the person says a decision the orchestrator wrote is as they meant it. */
    'decisions.confirm': {
      pageOnly: 'confirm a decision',
      run: async (body) => {
        const confirmed = await decisions.confirm(String(body.id ?? ''));
        if ('error' in confirmed) return refuse(confirmed.code, confirmed.error);
        return respond({ ok: true, message: `${confirmed.id} confirmed.${agedNote(confirmed.aged, false)}`, data: { aged: confirmed.aged.map((d) => d.id) } });
      },
    },
    'decisions.edit': {
      pageOnly: 'correct a decision',
      run: async (body) => {
        const edited = await decisions.edit(String(body.id ?? ''), { text: body.text, quote: body.quote });
        if ('error' in edited) return refuse(edited.code, edited.error);
        return respond({ ok: true, message: `${edited.id} corrected.${agedNote(edited.aged, false)}`, data: { aged: edited.aged.map((d) => d.id) } });
      },
    },
    /**
     * Confirm all: confirms the waiting decisions among the ids the page showed (not "all waiting now": the
     * orchestrator may have written one while the person read the list), in one batch, and answers the batch
     * for Undo. One in force in the person's quoted words with a different reading is left for its own Confirm.
     */
    'decisions.confirmAll': {
      pageOnly: 'confirm decisions',
      run: async (body) => {
        const done = await decisions.confirmMany(body.ids);
        const n = done.confirmed.length;
        return respond({
          ok: true,
          message: n === 0 ? 'Nothing to confirm: what was shown is confirmed or retired already.' : `${n} ${n === 1 ? 'decision' : 'decisions'} confirmed.`,
          data: { batch: done.batch, ids: done.confirmed.map((d) => d.id) },
        });
      },
    },
    /** Undo of Confirm all: that batch waits for a Confirm again. */
    'decisions.undoConfirmAll': {
      pageOnly: 'undo a confirm',
      run: async (body) => {
        const done = await decisions.unconfirmBatch(body.batch);
        if ('error' in done) return refuse(done.code, done.error);
        const n = done.unconfirmed.length;
        return respond({ ok: true, message: `${n} ${n === 1 ? 'decision waits' : 'decisions wait'} for your Confirm again.`, data: { ids: done.unconfirmed.map((d) => d.id) } });
      },
    },
    /** Pin keeps a decision in force for good and Unpin lets it age like the others. Only the person decides which. */
    'decisions.pin': {
      pageOnly: 'pin a decision',
      run: async (body) => {
        const pinned = body.pinned !== false;
        const was = decisions.list().find((d) => d.id === body.id);
        const changed = await decisions.setPinned(String(body.id ?? ''), pinned);
        if ('error' in changed) return refuse(changed.code, changed.error);
        const back = pinned && was !== undefined && was.retiredAt !== null ? ' and back in force' : '';
        return respond({
          ok: true,
          message: `${changed.id} ${pinned ? `is pinned${back}: it never ages out, and Clear unpinned leaves it.` : 'is not pinned any more.'}${agedNote(changed.aged, false)}`,
          data: { aged: changed.aged.map((d) => d.id) },
        });
      },
    },
    /**
     * Clear unpinned: retires the confirmed, unpinned decisions among the ids the page showed (not "all in
     * force now": the orchestrator may have written one while the person read the question), in one batch,
     * and answers the batch for Undo.
     */
    'decisions.clear': {
      pageOnly: 'clear decisions',
      run: async (body) => {
        const done = await decisions.clearUnpinned(body.ids);
        const n = done.cleared.length;
        return respond({
          ok: true,
          message: n === 0 ? 'Nothing to retire: what was shown is pinned, waiting for a Confirm, or retired already.' : `${n} ${n === 1 ? 'decision' : 'decisions'} retired. ${n === 1 ? 'It stays' : 'They stay'} under Retired.`,
          data: { batch: done.batch, ids: done.cleared.map((d) => d.id) },
        });
      },
    },
    /** Undo of Clear unpinned, or of one age-out: restores exactly that batch. */
    'decisions.undoClear': {
      pageOnly: 'undo a clear',
      run: async (body) => {
        const done = await decisions.restoreBatch(body.batch);
        if ('error' in done) return refuse(done.code, done.error);
        const n = done.restored.length;
        const left = done.left > 0 ? ` ${done.left} stay${done.left === 1 ? 's' : ''} retired: ${RECENT_KEPT} unpinned ones are in force. Retire some and press Undo again, or Restore one by one.` : '';
        return respond({ ok: true, message: `${n} ${n === 1 ? 'decision' : 'decisions'} in force again.${left}`, data: { ids: done.restored.map((d) => d.id), left: done.left } });
      },
    },
  };
}
