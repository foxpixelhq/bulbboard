// Which session a request to the server comes from, proved by the process that sent it. The CLI names
// its session in X-Bulbboard-Session (from CLAUDE_CODE_SESSION_ID), and any process can write any id
// there: `bulbboard sessions` gives every session the orchestrator's. So the name grants nothing by itself.
// A request counts as a session's only when that session's claude process (its pid in `claude agents`)
// is the sender of the request or one of the sender's parents (src/platform/peerProcess.ts). It fails
// closed: a sender that cannot be found, a session without a live process, a process that left the
// session's tree, all count as no session's. docs/security-model.md says what this proves and what not.
//
// The cost is held down three ways: one look at a time, which answers every request waiting for it; an
// answer kept per connection and session (a proof for a minute, a refusal for a moment);
// and the server asks only for an action, the one kind of request that uses who it is (src/server.ts).
//
// fromSession asks the other question, for the routes only the person may use (src/personOnly.ts): does the
// sender run under any live session, whatever it names? It fails closed the same way: a sender that cannot be
// found, a session list not read yet, a look that does not finish, all count as a session's.
import type { Lookup, PeerAnswer, TreeAnswer, TreeLookup } from './platform/peerProcess.ts';

/**
 * What became of the session a request named: `proved` when it comes from inside that session, `unlisted`
 * when the session list does not name it (not read yet, or a session just started: ask again in a moment),
 * `unsure` when the check did not finish (its time limit, ps or lsof failing on a machine under heavy load: ask
 * again in a moment), `refused` for everything else. Only `proved` gives a session's rights.
 */
export type Proof = 'proved' | 'unlisted' | 'unsure' | 'refused';

/** A proof and, for one that is not `proved`, why. */
export interface ProofAnswer {
  proof: Proof;
  why: string | null;
}

/**
 * The longest a request waits for its check, its turn in the queue included; past it the request counts as
 * no session's, for now. About 30 ms on a quiet Mac and under 200 ms with eight suites at once; it went past
 * 2 s only with the Mac far beyond its cores. The anchor hook has 4.5 s in all.
 */
export const PROOF_LIMIT_MS = 3_000;

/**
 * The same for a person-only route (fromSession), which refuses when the time runs out: longer, so that a Mac
 * far beyond its cores makes the page wait rather than refuse what the person asked for.
 */
export const PERSON_LIMIT_MS = 10_000;

/** How long a refusal is kept for a connection, so that one connection does not make the server look again and again. */
export const REFUSAL_KEPT_MS = 2_000;

/**
 * How long a proof is kept for a connection. It holds for that session as listed then (its id, pid and start),
 * and a minute bounds how long it outlives a change the list does not show, such as a session started under it.
 */
export const PROOF_KEPT_MS = 60_000;

/**
 * How old the session list may be, from the start of the read it came from, when a person-only route is asked
 * about; an older one is read again first (a read already running is joined). Three poll rounds (TIMING.poll
 * .sessionsMs, 5 s) and a read: the page's actions do not wait for a read while the poll runs. A session started
 * since the read is caught by the name of its claude process among the sender's parents, which is always looked at.
 */
export const SESSIONS_FRESH_MS = 15_000;

type Listed = ReturnType<ProofDeps['sessions']>;

/** The live sessions with a process to look under (one in another terminal that names none has no tree). */
const liveRoots = (list: Listed) => (list ?? []).filter((s) => s.live && s.pid !== null && Number.isInteger(s.pid) && s.pid > 1);

/** What a kept answer was given for: the live sessions' ids, pids and starts, or that there was no list. */
const rootsOf = (list: Listed): string =>
  list === null
    ? 'no list'
    : liveRoots(list)
        .map((s) => `${s.sessionId} ${s.pid} ${s.startedAt}`)
        .sort()
        .join('\n');

/** The connection a request came over, as node:net's Socket has it. */
export interface Socket {
  remoteAddress?: string;
  remotePort?: number;
  localPort?: number;
}

export interface ProofDeps {
  /** The sessions as last read; null before the first reading. */
  sessions: () => ReadonlyArray<{ sessionId: string; pid: number | null; live: boolean; startedAt: number | null }> | null;
  /** Looks up every request given at once, each answer in its request's place (lookUp), stopping at `deadline`. */
  lookUp: (requests: Lookup[], deadline: number) => Promise<PeerAnswer[]>;
  /** The same for fromSession (lookUpTrees); left out, every request counts as a session's. */
  lookUpTrees?: (requests: TreeLookup[], deadline: number) => Promise<TreeAnswer[]>;
  /** Reads the session list now, or joins a read that runs, for fromSession when the list is missing or old; left out, it does not wait for one. */
  readSessions?: () => Promise<void>;
  /** When the read the session list came from began (Date.now() time); null when never, or not known. */
  sessionsReadAt?: () => number | null;
  limitMs?: number;
  /** fromSession's limit (PERSON_LIMIT_MS when left out). */
  personLimitMs?: number;
  /** A line for the server log when a named session is refused. */
  log?: (line: string) => void;
}

