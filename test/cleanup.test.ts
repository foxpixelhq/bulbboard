import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import fsPromises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  type CleanupCandidate,
  type CleanupDeps,
  type CleanupPlan,
  type CleanupPolicy,
  DAY_MS,
  type ListedSession,
  SessionCleanup,
  groupFor,
  lastActivity,
  planCleanup,
  planReviewRetention,
  reviewLookup,
} from '../src/cleanup.ts';
import type { ActionResult } from '../src/control.ts';
import type { ArchiveLimits } from '../src/sessionArchive.ts';
import { type ReviewRecord, writeRecord } from '../src/review.ts';
import { SettingsStore, settingProblem } from '../src/settings.ts';
import { type DashboardState, type StateInputs, buildState } from '../src/state.ts';
import { type Write, writeAtomically } from '../src/store.ts';
import type { PackageChecker } from '../src/sources/packages.ts';
import { scratch, startBulbboard } from './helpers.ts';

const NOW = Date.parse('2026-11-11T12:00:00Z');
const POLICY: CleanupPolicy = { afterDays: 3, keepPerRepo: 10 };

function stopped(id: string, daysAgo: number, extra: Partial<CleanupCandidate> = {}): CleanupCandidate {
  return {
    id,
    sessionId: `${id}-0000-4000-8000-000000000000`,
    name: `w-${id}`,
    kind: 'background',
    live: false,
    group: '/code/app',
    lastActiveAt: NOW - daysAgo * DAY_MS,
    orchestrator: false,
    review: null,
    refusedBefore: false,
    ...extra,
  };
}

const due = (plan: CleanupPlan) => plan.due.map((d) => `${d.session.id}:${d.why}`);

describe('planCleanup', () => {
  it('removes stopped sessions idle for longer than the days setting, oldest first', () => {
    const plan = planCleanup([stopped('aaaa0002', 2), stopped('aaaa0005', 5), stopped('aaaa0003', 3), stopped('aaaa0009', 9)], { afterDays: 3, keepPerRepo: 0 }, NOW);
    assert.deepEqual(due(plan), ['aaaa0009:age', 'aaaa0005:age'], 'exactly 3 days is not longer than 3 days');
    assert.equal(plan.recent, 2);
  });

  it('keeps only the most recently active stopped sessions of each repo', () => {
    const app = Array.from({ length: 12 }, (_, i) => stopped(`app${String(i).padStart(5, '0')}`, (i + 1) / 10));
    const api = Array.from({ length: 3 }, (_, i) => stopped(`api${String(i).padStart(5, '0')}`, 1 + i / 10, { group: '/code/api' }));
    const plan = planCleanup([...app, ...api], { afterDays: 0, keepPerRepo: 10 }, NOW);
    assert.deepEqual(due(plan), ['app00011:count', 'app00010:count'], 'the two least recently active of app; api has only 3');
    assert.equal(plan.recent, 13);

    // An old one is due by age whatever its rank; the count then takes the next oldest.
    const withOld = planCleanup([...app.slice(0, 10), stopped('old00000', 8), ...api], POLICY, NOW);
    assert.deepEqual(due(withOld), ['old00000:age']);
  });

  it('never chooses a live or interactive session, the orchestrator, an unread review, a woken conversation or an unknown age', () => {
    const live = stopped('live0000', 30, { live: true });
    const sessions = [
      live,
      stopped('term0000', 30, { kind: 'interactive' }),
      stopped('orch0000', 30, { orchestrator: true }),
      stopped('unread00', 30, { review: 'unread' }),
      stopped('read0000', 30, { review: 'read' }),
      stopped('woken000', 30, { sessionId: live.sessionId }),
      stopped('noage000', 30, { lastActiveAt: null }),
      stopped('noid0000', 30, { id: null }),
    ];
    const plan = planCleanup(sessions, POLICY, NOW);
    assert.deepEqual(due(plan), ['read0000:age'], 'a review marked as read may go');
    assert.deepEqual(
      plan.protected.map((p) => `${p.session.id}:${p.why}`),
      ['orch0000:orchestrator', 'unread00:review', 'woken000:continued', 'noage000:unknown-age'],
    );
    // Protected sessions do not take a place among the newest of a repo.
    const ranked = planCleanup([stopped('orch0000', 0.1, { orchestrator: true }), stopped('newer000', 0.2), stopped('older000', 0.3)], { afterDays: 0, keepPerRepo: 1 }, NOW);
    assert.deepEqual(due(ranked), ['older000:count']);
  });

  it('never chooses a stopped session that waits in the start queue to be woken', () => {
    const plan = planCleanup([stopped('queued00', 30, { queued: true }), stopped('other000', 30)], POLICY, NOW);
    assert.deepEqual(due(plan), ['other000:age']);
    assert.deepEqual(plan.protected.map((p) => `${p.session.id}:${p.why}`), ['queued00:queued']);
  });

  it('turns each rule off at 0', () => {
    const list = Array.from({ length: 15 }, (_, i) => stopped(`s${String(i).padStart(7, '0')}`, 10 + i));
    assert.deepEqual(planCleanup(list, { afterDays: 0, keepPerRepo: 0 }, NOW).due, []);
    assert.equal(planCleanup(list, { afterDays: 0, keepPerRepo: 10 }, NOW).due.length, 5);
    assert.equal(planCleanup(list, { afterDays: 3, keepPerRepo: 0 }, NOW).due.length, 15);
  });

  it('tries sessions claude rm kept before after the others', () => {
    const plan = planCleanup([stopped('kept0000', 40, { refusedBefore: true }), stopped('newr0000', 4), stopped('oldr0000', 20)], POLICY, NOW);
    assert.deepEqual(due(plan), ['oldr0000:age', 'newr0000:age', 'kept0000:age']);
  });
});

describe('groupFor', () => {
  it('counts a worktree with its repo, the most specific repo first, and a folder outside every repo by itself', () => {
    const repos = ['/code/app', '/code/app/packages/ui', '/code/api'];
    assert.equal(groupFor(repos, '/code/app/.claude/worktrees/fix'), '/code/app');
    assert.equal(groupFor(repos, '/code/app/packages/ui/src'), '/code/app/packages/ui');
    assert.equal(groupFor(repos, '/code/app2'), '/code/app2', 'a shared prefix is not a parent folder');
    assert.equal(groupFor(repos, '/tmp/scratch'), '/tmp/scratch');
  });
});

