import { readFile } from 'node:fs/promises';
import type { ActionResult } from './control.ts';
import { untrusted } from './fence.ts';
import type { Session } from './parsers/agents.ts';
import { scrub } from './scrub.ts';
import type { SessionView } from './state.ts';
import { writeAtomically } from './store.ts';

/** Who a worker's question or wait goes to first: the orchestrator answers it, or it waits for the person. */
export type AskedTo = 'orchestrator' | 'person';

/** A notice the orchestrator did not take (it works, or its screen shows a dialog or unsent text) is tried again after this. */
export const RETRY_AFTER_MS = 60_000;
/** How long a notice or a passed-on question is remembered on disk. */
const KEEP_MS = 8 * 86_400_000;
/** The longest question the orchestrator passes on. */
export const MAX_QUESTION = 500;

/** A question the orchestrator passed on to the person (`ask-person`), for the stop it was about. */
export interface PassedOn {
  sessionId: string;
  /** The time of the reply the worker stopped on: another reply is another stop, and the question lapses. */
  replyAt: number | null;
  question: string;
  at: number;
}

export interface WorkerAsksDeps {
  isOrchestrator: (s: Session) => boolean;
  /** Whether the session works on a task of the board: only such a worker is the orchestrator's to answer. */
  hasTask: (s: SessionView) => boolean;
  /** Types text into the session; it must refuse a dialog, unsent text and a session that is not idle (send with onlyAtInput). */
  send: (id: string, text: string) => Promise<ActionResult>;
  /** How to run Bulbboard's CLI, quoted for a shell. */
  cli: () => string;
  /** The person, as the settings name them ("Ada", "the user"). */
  operator: () => string;
  log: (line: string) => void;
  /** Kept in a file: a restart neither sends a notice twice nor forgets a question passed on. In memory when left out. */
  file?: string;
  now?: () => number;
}

/** One stop of a worker: the same session stopping after another reply is another stop. */
const stopKey = (s: SessionView) => `${s.sessionId}:${s.context?.at ?? 0}`;

/**
 * A worker that ends its turn with a question or a wait, with no dialog open, is waiting on the orchestrator:
 * it answers from the task and the decisions. Only what is the person's reaches Calls for you, once the
 * orchestrator passes it on (`bulbboard ask-person`). This decides the route of each such worker (route), tells
 * the orchestrator once per stop with the worker's name and the last line of its reply (check), and keeps the
 * questions passed on (passOn). A permission prompt, a dialog and a startup dialog are never routed here: only
 * the person answers them.
 */
export class WorkerAsks {
  #deps: WorkerAsksDeps;
  #notified: Map<string, number>;
  #passed: Map<string, PassedOn>;
  /** The notices the send refused, in memory only: tried again after RETRY_AFTER_MS. */
  #refused = new Map<string, number>();
  #checking = false;

  constructor(deps: WorkerAsksDeps, saved: { notified?: Map<string, number>; passed?: Map<string, PassedOn> } = {}) {
    this.#deps = deps;
    this.#notified = saved.notified ?? new Map();
    this.#passed = saved.passed ?? new Map();
  }

  /** A missing or unreadable file starts empty. */
  static async load(deps: WorkerAsksDeps): Promise<WorkerAsks> {
    const now = (deps.now ?? Date.now)();
    const notified = new Map<string, number>();
    const passed = new Map<string, PassedOn>();
    if (deps.file) {
      try {
        const raw = JSON.parse(await readFile(deps.file, 'utf8')) as { notified?: Record<string, unknown>; passed?: unknown[] } | null;
        for (const [key, at] of Object.entries(raw?.notified ?? {})) if (typeof at === 'number' && now - at < KEEP_MS) notified.set(key, at);
        for (const p of Array.isArray(raw?.passed) ? raw.passed : []) {
          const item = p as Partial<PassedOn> | null;
          if (typeof item?.sessionId === 'string' && typeof item.question === 'string' && typeof item.at === 'number' && now - item.at < KEEP_MS) {
            passed.set(item.sessionId, { sessionId: item.sessionId, replyAt: typeof item.replyAt === 'number' ? item.replyAt : null, question: item.question, at: item.at });
          }
        }
      } catch {
        // None yet, or broken: nothing sent, nothing passed on.
      }
    }
    return new WorkerAsks(deps, { notified, passed });
  }

  /** The live orchestrator of the list: a background one with an id (the newest). */
  #orchestrator(sessions: SessionView[]): SessionView | null {
    return sessions.filter((s) => s.live && s.kind === 'background' && s.id !== null && this.#deps.isOrchestrator(s)).sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0))[0] ?? null;
  }

  /** The question the orchestrator passed on for this stop of the session, or null (none, or the worker has moved on). */
  passedOn(s: SessionView): string | null {
    const passed = this.#passed.get(s.sessionId);
    return passed && s.asked && passed.replyAt === (s.context?.at ?? null) ? passed.question : null;
  }

