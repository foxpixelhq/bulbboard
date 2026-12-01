// The routes only the person may use: every page-only action, the terminal socket, a module's ticket and its relay,
// and the token rotation (src/server.ts); and the person's word on any other action sent with the page's Origin,
// which a session that sends it does not get (the action runs as that session's own). The page's Origin and the token are what any program running as the
// person can send, a worker steered by text injected into it among them. So the server also asks where the sender
// runs: a request from inside any live Claude Code session is refused, whatever session it names or none, and so is
// one whose sender cannot be told (src/sessionProof.ts fromSession, src/platform/peerProcess.ts lookUpTrees). The
// page and a CLI in a plain terminal run under no session and are not asked anything new.
//
// Every refusal is a line in the server log, with the route and the sending process, never the token or the body,
// at most one line a second (with a count of the ones left out); the ones from inside a session are one tile on
// Health, its count and last refusal kept in the data folder so a restart keeps it. docs/security-model.md says
// what this stops and what it does not.
import { readFile } from 'node:fs/promises';
import type { HealthTile } from './healthTile.ts';
import { writeAtomically } from './store.ts';
import type { Origin, Socket } from './sessionProof.ts';

/** Why a person-only request was refused: it came from inside a session, or where it came from could not be told. */
export type PersonRefusal = { kind: 'session'; sessionId: string | null } | { kind: 'unsure'; why: string };

/** How long Health shows the tile after the last refusal from inside a session. */
export const REFUSED_TILE_MS = 24 * 3_600_000;

export interface PersonGateDeps {
  /** Where the request that came over `socket` comes from (SessionProof.fromSession). */
  origin: (socket: Socket) => Promise<Origin>;
  /** A process's name for the log, or null (src/platform/peerProcess.ts processName). */
  processName: (pid: number) => Promise<string | null>;
  /** A session's name as the page shows it, or null. */
  sessionName?: (sessionId: string) => string | null;
  log: (line: string) => void;
  now?: () => number;
  /** Where the count and the last refusal are kept across restarts (the data folder's person-only.json); left out, in memory only. */
  file?: string;
}

interface Refused {
  what: string;
  /** "node (pid 123)", or "an unknown process". */
  sender: string;
  session: string;
  at: number;
  /** It ran as that session's own request, without the person's rights (an action that is not page-only); else it was refused. */
  ran?: boolean;
}

/**
 * What the server does with a request the gate finds inside a session: refuse it (a person-only route), or run it as
 * that session's own request, without the person's rights (an action that is not page-only, sent with the page's Origin).
 */
export type InsideSession = 'refuse' | 'run-as-session';

const isText = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max;

/** Whether a read file is what #save wrote: a count and the last refusal, each field of its kind and size. */
function isSaved(v: unknown): v is { count: number; last: Refused } {
  if (typeof v !== 'object' || v === null) return false;
  const { count, last } = v as { count?: unknown; last?: Partial<Record<keyof Refused, unknown>> | null };
  if (!Number.isInteger(count) || (count as number) < 1 || typeof last !== 'object' || last === null) return false;
  return (
    isText(last.what, 200) &&
    isText(last.sender, 300) &&
    isText(last.session, 300) &&
    typeof last.at === 'number' &&
    Number.isFinite(last.at) &&
    (last.ran === undefined || typeof last.ran === 'boolean')
  );
}

export class PersonGate {
  readonly #deps: PersonGateDeps;
  readonly #now: () => number;
  #logged = { at: Number.NEGATIVE_INFINITY, skipped: 0 };
  /** Refusals from inside a session, and the last one; kept in `file` so a restart keeps the tile. */
  #count = 0;
  #last: Refused | null = null;
  #saving: Promise<void> = Promise.resolve();

  constructor(deps: PersonGateDeps) {
    this.#deps = deps;
    this.#now = deps.now ?? Date.now;
  }

  /** Reads the count and the last refusal a server before this one kept; nothing, or a file that is not theirs, keeps none. */
  async load(): Promise<void> {
    if (!this.#deps.file) return;
    const saved = await readFile(this.#deps.file, 'utf8')
      .then((text) => JSON.parse(text) as unknown)
      .catch(() => null);
    if (!isSaved(saved)) return;
    this.#count = saved.count;
    this.#last = saved.last;
  }

  /** Whatever was saved settles (a test waits for it). */
  saved(): Promise<void> {
    return this.#saving;
  }

  /** One write after another, each the state as it is then; a failed write is logged and the next one tries again. */
  #save(): void {
    const file = this.#deps.file;
    if (!file) return;
    this.#saving = this.#saving.then(() =>
      writeAtomically(file, `${JSON.stringify({ count: this.#count, last: this.#last })}\n`).catch((err: unknown) =>
        this.#deps.log(`could not keep the refusals in ${file}: ${err instanceof Error ? err.message : String(err)}`),
      ),
    );
  }

