import { isInside as inside } from './model.ts';
import { type SessionTokens, localDate, newTokens } from './tokens.ts';
import { type TaskSession, sessionIdsOf, workedOnTask } from './tasks.ts';

/**
 * Tokens per session and per task, and the signs of a worker that runs away with the plan's 5-hour
 * window. Numbers only, never the text of a transcript (the rule of src/usage.ts). The limits of the signs
 * are here and nowhere else.
 */
export const TOKEN_SIGNALS = {
  /** "Above 3× average": a session or task with more new tokens than this many times the average of the others... */
  aboveAverageFactor: 3,
  /** ...once this many others with tokens are there to average. */
  minPool: 5,
  /** "Large context": the context of the latest reply, in tokens, at or above this. */
  largeContext: 100_000,
  /** "Long output": one reply wrote this many tokens or more. */
  longOutput: 20_000,
} as const;

/** The signs, in the order they are shown. */
export type TokenSignal = 'above-average' | 'large-context' | 'long-output';

/** A session's or a task's tokens as the page and the CLI show them. */
export interface UsageView {
  /** Input, cache writes and output: what was not read back from the cache. */
  newTokens: number;
  input: number;
  cacheCreation: number;
  output: number;
  cacheRead: number;
  /** The model that took most of the new tokens, such as "opus-5-5". */
  model: string | null;
  /** The context of the latest reply (a task: of its biggest session); null when not known. */
  context: number | null;
  /** The most one reply wrote. */
  maxOutput: number;
  /** New tokens of today, the local day `now` falls on. */
  today: number;
  signals: TokenSignal[];
  /** A task only: of the sessions that worked on it, how many have a transcript to count. */
  sessions?: { known: number; of: number };
}

/** The signs one session or task shows, against the new tokens of the others (those with some). */
export function signalsOf(use: { newTokens: number; context: number | null; maxOutput: number }, others: readonly number[]): TokenSignal[] {
  const signals: TokenSignal[] = [];
  if (others.length >= TOKEN_SIGNALS.minPool) {
    const average = others.reduce((sum, n) => sum + n, 0) / others.length;
    if (use.newTokens > TOKEN_SIGNALS.aboveAverageFactor * average) signals.push('above-average');
  }
  if (use.context !== null && use.context >= TOKEN_SIGNALS.largeContext) signals.push('large-context');
  if (use.maxOutput >= TOKEN_SIGNALS.longOutput) signals.push('long-output');
  return signals;
}

/** The others' new tokens: the pool without one entry equal to `own`. Entries without tokens are left out. */
function without(pool: readonly number[], own: number): number[] {
  const at = pool.indexOf(own);
  return pool.filter((n, i) => i !== at && n > 0);
}

/** A session's sums as the page shows them. */
function viewOf(t: SessionTokens, now: number): Omit<UsageView, 'signals'> {
  return {
    newTokens: newTokens(t),
    input: t.input,
    cacheCreation: t.cacheCreation,
    output: t.output,
    cacheRead: t.cacheRead,
    model: t.model,
    context: t.context,
    maxOutput: t.maxOutput,
    today: t.byDay[localDate(now)] ?? 0,
  };
}

/**
 * The sessions with their tokens (`usage`): null for one the ledger has no counted reply for, which is
 * unknown and not zero. Signs compare a session with all the other sessions in the ledger, listed or not.
 */
export function attachUsage<S extends { sessionId: string }>(sessions: S[], tokens: ReadonlyMap<string, SessionTokens>, now: number): (S & { usage: UsageView | null })[] {
  const pool = [...tokens.values()].map(newTokens);
  return sessions.map((s) => {
    const t = tokens.get(s.sessionId);
    if (!t) return { ...s, usage: null };
    const view = viewOf(t, now);
    return { ...s, usage: { ...view, signals: signalsOf(view, without(pool, view.newTokens)) } };
  });
}

/** The part of a task that tells which sessions worked on it. */
export interface TaskSessions {
  id: string;
  worker: string | null;
  sessionId: string | null;
  /** The ids recorded on the task (src/tasks.ts): they count whether Claude Code still lists the session or not. */
  sessions?: TaskSession[];
  startedAt: number | null;
  finishedAt: number | null;
}

