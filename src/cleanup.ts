import { access, cp, mkdir, readFile, readdir, realpath, rm } from 'node:fs/promises';
import path from 'node:path';
import type { ActionResult } from './control.ts';
import type { Session } from './parsers/agents.ts';
import { isRecord, num } from './parsers/errors.ts';
import { readReviews } from './review.ts';
import { serial } from './serial.ts';
import { type Write, writeAtomically } from './store.ts';

/**
 * Removing stopped background sessions nobody needs any more, the same way the Remove button does
 * (`claude rm` through SessionControl.remove). Which ones is decided by planCleanup, a pure function;
 * SessionCleanup reads what it needs, archives a session's tmp/ files, removes, and remembers the last
 * run. `claude rm` runs no model (it works with the network cut off), so the usage pause does not apply.
 */

export const DAY_MS = 86_400_000;
/** At most this many `claude rm` per run, so one run never empties a long list at once. */
export const MAX_PER_RUN = 20;
/** Runs once when the server has its first session list, then this long after each run ends. */
export const RUN_EVERY_MS = 3_600_000;
/** Review folders kept in any case: the newest this many, and every one younger than REVIEW_KEEP_DAYS. */
export const REVIEW_KEEP = 30;
export const REVIEW_KEEP_DAYS = 30;
/** Short ids as `claude agents` prints them; anything else never becomes a path. */
const SAFE_ID = /^[A-Za-z0-9]{4,32}$/;

export interface CleanupPolicy {
  /** Remove stopped sessions with no activity for more than this many days; 0 never removes by age. */
  afterDays: number;
  /** Keep only this many of the newest stopped sessions per repo; 0 keeps any number. */
  keepPerRepo: number;
}

/** A session as planCleanup sees it. Live and interactive ones may be passed; they are never chosen. */
export interface CleanupCandidate {
  id: string | null;
  sessionId: string;
  name: string | null;
  kind: Session['kind'];
  live: boolean;
  /** What keepPerRepo counts by: the repo the session runs in, or its folder outside every repo. */
  group: string;
  /** Its last activity (not its start); null when nothing tells. */
  lastActiveAt: number | null;
  orchestrator: boolean;
  /** A review's session: whether that review was marked as read. null for other sessions. */
  review: 'read' | 'unread' | null;
  /** `claude rm` kept it on an earlier run: tried again, but after the others. */
  refusedBefore: boolean;
  /** It waits in the start queue to be woken (src/startQueue.ts): removing it would make that wake fail. */
  queued?: boolean;
}

/** Why a stopped background session is never removed automatically. */
export type ProtectReason = 'orchestrator' | 'review' | 'continued' | 'unknown-age' | 'queued';

export interface CleanupPlan {
  /** Stopped sessions the rules remove, oldest first; ones `claude rm` kept before come last. */
  due: Array<{ session: CleanupCandidate; why: 'age' | 'count' }>;
  /** Stopped background sessions never removed automatically, with why. */
  protected: Array<{ session: CleanupCandidate; why: ProtectReason }>;
  /** Stopped sessions the rules keep: recent enough, and among the newest of their repo. */
  recent: number;
}

/**
 * Which stopped background sessions to remove. Never a live or interactive session, the orchestrator
 * (stopped or not), one waiting in the start queue to be woken, a review session whose review is not
 * marked as read, a stopped entry whose
 * conversation goes on in a live session under another id (it was woken), or one whose last activity
 * is unknown. Of the rest, one is due when its last activity is more than `afterDays` days ago, or when
 * it is not among the `keepPerRepo` most recently active in its group.
 */