describe('lastActivity', () => {
  it('takes the latest of the job file and the transcript, never the start', async () => {
    const job = scratch(null, 'cleanup-job');
    writeFileSync(
      path.join(job, 'state.json'),
      JSON.stringify({ createdAt: '2026-10-01T10:00:00.000Z', updatedAt: '2026-11-08T10:00:00.000Z', lastTerminalAt: '2026-11-07T10:00:00.000Z' }),
    );
    assert.equal(await lastActivity(job, null), Date.parse('2026-11-08T10:00:00.000Z'));
    assert.equal(await lastActivity(job, Date.parse('2026-11-09T10:00:00.000Z')), Date.parse('2026-11-09T10:00:00.000Z'));
    writeFileSync(path.join(job, 'state.json'), 'not json');
    assert.equal(await lastActivity(job, 1234), 1234);
    assert.equal(await lastActivity(path.join(job, 'gone'), null), null);
  });

  it('ignores a time that is not epoch milliseconds, so a changed job file never makes a session look old', async () => {
    const job = scratch(null, 'cleanup-job-seconds');
    // Epoch seconds, or anything else a Claude Code update might write: unknown, not 1970.
    writeFileSync(path.join(job, 'state.json'), JSON.stringify({ updatedAt: 1794471736, lastTerminalAt: 'yesterday' }));
    assert.equal(await lastActivity(job, null), null, 'with neither time known the session is never removed');
    assert.equal(await lastActivity(job, Date.parse('2026-11-09T10:00:00.000Z')), Date.parse('2026-11-09T10:00:00.000Z'));
  });
});

function review(id: string, session: { name: string; id: string }, seenAt: number | null): ReviewRecord {
  return {
    id,
    title: id,
    createdAt: NOW,
    target: { kind: 'path', path: '/p', label: 'p', files: 1 },
    preset: null,
    seats: [],
    depth: 'low',
    context: 'none',
    lang: 'en',
    focus: [],
    coordinatorModel: 'sonnet',
    backend: 'session',
    session,
    status: 'started',
    error: null,
    seenAt,
  };
}

describe('reviewLookup', () => {
  it('tells review sessions by their folder or id, read only once the review is marked as read', async () => {
    const dir = scratch(null, 'cleanup-reviews');
    await writeRecord(dir, review('2026-11-10-read', { name: 'review-read', id: 'aaaa1111' }, NOW));
    await writeRecord(dir, review('2026-11-10-unread', { name: 'review-unread', id: 'bbbb2222' }, null));
    const lookup = await reviewLookup(dir);
    assert.equal(lookup({ id: 'cccc3333', name: 'woken', cwd: path.join(dir, '2026-11-10-read') }), 'read', 'woken under a new id, in its folder');
    assert.equal(lookup({ id: 'bbbb2222', name: 'review-unread', cwd: path.join(dir, '2026-11-10-unread') }), 'unread');
    assert.equal(lookup({ id: 'dddd4444', name: 'stray', cwd: dir }), 'unread', 'in the reviews folder without a review: left alone');
    assert.equal(lookup({ id: 'aaaa1111', name: 'x', cwd: '/elsewhere' }), 'read', 'by id outside the folder');
    assert.equal(lookup({ id: 'eeee5555', name: 'review-read', cwd: '/code/app' }), null, 'a name alone outside the folder is not a review');
    assert.equal(lookup({ id: 'ffff6666', name: 'review-gone', cwd: path.join(dir, '2026-09-01-gone') }), 'read', 'its folder went with the retention: nothing to keep it for');
  });
});

describe('planReviewRetention', () => {
  it('keeps the 30 newest and every review younger than 30 days, never one whose session is live', () => {
    const old = Array.from({ length: 40 }, (_, i) => ({ id: `r${i}`, createdAt: NOW - i * 2 * DAY_MS, live: i === 35 }));
    assert.deepEqual(planReviewRetention(old, NOW), ['r30', 'r31', 'r32', 'r33', 'r34', 'r36', 'r37', 'r38', 'r39']);
    const recent = Array.from({ length: 40 }, (_, i) => ({ id: `r${i}`, createdAt: NOW - i * 0.5 * DAY_MS, live: false }));
    assert.deepEqual(planReviewRetention(recent, NOW), [], '40 reviews within 30 days all stay');
    const few = Array.from({ length: 5 }, (_, i) => ({ id: `r${i}`, createdAt: NOW - 400 * DAY_MS, live: false }));
    assert.deepEqual(planReviewRetention(few, NOW), [], 'the 30 newest stay however old');
  });
});

// ---------- runs ----------

interface Harness {
  cleanup: SessionCleanup;
  list: ListedSession[];
  removed: string[];
  logs: string[];
  root: string;
  jobsDir: string;
  archiveDir: string;
  stateFile: string;
  /** What claude rm answers for an id; ok by default. */
  answer: (id: string) => ActionResult;
  policy: CleanupPolicy;
  /** The limits of the whole archive, and of one session's part of it. */
  limits: ArchiveLimits;
  sessionBytes: number;
  /** An archive folder of `size` bytes, as one an older version left: its time is not recorded. */
  archived(name: string, size: number): void;
  /** The names of the folders in the archive. */
  folders(): string[];
  /** The list as it is just before each removal, when it differs from the one the run read. */
  latest: ListedSession[] | null;
  /** Makes reading the session list fail. */
  listError: string | null;
  /** Ids and conversation ids of stopped sessions waiting in the start queue to be woken; asked at each check. */
  queued: () => Set<string>;
  add(id: string, daysAgo: number, extra?: { files?: Record<string, string>; cwd?: string; live?: boolean }): void;
  /** How the state file is written; a late one makes overlapping saves land in the wrong order. */
  write: Write;
  load(): Promise<SessionCleanup>;
}

