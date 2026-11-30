import { readFile } from 'node:fs/promises';
import type { ActionResult } from './control.ts';
import { type LimitEnd, type SessionLimits, type WindowName, type WindowPercents, endedAtLimit, fullAtLines } from './limits.ts';
import type { Session } from './parsers/agents.ts';
import type { SessionView } from './state.ts';
import { writeAtomically } from './store.ts';

/** What Bulbboard types into a session stopped at the plan limit once that limit has reset. */
export const CONTINUE_TEXT = 'continue';
/** How long after the reset time the first message goes out, so the new window has surely opened. */
export const AFTER_RESET_MS = 60_000;
/** Between two sessions of a round, so they do not all start a turn in the same second. */
export const GAP_MS = 20_000;
/**
 * How long after a reset Bulbboard still types "continue" by itself, after a sleep or a restart. A
 * reset longer ago waits for a person: Calls for you, Continue (decided 2026-11-12).
 */
export const CATCH_UP_MS = 12 * 3_600_000;
/** How long a handled stop is remembered on disk: longer than the weekly window. */
const KEEP_HANDLED_MS = 8 * 86_400_000;

/** What one session of a round got: sent, or why not (a dialog, a draft, a screen it could not read). */
export interface ContinueOutcome {
  name: string;
  id: string;
  ok: boolean;
  message: string;
}

/** One round of "continue" after a reset, as the Activity view lists it. */
export interface ContinueRun {
  at: number;
  /** The reset the round followed (the latest one among its sessions). */
  resetAt: number | null;
  outcomes: ContinueOutcome[];
}

/** A session at the plan limit whose reset passed more than CATCH_UP_MS ago: Calls for you offers Continue. */
export interface ContinueAsk {
  id: string;
  sessionId: string;
  name: string;
  orchestrator: boolean;
  window: WindowName | null;
  resetsAt: number;
}

export interface LimitContinueDeps {
  /** Whether a round may go out now: the continueAfterLimit setting, and new work not paused. Read before every message. */
  enabled: () => boolean;
  /** The continueAfterLimit setting alone; `enabled` when left out. */
  setting?: () => boolean;
  /** The latest session list. */
  sessions: () => SessionView[] | null;
  isOrchestrator: (s: Session) => boolean;
  /**
   * Types the text into the session. It must refuse a session whose screen shows a dialog or a
   * permission prompt, unsent text, or no input field it can see (send with onlyAtInput in control.ts).
   */
  send: (id: string, text: string) => Promise<ActionResult>;
  /** A line for server.log. */
  log: (line: string) => void;
  /** After each round with at least one session. */
  onRun?: (run: ContinueRun) => void;
  /** The stops already handled; kept on disk (HandledStops.load), so a restart sends nothing twice. In memory when left out. */
  handled?: HandledStops;
  now?: () => number;
  wait?: (ms: number) => Promise<void>;
}

/** A stop at the plan limit: when the limit resets, which window, and a key that names this one stop. */
interface Stop {
  key: string;
  resetsAt: number;
  window: WindowName | null;
}

/** The key of a turn that ended at the limit: the same session ending another turn there is another stop. */
const endKey = (sessionId: string, end: LimitEnd) => `${sessionId}:turn:${end.endedAt}`;

/** Claude Code's window names in its limit reply (LimitHit), as the status line readings name them. */
const WINDOW_NAME: Record<string, WindowName> = { five_hour: 'fiveHour', seven_day: 'sevenDay' };
const WINDOW: Record<WindowName, string> = { fiveHour: 'the 5-hour limit', sevenDay: 'the weekly limit' };

/**
 * The stops LimitContinue has handled (sent "continue", or tried and was refused), by key, with when.
 * Kept in a file, so a restart neither sends twice nor forgets that a round is still due: a reset that
 * passed while the Mac slept or the server was not running gets its round on the first reading after.
 * A stop is forgotten after KEEP_HANDLED_MS.
 */
export class HandledStops {
  #file: string | null;
  #handled: Map<string, number>;

  /** In memory only, without `file`. */
  constructor(file: string | null = null, handled = new Map<string, number>()) {
    this.#file = file;
    this.#handled = handled;
  }

  /** A missing or unreadable file starts empty. */
  static async load(file: string, now = Date.now()): Promise<HandledStops> {
    const handled = new Map<string, number>();
    try {
      const raw = JSON.parse(await readFile(file, 'utf8')) as { handled?: Record<string, unknown> } | null;
      for (const [key, at] of Object.entries(raw?.handled ?? {})) {
        if (typeof at === 'number' && now - at < KEEP_HANDLED_MS) handled.set(key, at);
      }
    } catch {
      // None yet, or broken: nothing handled.
    }
    return new HandledStops(file, handled);
  }