export function planCleanup(sessions: readonly CleanupCandidate[], policy: CleanupPolicy, now: number): CleanupPlan {
  const liveConversations = new Set(sessions.filter((s) => s.live).map((s) => s.sessionId));
  const plan: CleanupPlan = { due: [], protected: [], recent: 0 };
  const removable: Array<CleanupCandidate & { lastActiveAt: number }> = [];
  for (const s of sessions) {
    if (s.kind !== 'background' || s.live || !s.id) continue;
    const why: ProtectReason | null = s.orchestrator
      ? 'orchestrator'
      : s.queued
        ? 'queued'
        : s.review === 'unread'
        ? 'review'
        : liveConversations.has(s.sessionId)
          ? 'continued'
          : s.lastActiveAt === null
            ? 'unknown-age'
            : null;
    if (why) plan.protected.push({ session: s, why });
    else removable.push(s as CleanupCandidate & { lastActiveAt: number });
  }

  const due = new Map<CleanupCandidate & { lastActiveAt: number }, 'age' | 'count'>();
  if (policy.afterDays > 0) {
    const cutoff = now - policy.afterDays * DAY_MS;
    for (const s of removable) if (s.lastActiveAt < cutoff) due.set(s, 'age');
  }
  if (policy.keepPerRepo > 0) {
    const groups = new Map<string, Array<CleanupCandidate & { lastActiveAt: number }>>();
    for (const s of removable) groups.set(s.group, [...(groups.get(s.group) ?? []), s]);
    for (const list of groups.values()) {
      const newestFirst = [...list].sort((a, b) => b.lastActiveAt - a.lastActiveAt);
      for (const s of newestFirst.slice(policy.keepPerRepo)) if (!due.has(s)) due.set(s, 'count');
    }
  }
  plan.due = [...due]
    .sort(([a], [b]) => Number(a.refusedBefore) - Number(b.refusedBefore) || a.lastActiveAt - b.lastActiveAt)
    .map(([session, why]) => ({ session, why }));
  plan.recent = removable.length - due.size;
  return plan;
}

/** The scanned repo a folder belongs to (the most specific one), or the folder itself outside every repo. */
export function groupFor(repoPaths: readonly string[], cwd: string): string {
  return repoPaths.filter((r) => cwd === r || cwd.startsWith(`${r}/`)).sort((a, b) => b.length - a.length)[0] ?? cwd;
}

/** Job file times before this (2001-09-09) are not epoch milliseconds: seconds, or a format not known here. */
const EPOCH_MS_FLOOR = 1e12;

/**
 * A stopped session's last activity: the latest of what its job file in ~/.claude/jobs says
 * (updatedAt, lastTerminalAt) and its transcript's latest reply. null when neither tells. The job file
 * is not a stable interface and `claude agents --json` has no such time, so a value that is neither an
 * ISO time nor epoch milliseconds counts as unknown: it never makes a session look older than it is.
 */
export async function lastActivity(jobDir: string, replyAt: number | null): Promise<number | null> {
  const times = [replyAt];
  try {
    const raw: unknown = JSON.parse(await readFile(path.join(jobDir, 'state.json'), 'utf8'));
    if (isRecord(raw)) {
      for (const key of ['updatedAt', 'lastTerminalAt']) {
        const value = raw[key];
        const time = typeof value === 'string' ? Date.parse(value) : num(value);
        if (time !== null && time >= EPOCH_MS_FLOOR) times.push(time);
      }
    }
  } catch {
    // No job file, or not one Bulbboard can read: the transcript decides.
  }
  const known = times.filter((t): t is number => t !== null && Number.isFinite(t));
  return known.length ? Math.max(...known) : null;
}

/**
 * Whether a session is a review's, and whether that review was marked as read: the page has no other
 * record of a report being opened. A session in the reviews folder that no review started counts as
 * unread, so it stays.
 */
export async function reviewLookup(reviewsDir: string): Promise<(s: Pick<Session, 'id' | 'name' | 'cwd'>) => 'read' | 'unread' | null> {
  const files = await readReviews(reviewsDir, Number.POSITIVE_INFINITY);
  const roots = [...new Set([reviewsDir, await realpath(reviewsDir).catch(() => reviewsDir)])];
  const folders = new Set(await readdir(reviewsDir).catch(() => [] as string[]));
  return (s) => {
    const root = roots.find((r) => s.cwd === r || s.cwd.startsWith(`${r}/`));
    const folder = root === undefined ? null : path.relative(root, s.cwd).split(path.sep)[0] || null;
    const record =
      (folder ? files.find((f) => f.record.id === folder) : undefined) ??
      files.find((f) => s.id && f.record.session?.id === s.id) ??
      (root !== undefined ? files.find((f) => s.name && f.record.session?.name === s.name) : undefined);
    if (record) return record.record.seenAt !== null ? 'read' : 'unread';
    // Its review's folder is gone (the retention removed it): nothing is left to read.
    if (folder !== null && !folders.has(folder)) return 'read';
    return root !== undefined ? 'unread' : null;
  };
}

/**
 * Which review folders go: those older than `keepDays` days that are not among the `keep` newest, and
 * never one whose session is live (a review that runs, or was woken). Newest first by when it started.
 */
