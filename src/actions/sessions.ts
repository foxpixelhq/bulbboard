// Actions on sessions: start, stop, wake, remove, send, read, switch the model, mark as waiting on
// others, take over from another terminal; the start queue, the cleanup's OK and slash commands to all.
import path from 'node:path';
import { MAX_PROMPT, SESSION_NAME } from '../control.ts';
import type { Action } from '../server.ts';
import { DEFAULT_WAIT_MS, clearWait, waitProblem, writeWait } from '../waits.ts';
import { relayed } from '../relay.ts';
import { fencedSpec } from '../taskSpec.ts';
import { readTaskStart, saveTaskStart } from '../tasks.ts';
import { repoGuardrailsBlock } from '../guardrails.ts';
import { START_ROLES, builtInBrief, designAgentBrief, readOnlyBrief } from '../workerBrief.ts';
import { expandHome } from '../paths.ts';
import { lockOpenFlags } from '../platform/fileLock.ts';
import { SETTINGS } from '../settings.ts';
import { fableCreditsNote } from '../fableCredits.ts';
import { num } from '../parsers/errors.ts';
import type { ActionResult } from '../control.ts';
import { type ActionContext, helpers, queuedBy, text } from './context.ts';
import { refuse, respond } from './respond.ts';
import { keepsPlan } from './tasks.ts';

/**
 * The model and effort a start goes out with. What the caller passed (the orchestrator picks both
 * for every task, the CLI takes --model and --effort) always wins; the Model and Effort settings
 * only fill in what no one passed, as for a start from the page.
 */
export function startChoice(
  body: { model?: string | null; effort?: string | null },
  defaults: { defaultModel: string; defaultEffort: string },
  /** The Design agent model and effort settings, for a start with --role design-principal: they come before the general defaults. */
  role?: { model: string; effort: string } | null,
): { model: string | undefined; effort: string | undefined } {
  return { model: body.model || role?.model || defaults.defaultModel || undefined, effort: body.effort || role?.effort || defaults.defaultEffort || undefined };
}

/** A start or a model switch that went through on Fable with a Pro login says what that costs, after its own message. */
export function withFableNote(result: ActionResult, model: string | null | undefined, plan: string | null | undefined): ActionResult {
  const note = result.ok ? fableCreditsNote(model, plan) : null;
  return result.ok && note ? { ...result, message: `${result.message} ${note}` } : result;
}