/**
 * Each task's tokens, added over the sessions that worked on it: those recorded on the task (listed or not) and
 * every listed session that carries its worker name and started while the task was open. Null when none of
 * them has a transcript to count: unknown, not zero. `sessions.known` of `of` says how much of it is counted.
 * The signs compare a task with the other tasks.
 */
export function taskUsages(
  tasks: TaskSessions[],
  sessions: { sessionId: string; name: string | null; startedAt: number | null }[],
  tokens: ReadonlyMap<string, SessionTokens>,
  now: number,
): Map<string, UsageView | null> {
  const totals = new Map<string, Omit<UsageView, 'signals'>>();
  for (const task of tasks) {
    const ids = new Set<string>(sessionIdsOf(task));
    for (const s of sessions) if (workedOnTask(task, s)) ids.add(s.sessionId);
    const known = [...ids].flatMap((id) => tokens.get(id) ?? []);
    if (known.length === 0) continue;
    const sum: SessionTokens = { input: 0, cacheCreation: 0, output: 0, cacheRead: 0, replies: 0, model: null, context: null, maxOutput: 0, byDay: {} };
    const models = new Map<string, number>();
    for (const t of known) {
      sum.input += t.input;
      sum.cacheCreation += t.cacheCreation;
      sum.output += t.output;
      sum.cacheRead += t.cacheRead;
      sum.replies += t.replies;
      sum.maxOutput = Math.max(sum.maxOutput, t.maxOutput);
      if (t.context !== null) sum.context = Math.max(sum.context ?? 0, t.context);
      for (const [day, n] of Object.entries(t.byDay)) sum.byDay[day] = (sum.byDay[day] ?? 0) + n;
      if (t.model) models.set(t.model, (models.get(t.model) ?? 0) + newTokens(t));
    }
    sum.model = [...models].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
    totals.set(task.id, { ...viewOf(sum, now), sessions: { known: known.length, of: ids.size } });
  }
  const pool = [...totals.values()].map((u) => u.newTokens);
  return new Map(
    tasks.map((task) => {
      const view = totals.get(task.id);
      return [task.id, view ? { ...view, signals: signalsOf(view, without(pool, view.newTokens)) } : null];
    }),
  );
}

/** One session of a task as `tasks show` and the page list it. */
export interface TaskSessionRow {
  sessionId: string;
  /** The short id, the first 8 characters. */
  id: string;
  /** The name it had when the task saw it, else the name it is listed by. */
  name: string | null;
  /** Claude Code still lists it. */
  listed: boolean;
  model: string | null;
  /** New tokens; null when no transcript is left to count (unknown, not zero). */
  newTokens: number | null;
  at: number | null;
}

/**
 * The sessions of a task, oldest first: the recorded ones, then any listed one that carries the worker name
 * and is not recorded yet. Tokens and model come from the ledger, which reads transcripts by id, so a
 * session Claude Code no longer lists keeps its numbers.
 */
export function taskSessionRows(
  task: TaskSessions,
  listed: { sessionId: string; name: string | null; startedAt: number | null }[],
  tokens: ReadonlyMap<string, SessionTokens>,
): TaskSessionRow[] {
  const recorded = new Map((task.sessions ?? []).map((s) => [s.sessionId, s]));
  const ids = new Set(sessionIdsOf(task));
  for (const s of listed) if (workedOnTask(task, s)) ids.add(s.sessionId);
  const rows = [...ids].map((sessionId): TaskSessionRow => {
    const l = listed.find((s) => s.sessionId === sessionId);
    const t = tokens.get(sessionId);
    return { sessionId, id: sessionId.slice(0, 8), name: recorded.get(sessionId)?.worker ?? l?.name ?? task.worker, listed: l !== undefined, model: t?.model ?? null, newTokens: t ? newTokens(t) : null, at: recorded.get(sessionId)?.at ?? l?.startedAt ?? null };
  });
  return rows.sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
}

/** One repo's new tokens over the days of the daily chart. */
export interface RepoTokens {
  name: string;
  path: string;
  newTokens: number;
}