async function harness(options: { confirmed?: boolean } = {}): Promise<Harness> {
  const root = scratch(null, 'cleanup-run');
  const jobsDir = path.join(root, 'jobs');
  mkdirSync(jobsDir);
  const stateFile = path.join(root, 'bulbboard', 'cleanup.json');
  if (options.confirmed) {
    mkdirSync(path.dirname(stateFile), { recursive: true });
    writeFileSync(stateFile, JSON.stringify({ confirmed: true }));
  }
  const h = {
    list: [] as ListedSession[],
    removed: [] as string[],
    logs: [] as string[],
    root,
    jobsDir,
    archiveDir: path.join(root, 'bulbboard', 'archive', 'sessions'),
    stateFile,
    answer: (id: string): ActionResult => ({ ok: true, message: `Removed ${id}.`, id }),
    policy: { ...POLICY },
    limits: { maxBytes: 1_000_000, maxDays: 30 },
    sessionBytes: 1_000_000,
    latest: null,
    listError: null,
    queued: () => new Set<string>(),
    write: writeAtomically,
  } as Harness;
  const deps: CleanupDeps = {
    stateFile,
    jobsDir,
    archiveDir: h.archiveDir,
    reviewsDir: path.join(root, 'reviews'),
    orchestratorDir: path.join(root, 'orchestrator'),
    policy: () => h.policy,
    archiveLimits: () => h.limits,
    sessionKeepBytes: () => h.sessionBytes,
    listSessions: async () => {
      if (h.listError) throw new Error(h.listError);
      return h.list;
    },
    latestSessions: () => h.latest ?? h.list,
    queued: () => h.queued(),
    repoPaths: () => ['/code/app', '/code/api'],
    remove: async (id) => {
      h.removed.push(id);
      const result = h.answer(id);
      // claude rm deletes the session's folder, tmp/ included, when it removes it.
      if (result.ok) rmSync(path.join(jobsDir, id), { recursive: true, force: true });
      return result;
    },
    log: (line) => h.logs.push(line),
    write: (file, text, mode) => h.write(file, text, mode),
    now: () => NOW,
  };
  h.add = (id, daysAgo, extra = {}) => {
    const job = path.join(jobsDir, id);
    mkdirSync(path.join(job, 'tmp'), { recursive: true });
    writeFileSync(path.join(job, 'state.json'), JSON.stringify({ updatedAt: new Date(NOW - daysAgo * DAY_MS).toISOString() }));
    for (const [name, text] of Object.entries(extra.files ?? {})) {
      mkdirSync(path.dirname(path.join(job, 'tmp', name)), { recursive: true });
      writeFileSync(path.join(job, 'tmp', name), text);
    }
    h.list.push({ sessionId: `${id}-0000-4000-8000-000000000000`, id, name: `w-${id}`, cwd: extra.cwd ?? '/code/app', kind: 'background', live: extra.live ?? false, context: null });
  };
  h.archived = (name, size) => {
    mkdirSync(path.join(h.archiveDir, name), { recursive: true });
    writeFileSync(path.join(h.archiveDir, name, 'notes.md'), 'x'.repeat(size));
  };
  h.folders = () => readdirSync(h.archiveDir).filter((n) => !n.endsWith('.archived')).sort();
  h.load = () => SessionCleanup.load(deps);
  h.cleanup = await h.load();
  return h;
}

function stateWith(h: Harness, cleanup: SessionCleanup): StateInputs {
  const snap = <T>(data: T) => ({ data, updatedAt: 1, attemptedAt: 1, error: null, running: false });
  return {
    roots: [],
    repos: snap([]),
    hiddenRepos: [],
    sessions: snap({ sessions: [], skipped: 0 }),
    mcp: snap({ servers: [], unparsed: [] }),
    findings: snap(null),
    tokensSource: snap(null),
    packages: {} as PackageChecker,
    orchestratorDir: '/o',
    terminals: [],
    fleet: { maxBackground: 4, busy: false },
    limits: { fiveHour: null, sevenDay: null, readAt: null },
    pause: { paused: false, window: null, usedPercent: null, resetsAt: null, resumed: false },
    settings: { values: { pauseAtFiveHour: 90, pauseAtWeek: 90 }, restartNeeded: [], specs: [] } as unknown as StateInputs['settings'],
    setup: null,
    checkup: null,
    tokens: null,
    guardrails: { file: '', max: 40, items: [] },
    cleanup: cleanup.view(h.list),
    operator: 'Ada',
  } as StateInputs;
}

