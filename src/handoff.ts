import { readFile } from 'node:fs/promises';
import type { ActionResult } from './control.ts';
import type { SessionView } from './state.ts';
import { writeAtomically } from './store.ts';
import { CLI } from './brand.ts';

/** The handoffAt setting's default: the orchestrator hands off once its context passes this many tokens. */
export const DEFAULT_HANDOFF_AT = 300_000;
/** How long after the ask the orchestrator may take to hand off before Calls for you says it has not. */
export const ANSWER_WITHIN_MS = 30 * 60_000;
/** An ask the send refused (a dialog, unsent text) is tried again after this, not on every read. */
export const RETRY_AFTER_MS = 60_000;
/** How long the timeout of the waits the new orchestrator arms again runs, in seconds. */
export const WAIT_TIMEOUT_S = 7200;
/** Handoffs kept for Activity. */
const KEPT = 10;
/** How long an ask is remembered on disk: past that, a session that still runs may be asked again. */
const KEEP_ASKED_MS = 8 * 86_400_000;
/** The longest summary passed on to the new orchestrator. */
export const MAX_SUMMARY = 300;

/** Who asked for a handoff: the context passed the line (handoffAt), or the person (Hand off the orchestrator). */
export type HandoffBy = 'limit' | 'hand';

/** One ask Bulbboard typed into an orchestrator session. */
export interface HandoffAsk {
  sessionId: string;
  id: string;
  at: number;
  /** The context it had then, in tokens. */
  contextTokens: number | null;
  by: HandoffBy;
}

/** One handoff: the old orchestrator ran `handoff --ready`, a fresh one started, and the old one was stopped. */
export interface HandoffRecord {
  at: number;
  oldSessionId: string;
  oldId: string;
  newId: string | null;
  /** The old session's context when it handed off, in tokens. */
  contextTokens: number | null;
  summary: string;
  /** Whether the old session stopped; `stopProblem` says why not. */
  stopped: boolean;
  stopProblem?: string;
}

/**
 * What the page shows: the line (0 is off), the ask the live orchestrator got (`overdue` once it did not
 * hand off within ANSWER_WITHIN_MS), whether an ask by hand waits for it to be idle, and the latest handoffs.
 */
export interface HandoffView {
  limit: number;
  asked: (HandoffAsk & { overdue: boolean }) | null;
  waiting: boolean;
  recent: HandoffRecord[];
}

export interface HandoffDeps {
  /** The handoffAt setting in tokens; 0 is off. Read on every check. */
  limit: () => number;
  /** The orchestrator as the page shows it (findOrchestrator: a live one, the newest). */
  orchestrator: () => SessionView | null;
  /**
   * Types text into the session. It must refuse one whose screen shows a dialog or a permission prompt,
   * unsent text, or no input field it can see (send with onlyAtInput in control.ts).
   */
  send: (id: string, text: string) => Promise<ActionResult>;
  /** Starts a fresh orchestrator with this first prompt, the same way Open orchestrator starts one. */
  start: (prompt: string) => Promise<ActionResult>;
  /** Stops a background session; its conversation is kept. */
  stop: (id: string) => Promise<ActionResult>;
  /** How to run Bulbboard's CLI, quoted for a shell. */
  cli: () => string;
  /**
   * Writes the handoff file (src/briefing.ts) and answers its path; null when it could not be written, and
   * the handoff goes on without it. Asked just before the fresh orchestrator starts.
   */
  note?: () => Promise<string | null>;
  /** How Bulbboard refers to the person ("the user" without a name). */
  operator: () => string;
  /** A line for server.log. */
  log: (line: string) => void;
  /** After a handoff, with what happened: the page's terminal tab of the old one follows to the new one. */
  onHandedOff?: (record: HandoffRecord) => void;
  /** Where asks and handoffs are kept, so a restart neither asks twice nor forgets; in memory without. */
  file?: string | null;
  now?: () => number;
}

interface Saved {
  asked: HandoffAsk[];
  recent: HandoffRecord[];
}

/**
 * The most lines the CURRENT STATE FOR THE NEXT ORCHESTRATOR block may have. Each handoff replaces the block
 * instead of adding one: a note that piled ten blocks up grew to 157 KB, which every new orchestrator read.
 */
export const STATE_BLOCK_LINES = 40;

const k = (tokens: number | null) => (tokens === null ? 'unknown' : `${Math.round(tokens / 1000)}k`);