  has(key: string): boolean {
    return this.#handled.has(key);
  }

  /** Remembers the stop and writes the file. When the write fails, the stop is still remembered until a restart. */
  async add(key: string, at: number): Promise<void> {
    this.#handled.set(key, at);
    for (const [old, when] of this.#handled) if (at - when >= KEEP_HANDLED_MS) this.#handled.delete(old);
    if (this.#file) await writeAtomically(this.#file, `${JSON.stringify({ handled: Object.fromEntries(this.#handled) }, null, 2)}\n`);
  }
}

/**
 * After the plan limit resets, nobody is at the Mac to type "continue" (2026-11-11: the 5-hour limit
 * stopped the orchestrator and its workers at 00:10, it reset at 00:30, and the night was lost).
 * This sends "continue" to every live background session stopped at the limit once its reset time
 * has passed: the orchestrator first, then the workers, one at a time with GAP_MS between them, each
 * once per stop. Stopped at the limit is "limited" (Claude Code ended the turn on the limit), or, for
 * the orchestrator only, idle after a turn that ended while a plan window was full (`endedAtLimit`;
 * 2026-11-12: its turn ended at 100% of the 5-hour window, Claude Code called it idle, and nothing
 * continued it). A reset that passed while the Mac slept or the server was not running gets its round on
 * the first reading after, up to CATCH_UP_MS later (the handled stops are kept on disk, HandledStops);
 * one longer ago waits for a person (waiting, continueNow: Calls for you, Continue). A session whose screen
 * shows a dialog, unsent text or no input field is left alone (the send refuses it); one that moved on
 * in the meantime is skipped. Every message, sent or refused, goes to server.log and into the round the
 * Activity view shows.
 */
export class LimitContinue {
  #deps: LimitContinueDeps;
  #handled: HandledStops;
  #running = false;
  constructor(deps: LimitContinueDeps) {
    this.#deps = deps;
    this.#handled = deps.handled ?? new HandledStops();
  }

  /**
   * The full plan window the live orchestrator's last turn ended in (`reading` is its own status line
   * reading, `endedAt` its last reply), while that still counts (counts); null for any other session:
   * a worker counts as at the limit only when Claude Code stopped it there ("limited").
   */
  turnAtLimit(s: Session, reading: SessionLimits | null, endedAt: number | null, pauseAt: WindowPercents, on: boolean): LimitEnd | null {
    if (s.kind !== 'background' || !s.live || s.id === null || !this.#deps.isOrchestrator(s)) return null;
    const end = endedAtLimit(reading, endedAt, fullAtLines(pauseAt));
    return end && this.counts(s.sessionId, end, on) ? end : null;
  }

  /**
   * Whether a turn that ended at the limit still counts as stopped there: until the window resets, and
   * after that until its "continue" (by itself, or by Continue in Calls for you), while `on` (the
   * continueAfterLimit setting) says one comes.
   */
  counts(sessionId: string, end: LimitEnd, on: boolean): boolean {
    if (this.#now() < end.resetsAt) return true;
    return on && !this.#handled.has(endKey(sessionId, end));
  }

  /** Sessions at the limit whose reset passed more than CATCH_UP_MS ago, not handled: Calls for you offers Continue. */
  waiting(): ContinueAsk[] {
    if (!(this.#deps.setting ?? this.#deps.enabled)()) return [];
    const now = this.#now();
    return this.#stops()
      .filter(({ stop }) => now - stop.resetsAt > CATCH_UP_MS && !this.#handled.has(stop.key))
      .map(({ session, stop }) => ({
        id: session.id!,
        sessionId: session.sessionId,
        name: session.name ?? session.id!,
        orchestrator: this.#deps.isOrchestrator(session),
        window: stop.window,
        resetsAt: stop.resetsAt,
      }));
  }

  /**
   * Continue in Calls for you: "continue" to that session now, through the same send as a round (never into
   * a dialog or unsent text), logged and kept as a round of its own. Only for a session at the limit
   * whose reset has passed and whose stop is not handled yet.
   */
  async continueNow(id: string): Promise<ActionResult> {
    const now = this.#now();
    const found = this.#stops().find(({ session, stop }) => session.id === id && stop.resetsAt <= now && !this.#handled.has(stop.key));
    if (!found) return { ok: false, code: 'not-found', message: 'No session with that id waits for "continue" after a plan limit reset.' };
    const outcome = await this.#continue(found.session, found.stop);
    this.#keep({ at: this.#now(), resetAt: found.stop.resetsAt, outcomes: [outcome] });
    return outcome.result;
  }

  #now(): number {
    return this.#deps.now?.() ?? Date.now();
  }

  /**
   * Where a session stands at the plan limit, or null: stopped by it ("limited"; the same session
   * stopping again after a later limit is another stop), or the orchestrator idle after a turn that ended
   * while a window was full.
   */
  #stopOf(s: SessionView): Stop | null {
    if (s.kind !== 'background' || !s.live || s.id === null) return null;
    if (s.activity === 'limited' && s.limit?.resetsAt != null) {
      return { key: `${s.sessionId}:${s.limit.at ?? s.limit.resetsAt}`, resetsAt: s.limit.resetsAt, window: WINDOW_NAME[s.limit.window ?? ''] ?? null };
    }
    if (s.activity === 'idle' && s.endedAtLimit && this.#deps.isOrchestrator(s)) {
      return { key: endKey(s.sessionId, s.endedAtLimit), resetsAt: s.endedAtLimit.resetsAt, window: s.endedAtLimit.window };
    }
    return null;
  }

  /** Every live background session at a stop, the orchestrator first. */
  #stops(): Array<{ session: SessionView; stop: Stop }> {
    const all = (this.#deps.sessions() ?? []).flatMap((session) => {
      const stop = this.#stopOf(session);
      return stop ? [{ session, stop }] : [];
    });
    const first = (d: { session: SessionView }) => this.#deps.isOrchestrator(d.session);
    return [...all.filter(first), ...all.filter((d) => !first(d))];
  }

  /** Stops whose reset passed AFTER_RESET_MS ago or more, at most CATCH_UP_MS ago (also during a sleep), not handled yet. */
  #due(): Array<{ session: SessionView; stop: Stop }> {
    const now = this.#now();
    return this.#stops().filter(({ stop }) => stop.resetsAt + AFTER_RESET_MS <= now && now - stop.resetsAt <= CATCH_UP_MS && !this.#handled.has(stop.key));
  }

  /** Whether the session is still at the same stop now, read from the latest list. */
  #stillAt(session: SessionView, stop: Stop): boolean {
    const now = (this.#deps.sessions() ?? []).find((s) => s.id === session.id);
    return !!now && this.#stopOf(now)?.key === stop.key;
  }

  /** Marks the stop handled, types "continue", and logs what happened. */
  async #continue(session: SessionView, stop: Stop): Promise<ContinueOutcome & { result: ActionResult }> {
    await this.#handled.add(stop.key, this.#now()).catch((err) => {
      this.#deps.log(`${new Date(this.#now()).toISOString()} [limit] could not save the handled stops: ${err instanceof Error ? err.message : String(err)}`);
    });
    const id = session.id!;
    const name = session.name ?? id;
    const result = await this.#deps.send(id, CONTINUE_TEXT);
    const reset = `${stop.window ? WINDOW[stop.window] : 'the plan limit'} reset at ${clockOf(stop.resetsAt)}`;
    const stamp = new Date(this.#now()).toISOString();
    this.#deps.log(
      result.ok
        ? `${stamp} [limit] sent "${CONTINUE_TEXT}" to ${name} (${id}): ${reset}`
        : `${stamp} [limit] did not send "${CONTINUE_TEXT}" to ${name} (${id}): ${result.message}`,
    );
    return { name, id, ok: result.ok, message: result.message, result };
  }

  #keep(run: ContinueRun): ContinueRun {
    const kept: ContinueRun = { ...run, outcomes: run.outcomes.map(({ name, id, ok, message }) => ({ name, id, ok, message })) };
    this.#deps.onRun?.(kept);
    return kept;
  }

  /** Called on every read of the session list. Runs one round when sessions are due and none runs. */
  async check(): Promise<ContinueRun | null> {
    if (this.#running || !this.#deps.enabled()) return null;
    const due = this.#due();
    if (due.length === 0) return null;
    this.#running = true;
    try {
      const outcomes: ContinueOutcome[] = [];
      for (const [i, { session, stop }] of due.entries()) {
        if (i > 0) await (this.#deps.wait ?? ((ms) => new Promise((r) => setTimeout(r, ms))))(GAP_MS);
        if (!this.#deps.enabled()) break;
        if (!this.#stillAt(session, stop)) {
          await this.#handled.add(stop.key, this.#now()).catch(() => {});
          continue;
        }
        outcomes.push(await this.#continue(session, stop));
      }
      if (outcomes.length === 0) return null;
      const run: ContinueRun = { at: this.#now(), resetAt: Math.max(...due.map((d) => d.stop.resetsAt)), outcomes };
      return this.#keep(run);
    } finally {
      this.#running = false;
    }
  }
}

function clockOf(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}
