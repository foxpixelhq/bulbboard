import type { KeepAwakeHold } from './platform/types.ts';
import type { Daemon, DaemonSpawner } from './run.ts';
import type { SessionView } from './state.ts';

/** The keepAwake setting's values. src/settings.ts builds the setting's choices from this list. */
export const KEEP_AWAKE_MODES = ['off', 'while-working', 'always'] as const;
export type KeepAwakeMode = (typeof KEEP_AWAKE_MODES)[number];

/** A keepAwake value as a mode. The settings store lets only the listed values through; anything else is off. */
export function keepAwakeMode(value: unknown): KeepAwakeMode {
  return KEEP_AWAKE_MODES.find((mode) => mode === value) ?? 'off';
}

/** Under "while working", how long the machine stays awake after the last reading with work in it. */
export const LINGER_MS = 2 * 60_000;
/** After the holder ended without being asked to, how long before it is started again. */
export const RETRY_MS = 60_000;
/** How many restarts in a row before Bulbboard gives up, until keep awake is turned off and on. */
export const MAX_RESTARTS = 5;

/**
 * A session the Mac stays awake for: working, waiting on others, or stopped at the plan limit (the
 * page's busy, others and limited lamps), also one idle because its turn ended while a plan window was
 * full (`endedAtLimit`): the Mac must be awake when the window resets, for Bulbboard's "continue".
 * Also one idle after its turn while a command it started still runs (`inBackground`): sleep would stop
 * that command. One that waits for you does not count: it does nothing until you answer. A worker that
 * waits on the orchestrator (`askedTo`, src/workerAsks.ts) does: the orchestrator answers it by itself, and a
 * sleeping Mac would leave it waiting. The one place this is decided: sessionView (src/state.ts) stores it
 * on every session as `keepsAwake` (readSessions in src/main.ts stores it again once it knows `askedTo`),
 * and decideAwake and the page read that.
 */
export function keepsAwake(s: Pick<SessionView, 'live' | 'activity' | 'waitingOn' | 'inBackground' | 'endedAtLimit' | 'askedTo'> & { asked?: boolean }): boolean {
  if (!s.live) return false;
  if (s.activity === 'waiting') return s.asked === true && s.askedTo === 'orchestrator';
  return s.activity === 'busy' || s.activity === 'limited' || s.waitingOn !== null || Boolean(s.inBackground) || Boolean(s.endedAtLimit);
}

/** The part of a session reading decideAwake looks at. */
export type AwakeSession = Pick<SessionView, 'keepsAwake'>;

export interface AwakeInput {
  mode: KeepAwakeMode;
  /** The latest session reading and when it was taken; null before the first one. */
  sessions: AwakeSession[] | null;
  readAt: number | null;
  /** From the previous decision: the newest reading that had such a session. */
  lastWorkAt: number | null;
  now: number;
  lingerMs?: number;
}

export interface AwakeDecision {
  /** caffeinate should run. */
  awake: boolean;
  /** Sessions in the latest reading that keep the Mac awake. */
  working: number;
  lastWorkAt: number | null;
  /** Under "while working", with no such session in the latest reading: when caffeinate stops. */
  stopsAt: number | null;
}

/**
 * Whether caffeinate should run. The linger counts from the reading, not from now: when readings stop
 * coming (claude agents keeps failing), the Mac may sleep again after the linger instead of being held
 * awake on old news.
 */
export function decideAwake(input: AwakeInput): AwakeDecision {
  const lingerMs = input.lingerMs ?? LINGER_MS;
  const working = input.sessions?.filter((s) => s.keepsAwake).length ?? 0;
  const lastWorkAt = working > 0 && input.readAt !== null ? Math.max(input.readAt, input.lastWorkAt ?? 0) : input.lastWorkAt;
  if (input.mode === 'off') return { awake: false, working, lastWorkAt, stopsAt: null };
  if (input.mode === 'always') return { awake: true, working, lastWorkAt, stopsAt: null };
  const until = lastWorkAt === null ? null : lastWorkAt + lingerMs;
  const awake = until !== null && input.now < until;
  return { awake, working, lastWorkAt, stopsAt: awake && working === 0 ? until : null };
}

/** What the page shows. */
export interface KeepAwakeStatus {
  mode: KeepAwakeMode;
  /** What holds sleep off on this system, for the page's words: caffeinate, systemd-inhibit. */
  tool: string;
  /** The holder (caffeinate, systemd-inhibit) runs now. */
  running: boolean;
  since: number | null;
  working: number;
  stopsAt: number | null;
  /** Why nothing holds sleep off although it should. */
  problem: string | null;
}