/** The rows outside every repo, in the order they are shown: what each holds is said by the page's tooltip. */
export const OUTSIDE_ROWS = ['orchestrator', 'reviews', 'finished'] as const;
export type OutsideRow = (typeof OUTSIDE_ROWS)[number];

/**
 * New tokens per repo over the same days as the daily chart, and the tokens no repo holds, in three named parts:
 * the orchestrator's sessions, the reviews' (reviews, councils, analyses, legal research) and finished sessions
 * (what no listed session holds and no transcript folder places).
 */
export interface TokensByRepo {
  repos: RepoTokens[];
  outside: Record<OutsideRow, number>;
}

/** Who holds the sessions outside the repos, for `tokensByRepo`. */
export interface OutsideSessions {
  /** The listed sessions of the orchestrator folder and of the reviews folder. */
  orchestrator: readonly { sessionId: string }[];
  reviews: readonly { sessionId: string }[];
  /** The orchestrator folder and the reviews' folders: a session no longer listed is placed by the working folder its transcript names. */
  orchestratorDir: string;
  reviewRoots: readonly string[];
  /** The working folder of each session's transcript (TokenLedger.folders). */
  folders: ReadonlyMap<string, string>;
}

/**
 * The daily chart's tokens split: each repo's sessions' new tokens on the chart's days (the same transcripts,
 * the same replies), the biggest first, repos without tokens left out. A session Claude Code no longer lists
 * counts under the repo its transcript's working folder is inside (a removed worktree included; the longest
 * repo path wins), or under the orchestrator or the reviews by their folders. What the chart counts and no
 * session claims is `finished`, so the rows and `finished` add up to the chart's total.
 * Null where the chart has no days yet.
 */
export function tokensByRepo(
  days: readonly { day: string; input: number; output: number }[] | null,
  repos: readonly { name: string; path: string }[],
  sessionsOf: (repoPath: string) => readonly { sessionId: string }[],
  tokens: ReadonlyMap<string, SessionTokens> | undefined,
  outside: OutsideSessions,
): TokensByRepo | null {
  if (!days || days.length === 0 || !tokens) return null;
  const window = days.map((d) => d.day);
  const total = days.reduce((n, d) => n + d.input + d.output, 0);
  const inWindow = (id: string): number => {
    const byDay = tokens.get(id)?.byDay;
    return byDay ? window.reduce((n, day) => n + (byDay[day] ?? 0), 0) : 0;
  };
  const claimed = new Set<string>();
  const claim = (list: readonly { sessionId: string }[]): number => {
    let n = 0;
    for (const { sessionId } of list) {
      if (claimed.has(sessionId)) continue;
      claimed.add(sessionId);
      n += inWindow(sessionId);
    }
    return n;
  };
  const sums = new Map(repos.map((repo) => [repo.path, claim(sessionsOf(repo.path))]));
  const parts: Record<OutsideRow, number> = { orchestrator: claim(outside.orchestrator), reviews: claim(outside.reviews), finished: 0 };
  // Not listed any more: the transcript's own working folder says where it worked.
  for (const id of tokens.keys()) {
    const folder = outside.folders.get(id);
    if (claimed.has(id) || folder === undefined) continue;
    const home = repos.filter((r) => inside(folder, r.path)).sort((a, b) => b.path.length - a.path.length)[0];
    if (outside.orchestratorDir !== '' && inside(folder, outside.orchestratorDir)) parts.orchestrator += claim([{ sessionId: id }]);
    else if (outside.reviewRoots.some((root) => root !== '' && inside(folder, root))) parts.reviews += claim([{ sessionId: id }]);
    else if (home) sums.set(home.path, (sums.get(home.path) ?? 0) + claim([{ sessionId: id }]));
  }
  const rows: RepoTokens[] = repos.flatMap((repo) => ((sums.get(repo.path) ?? 0) > 0 ? [{ name: repo.name, path: repo.path, newTokens: sums.get(repo.path)! }] : []));
  rows.sort((a, b) => b.newTokens - a.newTokens || a.name.localeCompare(b.name));
  parts.finished = Math.max(0, total - rows.reduce((n, r) => n + r.newTokens, 0) - parts.orchestrator - parts.reviews);
  return { repos: rows, outside: parts };
}