export function planReviewRetention(
  reviews: ReadonlyArray<{ id: string; createdAt: number; live: boolean }>,
  now: number,
  keep = REVIEW_KEEP,
  keepDays = REVIEW_KEEP_DAYS,
): string[] {
  const cutoff = now - keepDays * DAY_MS;
  return [...reviews]
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(keep)
    .filter((r) => r.createdAt < cutoff && !r.live)
    .map((r) => r.id);
}

const exists = (file: string) => access(file).then(() => true, () => false);

/** A folder name for the archive: the session's name kept plain. */
export function archiveLabel(name: string | null, id: string): string {
  const plain = (name ?? '').replace(/[^\w.-]+/g, '-').replace(/^[.-]+/, '').slice(0, 48);
  return `${plain || 'session'}-${id}`;
}

/**
 * Copies a session's tmp/ folder into `archiveRoot/<label>` when it holds any file, before `claude rm`
 * deletes it with the session's folder. Returns where it went, or null when there was nothing to keep.
 * An archive folder of the same name is never written into: the copy gets a new name instead.
 */
export async function archiveTmp(jobDir: string, archiveRoot: string, label: string, now: number): Promise<{ dir: string; files: number } | null> {
  const tmp = path.join(jobDir, 'tmp');
  let entries;
  try {
    entries = await readdir(tmp, { recursive: true, withFileTypes: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
  const files = entries.filter((e) => !e.isDirectory()).length;
  if (files === 0) return null;
  await mkdir(archiveRoot, { recursive: true, mode: 0o700 });
  let dir = path.join(archiveRoot, label);
  for (let n = 1; await exists(dir); n++) dir = path.join(archiveRoot, `${label}-${now}${n > 1 ? `-${n}` : ''}`);
  await cp(tmp, dir, { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true, verbatimSymlinks: true });
  return { dir, files };
}

// ---------- runs ----------

/** What claude agents lists, plus the transcript's latest reply where the server read it. */
export type ListedSession = Pick<Session, 'sessionId' | 'id' | 'name' | 'cwd' | 'kind' | 'live'> & { context?: { at: number | null } | null };

export interface CleanupEntry {
  id: string;
  name: string;
  reason: string;
  /** Kept sessions only: the local default branch that holds every commit, so removing would lose nothing. */
  onBranch?: string;
}

export interface CleanupReport {
  at: number;
  removed: Array<{ id: string; name: string; why: 'age' | 'count'; archived: string | null }>;
  /** `claude rm` refused: removing them would lose work, except those with `onBranch`. */
  kept: CleanupEntry[];
  failed: CleanupEntry[];
  /** Due, but over the per-run limit: the next run takes them. */
  later: number;
  protected: Record<ProtectReason, number>;
  recent: number;
}

export interface CleanupView {
  enabled: boolean;
  afterDays: number;
  keepPerRepo: number;
  maxPerRun: number;
  archiveDir: string;
  /** False until you confirm the first cleanup on the page. */
  confirmed: boolean;
  /** Before that: how many sessions the last check found due, still listed. */
  pending: number | null;
  running: boolean;
  last: CleanupReport | null;
  /** Sessions `claude rm` kept, still listed: they stay until their work is committed and pushed. */
  kept: CleanupEntry[];
  error: string | null;
}

interface Saved {
  confirmed: boolean;
  pending: { at: number; ids: string[] } | null;
  last: CleanupReport | null;
  kept: CleanupEntry[];
}

export interface CleanupDeps {
  /** Where confirmation and the last run are kept. */
  stateFile: string;
  /** ~/.claude/jobs: one folder per background session, tmp/ inside. */
  jobsDir: string;
  /** Where tmp/ files go before a session is removed. */
  archiveDir: string;
  reviewsDir: string;
  orchestratorDir: string;
  policy: () => CleanupPolicy;
  /** A fresh session list; throws when it cannot be read, so nothing is removed on old data. */
  listSessions: () => Promise<ListedSession[]>;
  /** The latest list without reading it again, checked before each removal. */
  latestSessions: () => ListedSession[] | null;
  /**
   * Short ids and conversation ids of stopped sessions waiting in the start queue to be woken (or moved to
   * another model), asked when the run plans and again before each removal. Left out: none.
   */
  queued?: () => Set<string>;
  repoPaths: () => string[];
  /** SessionControl.remove: `claude rm`, never discarding unsaved work. */
  remove: (id: string) => Promise<ActionResult>;
  maxPerRun?: number;
  everyMs?: number;
  log?: (line: string) => void;
  now?: () => number;
  /** How the state file is written; tests replace it with one that lands late. */
  write?: Write;
}

const none = (): Saved => ({ confirmed: false, pending: null, last: null, kept: [] });
const enabled = (p: CleanupPolicy) => p.afterDays > 0 || p.keepPerRepo > 0;
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

function entries(value: unknown): CleanupEntry[] {
  if (!Array.isArray(value)) return [];
  return value.filter((e): e is CleanupEntry => isRecord(e) && typeof e.id === 'string' && SAFE_ID.test(e.id) && typeof e.name === 'string' && typeof e.reason === 'string');
}

function toSaved(raw: unknown): Saved {
  if (!isRecord(raw)) return none();
  const pending = isRecord(raw.pending) && Array.isArray(raw.pending.ids) ? { at: num(raw.pending.at) ?? 0, ids: raw.pending.ids.filter((id): id is string => typeof id === 'string') } : null;
  const report = isRecord(raw.last) ? raw.last : null;
  const readable = report && typeof report.at === 'number' && ['removed', 'kept', 'failed'].every((k) => Array.isArray(report[k])) && isRecord(report.protected);
  const last = readable ? (report as unknown as CleanupReport) : null;
  return { confirmed: raw.confirmed === true, pending, last, kept: entries(raw.kept) };
}

/** Removes stopped sessions by the rules in Settings: on start, then at most once an hour. */
export class SessionCleanup {
  #deps: CleanupDeps;
  #saved: Saved;
  #chain: Promise<unknown> = Promise.resolve();
  /** Saves one at a time, each with the state as it is then, so an older state never lands last. */
  #saves = serial();
  #queued = 0;
  #timer: NodeJS.Timeout | null = null;
  #started = false;
  #error: string | null = null;
  /** The review folders the log last said would go, before the first OK: said again only when they change. */
  #reviewsWaiting = '';

  private constructor(deps: CleanupDeps, saved: Saved) {
    this.#deps = deps;
    this.#saved = saved;
  }

  static async load(deps: CleanupDeps): Promise<SessionCleanup> {
    let saved = none();
    try {
      saved = toSaved(JSON.parse(await readFile(deps.stateFile, 'utf8')));
    } catch {
      // Never ran: the first cleanup waits for your OK.
    }
    return new SessionCleanup(deps, saved);
  }

  get #max(): number {
    return this.#deps.maxPerRun ?? MAX_PER_RUN;
  }

  #now(): number {
    return (this.#deps.now ?? Date.now)();
  }

  #waitingToWake(): Set<string> {
    return this.#deps.queued?.() ?? new Set();
  }

  #log(line: string): void {
    (this.#deps.log ?? ((l: string) => console.log(l)))(`${new Date(this.#now()).toISOString()} [cleanup] ${line}`);
  }

  async #save(): Promise<void> {
    await this.#saves(() => (this.#deps.write ?? writeAtomically)(this.#deps.stateFile, `${JSON.stringify(this.#saved, null, 2)}\n`)).catch((err) =>
      this.#log(`could not save ${this.#deps.stateFile}: ${message(err)}`),
    );
  }

  /** The first run, now, then one an hour after each run ends. Calling it again does nothing. */
  start(): void {
    if (this.#started) return;
    this.#started = true;
    const tick = async () => {
      await this.run();
      if (this.#started) this.#timer = setTimeout(() => void tick(), this.#deps.everyMs ?? RUN_EVERY_MS);
    };
    void tick();
  }

  stop(): void {
    this.#started = false;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
  }

  /** One run, after any run in progress. Before the first confirmation it only counts what is due. */
  run(): Promise<CleanupReport | null> {
    this.#queued++;
    const next = this.#chain.then(() => this.#runOnce()).catch((err: unknown) => {
      this.#error = message(err);
      this.#log(`run failed: ${this.#error}`);
      return null;
    });
    this.#chain = next.finally(() => this.#queued--);
    return next;
  }

  /** Your OK on the page: removes what is due now, at most the per-run limit, and from then on by itself. */
  async confirm(): Promise<ActionResult> {
    const policy = this.#deps.policy();
    if (!enabled(policy)) return { ok: false, code: 'invalid', message: 'Cleanup is off: both cleanup settings are 0.' };
    this.#saved.confirmed = true;
    this.#saved.pending = null;
    await this.#save();
    this.#log('confirmed on the page; from now on stopped sessions are removed by the rules in Settings');
    const report = await this.run();
    if (!report) return this.#error ? { ok: false, code: 'failed', message: `Confirmed, but the cleanup did not run: ${this.#error}` } : { ok: true, message: 'Confirmed. Nothing is due right now.' };
    const parts = [`Removed ${count(report.removed.length, 'stopped session')}.`];
    const merged = report.kept.filter((k) => k.onBranch).length;
    const lossy = report.kept.length - merged;
    if (lossy) parts.push(`Kept ${lossy}: removing would lose work (see Calls for you).`);
    if (merged) parts.push(`Kept ${merged} whose commits are already on the local default branch (see Calls for you).`);
    if (report.failed.length) parts.push(`${report.failed.length} could not be removed (see Health).`);
    if (report.later) parts.push(`${report.later} more go in the next runs, up to ${this.#max} an hour.`);
    return { ok: true, message: parts.join(' ') };
  }

  view(sessions: ListedSession[] | null): CleanupView {
    const policy = this.#deps.policy();
    const stopped = sessions ? new Set(sessions.filter((s) => s.kind === 'background' && !s.live && s.id).map((s) => s.id)) : null;
    const listed = (id: string) => stopped === null || stopped.has(id);
    return {
      enabled: enabled(policy),
      afterDays: policy.afterDays,
      keepPerRepo: policy.keepPerRepo,
      maxPerRun: this.#max,
      archiveDir: this.#deps.archiveDir,
      confirmed: this.#saved.confirmed,
      pending: this.#saved.pending ? this.#saved.pending.ids.filter(listed).length : null,
      running: this.#queued > 0,
      last: this.#saved.last,
      kept: this.#saved.kept.filter((k) => listed(k.id)),
      error: this.#error,
    };
  }

  /**
   * Removes review folders by planReviewRetention, once the first cleanup was confirmed on the page;
   * before that it only says in the log which would go (once per list). Only folders with a readable
   * review.json count: one without is still being written. Never on a failed session read.
   */
  async #pruneReviews(list: ListedSession[] | null, now: number): Promise<void> {
    try {
      const sessions = list ?? (await this.#deps.listSessions());
      const dir = this.#deps.reviewsDir;
      const roots = [...new Set([dir, await realpath(dir).catch(() => dir)])];
      const inside = (cwd: string, id: string) => roots.some((r) => cwd === path.join(r, id) || cwd.startsWith(`${path.join(r, id)}/`));
      const runs = (id: string, session: { name: string; id: string | null } | null, latest: readonly ListedSession[]) =>
        latest.some((s) => s.live && (inside(s.cwd, id) || (session !== null && ((session.id !== null && s.id === session.id) || s.name === session.name))));
      const files = await readReviews(dir, Number.POSITIVE_INFINITY);
      const due = planReviewRetention(
        files.map((f) => ({ id: f.record.id, createdAt: f.record.createdAt, live: runs(f.record.id, f.record.session, sessions) })),
        now,
      );
      if (!this.#saved.confirmed) {
        const waiting = due.join(', ');
        if (due.length && waiting !== this.#reviewsWaiting) {
          this.#log(`${count(due.length, 'review folder')} would be removed once you confirm the cleanup on the page: ${waiting}`);
        }
        this.#reviewsWaiting = waiting;
        return;
      }
      for (const id of due) {
        const record = files.find((f) => f.record.id === id)!.record;
        // A review woken since the list was read is left alone.
        if (runs(id, record.session, this.#deps.latestSessions() ?? sessions)) continue;
        await rm(path.join(dir, id), { recursive: true, force: true });
        this.#log(`removed review folder ${id}: started more than ${REVIEW_KEEP_DAYS} days ago and not among the ${REVIEW_KEEP} newest`);
      }
    } catch (err) {
      this.#log(`review folders were not checked: ${message(err)}`);
    }
  }

  async #runOnce(): Promise<CleanupReport | null> {
    const policy = this.#deps.policy();
    if (!enabled(policy)) {
      await this.#pruneReviews(null, this.#now());
      if (this.#saved.pending) {
        this.#saved.pending = null;
        await this.#save();
      }
      this.#error = null;
      return null;
    }
    const now = this.#now();
    const list = await this.#deps.listSessions();
    await this.#pruneReviews(list, now);
    const reviewOf = await reviewLookup(this.#deps.reviewsDir);
    const repos = this.#deps.repoPaths();
    const refused = new Set(this.#saved.kept.map((k) => k.id));
    const queued = this.#waitingToWake();
    const orch = this.#deps.orchestratorDir;
    const candidates: CleanupCandidate[] = [];
    for (const s of list) {
      // An id that could not be a folder name is never removed, like a session without one.
      const id = s.id !== null && SAFE_ID.test(s.id) ? s.id : null;
      const stoppedBackground = s.kind === 'background' && !s.live && id !== null;
      candidates.push({
        id,
        sessionId: s.sessionId,
        name: s.name,
        kind: s.kind,
        live: s.live,
        group: groupFor(repos, s.cwd),
        lastActiveAt: stoppedBackground ? await lastActivity(path.join(this.#deps.jobsDir, id), s.context?.at ?? null) : null,
        orchestrator: s.cwd === orch || s.cwd.startsWith(`${orch}/`),
        review: reviewOf(s),
        refusedBefore: id !== null && refused.has(id),
        queued: (id !== null && queued.has(id)) || queued.has(s.sessionId),
      });
    }
    const plan = planCleanup(candidates, policy, now);
    this.#error = null;

    if (!this.#saved.confirmed) {
      const before = this.#saved.pending?.ids.length ?? 0;
      this.#saved.pending = plan.due.length ? { at: now, ids: plan.due.map((d) => d.session.id!) } : null;
      if (plan.due.length && plan.due.length !== before) {
        this.#log(`waiting for your OK on the page: ${count(plan.due.length, 'stopped session')} would be removed`);
      }
      await this.#save();
      return null;
    }

    const take = plan.due.slice(0, this.#max);
    const report: CleanupReport = {
      at: now,
      removed: [],
      kept: [],
      failed: [],
      later: plan.due.length - take.length,
      protected: { orchestrator: 0, review: 0, continued: 0, 'unknown-age': 0, queued: 0 },
      recent: plan.recent,
    };
    for (const p of plan.protected) report.protected[p.why]++;

    for (const { session, why } of take) {
      const id = session.id!;
      const name = session.name ?? id;
      // The list may have moved on since the run began: a session woken or queued for a wake meanwhile is left alone.
      const queuedNow = this.#waitingToWake();
      if (queuedNow.has(id) || queuedNow.has(session.sessionId) || (this.#deps.latestSessions() ?? []).some((s) => s.live && (s.id === id || s.sessionId === session.sessionId))) {
        report.later++;
        continue;
      }
      const jobDir = path.join(this.#deps.jobsDir, id);
      let archived: { dir: string; files: number } | null;
      try {
        archived = await archiveTmp(jobDir, this.#deps.archiveDir, archiveLabel(session.name, id), now);
      } catch (err) {
        report.failed.push({ id, name, reason: `Its tmp/ files could not be archived, so it was not removed: ${message(err)}` });
        this.#log(`not removed ${name} (${id}): could not archive tmp/: ${message(err)}`);
        continue;
      }
      const result = await this.#deps.remove(id);
      const gone = !(await exists(jobDir));
      // Its tmp/ is still in place: the copy would only be a second one.
      if (archived && !gone) await rm(archived.dir, { recursive: true, force: true }).catch(() => {});
      const kept = archived && gone ? archived.dir : null;
      if (result.ok) {
        report.removed.push({ id, name, why, archived: kept });
        const rule = why === 'age' ? `no activity for more than ${count(policy.afterDays, 'day')}` : `beyond the ${policy.keepPerRepo} newest stopped in ${session.group}`;
        this.#log(`removed ${name} (${id}): ${rule}${kept ? `; ${archived!.files} tmp/ files archived to ${kept}` : ''}`);
      } else if (result.code === 'kept') {
        report.kept.push({ id, name, reason: result.reason, ...(result.onBranch ? { onBranch: result.onBranch } : {}) });
        this.#log(`kept ${name} (${id}): ${result.reason}`);
      } else {
        report.failed.push({ id, name, reason: result.message });
        this.#log(`could not remove ${name} (${id}): ${result.message}`);
      }
    }

    const attempted = new Set(take.map((t) => t.session.id));
    const stillListed = new Set(list.filter((s) => !s.live && s.id).map((s) => s.id));
    this.#saved.kept = [...report.kept, ...this.#saved.kept.filter((k) => !attempted.has(k.id) && stillListed.has(k.id))];
    this.#saved.pending = null;
    this.#saved.last = report;
    await this.#save();
    if (take.length) {
      this.#log(
        `run done: removed ${report.removed.length}, kept ${report.kept.length}, failed ${report.failed.length}, ${report.later} left for the next run`,
      );
    }
    return report;
  }
}

function count(n: number, one: string): string {
  return `${n} ${one}${n === 1 ? '' : 's'}`;
}