export interface KeepAwakeOptions {
  spawn: DaemonSpawner;
  /** What holds sleep off on this system (the platform layer's keepAwake), or why nothing can. */
  hold: KeepAwakeHold;
  /**
   * The process the holder follows: the server's own Node process. The Mac app and the login item
   * start it with `zsh -lc "… && exec node bin/bulbboard.mjs serve"`, so the PID they hold and stop is this one too.
   */
  pid?: number;
  now?: () => number;
  lingerMs?: number;
  retryMs?: number;
  maxRestarts?: number;
  /** Where a failure is told, once until it changes: the server log. */
  log?: (line: string) => void;
}

/**
 * Keeps at most one holder running, as decideAwake says. update() runs on every session reading
 * and setting change; stop() ends it for good when the server shuts down.
 */
export class KeepAwake {
  #spawn: DaemonSpawner;
  #pid: number;
  #now: () => number;
  #lingerMs: number;
  #retryMs: number;
  #hold: KeepAwakeHold;
  #maxRestarts: number;
  #failures = 0;
  #log: (line: string) => void;
  #logged: string | null = null;
  #mode: KeepAwakeMode = 'off';
  #decision: AwakeDecision = { awake: false, working: 0, lastWorkAt: null, stopsAt: null };
  #daemon: Daemon | null = null;
  #since: number | null = null;
  #retryAt = 0;
  #problem: string | null = null;
  #closed = false;

  constructor(options: KeepAwakeOptions) {
    this.#spawn = options.spawn;
    this.#pid = options.pid ?? process.pid;
    this.#now = options.now ?? Date.now;
    this.#lingerMs = options.lingerMs ?? LINGER_MS;
    this.#retryMs = options.retryMs ?? RETRY_MS;
    this.#hold = options.hold;
    this.#maxRestarts = options.maxRestarts ?? MAX_RESTARTS;
    this.#log = options.log ?? ((line) => console.error(line));
  }

  update(mode: KeepAwakeMode, sessions: AwakeSession[] | null, readAt: number | null): KeepAwakeStatus {
    if (this.#closed) return this.status();
    const now = this.#now();
    this.#mode = mode;
    this.#decision = decideAwake({ mode, sessions, readAt, lastWorkAt: this.#decision.lastWorkAt, now, lingerMs: this.#lingerMs });
    if (!this.#decision.awake) this.#end();
    else if (!this.#daemon) this.#begin(now);
    return this.status();
  }

  /** The server is shutting down: the holder ends and is not started again. */
  stop(): void {
    this.#closed = true;
    this.#end();
  }

  status(): KeepAwakeStatus {
    const { working, stopsAt, awake } = this.#decision;
    return {
      mode: this.#mode,
      tool: this.#hold.tool,
      running: this.#daemon !== null,
      since: this.#since,
      working,
      stopsAt,
      problem: awake && !this.#daemon ? this.#problem : null,
    };
  }

  #begin(now: number): void {
    if (this.#hold.unavailable) {
      this.#fail(this.#hold.unavailable);
      return;
    }
    if (now < this.#retryAt) return;
    const { file, args } = this.#hold.command(this.#pid);
    const daemon = this.#spawn(file, args);
    this.#daemon = daemon;
    this.#since = now;
    this.#problem = null;
    void daemon.exited.then(({ code, spawnError }) => {
      // Stopped on purpose, so nothing to report.
      if (this.#daemon !== daemon) return;
      const ranFor = this.#now() - now;
      this.#daemon = null;
      this.#since = null;
      // One that held for longer than a retry pause was healthy: its end starts the count again.
      this.#failures = ranFor >= this.#retryMs ? 1 : this.#failures + 1;
      const tool = this.#hold.tool;
      const how = spawnError ? `could not start (${spawnError})` : code === null ? 'was stopped from outside' : `exited with code ${code}`;
      if (this.#failures > this.#maxRestarts) {
        this.#retryAt = Infinity;
        this.#fail(`${tool} ${how}, ${this.#failures} times in a row. Bulbboard gives up; turn Keep awake off and on to try again.`);
        return;
      }
      this.#retryAt = this.#now() + this.#retryMs;
      this.#fail(`${tool} ${how}. Bulbboard tries again in ${Math.round(this.#retryMs / 1000)} s.`);
    });
  }

  /** Shown on the page while it lasts; logged once, so a retry every minute does not fill the log. */
  #fail(problem: string): void {
    this.#problem = problem;
    if (problem === this.#logged) return;
    this.#logged = problem;
    this.#log(`Keep awake: ${problem}`);
  }

  #end(): void {
    this.#failures = 0;
    this.#retryAt = 0;
    const daemon = this.#daemon;
    this.#daemon = null;
    this.#since = null;
    daemon?.stop();
  }
}
