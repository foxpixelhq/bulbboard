import { readFile } from 'node:fs/promises';
import { isRecord } from './parsers/errors.ts';
import { serial } from './serial.ts';
import { type Write, writeAtomically } from './store.ts';

/** Enough for months of workers; the oldest go first. */
const MAX_ENTRIES = 1000;
const SESSION_ID = /^[\w-]{1,80}$/;

interface Entry {
  /** The background session's short id. */
  id: string;
  /** The Claude Code session id of the caller that started it through the CLI. */
  by: string;
  at: number;
}

/** A run of a session, as the session list has it. */
interface Run {
  id: string | null;
  sessionId: string;
}

/**
 * Which session started each background session through the bulbboard CLI, kept in starters.json
 * by the short id. Waking a session or switching its model from the CLI is left to that session and
 * the orchestrator (sessions.wake and sessions.model in src/main.ts). Claude Code gives a resumed
 * session a new short id, so a wake or model switch through Bulbboard carries the entry over, and
 * another run of the same conversation in the session list counts too.
 */
export class Starters {
  #file: string;
  #entries: Entry[] = [];
  #log: (message: string) => void;
  #write: Write;
  /** Saves one at a time, each with the entries as they are then, so an older list never lands last. */
  #saves = serial();

  private constructor(file: string, log: (message: string) => void, write: Write) {
    this.#file = file;
    this.#log = log;
    this.#write = write;
  }

  /** `log` hears of a failed save; the entry is kept in memory then, and the action still answers. */
  static async load(file: string, log: (message: string) => void = (message) => console.error(message), write: Write = writeAtomically): Promise<Starters> {
    const store = new Starters(file, log, write);
    try {
      const raw: unknown = JSON.parse(await readFile(file, 'utf8'));
      if (isRecord(raw) && Array.isArray(raw.sessions)) {
        store.#entries = raw.sessions
          .filter(
            (e): e is Entry =>
              isRecord(e) && typeof e.id === 'string' && SESSION_ID.test(e.id) && typeof e.by === 'string' && SESSION_ID.test(e.by) && typeof e.at === 'number',
          )
          .slice(-MAX_ENTRIES);
      }
    } catch {
      // Nothing started through the CLI yet.
    }
    return store;
  }

  /** The caller session that started `target`, or another run of its conversation; null if none did. */
  startedBy(target: Run, runs: readonly Run[]): string | null {
    const ids = new Set([target.id, ...runs.filter((r) => r.sessionId === target.sessionId).map((r) => r.id)]);
    for (let i = this.#entries.length - 1; i >= 0; i--) {
      const entry = this.#entries[i]!;
      if (ids.has(entry.id)) return entry.by;
    }
    return null;
  }

  async record(id: string, by: string, now = Date.now()): Promise<void> {
    if (!SESSION_ID.test(id) || !SESSION_ID.test(by)) return;
    this.#entries = [...this.#entries.filter((e) => e.id !== id), { id, by, at: now }].slice(-MAX_ENTRIES);
    await this.#save();
  }

  /** A woken or moved session runs under a new short id; it keeps the session that started it. */
  async follow(fromId: string, toId: string, now = Date.now()): Promise<void> {
    const by = this.startedBy({ id: fromId, sessionId: '' }, []);
    if (by && fromId !== toId) await this.record(toId, by, now);
  }

  /**
   * Never throws: the session is already started or woken when this runs, and an error here would turn
   * that into a failed request the caller might repeat. Until a save works, a restart forgets the entry.
   */
  #save(): Promise<void> {
    return this.#saves(async () => {
      try {
        await this.#write(this.#file, `${JSON.stringify({ sessions: this.#entries }, null, 2)}\n`);
      } catch (err) {
        this.#log(`Could not save who started which session in ${this.#file}: ${err instanceof Error ? err.message : String(err)}`);
      }
    });
  }
}

/**
 * Whether a caller may wake a session or move it to another model: the page may, the orchestrator may
 * (it resumes its workers), and so may the session that started it. Any other session, and a CLI call
 * from outside a session, may not. The caller's session id is what the CLI reports, a header like
 * Origin: this keeps sessions that use the CLI as it is to their own workers (see docs/security-model.md).
 */
export function mayResume(caller: { fromPage: boolean; sessionId: string | null; orchestrator: boolean }, startedBy: string | null): boolean {
  if (caller.fromPage || caller.orchestrator) return true;
  return caller.sessionId !== null && caller.sessionId === startedBy;
}