/**
 * Where a request to a person-only route comes from: `outside` every live session (sender: the process found, or
 * null when no session runs and nothing was looked up), from inside `session` (its sender and the session's id; null
 * when only a Claude Code process among its parents told, the list not being readable), or
 * `unsure` when it could not be told, which refuses as a session's does.
 */
export type Origin =
  | { from: 'outside'; sender: number | null }
  | { from: 'session'; sender: number; sessionId: string | null; name?: string | null }
  | { from: 'unsure'; why: string };

/** One look at a time: every request asked while one runs waits for the next, which answers all of them at once. */
class Batcher<R, A> {
  #waiting: Array<{ request: R; deadline: number; done: (answer: A) => void }> = [];
  #looking = false;
  readonly #look: (requests: R[], deadline: number) => Promise<A[]>;
  readonly #failed: (why: string) => A;

  constructor(look: (requests: R[], deadline: number) => Promise<A[]>, failed: (why: string) => A) {
    this.#look = look;
    this.#failed = failed;
  }

  ask(request: R, deadline: number): Promise<A> {
    return new Promise((done) => {
      this.#waiting.push({ request, deadline, done });
      void this.#run();
    });
  }

  async #run(): Promise<void> {
    if (this.#looking) return;
    this.#looking = true;
    try {
      while (this.#waiting.length > 0) {
        const now = Date.now();
        const turn = this.#waiting.splice(0);
        for (const w of turn) if (w.deadline <= now) w.done(this.#failed('the time ran out while it waited'));
        const due = turn.filter((w) => w.deadline > now);
        if (due.length === 0) continue;
        const deadline = Math.max(...due.map((w) => w.deadline));
        // A look that does not end by its deadline is left behind: its programs are stopped there (src/run.ts).
        const found = await withLimit(this.#look(due.map((w) => w.request), deadline), deadline - now);
        for (const [i, w] of due.entries()) w.done(found?.[i] ?? this.#failed('the check did not finish'));
      }
    } finally {
      this.#looking = false;
    }
  }
}

export class SessionProof {
  readonly #deps: ProofDeps;
  /** Per connection, per session as listed (its id, pid and start): the answer, until when it holds. */
  readonly #kept = new WeakMap<object, Map<string, { answer: ProofAnswer; until: number }>>();
  /** Per connection: where it comes from, for the sessions as listed then (`roots`), until when it holds. */
  readonly #origins = new WeakMap<object, { roots: string; origin: Origin; until: number }>();
  readonly #peers: Batcher<Lookup, PeerAnswer>;
  readonly #trees: Batcher<TreeLookup, TreeAnswer>;
  #logged = { at: Number.NEGATIVE_INFINITY, skipped: 0 };

  constructor(deps: ProofDeps) {
    this.#deps = deps;
    this.#peers = new Batcher(deps.lookUp, (why): PeerAnswer => ({ chain: null, why, unsure: true }));
    const trees = deps.lookUpTrees ?? (async (requests: TreeLookup[]) => requests.map((): TreeAnswer => ({ why: 'no look is available', unsure: true })));
    this.#trees = new Batcher(trees, (why): TreeAnswer => ({ why, unsure: true }));
  }

  /**
   * Whether the request that came over `socket` comes from inside any live session, whatever it names. Kept per
   * connection: from inside a session for as long as the connection lasts (a process does not leave its parents
   * while it runs, unless they end); outside for a minute while the session list stays the same.
   */
  async fromSession(socket: Socket): Promise<Origin> {
    const limit = this.#deps.limitMs ?? PROOF_LIMIT_MS;
    const { remoteAddress, remotePort, localPort } = socket;
    if (remoteAddress !== '127.0.0.1' || !remotePort || !localPort) return { from: 'unsure', why: 'not a loopback connection' };
    // A session's processes do not leave it: a connection found inside one stays refused, with no read at all.
    const kept = this.#origins.get(socket);
    if (kept && kept.origin.from === 'session') return kept.origin;
    // An answer kept for this connection, while the list it was given for stays the same, needs no read either.
    if (kept && kept.roots === rootsOf(this.#deps.sessions()) && kept.until > Date.now()) return kept.origin;
    // A list older than SESSIONS_FRESH_MS, from the start of its read, is read again first (a read that runs is
    // joined), within the time limit. One that cannot be read leaves the parents' names to decide alone.
    const readAt = this.#deps.sessionsReadAt?.() ?? null;
    if (this.#deps.readSessions && (!this.#deps.sessions() || readAt === null || Date.now() - readAt > SESSIONS_FRESH_MS)) {
      await withLimit(this.#deps.readSessions(), limit);
    }
    const list = this.#deps.sessions();
    const roots = rootsOf(list);
    if (kept && kept.roots === roots && kept.until > Date.now()) return kept.origin;
    const sessions = liveRoots(list);
    // The name of a Claude Code process among the sender's parents is always looked at (byName), beside the list: a
    // session started since its read is caught, and so is every session while the list cannot be read.
    const request: TreeLookup = { conn: { peerPort: remotePort, serverPort: localPort }, sessions: sessions.map((s) => ({ root: s.pid!, startedAt: s.startedAt })), byName: true };
    const lookLimit = this.#deps.personLimitMs ?? PERSON_LIMIT_MS;
    const found = await withLimit(this.#trees.ask(request, Date.now() + lookLimit), lookLimit);
    const origin: Origin =
      found === null
        ? { from: 'unsure', why: 'the check did not finish in time' }
        : found.sender === undefined
          ? { from: 'unsure', why: found.why }
          : found.under === null
            ? { from: 'outside', sender: found.sender }
            : { from: 'session', sender: found.sender, sessionId: sessions.find((s) => s.pid === found.under)?.sessionId ?? null, name: found.name ?? null };
    this.#origins.set(socket, { roots, origin, until: Date.now() + (origin.from === 'outside' ? PROOF_KEPT_MS : REFUSAL_KEPT_MS) });
    return origin;
  }

  /** Whether the request that came over `socket` and names session `claimed` comes from inside it. */
  async prove(claimed: string, socket: Socket): Promise<ProofAnswer> {
    const list = this.#deps.sessions();
    const session = list?.find((s) => s.sessionId === claimed);
    if (!list || !session) return { proof: 'unlisted', why: null };
    const pid = session.pid;
    // pid 1 (launchd, init) is every orphan's parent: it never stands for a session.
    if (!session.live || pid === null || !Number.isInteger(pid) || pid <= 1) return this.#refuse(claimed, 'it has no live process');
    if (session.startedAt === null) return this.#refuse(claimed, 'its start time is not known, so its process cannot be told from a reused pid');
    const { remoteAddress, remotePort, localPort } = socket;
    if (remoteAddress !== '127.0.0.1' || !remotePort || !localPort) return this.#refuse(claimed, 'not a loopback connection');
    // A session that ended and another listed with its pid, or the same id with another process, is another key.
    const key = `${claimed} ${pid} ${session.startedAt}`;
    const kept = this.#kept.get(socket)?.get(key);
    if (kept && kept.until > Date.now()) return kept.answer;
    const limit = this.#deps.limitMs ?? PROOF_LIMIT_MS;
    const others = list.filter((s) => s.sessionId !== claimed && s.live && s.pid !== null).map((s) => s.pid!);
    const request: Lookup = { conn: { peerPort: remotePort, serverPort: localPort }, root: pid, startedAt: session.startedAt, others };
    const found = await withLimit(this.#peers.ask(request, Date.now() + limit), limit);
    const answer: ProofAnswer =
      found === null
        ? this.#refuse(claimed, 'the check did not finish in time', 'unsure')
        : found.chain === null
          ? this.#refuse(claimed, found.why, found.unsure ? 'unsure' : 'refused')
          : found.chain.includes(pid)
            ? { proof: 'proved', why: null }
            : this.#refuse(claimed, 'the sender does not run under the session');
    const byKey = this.#kept.get(socket) ?? new Map();
    byKey.set(key, { answer, until: Date.now() + (answer.proof === 'proved' ? PROOF_KEPT_MS : REFUSAL_KEPT_MS) });
    this.#kept.set(socket, byKey);
    return answer;
  }

  #refuse(claimed: string, why: string, proof: 'refused' | 'unsure' = 'refused'): ProofAnswer {
    // At most one line a second: a flood of forged requests does not flood the log.
    const now = Date.now();
    if (now - this.#logged.at >= 1_000) {
      const more = this.#logged.skipped > 0 ? ` (and ${this.#logged.skipped} more since the last line)` : '';
      this.#deps.log?.(`a request named session ${claimed.slice(0, 8)} and counts as no session's${proof === 'unsure' ? ' for now' : ''}: ${why}${more}`);
      this.#logged = { at: now, skipped: 0 };
    } else this.#logged.skipped++;
    return { proof, why };
  }
}

/** The answer, or null when it takes longer than `ms` or fails. */
async function withLimit<T>(work: Promise<T>, ms: number): Promise<T | null> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), Math.max(0, ms));
  });
  try {
    return await Promise.race([work.catch(() => null), late]);
  } finally {
    clearTimeout(timer);
  }
}
