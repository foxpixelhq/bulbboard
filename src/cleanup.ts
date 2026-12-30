import { access, readFile, readdir, realpath, rm } from 'node:fs/promises';
import path from 'node:path';
import type { ActionResult } from './control.ts';
import type { Session } from './parsers/agents.ts';
import { isRecord, num } from './parsers/errors.ts';
import { readReviews } from './review.ts';
import { serial } from './serial.ts';
import {
  type Amount,
  type ArchiveLimits,
  type ArchiveResult,
  archiveLabel,
  archiveTmp,
  clearStaging,
  deleteArchives,
  planArchivePrune,
  readArchive,
  removeArchive,
} from './sessionArchive.ts';
import { type Write, writeAtomically } from './store.ts';

/**
 * Removing stopped background sessions nobody needs any more, the same way the Remove button does
 * (`claude rm` through SessionControl.remove). Which ones is decided by planCleanup, a pure function;
 * SessionCleanup reads what it needs, archives a session's tmp/ files (src/sessionArchive.ts), removes, and
 * remembers the last run. It also keeps that archive within its limits, after an OK of its own. `claude rm`
 * runs no model (it works with the network cut off), so the usage pause does not apply.
 */

export const DAY_MS = 86_400_000;
/** At most this many `claude rm` per run, so one run never empties a long list at once. */
export const MAX_PER_RUN = 20;
/** Runs once when the server starts, then this long after each run ends. */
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

/** What of one session's tmp/ was not archived. */
export interface LeftOut {
  scratch: Amount;
  tooBig: Amount;
}

export interface CleanupReport {
  at: number;
  /** `archived` is null when nothing was kept: `skipped` tells "all left out" from "nothing there". */
  removed: Array<{ id: string; name: string; why: 'age' | 'count'; archived: string | null; skipped?: LeftOut }>;
  /** Archive folders this run deleted. */
  pruned?: Amount;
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
  /**
   * `pending`: before the archive's own OK, what is over its limits and would be deleted. `failed`: the latest
   * prune could not run or could not delete something (server.log says why).
   */
  archive: { pending: ArchivePending | null; failed: boolean };
}

export interface ArchivePending {
  folders: number;
  bytes: number;
}

interface Saved {
  confirmed: boolean;
  pending: { at: number; ids: string[] } | null;
  last: CleanupReport | null;
  kept: CleanupEntry[];
  /** The one-time OK to delete from the archive; `confirmed` does not count for it. */
  archiveConfirmed: boolean;
  archivePending: ArchivePending | null;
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
  /** The limits of the whole archive. */
  archiveLimits: () => ArchiveLimits;
  /** At most this much of one session's tmp/ is archived; left out: SESSION_KEEP_BYTES. */
  sessionKeepBytes?: () => number;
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

const none = (): Saved => ({ confirmed: false, pending: null, last: null, kept: [], archiveConfirmed: false, archivePending: null });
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
  const waiting = isRecord(raw.archivePending) ? raw.archivePending : null;
  const folders = num(waiting?.folders);
  const bytes = num(waiting?.bytes);
  const archivePending = folders !== null && bytes !== null ? { folders, bytes } : null;
  return { confirmed: raw.confirmed === true, pending, last, kept: entries(raw.kept), archiveConfirmed: raw.archiveConfirmed === true, archivePending };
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
  /** The latest prune could not run or could not delete something; the next good one clears it. */
  #archiveFailed = false;
  /** The start run found no session list: it runs again on the first one. */
  #missedList = false;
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
    const tick = async (atStart = false) => {
      await this.run(atStart);
      if (this.#started) this.#timer = setTimeout(() => void tick(), this.#deps.everyMs ?? RUN_EVERY_MS);
    };
    void tick(true);
  }

