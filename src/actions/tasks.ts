// The task board: one plan for every repo, what runs, what is next, what is done. The orchestrator keeps
// it through `bulbboard tasks`; the page shows it, reorders To do, adds tasks (New task) and puts a
// session that runs without one on the plan (Add to plan).
//
// Who may write what (docs/security-model.md): the page and the orchestrator keep the plan. Any other
// caller, a worker session or the CLI outside a session, may only add proposals (they wait outside To do
// until the page or the orchestrator accepts them), withdraw its own proposal, and restate the task it
// works on under its own name (tasks start: model, effort, branch). Who calls is taskAuthor's answer,
// from the request's Origin and session id and the session list, never from the body.
import { replyInTranscripts } from '../quoteCheck.ts';
import { isReviewSession } from '../review.ts';
import type { Action, ActionResponse, Caller } from '../server.ts';
import { MAX_DETAILS, readTaskDetails, saveTaskDetails, sessionOfWorker, type Task, type TaskAuthor, type TaskRepo } from '../tasks.ts';
import { MAX_SPEC_TEXT } from '../taskSpec.ts';
import { type ActionContext, helpers, text } from './context.ts';
import { orchestratorTranscripts } from './decisions.ts';
import { refuse, respond } from './respond.ts';

/** The page and the orchestrator keep the plan; every other caller is a worker to it. */
export const keepsPlan = (by: TaskAuthor): boolean => by.kind === 'page' || by.kind === 'orchestrator';

/**
 * A worker's own task: joined to its session by id, or, for a task joined by its worker's name alone, by
 * the name the session list gives it. A task joined by id is that session's alone, so a session renamed
 * to its worker's name is not it.
 */
const isOwnTask = (by: TaskAuthor, task: Task): boolean =>
  by.kind === 'session' && (task.sessionId !== null ? task.sessionId === by.sessionId : by.name !== null && task.worker === by.name);

/** A proposal the caller made itself. */
const isOwnProposal = (by: TaskAuthor, task: Task): boolean =>
  task.state === 'proposed' && by.kind === 'session' && task.addedBy?.kind === 'session' && task.addedBy.sessionId === by.sessionId;

const place = (ctx: ActionContext, task: Task): string => {
  const next = ctx.tasks.list().filter((t) => t.state === 'next');
  return `${next.findIndex((t) => t.id === task.id) + 1} of ${next.length} in To do`;
};

