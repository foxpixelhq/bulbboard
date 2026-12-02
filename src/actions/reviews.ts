// Independent reviews (docs/review.md): start one, read its report, mark it as read.
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { CLI, expandHomeIn } from '../brand.ts';
import { resolveJurisdiction } from '../lawResearch.ts';
import { type Prepared, REVIEW_ID, analysisRequest, legalRequest, prepareAnalysis, prepareReview, readReviews, reviewRequest, reviewRoots, reviewView, taskSpecText, toDecide, writeRecord } from '../review.ts';
import type { Action } from '../server.ts';
import { readTaskDetails, readTaskStart, specsWaitingIn } from '../tasks.ts';
import { TIMING } from '../timing.ts';
import { fencedSpec, specAccepted } from '../taskSpec.ts';
import { planDetails } from '../workKinds.ts';
import type { Undo } from './bulk.ts';
import { type ActionContext, helpers, queuedBy } from './context.ts';
import { refuse, respond } from './respond.ts';

export function reviewActions(ctx: ActionContext): Record<string, Action> {
  const { settings, startQueue, sessions, repos, pollers, paths, home, run, reviewDefaults, reviewCatalog, builtInReviewers, reviewStarted, drainQueue, tasks, platform } = ctx;
  const { findRepo, sessionLimits, callerName, taskAuthor } = helpers(ctx);
  return {
    /**
     * An independent review: the work exported into its own folder under paths.reviews, then one
     * background session there that runs the seats and merges them. It takes one session slot, and a
     * session asking for one is refused while new work is paused, as for start.
     */
    'reviews.start': {
      run: async (body, caller) => {
        const blocked = sessionLimits(caller, null, 'start');
        if (blocked) return blocked;
        // A scanned repo may be named; anything else is a folder the server resolves itself.
        let repo = body.repo;
        if (typeof repo === 'string' && repo !== '' && !repo.startsWith('/') && !repo.startsWith('~')) {
          const found = findRepo(repo);
          if ('error' in found) return found.error;
          repo = found.repo.path;
        }
        const defaults = reviewDefaults();
        const limits = pollers.limits.snapshot.data;
        // What a review and an analysis share: where reviews live, the catalog, the sandbox, the cost gate.
        const shared = {
          defaults,
          preferred: settings.get('preferredLanguage'),
          catalog: await reviewCatalog(),
          builtInDir: builtInReviewers,
          reviewsDir: paths.reviews,
          home,
          appDir: paths.dir,
          run,
          timeoutMs: TIMING.timeout.reviewExportMs,
          now: Date.now(),
          takenNames: new Set([...(sessions() ?? []).map((s) => s.name).filter((n): n is string => Boolean(n)), ...startQueue.names()]),
          repoName: (top: string) => repos().find((r) => r.path === top)?.name ?? null,
          usage: { fiveHourUsed: limits?.fiveHour?.usedPercent ?? null, pauseAt: settings.get('pauseAtFiveHour') },
          weeklyOnly: limits?.weeklyOnly === true,
          costGate: !caller.fromPage,
          focusBy: caller.fromPage ? ({ fromPage: true, operator: settings.operator() } as const) : ({ fromPage: false, who: callerName(caller) } as const),
          // Who asked, as the server can tell (proved, never what the body says): a milestone gate counts for auto-merge
          // only from the page or the orchestrator (src/autoMerge.ts). Not told yet: not kept, so it counts for nothing.
          startedBy: taskAuthor(caller)?.kind,
          // Asked only when the legal advisor sits: the setting, else this computer's region plus the EU.
          jurisdiction: async () => resolveJurisdiction(settings.get('reviewJurisdiction'), await platform.region()),
          lawSandbox: ctx.lawSandbox,
        };
        let prepared: Prepared;
        if (body.kind === 'legal') {
          // A legal research (bulbboard legal): one legal-advisor seat answers a question about the repo's work;
          // --jurisdiction stands in for the setting.
          const parsed = legalRequest({ ...body, repo }, defaults);
          if ('error' in parsed) return refuse('invalid', parsed.error);
          const where = parsed.request.jurisdiction ?? settings.get('reviewJurisdiction');
          prepared = await prepareAnalysis({ ...shared, request: parsed.request, jurisdiction: async () => resolveJurisdiction(where, await platform.region()) });
        } else if (body.kind === 'analysis') {
          // A council analysis (docs/council.md): a repo here is context, not a target. --task: the plan is
          // that task's, and its spec goes with the plan, fenced; only one the person accepted.
          const taskId = typeof body.task === 'string' && body.task !== '' ? body.task : null;
          const parsed = analysisRequest({ ...body, repo, task: undefined }, defaults);
          if ('error' in parsed) return refuse('invalid', parsed.error);
          let specBlock: string | null = null;
          if (taskId !== null) {
            const task = tasks.get(taskId);
            if (!task) return refuse('not-found', `No task ${taskId}.`);
            if (!task.spec) return refuse('invalid', `${taskId} has no spec: write it first (the spec skill), or start the analysis without --task.`);
            if (!specAccepted(task.spec)) return refuse('invalid', `The spec of ${taskId} is not accepted yet: the analysis starts after ${settings.operator()} accepts it.`);
            specBlock = fencedSpec(task.id, task.spec, { operator: settings.operator() });
          } else if (typeof repo === 'string' && repo !== '') {
            // Without --task, an analysis of a repo waits while an open task there has a spec not accepted:
            // it would be the analysis of a plan whose goal the person has not agreed to yet.
            const waiting = specsWaitingIn(tasks.list(), path.resolve(expandHomeIn(home, repo)));
            if (waiting.length > 0) {
              const ids = waiting.map((t) => t.id).join(', ');
              return refuse('invalid', `${ids} in this repo ${waiting.length === 1 ? 'has a spec' : 'have specs'} not accepted yet: the analysis starts after ${settings.operator()} accepts it. Name an accepted task with --task when the analysis is for another one.`);
            }
          }
          prepared = await prepareAnalysis({ ...shared, request: parsed.request, specBlock });
        } else {
          const parsed = reviewRequest({ ...body, repo }, defaults);
          if ('error' in parsed) return refuse('invalid', parsed.error);
          // --task: the board's words for the task, and what its worker was started with when that was kept.
          const task = parsed.request.task === null ? null : tasks.get(parsed.request.task);
          if (parsed.request.task !== null && !task) return refuse('not-found', `No task ${parsed.request.task}.`);
          // The plan the planning-work skill wrote into the task's details: the kind of work picks the preset for
          // "auto", and the acceptance criteria join the task's spec, the measure of a milestone review.
          const plan = planDetails(task ? await readTaskDetails(paths.taskDetails, task.id) : null);
          prepared = await prepareReview({
            ...shared,
            request: parsed.request,
            taskSpec: task ? { id: task.id, text: taskSpecText(task, await readTaskStart(paths.taskStarts, task.id), plan.criteria, task.spec ? fencedSpec(task.id, task.spec, { operator: settings.operator() }) : null) } : null,
            taskKind: plan.kindName,
          });
        }
        if (!prepared.ok) {
          return refuse(prepared.code, prepared.code === 'limit' ? `${prepared.message} Ask ${settings.operator()} to start it there, or ask for fewer seats, fewer opus seats or a lower depth.` : prepared.message);
        }
        // Its own folder: --restricted keeps the file tools inside it, so it cannot read other reviews. Without
        // room it waits in the start queue, exported as it is now, and gets its sandbox again when it starts.
        const started = await startQueue.start(
          {
            cwd: prepared.dir,
            name: prepared.name,
            prompt: prepared.prompt,
            model: prepared.record.coordinatorModel,
            effort: prepared.effort,
            extraArgs: prepared.args,
          },
          queuedBy(caller),
          prepared.record.id,
        );
        await reviewStarted(prepared.record.id, prepared.name, started);
        const record = prepared.record;
        // The session that asked is not kept as its starter (src/starters.ts), here or when it leaves the
        // queue (main.ts): it may not wake the review or move it to another model as it may its own workers.
        if (!started.ok) {
          return respond({
            ...started,
            message:
              started.code === 'untrusted'
                ? `${started.message} Reviews run in folders under ${paths.reviews}: trust it with the Trust button under Calls for you on the Bulbboard page (or run ${CLI} setup), then start the review again.`
                : started.message,
          });
        }
        const [first] = record.seats;
        const who =
          record.seats.length === 1
            ? `${first!.name} on ${first!.model}`
            : `${record.seats.length} seats (${record.seats.map((s) => s.name).join(', ')}), merged on ${record.coordinatorModel}${record.challenge ? ', with a challenge round' : ''}`;
        const what = record.kind === 'analysis' ? 'Analysis' : record.kind === 'legal' ? 'Legal research' : 'Review';
        if (started.queued) drainQueue();
        return respond({
          ok: true,
          message: started.queued ? `${what} ${record.id} queued as ${prepared.name}: ${who}. ${started.message}` : `${what} ${record.id} started as ${prepared.name}: ${who}.`,
          id: record.id,
          name: prepared.name,
          queued: started.queued,
          details: [...prepared.notes, `The report will be at ${path.join(prepared.dir, 'report.md')}.`],
        });
      },
    },
    /** The merged report of a review, or how far its seats have got. */
    'reviews.read': {
      run: async (body) => {
        const id = String(body.id ?? '');
        if (!REVIEW_ID.test(id)) return refuse('invalid', 'That is not a review id.');
        const dir = path.join(paths.reviews, id);
        const report = await readFile(path.join(dir, 'report.md'), 'utf8').catch(() => null);
        if (report !== null) return respond({ ok: true, message: 'Read.', text: report.slice(0, 200_000) });
        const seats = await readdir(path.join(dir, 'reports')).catch(() => null);
        if (seats === null) return refuse('not-found', 'No review has that id.');
        const done = seats.filter((n) => n.endsWith('.md'));
        return refuse('not-found', `No report yet. ${done.length ? `Seat reports so far: ${done.join(', ')}.` : 'No seat has reported yet.'}`);
      },
    },
    /**
     * Marks reviews as read, or as unread again (`seen: false`, the page's Undo). One `id`, or `ids` for
     * the whole To read group at once. A list marks only what waits on the person now (toDecide): a
     * review that runs or is queued, or that was read already, is left alone and not counted.
     */
    /** Check again, on Health's "Law research is off" tile: the sandbox check now, on the person's plan. */
    'reviews.lawCheck': {
      pageOnly: 'check the law-research sandbox again',
      run: async () => {
        if (!ctx.lawRecheck) return refuse('invalid', 'This Bulbboard has no law-research step.');
        const gate = await ctx.lawRecheck();
        if (gate.state === 'checking') {
          return respond({ ok: true, message: `Checking the law-research sandbox on Claude Code ${gate.claude}: one research session, a few minutes, on your Claude plan. Health shows the result.` });
        }
        if (gate.state === 'ready') return respond({ ok: true, message: `Law research already runs on Claude Code ${gate.claude}.` });
        if (gate.state === 'blocked') return refuse('invalid', `${gate.why[0]!.toUpperCase()}${gate.why.slice(1)}.`);
        return refuse('invalid', `Claude Code ${gate.claude} has not been checked yet: the first research round checks it.`);
      },
    },
    'reviews.seen': {
      pageOnly: 'mark reviews as read',
      run: async (body) => {
        const files = await readReviews(paths.reviews);
        const unread = body.seen === false;
        if (Array.isArray(body.ids)) {
          const wanted = new Set(body.ids.map(String));
          // Without the session list a running review would look stopped: mark nothing then.
          const list = sessions();
          if (list === null) return refuse('busy', 'The sessions are not read yet, so Bulbboard cannot tell which reviews still run. Try again in a moment.');
          const roots = await reviewRoots(paths.reviews);
          const now = Date.now();
          const chosen = files.filter((f) => {
            if (!wanted.has(f.record.id)) return false;
            const view = reviewView(f, list, paths.reviews, now, roots);
            return unread ? f.record.seenAt !== null && view.status !== 'running' : toDecide(view);
          });
          for (const f of chosen) await writeRecord(paths.reviews, { ...f.record, seenAt: unread ? null : now });
          void pollers.reviews.refresh();
          const what = `${chosen.length} ${chosen.length === 1 ? 'review' : 'reviews'}`;
          const ids = chosen.map((f) => f.record.id);
          // Marking as read hands back its inverse (the same ids as unread), so Undo works after a reload too.
          const undo: Undo | null = !unread && ids.length > 0 ? { action: 'reviews.seen', body: { ids, seen: false } } : null;
          return respond({ ok: true, message: unread ? `${what} marked as unread.` : `${what} marked as read.`, data: { ids, undo } });
        }
        const file = files.find((f) => f.record.id === body.id);
        if (!file) return refuse('not-found', 'No review has that id.');
        await writeRecord(paths.reviews, { ...file.record, seenAt: unread ? null : Date.now() });
        void pollers.reviews.refresh();
        return respond({ ok: true, message: body.seen === false ? 'Marked as unread.' : 'Marked as read.' });
      },
    },
  };
}