  /** The session list was read: the run that missed it at the start goes now, not an hour later. */
  listRead(): void {
    if (!this.#missedList || !this.#started) return;
    this.#missedList = false;
    void this.run();
  }

  stop(): void {
    this.#started = false;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
  }

  /** One run, after any run in progress. Before the first confirmation it only counts what is due. */
  run(atStart = false): Promise<CleanupReport | null> {
    return this.#enqueue(() => this.#runOnce(atStart)).catch((err: unknown) => {
      this.#error = message(err);
      this.#log(`run failed: ${this.#error}`);
      return null;
    });
  }

  /** One at a time: a copy in progress is never taken for one that was left half made. */
  #enqueue<T>(job: () => Promise<T>): Promise<T> {
    this.#queued++;
    const next = this.#chain.then(job);
    this.#chain = next.catch(() => {}).finally(() => this.#queued--);
    return next;
  }

  /** The archive's OK still to be given, and only while a limit is on. */
  #archivePending(): ArchivePending | null {
    const limits = this.#deps.archiveLimits();
    return limits.maxBytes > 0 || limits.maxDays > 0 ? this.#saved.archivePending : null;
  }

  /**
   * Your OK on the page for the archive, for at most what its card showed (`shown`): planned again in the
   * queue, so nothing changes between the comparison and the deletion. From then on by itself.
   */
  confirmArchive(shown: ArchivePending): Promise<ActionResult> {
    return this.#enqueue(async (): Promise<ActionResult> => {
      // Without the question there was nothing to agree to.
      if (!this.#saved.archivePending) return { ok: true, message: 'Nothing in the archive is over its limits.' };
      const pruned = await this.#pruneArchive(shown);
      if (!pruned) return { ok: false, code: 'failed', message: 'The archive could not be checked, so nothing was deleted (see server.log).' };
      if (!this.#saved.archiveConfirmed) {
        const now = this.#saved.archivePending;
        if (!now) return { ok: true, message: 'Nothing in the archive is over its limits any more, so nothing was deleted.' };
        return { ok: false, code: 'blocked', message: `More would go now than the card showed: ${count(now.folders, 'old archive folder')} (${size(now.bytes)}). Nothing was deleted; look again.` };
      }
      const failed = pruned.failed ? ` ${pruned.failed} could not be deleted (see server.log).` : '';
      return { ok: true, message: `Deleted ${count(pruned.items, 'old archive folder')} (${size(pruned.bytes)}).${failed}` };
    });
  }

  /**
   * One prune pass: clears half-made copies, plans, and deletes once the archive had its own OK; before that it
   * only notes how much would go. `shown` is a press of that OK: it counts only when something is due and no
   * more than the card showed. null when the archive could not be pruned: that stops nothing else.
   */
  async #pruneArchive(shown?: ArchivePending): Promise<(Amount & { failed: number }) | null> {
    const root = this.#deps.archiveDir;
    try {
      // What this pass could not clear or measure: a problem, but it stops no pruning of the rest.
      let trouble = 0;
      await clearStaging(root).catch((err: unknown) => {
        trouble++;
        this.#log(`a half-made copy could not be removed: ${message(err)}`);
      });
      const limits = this.#deps.archiveLimits();
      const on = limits.maxBytes > 0 || limits.maxDays > 0;
      const unreadable = (name: string, reason: string) => {
        trouble++;
        this.#log(`could not read archived folder ${name}: ${reason}`);
      };
      const due = on ? planArchivePrune(await readArchive(root, unreadable), limits, this.#now()) : [];
      const amount = due.length ? { folders: due.length, bytes: due.reduce((total, d) => total + d.bytes, 0) } : null;
      const done = { items: 0, bytes: 0, failed: 0 };
      if (!this.#saved.archiveConfirmed) {
        if (shown && amount && amount.folders <= shown.folders && amount.bytes <= shown.bytes) {
          this.#saved.archiveConfirmed = true;
          this.#saved.archivePending = null;
          await this.#save();
          this.#log('confirmed on the page; from now on the archive is kept within its limits');
        } else {
          const before = this.#saved.archivePending;
          if (amount?.folders !== before?.folders || amount?.bytes !== before?.bytes) {
            this.#saved.archivePending = amount;
            if (amount && amount.folders !== before?.folders) {
              this.#log(`waiting for your OK on the page: ${count(amount.folders, 'old archive folder')} (${size(amount.bytes)}) would be deleted`);
            }
            await this.#save();
          }
          this.#archiveFailed = trouble > 0;
          return done;
        }
      }
      const { deleted, failed } = await deleteArchives(root, due.map((d) => d.name));
      for (const d of due.filter((d) => deleted.includes(d.name))) {
        done.items++;
        done.bytes += d.bytes;
        const why = d.why === 'age' ? `archived more than ${count(limits.maxDays, 'day')} ago` : 'the archive is over its size limit';
        this.#log(`deleted archived folder ${d.name} (${size(d.bytes)}): ${why}`);
      }
      for (const f of failed) this.#log(`could not delete archived folder ${f.name}: ${f.reason}`);
      done.failed = failed.length;
      this.#archiveFailed = failed.length > 0 || trouble > 0;
      return done;
    } catch (err) {
      this.#archiveFailed = true;
      this.#log(`the archive was not pruned: ${message(err)}`);
      return null;
    }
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
    const total = (of: keyof LeftOut): Amount =>
      report.removed.reduce((sum, r) => ({ items: sum.items + (r.skipped?.[of].items ?? 0), bytes: sum.bytes + (r.skipped?.[of].bytes ?? 0) }), { items: 0, bytes: 0 });
    const left = leftOut({ scratch: total('scratch'), tooBig: total('tooBig') });
    if (left) parts.push(`Left out of the archive: ${left}.`);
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
      archive: { pending: this.#archivePending(), failed: this.#archiveFailed },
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

  async #runOnce(atStart: boolean): Promise<CleanupReport | null> {
    // First, whatever the settings say and whether or not the sessions can be read.
    const pruned = await this.#pruneArchive();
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
    let list: ListedSession[];
    try {
      list = await this.#deps.listSessions();
    } catch (err) {
      // At the start the list may simply not be there yet: no failed cleanup, listRead() runs it again.
      if (!atStart) throw err;
      this.#missedList = true;
      this.#log(`${message(err)}; it runs again once the sessions are read`);
      return null;
    }
    this.#missedList = false;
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
    if (pruned?.items) report.pruned = { items: pruned.items, bytes: pruned.bytes };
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
      let archived: ArchiveResult | null;
      try {
        archived = await archiveTmp(jobDir, this.#deps.archiveDir, archiveLabel(session.name, id), now, { maxBytes: this.#deps.sessionKeepBytes?.() });
      } catch (err) {
        report.failed.push({ id, name, reason: `Its tmp/ files could not be archived, so it was not removed: ${message(err)}` });
        this.#log(`not removed ${name} (${id}): could not archive tmp/: ${message(err)}`);
        continue;
      }
      const result = await this.#deps.remove(id);
      const gone = !(await exists(jobDir));
      // Its tmp/ is still in place: the copy would only be a second one.
      if (archived?.dir && !gone) await removeArchive(archived.dir).catch(() => {});
      const copy = gone ? archived : null;
      if (copy?.dir && copy.undated) this.#log(`could not record when ${copy.dir} was copied, so age never deletes it: ${copy.undated}`);
      if (result.ok) {
        const skipped: LeftOut | null =
          copy && (copy.scratch.items || copy.tooBig.items) ? { scratch: copy.scratch, tooBig: { items: copy.tooBig.items, bytes: copy.tooBig.bytes } } : null;
        report.removed.push({ id, name, why, archived: copy?.dir ?? null, ...(skipped && { skipped }) });
        const rule = why === 'age' ? `no activity for more than ${count(policy.afterDays, 'day')}` : `beyond the ${policy.keepPerRepo} newest stopped in ${session.group}`;
        const line = [`removed ${name} (${id}): ${rule}`];
        if (copy?.dir) line.push(`${copy.files} tmp/ files archived to ${copy.dir}`);
        else if (skipped) line.push('nothing archived');
        if (skipped) line.push(`left out of the archive: ${leftOut(skipped)}${named(copy!.tooBig.names)}`);
        this.#log(line.join('; '));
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
    // What was archived can put the archive over its limits: the question shows the amount as it is now.
    if (!this.#saved.archiveConfirmed && report.removed.some((r) => r.archived)) await this.#pruneArchive();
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

function size(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)} MB`;
  return bytes >= 1024 ? `${Math.round(bytes / 1024)} kB` : `${bytes} B`;
}

/** "2 scratch items (14 B), 1 file over the limit per session (30 B)", or '' when nothing was left out. */
function leftOut({ scratch, tooBig }: LeftOut): string {
  const parts = [];
  if (scratch.items) parts.push(`${count(scratch.items, 'scratch item')} (${size(scratch.bytes)})`);
  if (tooBig.items) parts.push(`${count(tooBig.items, 'file')} over the limit per session (${size(tooBig.bytes)})`);
  return parts.join(', ');
}

/** The first few names, after a colon, for a log line: a file name never breaks it. */
function named(names: string[]): string {
  if (!names.length) return '';
  const more = names.length > 5 ? ` and ${names.length - 5} more` : '';
  return `: ${names.slice(0, 5).join(', ').replace(/[\x00-\x1f\x7f]/g, '?')}${more}`;
}