/** The ask Bulbboard types into the orchestrator: self-contained, as an orchestrator started before this template may not know Handoff. */
export function askText(o: { by: HandoffBy; contextTokens: number | null; limit: number; operator: string; cli: string }): string {
  const why =
    o.by === 'hand'
      ? `${o.operator.replace(/^\p{Ll}/u, (c) => c.toUpperCase())} asks you to hand off to a fresh orchestrator (your context is at ${k(o.contextTokens)} tokens).`
      : `Your context is at ${k(o.contextTokens)} tokens, past the handoff line of ${k(o.limit)} (Settings, Orchestrator). Hand off to a fresh orchestrator.`;
  return (
    `[Bulbboard] ${why} Do it at your next safe point: never in the middle of a release, a merge, a ship script or any step you ` +
    'started and have not finished; finish your current work first if you need to. Then: replace the CURRENT STATE FOR THE NEXT ' +
    `ORCHESTRATOR block at the top of your handoff memory note with a new one of at most ${STATE_BLOCK_LINES} lines (what you know that Bulbboard's ` +
    `records cannot: half-done steps, promises to ${o.operator}, why a worker runs on its model); delete the older blocks, because Bulbboard keeps ` +
    `its own record of each handoff. Make the task board current (${o.cli} tasks), and as your very last step run: ${o.cli} handoff --ready "<one line summary>". ` +
    'Bulbboard then starts a fresh orchestrator, which reads that note first, and stops this session; its conversation is kept.'
  );
}

/** The first prompt of the fresh orchestrator: what the old one wrote, and the steps that keep every worker watched. */
/**
 * The summary the old orchestrator gave stays out of it: `handoff --ready` comes in through the CLI, so
 * its text is not trusted to steer the orchestrator (only the person does); it goes to Activity and server.log.
 */