  /**
   * Whether the request over `socket` to the person-only route `what` may go on: null when its sender runs under no
   * live session, else why not. Any failure of the check refuses. `inside` is what the server then does with one
   * found inside a session, so the log and the tile say what happened.
   */
  async check(what: string, socket: Socket, inside: InsideSession = 'refuse'): Promise<PersonRefusal | null> {
    const origin = await this.#deps.origin(socket).catch((err: unknown): Origin => ({ from: 'unsure', why: `the check failed (${err instanceof Error ? err.message : String(err)})` }));
    if (origin.from === 'outside') return null;
    if (origin.from === 'session') {
      const session = this.#name(origin.sessionId);
      // The name the check read already; else looked up (one `ps` on macOS) only when a line will be written, so a
      // flood of refusals runs none.
      const sender = origin.name
        ? `${origin.name} (pid ${origin.sender})`
        : this.#due()
          ? await this.#sender(origin.sender)
          : `a process (pid ${origin.sender})`;
      const ran = inside === 'run-as-session';
      this.#count++;
      this.#last = { what, sender, session, at: this.#now(), ran };
      this.#log(
        ran
          ? `ran ${what} for ${sender}, which runs inside ${session}, as that session's own request: it sent the page's Origin, which gave it none of your rights`
          : `refused ${what} to ${sender}, which runs inside ${session}`,
      );
      this.#save();
      return { kind: 'session', sessionId: origin.sessionId };
    }
    this.#log(`refused ${what} for now: Bulbboard could not tell where it came from (${origin.why})`);
    return { kind: 'unsure', why: origin.why };
  }

  /**
   * A page-only action asked without the page's Origin (the CLI, or a session through it): refused before this is
   * asked, and only logged here, with the sending process when it can be told.
   */
  async refusedOutsidePage(what: string, socket: Socket): Promise<void> {
    if (!this.#due()) return void this.#logged.skipped++;
    const origin = await this.#deps.origin(socket).catch((): Origin => ({ from: 'unsure', why: 'the check failed' }));
    const sender = origin.from === 'unsure' ? 'a process that could not be told' : await this.#sender(origin.sender);
    const inside = origin.from === 'session' ? `, which runs inside ${this.#name(origin.sessionId)}` : '';
    this.#log(`refused ${what} to ${sender}${inside}: it was not sent from the page`);
  }

  /** Health's tile: how many requests sent from inside a session were refused, and the last one; null when none lately. */
  tile(): HealthTile | null {
    const last = this.#last;
    if (!last || this.#now() - last.at > REFUSED_TILE_MS) return null;
    const times = this.#count === 1 ? 'once' : `${this.#count} times`;
    return {
      tone: 'bad',
      title: 'A session tried to act as you',
      cause: `It sent a request as you ${times}; Bulbboard gave it none of your rights.`,
      fix: `The last: ${last.what}, sent by ${last.sender} inside ${last.session} at ${new Date(last.at).toLocaleTimeString()}, ${last.ran ? "which ran as that session's own request" : 'which was refused'}. Look at what that session was asked to do; the server log lists each one.`,
    };
  }

  /** "the session <name>", or, when only a Claude Code process among its parents told (no list), that. */
  #name(sessionId: string | null): string {
    if (sessionId === null) return 'a Claude Code session not in the list (told by the claude process among its parents)';
    return `the session ${this.#deps.sessionName?.(sessionId) ?? sessionId.slice(0, 8)}`;
  }

  async #sender(pid: number | null): Promise<string> {
    if (pid === null) return 'an unknown process';
    const name = await this.#deps.processName(pid).catch(() => null);
    return `${name ?? 'a process'} (pid ${pid})`;
  }

  #due(): boolean {
    return this.#now() - this.#logged.at >= 1_000;
  }

  /** At most one line a second: a flood of refused requests does not flood the log. */
  #log(line: string): void {
    if (!this.#due()) {
      this.#logged.skipped++;
      return;
    }
    const more = this.#logged.skipped > 0 ? ` (and ${this.#logged.skipped} more since the last line)` : '';
    this.#deps.log(`${line}${more}`);
    this.#logged = { at: this.#now(), skipped: 0 };
  }
}