export function sessionActions(ctx: ActionContext): Record<string, Action> {
  const { control, settings, guardrails, startQueue, starters, cleanup, sessions, paths, pollers, nameOf, drainQueue, isOrchestrator } = ctx;
  const { findRepo, findBackground, sessionLimits, resumeLimits, reviewLimits, callerName, callerSession, defaultName, openTerminal, cancelQueued, repoOfFolder, taskAuthor, notYet } = helpers(ctx);
  /** The plan of the signed-in login as the last setup read found it; null before one. */
  const plan = () => pollers.setup.snapshot.data?.auth.plan ?? null;
  /** The conversation id of a session just started (`claude --bg` printed its short id): from the list, read again once when it is not there yet. */
  async function sessionIdOfStart(id: string | undefined): Promise<string | null> {
    if (!id) return null;
    const find = () => (sessions() ?? []).find((s) => s.id === id)?.sessionId ?? null;
    const known = find();
    if (known) return known;
    try {
      await pollers.sessions.refresh();
    } catch {
      // Not read now: the next poll joins it.
    }
    return find();
  }
  /** The brief a start with a task goes out with; it names the findings folder when the setting moved it. */
  function workerBrief(readOnly: boolean): string {
    const findings = settings.findingsDir();
    const options = { findingsDir: findings === expandHome(SETTINGS.findingsDir.default) ? null : findings, heavyRun: lockOpenFlags() !== null, subagents: settings.get('workerSubagents'), cli: ctx.briefing.cli(), pushBranch: settings.get('pushBranch') === 'on' };
    return (readOnly ? readOnlyBrief : builtInBrief)(settings.operator(), settings.get('preferredLanguage'), options);
  }
  return {
    'sessions.start': {
      run: async (body, caller) => {
        const found = findRepo(body.repo);
        if ('error' in found) return found.error;
        const blocked = sessionLimits(caller, null, 'start');
        if (blocked) return blocked;
        // A task from the CLI or the page goes out with the worker brief after it: the short read-only
        // one with --read-only, which the harness then holds to its word (src/workerSettings.ts).
        const task = text(body.prompt);
        const readOnly = body.readOnly === true;
        if (readOnly && !task) return refuse('invalid', 'A read-only start needs a task.');
        // --role: the worker works as that role, after the worker brief (designAgentBrief); one of START_ROLES.
        const role = text(body.role);
        if (role && !(START_ROLES as readonly string[]).includes(role)) return refuse('invalid', `--role is one of: ${START_ROLES.join(', ')}.`);
        if (role && !task) return refuse('invalid', `A start with --role ${role} needs a task.`);
        // --task: the start belongs to a task of the board; refused before anything starts when it cannot.
        const taskId = text(body.task);
        const name = text(body.name) ?? defaultName(path.basename(found.repo.path));
        // Joining a start to a task starts the task: the plan's keepers only (src/actions/tasks.ts).
        const by = taskId ? taskAuthor(caller) : null;
        if (taskId) {
          if (!by) return notYet(caller);
          if (!keepsPlan(by)) return refuse('forbidden', `Only ${settings.operator()} and the orchestrator can join a start to a task. Start it without --task.`);
          const problem = ctx.tasks.problemStarting(taskId, name);
          if (problem) return refuse(problem.code, problem.error);
        }
        // After the brief: the repo's own guardrails, only for a start with a task. Reviews never go through here.
        const repoGuardrails = task ? repoGuardrailsBlock(guardrails.list(), [found.repo.name, path.basename(found.repo.path)], settings.operator()) : null;
        // The accepted spec of the task it starts (problemStarting refused one not accepted), fenced as data.
        const boardTask = taskId ? ctx.tasks.get(taskId) : null;
        const spec = task && boardTask?.spec ? fencedSpec(boardTask.id, boardTask.spec, { operator: settings.operator() }) : null;
        const compactAt = settings.get('compactAt');
        const { model, effort } = startChoice(
          { model: text(body.model), effort: text(body.effort) },
          { defaultModel: settings.get('defaultModel'), defaultEffort: settings.get('defaultEffort') },
          role ? { model: settings.get('designAgentModel'), effort: settings.get('designAgentEffort') } : null,
        );
        // The role's own instructions file, from the review catalog (yours over the built-in one); not found: the brief names the role only.
        const roleFile = role ? ((await ctx.reviewCatalog().catch(() => null))?.roles.find((r) => r.id === role)?.file ?? null) : null;
        const roleBrief = role ? designAgentBrief(settings.operator(), { roleFile, designSystem: settings.get('designSystemFile'), skills: settings.get('designAgentSkills') }) : null;
        // Without room (the ceiling, or the Mac with Adapt to the Mac) it waits in the start queue.
        const started = await startQueue.start(
          {
            cwd: found.repo.path,
            name,
            prompt: task,
            brief: task ? [workerBrief(readOnly), roleBrief, spec, repoGuardrails].filter(Boolean).join('\n\n') : undefined,
            model,
            effort,
            env: compactAt > 0 ? { CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(compactAt) } : undefined,
          },
          queuedBy(caller),
        );
        // Remembered so this caller may wake it and switch its model later (resumeLimits); a queued one when it starts.
        if (started.ok && started.id && !caller.fromPage && caller.sessionId) await starters.record(started.id, caller.sessionId);
        if (started.ok && started.queued) drainQueue();
        if (started.ok && taskId) {
          // Its session id now, not at the next poll: one stopped and removed before that is still recorded on the task.
          const sessionId = started.queued ? null : await sessionIdOfStart(started.id);
          const linked = await ctx.tasks.start(taskId, { worker: name, model, effort, repo: repoOfFolder(found.repo.path), sessionId }, by);
          // What the worker was told, for a later review against the task (the brief after it is the same for all).
          if ('task' in linked && task) await saveTaskStart(paths.taskStarts, taskId, task, (where, hits) => ctx.redactions.record(where, hits));
          if ('task' in linked) return respond(withFableNote({ ...started, message: `${started.message} ${taskId} is in progress with ${name}.` }, model, plan()));
        }
        return respond(withFableNote(started, model, plan()));
      },
    },
    'sessions.stop': {
      run: async (body, caller) => {
        const session = findBackground(body);
        // One waiting in the start queue is taken off it; a session that runs under the name comes first.
        if (!session?.live) {
          const cancelled = cancelQueued(String(body.session ?? body.id ?? ''));
          if (cancelled) return respond(cancelled);
        }
        if (!session?.id) return refuse('not-found', 'No background session has that name or id.');
        return sessionLimits(caller, session, 'stop') ?? respond(await control.stop(session.id));
      },
    },
    'sessions.wake': {
      run: async (body, caller) => {
        const session = findBackground(body);
        if (!session?.id) return refuse('not-found', 'No background session has that name or id.');
        const blocked = sessionLimits(caller, session, 'wake') ?? resumeLimits(caller, session, 'wake');
        if (blocked) return blocked;
        const woken = await startQueue.wake(session, queuedBy(caller));
        if (woken.ok && woken.id) await starters.follow(session.id, woken.id);
        if (woken.ok && woken.queued) drainQueue();
        return respond(woken);
      },
    },
    /**
     * Starts a session that outlived a logout (src/outlived.ts) again under this login, same conversation:
     * the orchestrator too. The page alone: it may end the session's own processes (SessionControl.restart),
     * and sessionLimits keeps the orchestrator from every other caller anyway.
     */
    'sessions.restart': {
      pageOnly: 'restart sessions',
      run: async (body, caller) => {
        const session = findBackground(body);
        if (!session?.id || !session.live) return refuse('not-found', 'No running background session has that name or id.');
        return sessionLimits(caller, session, 'restart') ?? respond(await control.restart(session.id));
      },
    },
    /** Stops it if it runs, and takes it off the list. Claude Code never deletes unsaved work here. */
    'sessions.remove': {
      pageOnly: 'remove sessions',
      run: async (body) => {
        const session = findBackground(body);
        if (!session?.id) return refuse('not-found', 'No background session has that name or id.');
        return respond(await control.remove(session.id));
      },
    },
    'sessions.send': {
      run: async (body, caller) => {
        const session = findBackground(body);
        const wanted = session?.name ?? String(body.session ?? body.id ?? '');
        if (!session?.live && startQueue.names().has(wanted)) {
          return refuse('busy', `${wanted} waits in the start queue and has not started yet. Send it once it runs.`);
        }
        if (!session?.id) return refuse('not-found', 'No background session has that name or id.');
        const blocked = sessionLimits(caller, session, 'message') ?? (await reviewLimits(caller, session, 'message'));
        if (blocked) return blocked;
        // Control characters could drive the terminal itself; tabs and newlines are kept.
        const message = String(body.text ?? '').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '').trim();
        if (message === '') return refuse('invalid', 'Nothing to send.');
        // Into the orchestrator only at a free input field: never joined to a draft of the person's, which
        // would reach the transcript as one message the ledger of typed text (src/quoteCheck.ts) does not know.
        if (caller.fromPage) return respond(await control.send(session.id, message, isOrchestrator(session) ? { onlyAtInput: true } : {}));
        if (message.startsWith('/')) return refuse('forbidden', 'Sessions cannot send slash commands to other sessions.');
        const by = callerName(caller);
        const marked = relayed(message, { by, operator: settings.operator(), orchestrator: taskAuthor(caller)?.kind === 'orchestrator', at: Date.now(), budget: MAX_PROMPT });
        return respond(await control.send(session.id, marked));
      },
    },
    /**
     * `bulbboard ask-person <worker> "<question>"`: the orchestrator passes a worker's question on to the person, which
     * is the only way it reaches Calls for you (src/workerAsks.ts). Only the orchestrator: a worker that could pass its own
     * question on would put the person back in the loop the orchestrator is there to spare them.
     */
    'sessions.askPerson': {
      run: async (body, caller) => {
        const author = taskAuthor(caller);
        if (author === null) return notYet(caller);
        if (author.kind !== 'orchestrator') return refuse('forbidden', 'Only the orchestrator passes the question of a worker on to the person.');
        const session = findBackground(body);
        if (!session?.id || isOrchestrator(session)) return refuse('not-found', 'No worker has that name or id.');
        const passed = await ctx.workerAsks.passOn(session, body.question);
        if (passed.ok) void pollers.sessions.refresh();
        return respond(passed);
      },
    },
    'sessions.read': {
      run: async (body, caller) => {
        const session = findBackground(body);
        if (!session?.id) return refuse('not-found', 'No background session has that name or id.');
        return sessionLimits(caller, session, 'read') ?? respond(await control.read(session.id));
      },
    },
    'sessions.model': {
      run: async (body, caller) => {
        const session = findBackground(body);
        if (!session?.id) return refuse('not-found', 'No background session has that name or id.');
        const model = text(body.model);
        if (!model) return refuse('invalid', 'Name a model, for example opus or sonnet.');
        const blocked = sessionLimits(caller, session, 'switch the model of') ??
          (await reviewLimits(caller, session, 'switch the model of')) ??
          resumeLimits(caller, session, 'switch the model of');
        if (blocked) return blocked;
        // A stopped session is woken on the model, so without room it waits in the start queue as a wake does.
        const moved = await startQueue.model(session, model, text(body.effort) ?? undefined, queuedBy(caller));
        if (moved.ok && moved.id) await starters.follow(session.id, moved.id);
        if (moved.ok && moved.queued) drainQueue();
        return respond(withFableNote(moved, model, plan()));
      },
    },
    /** A session marks itself as waiting on someone else; the page can clear any mark. */
    'sessions.waitingOn': {
      run: async (body, caller) => {
        const target = caller.fromPage
          ? ((sessions() ?? []).find((s) => s.sessionId === body.sessionId) ?? null)
          : callerSession(caller);
        if (!target) {
          return caller.fromPage
            ? refuse('not-found', 'No such session.')
            : refuse('invalid', 'Run this inside a Claude Code session: it marks the session it runs in.');
        }
        if (body.clear === true) {
          await clearWait(paths.waits, target.sessionId);
          void pollers.sessions.refresh();
          return respond({ ok: true, message: `${nameOf(target)} is no longer marked as waiting on others.` });
        }
        if (caller.fromPage) return refuse('invalid', 'The page only clears these marks; sessions set them.');
        const problem = waitProblem(body.what, body.minutes);
        if (problem) return refuse('invalid', problem);
        const what = String(body.what).replace(/[\x00-\x1f\x7f]+/g, ' ').trim();
        const since = Date.now();
        const until = since + (typeof body.minutes === 'number' ? body.minutes * 60_000 : DEFAULT_WAIT_MS);
        await writeWait(paths.waits, { sessionId: target.sessionId, what, since, until });
        void pollers.sessions.refresh();
        return respond({
          ok: true,
          message: `${nameOf(target)} is marked as waiting on ${what} until ${new Date(until).toLocaleString()}, or until it clears the mark or stops.`,
        });
      },
    },
    'sessions.takeOver': {
      pageOnly: 'take over sessions from another terminal',
      run: async (body) => {
        const session = (sessions() ?? []).find((s) => s.kind === 'interactive' && s.live && s.sessionId === body.sessionId);
        if (!session) return refuse('not-found', 'No session in another terminal has that id.');
        // --resume needs a conversation on disk; a session that never replied has none to keep.
        if (!session.context) return refuse('invalid', `${nameOf(session)} has no conversation yet. Close it and start a background session instead.`);
        const name = text(body.name) ?? (session.name && SESSION_NAME.test(session.name) ? session.name : defaultName(path.basename(session.cwd)));
        const moved = await control.takeOver(session.sessionId, name);
        if (!moved.ok || !moved.id) return respond(moved);
        const opened = openTerminal({ kind: 'attach', target: moved.id, label: name });
        return opened.status === 200 ? { status: 200, body: { ...(opened.body as object), message: moved.message } } : respond(moved);
      },
    },
    'sessions.stopAll': { pageOnly: 'stop every session', run: async () => respond(await control.stopAll()) },
    /** Cancel on Activity's queue; the CLI takes one off with stop. */
    'queue.cancel': {
      pageOnly: 'take starts off the queue',
      run: async (body) => respond(cancelQueued(String(body.key ?? '')) ?? { ok: false, code: 'not-found', message: 'Nothing is queued under that name.' }),
    },
    /**
     * Edit on a start waiting in the queue (Activity): begin takes it out of the queue's way and hands out its
     * text, save puts the new text in its own place, cancel leaves it as it was. Only the page edits: the
     * text a session queued is the orchestrator's to ask for again, not to be rewritten from a session.
     */
    'queue.editBegin': {
      pageOnly: 'edit starts in the queue',
      run: async (body) => respond(startQueue.beginEdit(String(body.key ?? ''))),
    },
    'queue.editCancel': {
      pageOnly: 'edit starts in the queue',
      run: async (body) => respond(startQueue.cancelEdit(String(body.key ?? ''))),
    },
    'queue.editSave': {
      pageOnly: 'edit starts in the queue',
      run: async (body) => {
        const key = String(body.key ?? '');
        if (typeof body.prompt !== 'string') return refuse('invalid', 'Write the task.');
        const saved = await startQueue.saveEdit(key, { prompt: body.prompt, model: text(body.model) ?? '', effort: text(body.effort) ?? '' });
        if (!saved.ok || !saved.name) return respond(saved);
        // What a task was started with is kept for its review: the edited text replaces the one queued (scrubbed as at a start).
        for (const task of ctx.tasks.list()) {
          if (task.worker !== saved.name || !(task.state === 'in-progress' || task.state === 'waiting-for-you')) continue;
          if ((await readTaskStart(paths.taskStarts, task.id)) === null) continue;
          await saveTaskStart(paths.taskStarts, task.id, body.prompt, (where, hits) => ctx.redactions.record(where, hits));
        }
        return respond(saved);
      },
    },
    /** The first cleanup waits for this; later ones run by themselves. */
    'cleanup.confirm': { pageOnly: 'confirm the session cleanup', run: async () => respond(await cleanup.confirm()) },
    /** The archive's own OK, once: it deletes files for good. */
    'cleanup.confirmArchive': {
      pageOnly: 'delete old folders of the session archive',
      run: async (body) => {
        // What the card showed: the OK counts for at most that.
        const folders = num(body.folders);
        const bytes = num(body.bytes);
        if (folders === null || bytes === null) return refuse('invalid', 'Reload the page and press again.');
        return respond(await cleanup.confirmArchive({ folders, bytes }));
      },
    },
    /** Types a slash command into every idle session, which sessions may not send each other. */
    'fleet.reloadPlugins': { pageOnly: 'reload plugins in every session', run: async () => respond(await control.fleet('/reload-plugins')) },
  };
}