export function takeOverPrompt(o: { at: number; contextTokens: number | null; operator: string; cli: string; note?: string | null }): string {
  const sb = o.cli;
  const time = new Date(o.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return [
    `[Bulbboard] You take over as orchestrator from the previous session, which handed off at ${time} with ${k(o.contextTokens)} tokens of context.`,
    'Before anything else:',
    ...(o.note
      ? [
          `0. Read ${o.note}. Bulbboard wrote it from its own records, not a model: ${o.operator}'s decisions, the task board, the sessions, what waits on ${o.operator}. Where the note in your project memory differs, this file is right; the memory note only adds to it.`,
        ]
      : []),
    '1. Read the CURRENT STATE FOR THE NEXT ORCHESTRATOR block at the top of your handoff memory note. Read only that one: a block below it is older and out of date.',
    `2. Run ${sb} tasks and ${sb} sessions.`,
    `3. For every worker that is working, run ${sb} wait <name> --timeout ${WAIT_TIMEOUT_S} in the background again, so no worker goes unwatched.`,
    `4. Then tell ${o.operator} briefly, in the language you use with them, that you took over, what is in progress and what waits on their decision.`,
  ].join('\n');
}

/** A summary as one plain line, cut to MAX_SUMMARY; null when there is none. */
export function cleanSummary(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const line = value.replace(/\s+/g, ' ').trim();
  if (line === '') return null;
  return line.length > MAX_SUMMARY ? `${line.slice(0, MAX_SUMMARY - 1)}…` : line;
}

/**
 * The orchestrator reads its whole context on every reply; past a few hundred thousand tokens that
 * costs more than a fresh session (2026-11-13: ~630k, and ~532k on average over a week). Once its
 * context passes the handoffAt line and it is idle (its turn over, no dialog, nothing typed in its
 * input; the send refuses the rest), Bulbboard asks it once per session to hand off at its next safe
 * point. It writes its state into its memory and the task board, then runs `bulbboard handoff --ready`:
 * Bulbboard starts a fresh orchestrator with a first prompt that reads that state and waits again on
 * every working worker, and only then stops the old one. One that does not hand off within
 * ANSWER_WITHIN_MS shows in Calls for you; it is not asked again. At the plan limit or on an API error it
 * is not idle, so the ask waits until it is.
 */
export class Handoff {
  #deps: HandoffDeps;
  #asked: Map<string, HandoffAsk>;
  #recent: HandoffRecord[];
  /** The session an ask by hand waits for, until it is idle. */
  #wanted: string | null = null;
  /** When a send was last refused, per session. */
  #refused = new Map<string, number>();
  #asking = false;
  #handingOff = false;

  constructor(deps: HandoffDeps, saved: Saved = { asked: [], recent: [] }) {
    this.#deps = deps;
    this.#asked = new Map(saved.asked.map((a) => [a.sessionId, a]));
    this.#recent = saved.recent.slice(0, KEPT);
  }

  /** A missing or unreadable file starts empty. */
  static async load(deps: HandoffDeps): Promise<Handoff> {
    const saved: Saved = { asked: [], recent: [] };
    if (deps.file) {
      try {
        const raw = JSON.parse(await readFile(deps.file, 'utf8')) as Partial<Saved> | null;
        const now = deps.now?.() ?? Date.now();
        saved.asked = (Array.isArray(raw?.asked) ? raw.asked : []).filter((a) => typeof a?.sessionId === 'string' && typeof a.at === 'number' && now - a.at < KEEP_ASKED_MS);
        saved.recent = (Array.isArray(raw?.recent) ? raw.recent : []).filter((r) => typeof r?.at === 'number' && typeof r.oldId === 'string');
      } catch {
        // None yet, or broken: nothing asked.
      }
    }
    return new Handoff(deps, saved);
  }

  #now(): number {
    return this.#deps.now?.() ?? Date.now();
  }

  #stamp(): string {
    return new Date(this.#now()).toISOString();
  }

  /** The live orchestrator, or null. */
  #live(): SessionView | null {
    const o = this.#deps.orchestrator();
    return o && o.kind === 'background' && o.live && o.id ? o : null;
  }

  /** Its turn is over and nothing holds it: not at the plan limit, not stopped on an API error, not waiting on a dialog. */
  #idle(o: SessionView): boolean {
    return o.activity === 'idle' && !o.endedAtLimit;
  }

  #over(o: SessionView): boolean {
    const limit = this.#deps.limit();
    return limit > 0 && (o.context?.tokens ?? 0) >= limit;
  }

  /** Why the orchestrator is asked now, or null: by hand when that waits for it, else past the line and never asked. */
  #due(o: SessionView): HandoffBy | null {
    if (!this.#idle(o)) return null;
    const refused = this.#refused.get(o.sessionId);
    if (refused !== undefined && this.#now() - refused < RETRY_AFTER_MS) return null;
    if (this.#wanted === o.sessionId) return 'hand';
    if (this.#over(o) && !this.#asked.has(o.sessionId)) return 'limit';
    return null;
  }

  /** Called on every read of the session list: asks the orchestrator when it is due. Never throws. */
  async check(): Promise<HandoffAsk | null> {
    if (this.#asking || this.#handingOff) return null;
    const o = this.#live();
    if (!o) return null;
    const by = this.#due(o);
    if (!by) return null;
    this.#asking = true;
    try {
      return await this.#ask(o, by);
    } finally {
      this.#asking = false;
    }
  }

  async #ask(o: SessionView, by: HandoffBy): Promise<HandoffAsk | null> {
    const contextTokens = o.context?.tokens ?? null;
    const text = askText({ by, contextTokens, limit: this.#deps.limit(), operator: this.#deps.operator(), cli: this.#deps.cli() });
    const result = await this.#deps.send(o.id!, text).catch((err): ActionResult => ({ ok: false, code: 'failed', message: err instanceof Error ? err.message : String(err) }));
    if (!result.ok) {
      this.#refused.set(o.sessionId, this.#now());
      this.#deps.log(`${this.#stamp()} [handoff] could not ask the orchestrator (${o.id}) to hand off yet: ${result.message}`);
      return null;
    }
    this.#refused.delete(o.sessionId);
    if (this.#wanted === o.sessionId) this.#wanted = null;
    const ask: HandoffAsk = { sessionId: o.sessionId, id: o.id!, at: this.#now(), contextTokens, by };
    this.#asked.set(o.sessionId, ask);
    this.#deps.log(`${this.#stamp()} [handoff] asked the orchestrator (${o.id}, ${k(contextTokens)}) to hand off${by === 'hand' ? ', by hand' : ''}`);
    await this.#save();
    return ask;
  }

  /**
   * Hand off the orchestrator, from the page: the same ask, now if it is idle, else as soon as it is.
   * The orchestrator still decides its safe point and runs `handoff --ready` itself.
   */
  async request(): Promise<ActionResult> {
    const o = this.#live();
    if (!o) return { ok: false, code: 'not-found', message: 'No orchestrator is running.' };
    this.#wanted = o.sessionId;
    this.#refused.delete(o.sessionId);
    const ask = await this.check();
    if (ask) return { ok: true, message: 'Asked the orchestrator to hand off at its next safe point.' };
    const why = this.#idle(o) ? 'Its screen shows a dialog or unsent text' : 'It is not idle';
    return { ok: true, message: `${why}; Bulbboard asks it to hand off as soon as it is idle.` };
  }

  /**
   * `bulbboard handoff --ready "<summary>"`, run by the live orchestrator: starts a fresh orchestrator
   * with the take-over prompt, and only once it started, stops the caller. When the start fails, the
   * caller stays the orchestrator and nothing is stopped.
   */
  async ready(callerSessionId: string | null, summary: unknown): Promise<ActionResult> {
    const o = this.#live();
    if (!o || !callerSessionId || o.sessionId !== callerSessionId) {
      return { ok: false, code: 'forbidden', message: 'Only the running orchestrator hands off, from its own session.' };
    }
    // Only after an ask Bulbboard sent this session (past the line, or by hand from the page): the
    // caller's session id is a header any process with the token can set, so ready alone proves little.
    if (!this.#asked.has(o.sessionId)) {
      return {
        ok: false,
        code: 'forbidden',
        message: `Bulbboard has not asked this orchestrator to hand off. ${this.#deps.operator().replace(/^\p{Ll}/u, (c) => c.toUpperCase())} can ask with Hand off the orchestrator in the ⌘K palette.`,
      };
    }
    const line = cleanSummary(summary);
    if (!line) return { ok: false, code: 'invalid', message: `Give a one line summary: ${CLI} handoff --ready "<summary>".` };
    if (this.#handingOff) return { ok: false, code: 'busy', message: 'A handoff is already under way.' };
    this.#handingOff = true;
    try {
      const at = this.#now();
      const contextTokens = o.context?.tokens ?? null;
      // Written before the fresh one starts, so its first prompt can name the file; a failure only leaves step 0 out.
      const note = (await this.#deps.note?.().catch(() => null)) ?? null;
      const prompt = takeOverPrompt({ at, contextTokens, operator: this.#deps.operator(), cli: this.#deps.cli(), note });
      const started = await this.#deps.start(prompt).catch((err): ActionResult => ({ ok: false, code: 'failed', message: err instanceof Error ? err.message : String(err) }));
      if (!started.ok) {
        this.#deps.log(`${this.#stamp()} [handoff] could not start a fresh orchestrator; ${o.id} stays: ${started.message}`);
        return { ok: false, code: 'failed', message: `Could not start a fresh orchestrator, so you stay the orchestrator: ${started.message}` };
      }
      const newId = started.id ?? null;
      // The new one started: from here on the old one gets nothing more, and stops.
      if (this.#wanted === o.sessionId) this.#wanted = null;
      const stopped = await this.#deps.stop(o.id!).catch((err): ActionResult => ({ ok: false, code: 'failed', message: err instanceof Error ? err.message : String(err) }));
      const record: HandoffRecord = {
        at,
        oldSessionId: o.sessionId,
        oldId: o.id!,
        newId,
        contextTokens,
        summary: line,
        stopped: stopped.ok,
        ...(stopped.ok ? {} : { stopProblem: stopped.message }),
      };
      this.#recent = [record, ...this.#recent].slice(0, KEPT);
      this.#deps.log(
        `${this.#stamp()} [handoff] orchestrator handed off at ${k(contextTokens)}: ${o.id} -> ${newId ?? 'a new session'}` +
          (stopped.ok ? '' : `; could not stop ${o.id}: ${stopped.message}`),
      );
      await this.#save();
      this.#deps.onHandedOff?.(record);
      return {
        ok: true,
        id: newId ?? undefined,
        message: stopped.ok
          ? `A fresh orchestrator started${newId ? ` as ${newId}` : ''}. This session is stopped; its conversation is kept.`
          : `A fresh orchestrator started${newId ? ` as ${newId}` : ''}, but this session could not be stopped: ${stopped.message} Do nothing more; ${this.#deps.operator()} stops it.`,
      };
    } finally {
      this.#handingOff = false;
    }
  }

  view(): HandoffView {
    const o = this.#live();
    const ask = o ? (this.#asked.get(o.sessionId) ?? null) : null;
    // A session that compacted below the line in the meantime no longer needs to hand off; one asked by hand does.
    const stillDue = ask !== null && o !== null && (ask.by === 'hand' || this.#over(o));
    return {
      limit: this.#deps.limit(),
      asked: ask ? { ...ask, overdue: stillDue && this.#now() - ask.at > ANSWER_WITHIN_MS } : null,
      waiting: o !== null && this.#wanted === o.sessionId,
      recent: this.#recent,
    };
  }

  async #save(): Promise<void> {
    if (!this.#deps.file) return;
    const now = this.#now();
    const asked = [...this.#asked.values()].filter((a) => now - a.at < KEEP_ASKED_MS);
    await writeAtomically(this.#deps.file, `${JSON.stringify({ asked, recent: this.#recent }, null, 2)}\n`).catch((err) => {
      this.#deps.log(`${this.#stamp()} [handoff] could not save ${this.#deps.file}: ${err instanceof Error ? err.message : String(err)}`);
    });
  }
}