export function taskActions(ctx: ActionContext): Record<string, Action> {
  const { tasks, sessions, isOrchestrator, paths, settings } = ctx;
  const { findRepo, repoOfFolder, taskAuthor, notYet } = helpers(ctx);

  /** The caller as an author, or the refusal while it cannot be told yet (notYet). */
  const authorOf = (caller: Caller): { by: TaskAuthor } | { error: ActionResponse } => {
    const by = taskAuthor(caller);
    return by ? { by } : { error: notYet(caller) };
  };
  const workerRefusal = (what: string): ActionResponse =>
    refuse(
      'forbidden',
      `Only ${settings.operator()} and the orchestrator can ${what}. A worker adds proposals (tasks add), withdraws its own (tasks drop), and restates its own task (tasks start <id> --worker <its name>).`,
    );

  /** Writes a task's details; why it could not, or null. */
  const writeDetails = async (id: string, details: string): Promise<string | null> => {
    try {
      await saveTaskDetails(paths.taskDetails, id, details, (where, hits) => ctx.redactions.record(where, hits));
      return null;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  };

  /** The repo a caller named (by name or full path), none when it named none, or why it cannot be used. */
  const namedRepo = (value: unknown): { repo: TaskRepo | null } | { error: ReturnType<typeof refuse> } => {
    if (text(value) === null) return { repo: null };
    const found = findRepo(text(value));
    return 'error' in found ? { error: found.error } : { repo: { name: found.repo.name, path: found.repo.path } };
  };

  return {
    'tasks.add': {
      run: async (body, caller) => {
        const who = authorOf(caller);
        if ('error' in who) return who.error;
        const after = text(body.after);
        if (after && body.next === true) return refuse('invalid', 'Use --todo (or --next) or --after, not both.');
        const repo = namedRepo(body.repo);
        if ('error' in repo) return repo.error;
        const proposal = !keepsPlan(who.by);
        // The details are the plan's own text and tasks show fences them as the orchestrator's: a worker's proposal carries none.
        const details = typeof body.details === 'string' ? body.details : null;
        if (details !== null && proposal) return refuse('forbidden', `A proposal carries no details: they are the orchestrator's own. Put what ${settings.operator()} needs to decide in --note (at most 240 characters).`);
        if (details !== null && details.length > MAX_DETAILS) return refuse('invalid', `Details are at most ${MAX_DETAILS} characters.`);
        const position = after ? { after } : body.next === true ? ({ next: true } as const) : undefined;
        const added = await tasks.add({ title: body.title, note: body.note, repo: repo.repo, position, by: who.by, proposal });
        if ('error' in added) return refuse(added.code, added.error);
        // The hidden details for the orchestrator: kept beside the task, never on the board.
        if (details) {
          const failed = await writeDetails(added.task.id, details);
          if (failed) return refuse('failed', `${added.task.id} was added, but its details could not be saved (${failed}). Save them with: tasks edit ${added.task.id} --details ...`);
        }
        if (proposal) {
          const message = `Proposed ${added.task.id}: ${added.task.title}. It waits in Proposed until the orchestrator or ${settings.operator()} accepts it.`;
          return respond({ ok: true, message, data: { id: added.task.id } });
        }
        return respond({ ok: true, message: `Added ${added.task.id}: ${added.task.title} (${place(ctx, added.task)}).`, data: { id: added.task.id } });
      },
    },
    /** A proposal goes into To do: last, first with `next`, or after another task with `after`. */
    'tasks.accept': {
      run: async (body, caller) => {
        const who = authorOf(caller);
        if ('error' in who) return who.error;
        if (!keepsPlan(who.by)) return workerRefusal('accept a proposal');
        const after = text(body.after);
        if (after && body.next === true) return refuse('invalid', 'Use --todo (or --next) or --after, not both.');
        const accepted = await tasks.accept(String(body.id ?? ''), who.by, after ? { after } : body.next === true ? { next: true } : undefined);
        if ('error' in accepted) return refuse(accepted.code, accepted.error);
        return respond({ ok: true, message: `${accepted.task.id} is accepted: ${place(ctx, accepted.task)}.` });
      },
    },
    /**
     * A task's title, note and hidden details change after it was added. The plan is the page's and the
     * orchestrator's, so not a worker's, not even for its own task. `details: ''` removes the details.
     */
    'tasks.edit': {
      run: async (body, caller) => {
        const who = authorOf(caller);
        if ('error' in who) return who.error;
        if (!keepsPlan(who.by)) return workerRefusal('edit a task');
        const id = String(body.id ?? '');
        const details = typeof body.details === 'string' ? body.details : null;
        if (body.title === undefined && body.note === undefined && details === null) return refuse('invalid', 'Say what to change: --title, --note or --details.');
        if (details !== null && details.length > MAX_DETAILS) return refuse('invalid', `Details are at most ${MAX_DETAILS} characters.`);
        const edited = await tasks.edit(id, { title: body.title, note: body.note });
        if ('error' in edited) return refuse(edited.code, edited.error);
        if (details !== null) {
          // The title and note are saved by now; say so when the details could not be, so nothing reads as untouched.
          const failed = await writeDetails(id, details);
          const applied = [body.title === undefined ? null : 'the title', body.note === undefined ? null : 'the note'].filter(Boolean).join(' and ');
          if (failed) return refuse('failed', `${applied ? `${id}: ${applied} changed, but ` : `${id}: `}the details could not be saved (${failed}). Run the same command again for them.`);
        }
        return respond({ ok: true, message: `${edited.task.id} is changed: ${edited.task.title}.` });
      },
    },
    /** The hidden details of a task, for tasks show: the orchestrator's and the page's, as the plan is. */
    'tasks.details': {
      run: async (body, caller) => {
        const who = authorOf(caller);
        if ('error' in who) return who.error;
        if (!keepsPlan(who.by)) return workerRefusal('read the details of a task');
        const id = String(body.id ?? '');
        if (!tasks.get(id)) return refuse('not-found', `No task ${id}.`);
        return respond({ ok: true, message: `Details of ${id}.`, data: { details: await readTaskDetails(paths.taskDetails, id) } });
      },
    },
    'tasks.start': {
      run: async (body, caller) => {
        const who = authorOf(caller);
        if ('error' in who) return who.error;
        const id = String(body.id ?? '');
        const worker = text(body.worker);
        // A worker restates only its own task, under its own name, and only what it runs on.
        if (!keepsPlan(who.by)) {
          const own = tasks.get(id);
          if (!(own && isOwnTask(who.by, own) && who.by.kind === 'session' && worker === who.by.name)) return workerRefusal('start a task or join it to a worker');
          const restated = await tasks.restate(id, { model: body.model, effort: body.effort, branch: body.branch });
          if ('error' in restated) return refuse(restated.code, restated.error);
          return respond({ ok: true, message: `${restated.task.id} runs on ${[restated.task.model, restated.task.effort, restated.task.branch].filter(Boolean).join(', ') || 'what it did'}.` });
        }
        // The worker's repo, when its session already runs: the task is where the work happens.
        const session = worker ? sessionOfWorker(sessions() ?? [], worker) : null;
        const repo = session ? repoOfFolder(session.cwd) : null;
        const started = await tasks.start(id, { worker: body.worker, model: body.model, effort: body.effort, branch: body.branch, repo }, who.by);
        if ('error' in started) return refuse(started.code, started.error);
        return respond({ ok: true, message: `${started.task.id} is in progress with ${started.task.worker}.` });
      },
    },
    /**
     * The page's New task and Add to plan. Without `sessionId`: a task in To do (first with `next`), in
     * the repo picked. With one: a live session no task has becomes a task in progress joined to it, in
     * its own repo unless another was picked. `modules`: the fields modules add to the form, kept with
     * the task under each module's id (src/tasks.ts, moduleFields).
     */
    'tasks.new': {
      run: async (body, caller) => {
        const who = authorOf(caller);
        if ('error' in who) return who.error;
        if (!keepsPlan(who.by)) return workerRefusal('add to the plan with tasks.new');
        const picked = namedRepo(body.repo);
        if ('error' in picked) return picked.error;
        const sessionId = text(body.sessionId);
        if (!sessionId) {
          const added = await tasks.add({ title: body.title, note: body.note, repo: picked.repo, position: body.next === true ? { next: true } : undefined, modules: body.modules, by: who.by });
          if ('error' in added) return refuse(added.code, added.error);
          return respond({ ok: true, message: `Added ${added.task.id}: ${added.task.title} (${place(ctx, added.task)}).`, data: { id: added.task.id } });
        }
        const session = (sessions() ?? []).find((s) => s.sessionId === sessionId && s.live);
        if (!session) return refuse('not-found', 'That session is not running any more.');
        if (isOrchestrator(session) || (await isReviewSession(session, paths.reviews))) return refuse('invalid', 'The orchestrator and reviews are not tasks of the plan.');
        const adopted = await tasks.adopt({ title: body.title, note: body.note, sessionId, worker: session.name, repo: picked.repo ?? repoOfFolder(session.cwd), modules: body.modules, by: who.by });
        if ('error' in adopted) return refuse(adopted.code, adopted.error);
        const worker = session.name ?? sessionId.slice(0, 8);
        return respond({ ok: true, message: `Added ${adopted.task.id}: ${adopted.task.title}, in progress with ${worker}.`, data: { id: adopted.task.id } });
      },
    },
    /** Done is the acceptance of the work, so not a worker's, not even for its own task. */
    'tasks.done': {
      run: async (body, caller) => {
        const who = authorOf(caller);
        if ('error' in who) return who.error;
        if (!keepsPlan(who.by)) return workerRefusal('close a task');
        const done = await tasks.finish(String(body.id ?? ''), { release: body.release, branch: body.branch }, who.by);
        if ('error' in done) return refuse(done.code, done.error);
        return respond({ ok: true, message: `${done.task.id} is done${done.task.release ? `, released in ${done.task.release}` : ''}.` });
      },
    },
    'tasks.drop': {
      run: async (body, caller) => {
        const who = authorOf(caller);
        if ('error' in who) return who.error;
        const id = String(body.id ?? '');
        const task = tasks.get(id);
        if (!keepsPlan(who.by) && !(task && isOwnProposal(who.by, task))) return workerRefusal('drop a task other than a proposal of its own');
        const dropped = await tasks.drop(id, who.by);
        if ('error' in dropped) return refuse(dropped.code, dropped.error);
        return respond({ ok: true, message: `${dropped.task.id} is dropped.` });
      },
    },
    'tasks.move': {
      run: async (body, caller) => {
        const who = authorOf(caller);
        if ('error' in who) return who.error;
        if (!keepsPlan(who.by)) return workerRefusal('reorder To do');
        const before = text(body.before);
        const after = text(body.after);
        if (!before === !after) return refuse('invalid', 'Say where: --before <id> or --after <id>.');
        const moved = await tasks.move(String(body.id ?? ''), before ? { before } : { after: after! });
        if ('error' in moved) return refuse(moved.code, moved.error);
        return respond({ ok: true, message: `${moved.task.id} is now ${place(ctx, moved.task)}.` });
      },
    },
    /**
     * The report of a task's worker was read: `reported` becomes `acknowledged`, once. The orchestrator's and
     * the page's, as the board is: a worker would confirm its own report. `at`: the report that was read (the page shows it, tasks show prints it); required.
     */
    'tasks.ack': {
      run: async (body, caller) => {
        const who = authorOf(caller);
        if ('error' in who) return who.error;
        if (!keepsPlan(who.by)) return workerRefusal('acknowledge a worker report');
        const id = String(body.id ?? '');
        // Which report was read: without it a report replaced since would be acknowledged unread.
        if (typeof body.at !== 'number' || !Number.isFinite(body.at)) return refuse('invalid', `Say which report you read: tasks ack ${id} --at <time>, as tasks show ${id} prints it.`);
        const acked = await tasks.acknowledge(id, body.at);
        if ('error' in acked) return refuse(acked.code, acked.error);
        return respond({ ok: true, message: `The report of ${acked.task.id} is acknowledged.` });
      },
    },
    /**
     * The spec of a task (src/taskSpec.ts, the spec skill of src/specStep.ts): the plan's keepers write it, as
     * they write the details. Other words than before are a new version and void any acceptance.
     */
    'tasks.spec': {
      run: async (body, caller) => {
        const who = authorOf(caller);
        if ('error' in who) return who.error;
        if (!keepsPlan(who.by)) return workerRefusal('write the spec of a task');
        if (typeof body.text === 'string' && body.text.length > MAX_SPEC_TEXT) return refuse('invalid', `A spec is at most ${MAX_SPEC_TEXT} characters.`);
        const id = String(body.id ?? '');
        const written = await tasks.setSpec(id, body.text, who.by.kind === 'page' ? 'page' : 'orchestrator');
        if ('error' in written) return refuse(written.code, written.error);
        const spec = written.task.spec!;
        const you = settings.operator();
        const message = written.changed
          ? `The spec of ${id} is saved as version ${spec.hash}, not accepted. Show ${you} the four parts and ask: ${you} accepts with Accept in the task's details in Tasks, or by a reply in the chat (then: tasks spec-accept ${id} --quote "<their reply, whole>").`
          : `The spec of ${id} is unchanged (version ${spec.hash}${spec.accepted ? ', accepted' : ', not accepted'}).`;
        return respond({ ok: true, message, data: { id, hash: spec.hash } });
      },
    },
    /**
     * Accept in the task's details: the person's own click, so the page's alone. `hash`: the version the page
     * showed; a spec changed since is refused, so nobody accepts words they did not see.
     */
    'tasks.specAccept': {
      pageOnly: 'accept a spec',
      run: async (body) => {
        const id = String(body.id ?? '');
        const accepted = await tasks.acceptSpec(id, body.hash, { via: 'page', quote: null, messageAt: null });
        if ('error' in accepted) return refuse(accepted.code, accepted.error);
        return respond({ ok: true, message: `The spec of ${id} is accepted. The orchestrator plans it next.` });
      },
    },
    /**
     * The person's yes in the chat, relayed by the orchestrator: it names the reply, and Bulbboard looks for it
     * in the orchestrator's transcript itself (src/quoteCheck.ts, findReply): the whole of a message the person
     * typed after this version of the spec was written. The orchestrator's word is never the proof, and a worker
     * may not ask at all. The reply and when it was typed are kept with the acceptance.
     */
    'tasks.specAcceptChat': {
      run: async (body, caller) => {
        const who = authorOf(caller);
        if ('error' in who) return who.error;
        const you = settings.operator();
        if (who.by.kind !== 'orchestrator') return refuse('forbidden', `Only the orchestrator relays ${you}'s reply to a spec; on the page ${you} accepts with Accept in the task's details.`);
        const id = String(body.id ?? '');
        const task = tasks.get(id);
        if (!task) return refuse('not-found', `No task ${id}.`);
        if (!task.spec) return refuse('invalid', `${id} has no spec to accept.`);
        const quote = typeof body.quote === 'string' ? body.quote : null;
        const found = await replyInTranscripts(quote, orchestratorTranscripts(ctx), {
          now: Date.now(),
          since: task.spec.at,
          typedByBulbboard: (t) => ctx.typedLedger.has(t),
          ledgerUnreadable: ctx.typedLedger.untrustedUntil() !== null,
        });
        if (!found.found) {
          const why = {
            'no-quote': `give ${you}'s reply with --quote, exactly as they typed it`,
            'too-long': 'a reply that accepts a spec is a few words; a longer message is an answer to discuss, not an acceptance',
            asks: 'the reply asks a question',
            negation: 'the reply starts with a no',
            condition: `the reply holds a condition or a "but" (such as "ale", "tylko", "if"): change the spec as ${you} asks, then ask again`,
            'ledger-unreadable': `Bulbboard could not read its record of what it typed into you, so no reply counts until it can`,
            'not-found': `${you} has typed nothing to you since this version of the spec was written`,
            'not-first': `only the first message ${you} typed to you after this version of the spec was written counts, whole, as typed (one typed while you were still working, a paste, a tool result and text Bulbboard typed in do not count)`,
          }[found.why];
          return refuse('invalid', `Not accepted: ${why}. ${you} can also press Accept in the task's details in Tasks.`);
        }
        const accepted = await tasks.acceptSpec(id, task.spec.hash, { via: 'chat', quote: quote!.trim(), messageAt: found.at });
        if ('error' in accepted) return refuse(accepted.code, accepted.error);
        return respond({ ok: true, message: `The spec of ${id} is accepted by ${you}'s reply at ${new Date(found.at).toISOString().slice(11, 16)} UTC, kept with the spec. Next: the analysis when the rule says so, then planning-work.` });
      },
    },
    /** Only the page clears: a list a session could empty would take the plan with it. */
    'tasks.clearFinished': {
      pageOnly: 'clear finished tasks',
      run: async () => {
        const removed = await tasks.clearFinished();
        return respond({ ok: true, message: removed === 0 ? 'No finished task is older than a week.' : `Cleared ${removed === 1 ? 'one finished task' : `${removed} finished tasks`} older than a week.`, data: { removed } });
      },
    },
  };
}