  /**
   * Whom a session that waits with no dialog open (`asked`) is waiting on; null when it is not that. The orchestrator
   * for a live task's worker while an orchestrator runs, unless the orchestrator passed the question on; the person
   * for everything else (the orchestrator itself, a session started by hand, no orchestrator to ask).
   */
  route(s: SessionView, sessions: SessionView[]): AskedTo | null {
    if (!s.asked) return null;
    if (this.passedOn(s) !== null) return 'person';
    if (s.kind !== 'background' || this.#deps.isOrchestrator(s) || !this.#deps.hasTask(s)) return 'person';
    return this.#orchestrator(sessions) ? 'orchestrator' : 'person';
  }

  /** `ask-person`: the orchestrator passes this worker's question on to the person. */
  async passOn(s: SessionView, question: unknown): Promise<ActionResult> {
    const text = typeof question === 'string' ? scrub(question.replace(/\s+/g, ' ').trim()).text : '';
    if (text === '') return { ok: false, code: 'invalid', message: 'Say the question for the person.' };
    if (text.length > MAX_QUESTION) return { ok: false, code: 'invalid', message: `Keep the question to ${MAX_QUESTION} characters.` };
    if (!s.live || !s.asked) return { ok: false, code: 'invalid', message: `${s.name ?? s.sessionId.slice(0, 8)} is not waiting on a reply, so there is nothing to pass on.` };
    this.#passed.set(s.sessionId, { sessionId: s.sessionId, replyAt: s.context?.at ?? null, question: text, at: this.#now() });
    await this.#save();
    return { ok: true, message: `Passed the question of ${s.name ?? s.sessionId.slice(0, 8)} on to ${this.#deps.operator()}: it is in Calls for you now.` };
  }

  /**
   * Called on every read of the session list: tells the orchestrator, once per stop, about each worker that waits on it.
   * One notice at a time, and none while the orchestrator cannot take it (the send refuses); it is tried again later.
   * Never throws.
   */
  async check(sessions: SessionView[]): Promise<number> {
    if (this.#checking) return 0;
    this.#checking = true;
    try {
      await this.#prune(sessions);
      const o = this.#orchestrator(sessions);
      if (!o) return 0;
      let sent = 0;
      for (const s of sessions) {
        if (this.route(s, sessions) !== 'orchestrator') continue;
        const key = stopKey(s);
        if (this.#notified.has(key)) continue;
        const refused = this.#refused.get(key);
        if (refused !== undefined && this.#now() - refused < RETRY_AFTER_MS) continue;
        const result = await this.#deps.send(o.id!, this.#notice(s)).catch((err): ActionResult => ({ ok: false, code: 'failed', message: err instanceof Error ? err.message : String(err) }));
        if (!result.ok) {
          this.#refused.set(key, this.#now());
          this.#deps.log(`[workers] could not tell the orchestrator that ${s.name ?? s.sessionId.slice(0, 8)} waits on it yet: ${result.message}`);
          break; // the orchestrator is not free: the others would be refused too
        }
        this.#refused.delete(key);
        this.#notified.set(key, this.#now());
        sent++;
        this.#deps.log(`[workers] told the orchestrator that ${s.name ?? s.sessionId.slice(0, 8)} waits on it`);
      }
      if (sent > 0) await this.#save();
      return sent;
    } catch (err) {
      this.#deps.log(`[workers] could not tell the orchestrator about waiting workers: ${err instanceof Error ? err.message : String(err)}`);
      return 0;
    } finally {
      this.#checking = false;
    }
  }

  /** One line, as typed into the orchestrator: the worker, what its reply ended with (data, quoted), what to do. */
  #notice(s: SessionView): string {
    const cli = this.#deps.cli();
    const name = s.name ?? s.sessionId.slice(0, 8);
    const operator = this.#deps.operator();
    const said = s.lastLine ? `its reply ended: "${untrusted(s.lastLine)}"` : 'its reply has no text to quote';
    return (
      `Bulbboard: worker ${untrusted(name)} is waiting on you, the orchestrator, not on ${operator}; ${said}. ` +
      `Answer it from its task and the decisions: ${cli} send ${untrusted(name)} -- <text>. ` +
      `Pass it on only when it is ${operator}'s (a push, a merge, a pull request, a taste or product call): ${cli} ask-person ${untrusted(name)} "<question>".`
    );
  }

  /** Forgets what the workers moved past: a question passed on whose worker replied again or is gone, and old notices. */
  async #prune(sessions: SessionView[]): Promise<void> {
    const now = this.#now();
    let changed = false;
    for (const [id, p] of this.#passed) {
      const s = sessions.find((x) => x.sessionId === id);
      if (now - p.at >= KEEP_MS || (s && !(s.asked && p.replyAt === (s.context?.at ?? null))) || (!s && now - p.at >= 60_000)) {
        this.#passed.delete(id);
        changed = true;
      }
    }
    for (const [key, at] of this.#notified) {
      if (now - at >= KEEP_MS) {
        this.#notified.delete(key);
        changed = true;
      }
    }
    if (changed) await this.#save();
  }

  #now(): number {
    return (this.#deps.now ?? Date.now)();
  }

  async #save(): Promise<void> {
    if (!this.#deps.file) return;
    const body = { notified: Object.fromEntries(this.#notified), passed: [...this.#passed.values()] };
    await writeAtomically(this.#deps.file, `${JSON.stringify(body, null, 2)}\n`).catch((err) => {
      this.#deps.log(`[workers] could not save ${this.#deps.file}: ${err instanceof Error ? err.message : String(err)}`);
    });
  }
}