describe('SessionCleanup', () => {
  it('keeps your OK on disk when a save from a run is still on its way as you confirm', async () => {
    const h = await harness();
    h.add('aaaa0001', 9);
    // The first write, the run's save of what is due, lands 50 ms late; `saving` says it has begun.
    let saving: () => void = () => {};
    const begun = new Promise<void>((resolve) => (saving = resolve));
    let late = true;
    h.write = async (file, text, mode) => {
      if (late) {
        late = false;
        saving();
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      await writeAtomically(file, text, mode);
    };
    const first = h.cleanup.run(); // unconfirmed: saves what is due
    await begun;
    h.listError = 'claude agents failed'; // the run after your OK saves nothing, so nothing repairs the file
    await h.cleanup.confirm();
    await first;
    assert.equal(JSON.parse(readFileSync(h.stateFile, 'utf8')).confirmed, true);
    assert.equal((await h.load()).view(h.list).confirmed, true);
  });

  it('asks once in Calls for you before the first cleanup, then removes by itself', async () => {
    const h = await harness();
    h.add('aaaa0001', 9);
    h.add('aaaa0002', 5);
    h.add('aaaa0003', 4);
    h.add('aaaa0004', 1);

    assert.equal(await h.cleanup.run(), null);
    assert.deepEqual(h.removed, [], 'nothing removed before the OK');
    assert.equal(h.cleanup.view(h.list).pending, 3);
    assert.deepEqual(
      buildState(stateWith(h, h.cleanup)).needsYou.filter((n) => n.kind === 'cleanup'),
      [{ kind: 'cleanup', count: 3, afterDays: 3, keepPerRepo: 10, maxPerRun: 20, weight: 'blocking' }],
    );
    assert.ok(h.logs.some((l) => /waiting for your OK on the page: 3 stopped sessions would be removed/.test(l)));

    // A restart still asks: nothing was confirmed.
    const again = await h.load();
    assert.equal(again.view(h.list).confirmed, false);
    assert.equal(again.view(h.list).pending, 3);
    assert.equal(await again.run(), null);
    assert.deepEqual(h.removed, []);

    // Removed by hand meanwhile: the count follows the list.
    assert.equal(again.view(h.list.filter((s) => s.id !== 'aaaa0003')).pending, 2);

    const answer = await again.confirm();
    assert.deepEqual(answer, { ok: true, message: 'Removed 3 stopped sessions.' });
    assert.deepEqual(h.removed, ['aaaa0001', 'aaaa0002', 'aaaa0003'], 'oldest first');
    h.list = h.list.filter((s) => !h.removed.includes(s.id!));
    assert.ok(!buildState(stateWith(h, again)).needsYou.some((n) => n.kind === 'cleanup'), 'asked once');
    assert.ok(h.logs.some((l) => / \[cleanup\] removed w-aaaa0001 \(aaaa0001\): no activity for more than 3 days$/.test(l)), h.logs.join('\n'));

    // From now on, a restart included, it needs no OK.
    const later = await h.load();
    assert.equal(later.view(h.list).confirmed, true);
    h.add('aaaa0005', 6);
    const report = await later.run();
    assert.deepEqual(report!.removed.map((r) => r.id), ['aaaa0005']);
    assert.equal(report!.recent, 1);
  });

  it('archives tmp/ files before claude rm, and drops the copy when the session is kept', async () => {
    const h = await harness({ confirmed: true });
    h.add('aaaa0001', 9, { files: { 'notes.md': 'mine\n' } });
    h.add('aaaa0002', 8, { files: { 'draft.txt': 'unsaved\n' } });
    h.add('aaaa0003', 7);
    h.answer = (id) => {
      if (id === 'aaaa0001') assert.ok(existsSync(path.join(h.archiveDir, 'w-aaaa0001-aaaa0001', 'notes.md')), 'archived before claude rm runs');
      if (id === 'aaaa0002') {
        const reason = 'The worktree has uncommitted changes. Deleting it would lose them. Nothing was deleted. Commit and push the work, then remove it again.';
        return { ok: false, code: 'kept', message: `Kept w-aaaa0002: ${reason}`, reason };
      }
      return { ok: true, message: 'Removed.', id };
    };

    const report = (await h.cleanup.run())!;
    assert.deepEqual(report.removed, [
      { id: 'aaaa0001', name: 'w-aaaa0001', why: 'age', archived: path.join(h.archiveDir, 'w-aaaa0001-aaaa0001') },
      { id: 'aaaa0003', name: 'w-aaaa0003', why: 'age', archived: null },
    ]);
    assert.equal(readFileSync(path.join(h.archiveDir, 'w-aaaa0001-aaaa0001', 'notes.md'), 'utf8'), 'mine\n');
    assert.deepEqual(readdirSync(h.archiveDir).sort(), ['.w-aaaa0001-aaaa0001.archived', 'w-aaaa0001-aaaa0001'], 'no copy of a kept session, nor a record of one; none of an empty tmp/');
    assert.ok(existsSync(path.join(h.jobsDir, 'aaaa0002', 'tmp', 'draft.txt')), 'the kept session keeps its tmp/');
    const reason = 'The worktree has uncommitted changes. Deleting it would lose them. Nothing was deleted. Commit and push the work, then remove it again.';
    assert.deepEqual(report.kept, [{ id: 'aaaa0002', name: 'w-aaaa0002', reason }]);
    assert.ok(h.logs.some((l) => /removed w-aaaa0001 \(aaaa0001\): .*1 tmp\/ files archived to /.test(l)));

    // One entry in Calls for you names every kept session and why.
    h.list = h.list.filter((s) => s.id === 'aaaa0002');
    assert.deepEqual(
      buildState(stateWith(h, h.cleanup)).needsYou.filter((n) => n.kind === 'cleanup-kept'),
      [{ kind: 'cleanup-kept', sessions: [{ id: 'aaaa0002', name: 'w-aaaa0002', reason }], weight: 'informational' }],
    );

    // Pushed meanwhile: the next run removes it, and the entry goes.
    h.answer = (id) => ({ ok: true, message: 'Removed.', id });
    const next = (await h.cleanup.run())!;
    assert.deepEqual(next.removed.map((r) => r.id), ['aaaa0002']);
    assert.equal(readFileSync(path.join(h.archiveDir, 'w-aaaa0002-aaaa0002', 'draft.txt'), 'utf8'), 'unsaved\n');
    h.list = [];
    assert.ok(!buildState(stateWith(h, h.cleanup)).needsYou.some((n) => n.kind === 'cleanup-kept'));
  });

  it('takes the reason a session was kept from the result, not from the wording of its message', async () => {
    const h = await harness({ confirmed: true });
    h.add('aaaa0002', 8);
    const reason = 'The worktree has uncommitted changes.';
    h.answer = () => ({ ok: false, code: 'kept', message: `w-aaaa0002 stays where it is. ${reason}`, reason });

    const report = (await h.cleanup.run())!;
    assert.deepEqual(report.kept, [{ id: 'aaaa0002', name: 'w-aaaa0002', reason }]);
    assert.ok(h.logs.some((l) => l.endsWith(`kept w-aaaa0002 (aaaa0002): ${reason}`)), h.logs.join('\n'));

    // One whose commits the default branch holds is marked so, through a restart, and the answer to your OK does not
    // count it among those that would lose work.
    h.add('aaaa0003', 7);
    h.answer = (id) => ({ ok: false, code: 'kept', message: `Kept ${id}: ${reason}`, reason, ...(id === 'aaaa0003' ? { onBranch: 'main' } : {}) });
    const answer = await h.cleanup.confirm();
    assert.deepEqual(answer, {
      ok: true,
      message: 'Removed 0 stopped sessions. Kept 1: removing would lose work (see Calls for you). Kept 1 whose commits are already on the local default branch (see Calls for you).',
    });
    const marked = { id: 'aaaa0003', name: 'w-aaaa0003', reason, onBranch: 'main' };
    const need = buildState(stateWith(h, await h.load())).needsYou.find((n) => n.kind === 'cleanup-kept');
    assert.deepEqual(need?.kind === 'cleanup-kept' && need.sessions.find((s) => s.id === 'aaaa0003'), marked);
  });

  it('removes at most 20 per run, and leaves the rest for the next', async () => {
    const h = await harness({ confirmed: true });
    for (let i = 0; i < 25; i++) h.add(`b${String(i).padStart(7, '0')}`, 30 - i / 10);
    const first = (await h.cleanup.run())!;
    assert.equal(first.removed.length, 20);
    assert.equal(first.later, 5);
    h.list = h.list.filter((s) => !h.removed.includes(s.id!));
    const second = (await h.cleanup.run())!;
    assert.equal(second.removed.length, 5);
    assert.equal(second.later, 0);
  });

  it('leaves the orchestrator and reviews not marked as read', async () => {
    const h = await harness({ confirmed: true });
    const reviews = path.join(h.root, 'reviews');
    await writeRecord(reviews, review('2026-11-01-read', { name: 'review-read', id: 'cccc0001' }, NOW - DAY_MS));
    await writeRecord(reviews, review('2026-11-01-unread', { name: 'review-unread', id: 'cccc0002' }, null));
    h.add('cccc0001', 9, { cwd: path.join(reviews, '2026-11-01-read') });
    h.add('cccc0002', 9, { cwd: path.join(reviews, '2026-11-01-unread') });
    h.add('cccc0003', 9, { cwd: path.join(h.root, 'orchestrator') });
    h.add('cccc0004', 9);
    const report = (await h.cleanup.run())!;
    assert.deepEqual(h.removed, ['cccc0001', 'cccc0004']);
    assert.deepEqual(report.protected, { orchestrator: 1, review: 1, continued: 0, 'unknown-age': 0, queued: 0 });
  });

  /** 33 reviews started 40 to 72 days ago, the oldest with its session woken, and one being prepared. */
  async function oldReviews(h: Harness): Promise<{ reviews: string; id: (i: number) => string }> {
    const reviews = path.join(h.root, 'reviews');
    const id = (i: number) => `2026-01-01-r${String(i).padStart(2, '0')}`;
    for (let i = 0; i < 33; i++) {
      await writeRecord(reviews, { ...review(id(i), { name: `review-r${i}`, id: `aaaa${String(i).padStart(4, '0')}` }, NOW), createdAt: NOW - (40 + i) * DAY_MS });
    }
    // r32 is the oldest, but its session was woken and runs.
    h.add('aaaa0032', 1, { cwd: path.join(reviews, id(32)), live: true });
    // A review being prepared: its folder is there, its review.json not yet.
    mkdirSync(path.join(reviews, '2025-01-01-partial', 'reports'), { recursive: true });
    return { reviews, id };
  }

  it('removes review folders older than 30 days beyond the 30 newest once confirmed, also while cleanup is off, never a running one or one being written', async () => {
    const h = await harness({ confirmed: true });
    h.policy = { afterDays: 0, keepPerRepo: 0 };
    const { reviews, id } = await oldReviews(h);
    assert.equal(await h.cleanup.run(), null);
    const left = readdirSync(reviews).sort();
    assert.ok(!left.includes(id(30)) && !left.includes(id(31)), `the two beyond the 30 newest went: ${left.join(', ')}`);
    assert.ok(left.includes(id(29)) && left.includes(id(0)), 'the 30 newest stay');
    assert.ok(left.includes(id(32)), 'a review whose session runs stays');
    assert.ok(left.includes('2025-01-01-partial'), 'a folder without a review.json stays');
    assert.ok(h.logs.some((l) => l.includes(`removed review folder ${id(30)}`)), h.logs.join('\n'));
  });

  it('removes no review folder before the first OK on the page, and says in the log which would go', async () => {
    const h = await harness();
    const { reviews, id } = await oldReviews(h);
    await h.cleanup.run();
    assert.equal(readdirSync(reviews).length, 34, 'every folder stays');
    assert.ok(h.logs.some((l) => l.includes(`2 review folders would be removed once you confirm the cleanup on the page: ${id(30)}, ${id(31)}`)), h.logs.join('\n'));
    await h.cleanup.run();
    assert.equal(h.logs.filter((l) => l.includes('review folders would be removed')).length, 1, 'said once, not every hour');

    assert.equal((await h.cleanup.confirm()).ok, true);
    const left = readdirSync(reviews);
    assert.ok(!left.includes(id(30)) && !left.includes(id(31)), 'after the OK they go');
  });

  it('never removes a stopped session that waits in the start queue, also one queued after the run read the list', async () => {
    const h = await harness({ confirmed: true });
    h.add('dddd0001', 9);
    h.add('dddd0002', 9);
    h.add('dddd0003', 9);
    // dddd0001 was queued before the run; dddd0002 (by its conversation) while the run archived dddd0001's neighbours.
    let reads = 0;
    h.queued = () => (++reads > 1 ? new Set(['dddd0001', 'dddd0002-0000-4000-8000-000000000000']) : new Set(['dddd0001']));
    const report = (await h.cleanup.run())!;
    assert.deepEqual(h.removed, ['dddd0003']);
    assert.equal(report.protected.queued, 1);
    assert.equal(report.later, 1);
  });

  it('leaves a session that came back to life after the run read the list', async () => {
    const h = await harness({ confirmed: true });
    h.add('dddd0001', 9);
    h.latest = [{ ...h.list[0]!, live: true }];
    const report = (await h.cleanup.run())!;
    assert.deepEqual(h.removed, []);
    assert.equal(report.later, 1);
  });

  it('removes nothing while both settings are 0, on a failed session read, or when tmp/ cannot be archived', async () => {
    const h = await harness({ confirmed: true });
    h.add('eeee0001', 9, { files: { 'a.txt': 'a' } });
    h.policy = { afterDays: 0, keepPerRepo: 0 };
    assert.equal(await h.cleanup.run(), null);
    assert.equal(h.cleanup.view(h.list).enabled, false);
    assert.deepEqual(await h.cleanup.confirm(), { ok: false, code: 'invalid', message: 'Cleanup is off: both cleanup settings are 0.' });
    assert.deepEqual(h.removed, []);

    h.policy = { ...POLICY };
    h.listError = 'Could not read the sessions: claude agents timed out';
    assert.equal(await h.cleanup.run(), null);
    assert.match(h.cleanup.view(null).error ?? '', /timed out/);
    assert.deepEqual(h.removed, [], 'nothing is removed on a failed read');
    h.listError = null;

    // The archive folder cannot be made (a file is in the way): the session stays.
    mkdirSync(path.dirname(h.archiveDir), { recursive: true });
    writeFileSync(h.archiveDir, 'in the way');
    const report = (await h.cleanup.run())!;
    assert.deepEqual(h.removed, []);
    assert.equal(report.failed.length, 1);
    assert.match(report.failed[0]!.reason, /could not be archived, so it was not removed/);
    assert.ok(existsSync(path.join(h.jobsDir, 'eeee0001', 'tmp', 'a.txt')));
    assert.equal(h.cleanup.view(h.list).error, null, 'a later run that worked clears the error');
  });

  it('leaves no folder behind when a copy fails partway, however often it runs, and keeps the session', async (t) => {
    const h = await harness({ confirmed: true });
    h.add('aaaa0001', 9, { files: { 'a.md': 'a', 'z-locked.md': 'longer' } });
    const locked = path.join(h.jobsDir, 'aaaa0001', 'tmp', 'z-locked.md');
    // Its size can be read, its content cannot: the copy stops with a.md already written.
    chmodSync(locked, 0o000);
    t.after(() => chmodSync(locked, 0o600));
    for (let run = 1; run <= 2; run++) {
      const report = (await h.cleanup.run())!;
      assert.match(report.failed[0]!.reason, /could not be archived, so it was not removed/, `run ${run}`);
      assert.deepEqual(readdirSync(h.archiveDir), [], `run ${run}: nothing partial stays`);
    }
    assert.deepEqual(h.removed, []);
    assert.ok(existsSync(path.join(h.jobsDir, 'aaaa0001', 'tmp', 'a.md')));
  });

  it('removes a session whose files are partly or all left out of the archive, and says so everywhere', async () => {
    const h = await harness();
    h.sessionBytes = 20;
    h.add('aaaa0001', 9, { files: { 'report.md': 'x'.repeat(5), 'big.bin': 'x'.repeat(30), 'node_modules/m.js': 'x'.repeat(7) } });
    h.add('aaaa0002', 8, { files: { 'node_modules/m.js': 'x'.repeat(7) } });
    h.add('aaaa0003', 7);
    await h.cleanup.run();
    const answer = await h.cleanup.confirm();
    assert.deepEqual(answer, { ok: true, message: 'Removed 3 stopped sessions. Left out of the archive: 2 scratch items (14 B), 1 file over the limit per session (30 B).' });
    assert.deepEqual(h.removed, ['aaaa0001', 'aaaa0002', 'aaaa0003'], 'a file that does not fit blocks no removal');
    assert.deepEqual(h.folders(), ['w-aaaa0001-aaaa0001']);
    assert.deepEqual(readdirSync(path.join(h.archiveDir, 'w-aaaa0001-aaaa0001')), ['report.md']);

    const removed = [
      { id: 'aaaa0001', name: 'w-aaaa0001', why: 'age', archived: path.join(h.archiveDir, 'w-aaaa0001-aaaa0001'), skipped: { scratch: { items: 1, bytes: 7 }, tooBig: { items: 1, bytes: 30 } } },
      { id: 'aaaa0002', name: 'w-aaaa0002', why: 'age', archived: null, skipped: { scratch: { items: 1, bytes: 7 }, tooBig: { items: 0, bytes: 0 } } },
      { id: 'aaaa0003', name: 'w-aaaa0003', why: 'age', archived: null },
    ];
    assert.deepEqual(h.cleanup.view(h.list).last!.removed, removed);
    assert.deepEqual(JSON.parse(readFileSync(h.stateFile, 'utf8')).last.removed, removed);
    const line = (id: string) => h.logs.find((l) => l.includes(`removed w-${id} `))!;
    assert.match(line('aaaa0001'), /1 tmp\/ files archived to .*; left out of the archive: 1 scratch item \(7 B\), 1 file over the limit per session \(30 B\): big\.bin$/);
    assert.match(line('aaaa0002'), /; nothing archived; left out of the archive: 1 scratch item \(7 B\)$/);
    assert.match(line('aaaa0003'), /more than 3 days$/, 'nothing there is not said to be left out');
  });

  it('deletes nothing from the archive before its own OK, which says how much would go, also after a restart', async () => {
    const h = await harness();
    // An upgrade: the cleanup was confirmed when the archive had no limits, and its last report has no new fields.
    const old = { at: NOW - DAY_MS, removed: [{ id: 'f0f0f0f0', name: 'w', why: 'age', archived: '/x' }], kept: [], failed: [], later: 0, protected: {}, recent: 0 };
    mkdirSync(path.dirname(h.stateFile), { recursive: true });
    writeFileSync(h.stateFile, JSON.stringify({ confirmed: true, last: old }));
    h.limits = { maxBytes: 100, maxDays: 30 };
    let cleanup = await h.load();
    assert.deepEqual(cleanup.view(h.list).last, old);
    const needs = (c: SessionCleanup) => buildState(stateWith(h, c)).needsYou.filter((n) => n.kind === 'archive-prune');
    const asked = (): number => h.logs.filter((l) => l.includes('waiting for your OK on the page: 1 old archive folder')).length;

    // Nothing is over a limit: no question, and pressing nothing gives no OK.
    h.archived('old-a', 60);
    await cleanup.run();
    assert.deepEqual(needs(cleanup), []);
    assert.deepEqual(await cleanup.confirmArchive({ folders: 1, bytes: 60 }), { ok: true, message: 'Nothing in the archive is over its limits.' });

    h.archived('old-b', 60);
    mkdirSync(path.join(h.archiveDir, '.staging-ab12'));
    await cleanup.run();
    assert.deepEqual(h.folders(), ['old-a', 'old-b'], 'nothing is deleted without the OK; a half-made copy is no part of the archive');
    const need = [{ kind: 'archive-prune', folders: 1, bytes: 60, weight: 'blocking' }];
    assert.deepEqual(needs(cleanup), need);
    await cleanup.run();
    assert.equal(asked(), 1, 'said once, not every hour');

    cleanup = await h.load();
    assert.deepEqual(needs(cleanup), need, 'still asked after a restart');
    await cleanup.run();
    assert.deepEqual(h.folders(), ['old-a', 'old-b']);

    assert.deepEqual(await cleanup.confirmArchive({ folders: 1, bytes: 60 }), { ok: true, message: 'Deleted 1 old archive folder (60 B).' });
    assert.deepEqual(h.folders(), ['old-b']);
    assert.deepEqual(needs(cleanup), []);
    assert.equal(JSON.parse(readFileSync(h.stateFile, 'utf8')).archiveConfirmed, true);
    assert.ok(h.logs.some((l) => l.endsWith('deleted archived folder old-a (60 B): the archive is over its size limit')), h.logs.join('\n'));

    // From now on it happens by itself, a restart included.
    cleanup = await h.load();
    h.archived('old-c', 60);
    const report = (await cleanup.run())!;
    assert.deepEqual(h.folders(), ['old-c']);
    assert.deepEqual(report.pruned, { items: 1, bytes: 60 });
    assert.deepEqual(needs(cleanup), []);
  });

  it('prunes at the start of a run also while cleanup is off or the list cannot be read, and a failed prune stops no removal', async (t) => {
    const h = await harness();
    mkdirSync(path.dirname(h.stateFile), { recursive: true });
    writeFileSync(h.stateFile, JSON.stringify({ confirmed: true, archiveConfirmed: true }));
    h.limits = { maxBytes: 100, maxDays: 0 };
    const cleanup = await h.load();

    h.policy = { afterDays: 0, keepPerRepo: 0 };
    h.archived('a', 60);
    h.archived('b', 60);
    assert.equal(await cleanup.run(), null);
    assert.deepEqual(h.folders(), ['b']);

    h.policy = { ...POLICY };
    h.listError = 'claude agents timed out';
    h.archived('c', 60);
    assert.equal(await cleanup.run(), null);
    assert.deepEqual(h.folders(), ['c']);
    h.listError = null;

    const failed = () => cleanup.view(h.list).archive.failed;
    assert.equal(failed(), false);

    // A folder that cannot be read is said in the log; one that cannot be deleted is a failed prune, until a good one.
    h.archived('e', 60);
    mkdirSync(path.join(h.archiveDir, 'locked', 'inner'), { recursive: true });
    chmodSync(path.join(h.archiveDir, 'locked', 'inner'), 0o000);
    chmodSync(h.archiveDir, 0o500);
    await cleanup.run();
    chmodSync(h.archiveDir, 0o700);
    chmodSync(path.join(h.archiveDir, 'locked', 'inner'), 0o700);
    assert.equal(failed(), true);
    assert.ok(h.logs.some((l) => l.includes('could not read archived folder locked: ')), h.logs.join('\n'));
    assert.ok(h.logs.some((l) => l.includes('could not delete archived folder c: ')), h.logs.join('\n'));
    await cleanup.run();
    assert.equal(failed(), false, 'the next good prune clears it');

    // One that cannot be measured is outside the size limit: a problem until it can be.
    chmodSync(path.join(h.archiveDir, 'locked', 'inner'), 0o000);
    await cleanup.run();
    chmodSync(path.join(h.archiveDir, 'locked', 'inner'), 0o700);
    assert.equal(failed(), true);
    rmSync(path.join(h.archiveDir, 'locked'), { recursive: true });
    await cleanup.run();
    assert.equal(failed(), false);

    // A half-made copy that will not go is said, and stops no pruning.
    mkdirSync(path.join(h.archiveDir, '.staging-stuck'));
    const { rm } = fsPromises;
    t.mock.method(fsPromises, 'rm', async (file: string, options?: object) => {
      if (file.endsWith('.staging-stuck')) throw new Error('EPERM');
      return rm(file, options);
    });
    syncBuiltinESMExports();
    t.after(() => {
      t.mock.restoreAll();
      syncBuiltinESMExports();
    });
    h.archived('f', 200);
    await cleanup.run();
    t.mock.restoreAll();
    syncBuiltinESMExports();
    assert.ok(!h.folders().includes('f'), h.folders().join());
    assert.equal(failed(), true);
    assert.ok(h.logs.some((l) => l.includes('a half-made copy could not be removed: EPERM')), h.logs.join('\n'));
    rmSync(h.archiveDir, { recursive: true });

    // The archive moved away and linked: nothing in it is deleted, and the removals go on.
    const moved = path.join(h.root, 'moved');
    h.archived('c', 60);
    h.archived('d', 60);
    renameSync(h.archiveDir, moved);
    symlinkSync(moved, h.archiveDir);
    h.add('aaaa0001', 9);
    const report = (await cleanup.run())!;
    assert.deepEqual(h.removed, ['aaaa0001']);
    assert.equal(report.pruned, undefined);
    assert.deepEqual(readdirSync(moved).sort(), ['c', 'd']);
    assert.ok(h.logs.some((l) => /the archive was not pruned: .* is a link/.test(l)), h.logs.join('\n'));
    assert.equal(failed(), true);
  });

  it('takes the archive’s OK only for at most what the card showed, and keeps that amount current', async (t) => {
    const h = await harness();
    mkdirSync(path.dirname(h.stateFile), { recursive: true });
    writeFileSync(h.stateFile, JSON.stringify({ confirmed: true }));
    h.limits = { maxBytes: 100, maxDays: 0 };
    const cleanup = await h.load();
    const asked = () => cleanup.view(h.list).archive.pending;
    const saved = () => JSON.parse(readFileSync(h.stateFile, 'utf8'));

    // A run that archives puts the archive over its limit: the question is there when it ends, not an hour later.
    h.archived('a', 60);
    h.add('aaaa0001', 9, { files: { 'x.md': 'x'.repeat(60) } });
    await cleanup.run();
    assert.deepEqual(asked(), { folders: 1, bytes: 60 });

    // A limit lowered since the card was drawn: more would go than it showed, so nothing does.
    h.limits = { maxBytes: 50, maxDays: 0 };
    assert.deepEqual(await cleanup.confirmArchive({ folders: 1, bytes: 60 }), {
      ok: false,
      code: 'blocked',
      message: 'More would go now than the card showed: 2 old archive folders (120 B). Nothing was deleted; look again.',
    });
    assert.equal(h.folders().length, 2);
    assert.deepEqual(asked(), { folders: 2, bytes: 120 });
    assert.equal(saved().archiveConfirmed, false);

    // A limit raised: nothing is due, so the question goes and no OK stands.
    h.limits = { maxBytes: 1000, maxDays: 0 };
    assert.deepEqual(await cleanup.confirmArchive({ folders: 2, bytes: 120 }), { ok: true, message: 'Nothing in the archive is over its limits any more, so nothing was deleted.' });
    assert.equal(asked(), null);
    assert.equal(saved().archiveConfirmed, false);
    h.limits = { maxBytes: 50, maxDays: 0 };
    await cleanup.run();
    assert.equal(h.folders().length, 2, 'it asks again instead of deleting');
    assert.deepEqual(asked(), { folders: 2, bytes: 120 });

    // An archive that cannot be checked takes no OK.
    h.limits = { maxBytes: 100, maxDays: 0 };
    const moved = path.join(h.root, 'moved');
    renameSync(h.archiveDir, moved);
    symlinkSync(moved, h.archiveDir);
    assert.deepEqual(await cleanup.confirmArchive({ folders: 2, bytes: 120 }), { ok: false, code: 'failed', message: 'The archive could not be checked, so nothing was deleted (see server.log).' });
    assert.equal(saved().archiveConfirmed, false);
    assert.equal(readdirSync(moved).filter((n) => !n.startsWith('.')).length, 2);
    // The link itself: Node 24.3.0 refuses rmSync on a link to a folder without `recursive`.
    unlinkSync(h.archiveDir);
    renameSync(moved, h.archiveDir);

    // Fewer than shown is within the OK.
    assert.deepEqual(await cleanup.confirmArchive({ folders: 2, bytes: 120 }), { ok: true, message: 'Deleted 1 old archive folder (60 B).' });
    assert.equal(h.folders().length, 1);
    assert.equal(saved().archiveConfirmed, true);

    // A copy whose time cannot be written is said: age will never delete it.
    const { rename } = fsPromises;
    t.mock.method(fsPromises, 'rename', async (from: string, to: string) => {
      if (to.endsWith('.archived')) throw new Error('ENOSPC');
      return rename(from, to);
    });
    syncBuiltinESMExports();
    t.after(() => {
      t.mock.restoreAll();
      syncBuiltinESMExports();
    });
    h.add('bbbb0002', 9, { files: { 'x.md': 'x' } });
    await cleanup.run();
    assert.ok(h.logs.some((l) => /could not record when .*bbbb0002 was copied, so age never deletes it: ENOSPC/.test(l)), h.logs.join('\n'));
  });

  it('says how many folders the OK could not delete', async () => {
    const h = await harness();
    mkdirSync(path.dirname(h.stateFile), { recursive: true });
    writeFileSync(h.stateFile, JSON.stringify({ confirmed: true }));
    h.limits = { maxBytes: 10, maxDays: 0 };
    const cleanup = await h.load();
    h.archived('a', 60);
    await cleanup.run();
    // Nothing can be taken out of a root that is read-only.
    chmodSync(h.archiveDir, 0o500);
    const answer = await cleanup.confirmArchive({ folders: 1, bytes: 60 });
    chmodSync(h.archiveDir, 0o700);
    assert.deepEqual(answer, { ok: true, message: 'Deleted 0 old archive folders (0 B). 1 could not be deleted (see server.log).' });
  });
});

describe('the server', () => {
  it('runs the cleanup from its start, without the session list, and again once the list is read', { timeout: 60_000 }, async (t) => {
    const home = scratch(t, 'cleanup-server');
    const bin = path.join(home, 'bin');
    mkdirSync(bin);
    symlinkSync(process.execPath, path.join(bin, 'node'));
    // A claude that answers its version and fails to list its sessions until `back` is there; then one session, stopped long ago.
    const back = path.join(home, 'back');
    const stopped = JSON.stringify([{ sessionId: 's-1', id: 'aaaa0002', cwd: home, kind: 'background', state: 'done', name: 'old' }]);
    writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\ncase "$1" in --version) echo "2.1.330 (Claude Code)";; agents) [ -f '${back}' ] || exit 1; echo '${stopped}';; *) exit 1;; esac\n`, { mode: 0o755 });
    mkdirSync(path.join(home, '.claude', 'jobs', 'aaaa0002'), { recursive: true });
    writeFileSync(path.join(home, '.claude', 'jobs', 'aaaa0002', 'state.json'), JSON.stringify({ updatedAt: '2026-01-01T00:00:00.000Z' }));
    // An archive folder copied long ago: the run has something to ask about.
    const archive = path.join(home, '.config', 'bulbboard', 'archive', 'sessions');
    mkdirSync(path.join(archive, 'old-aaaa0001'), { recursive: true });
    writeFileSync(path.join(archive, 'old-aaaa0001', 'notes.md'), 'kept\n');
    writeFileSync(path.join(archive, '.old-aaaa0001.archived'), '1000\n');
    const server = await startBulbboard({ PATH: `${bin}:/usr/bin:/bin`, HOME: home, BULBBOARD_HOME: path.join(home, '.config', 'bulbboard'), BULBBOARD_TOKEN: 'test-token-0123456789' });
    t.after(() => server.stop());
    const state = async () => (await (await fetch(`http://127.0.0.1:${server.port}/api/state`, { headers: { Authorization: 'Bearer test-token-0123456789' } })).json()) as DashboardState;
    let last = await state();
    for (const end = Date.now() + 30_000; !last.needsYou.some((n) => n.kind === 'archive-prune') && Date.now() < end; last = await state()) await sleep(100);
    assert.equal(last.sources.sessions.updatedAt, null, 'the list was never read');
    assert.deepEqual(last.needsYou.filter((n) => n.kind === 'archive-prune'), [{ kind: 'archive-prune', folders: 1, bytes: 5, weight: 'blocking' }]);
    assert.ok(existsSync(path.join(archive, 'old-aaaa0001')), 'asked, not deleted');

    // The outage outlasts the start run, which is no failed cleanup; the next good list runs it again, not an hour later.
    for (const end = Date.now() + 30_000; !server.output().includes('it runs again once') && Date.now() < end; ) await sleep(100);
    assert.ok(server.output().includes('it runs again once'), server.output());
    assert.equal((await state()).cleanup!.error, null);
    writeFileSync(back, '');
    for (const end = Date.now() + 30_000; (await state()).cleanup!.pending !== 1 && Date.now() < end; ) await sleep(100);
    last = await state();
    assert.equal(last.cleanup!.pending, 1);
    assert.equal(last.cleanup!.error, null);
  });
});

describe('cleanup settings', () => {
  it('default to 3 days and 10 per repo, an archive of 2 GB for 30 days, take 0 as off, and refuse anything else out of range', async () => {
    const store = await SettingsStore.load(path.join(scratch(null, 'cleanup-settings'), 'settings.json'), {});
    assert.equal(store.get('removeStoppedAfterDays'), 3);
    assert.equal(store.get('keepStoppedPerRepo'), 10);
    assert.equal(store.get('archiveMaxGb'), 2);
    assert.equal(store.get('archiveKeepDays'), 30);
    for (const key of ['removeStoppedAfterDays', 'keepStoppedPerRepo', 'archiveMaxGb', 'archiveKeepDays'] as const) {
      assert.equal(settingProblem(key, 0), null);
      assert.equal(settingProblem(key, 7), null);
      for (const bad of [-1, 2.5, 1000, '3', null]) assert.ok(settingProblem(key, bad), `${key} ${String(bad)}`);
    }
    assert.deepEqual(await store.update({ removeStoppedAfterDays: 0, keepStoppedPerRepo: 25 }), { ok: true });
    assert.equal(store.get('removeStoppedAfterDays'), 0);
    assert.equal(store.get('keepStoppedPerRepo'), 25);
  });
});
