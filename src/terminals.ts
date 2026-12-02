import { randomUUID } from 'node:crypto';
import type { WebSocket } from 'ws';
import path from 'node:path';
import type { Pty, PtyFactory } from './pty.ts';
import { type UpdateCommand, updateCommand } from './updateCommand.ts';

/** A terminal that ends with a non-zero code this soon after its start could not run at all: the server log says so. */
export const EARLY_EXIT_MS = 2_000;

/** The last characters of a terminal's output as one plain line for the log: no escape sequences or control characters. */
export function plainTail(text: string, max = 300): string {
  const plain = text.replace(/\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-_]/g, '').replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/ {2,}/g, ' ').trim();
  return plain.length > max ? `…${plain.slice(-max)}` : plain;
}

/** WebSocket.CLOSING; CLOSED (3) comes after it. */
const SOCKET_CLOSING = 2;

export type TerminalSpec =
  /** `claude attach <id>`: a background session, which keeps running when this terminal closes. */
  | { kind: 'attach'; target: string; label: string }
  /** A new interactive `claude` in a folder, for example to answer its trust prompt. Ends with the terminal. */
  | { kind: 'claude'; cwd: string; label: string }
  /** `claude auth login` in the home folder, for the setup guide. Takes nothing from the request. */
  | { kind: 'auth'; label: string }
  /**
   * The package manager's own update of a Homebrew or npm install (src/updates.ts builds this spec, and only it:
   * `terminals.open` from the page refuses the kind). The command is fixed here from `manager` and `version`
   * (updateCommand), so nothing a request says can change it. `bin` is the manager's binary, known from where
   * Bulbboard is installed.
   */
  | { kind: 'update'; label: string; manager: 'brew' | 'npm'; version: string; bin: string };

export interface TerminalInfo {
  id: string;
  kind: TerminalSpec['kind'];
  label: string;
  /** Background session id for attach terminals. */
  target: string | null;
  cwd: string | null;
  /** What an update tab runs, as one line; null for every other kind. */
  command?: string | null;
  exited: boolean;
  exitCode: number | null;
  createdAt: number;
}

/** Why no terminal opened: the limit, or the terminal could not start. */
export interface TerminalRefusal {
  code: 'limit' | 'failed';
  error: string;
}

/**
 * The last `limit` characters (UTF-16 code units, as string length counts) of a terminal's output, kept
 * as the chunks that came in. Adding a chunk costs its own length; rebuilding one string cost the
 * whole scrollback for every chunk. It holds less than `limit` plus the longest chunk.
 */
export class Scrollback {
  readonly #limit: number;
  #chunks: string[] = [];
  /** Chunks before this index were dropped; the array is compacted now and then instead of shifted. */
  #first = 0;
  #held = 0;

  constructor(limit: number) {
    this.#limit = limit;
  }

  /** Characters held now. */
  get held(): number {
    return this.#held;
  }

  push(data: string): void {
    if (data.length >= this.#limit) {
      this.#chunks = [data.slice(-this.#limit)];
      this.#first = 0;
      this.#held = this.#chunks[0]!.length;
      return;
    }
    this.#chunks.push(data);
    this.#held += data.length;
    // Drop whole chunks from the front while the rest still fill the limit.
    while (this.#held - this.#chunks[this.#first]!.length >= this.#limit) this.#held -= this.#chunks[this.#first++]!.length;
    if (this.#first > 1024 && this.#first * 2 > this.#chunks.length) {
      this.#chunks = this.#chunks.slice(this.#first);
      this.#first = 0;
    }
  }

  /** Read when a page connects, not per chunk. */
  text(): string {
    return this.#chunks.slice(this.#first).join('').slice(-this.#limit);
  }
}

interface Terminal {
  info: TerminalInfo;
  pty: Pty;
  scrollback: Scrollback;
  sockets: Set<WebSocket>;
  endedAt: number | null;
  removal: ReturnType<typeof setTimeout> | null;
}

// Messages on the socket are JSON. Server to page: {t:"o", d} output, {t:"x", code} exit.
// Page to server: {t:"i", d} input, {t:"r", cols, rows} resize.
const SCROLLBACK = 256 * 1024;
/** How much of the end of a terminal's output `onEnd` gets: brew's or npm's last lines, which say why. */
const END_OUTPUT = 8 * 1024;

/** An ended terminal no page shows goes this long after it ended, or after the last page let go of it. */
export const ENDED_TTL_MS = 10 * 60_000;
/** Ended terminals no page shows kept at most; the ones that ended earlier go. One a page shows is never closed for this. */
export const KEEP_ENDED = 5;
/** A page with more than this queued and not yet taken is disconnected: the queue lives in this server's memory. */
const SLOW_PAGE_BYTES = 1024 * 1024;

export class TerminalManager {
  #terminals = new Map<string, Terminal>();
  #spawn: PtyFactory;
  #max: () => number;
  #home: string;
  #onChange: () => void;
  #onEnd: (info: TerminalInfo, output: string) => void;
  #log: (line: string) => void;
  #now: () => number;

  /**
   * `max` is read on every open, so a settings change applies at once. `onChange` runs after a
   * terminal opens, ends or closes (main saves the tabs to reattach after a restart). `onEnd` runs once
   * when a terminal's process exits, with its exit code and the end of its output: an update tab's end decides whether
   * Bulbboard restarts, and its output says why it did not.
   * `log` gets a line for a terminal that ended with an error at once (the server log, console.error). A
   * program that is not there is refused by `spawn` itself (src/pty.ts spawnPty), with the PATH and the fix.
   */
  constructor(options: {
    spawn: PtyFactory;
    max: () => number;
    home: string;
    onChange?: () => void;
    onEnd?: (info: TerminalInfo, output: string) => void;
    log?: (line: string) => void;
    now?: () => number;
  }) {
    this.#spawn = options.spawn;
    this.#max = options.max;
    this.#home = options.home;
    this.#onChange = options.onChange ?? (() => {});
    this.#onEnd = options.onEnd ?? (() => {});
    this.#log = options.log ?? ((line) => console.error(line));
    this.#now = options.now ?? Date.now;
  }

  list(): TerminalInfo[] {
    return [...this.#terminals.values()].map((t) => ({ ...t.info }));
  }

  /**
   * Opens a terminal, or returns the open one already attached to the same session. Never throws: a
   * terminal that cannot start (node-pty's "posix_spawnp failed") is an error like the limit.
   */
  open(spec: TerminalSpec): TerminalInfo | TerminalRefusal {
    if (spec.kind === 'attach') {
      const existing = [...this.#terminals.values()].find((t) => t.info.target === spec.target && !t.info.exited);
      if (existing) return { ...existing.info };
    }
    const running = [...this.#terminals.values()].filter((t) => !t.info.exited).length;
    const max = this.#max();
    if (running >= max) return { code: 'limit', error: `At most ${max} terminals can be open. Close one first.` };

    let update: UpdateCommand | null = null;
    if (spec.kind === 'update') {
      update = updateCommand(spec);
      if (!update) return { code: 'failed', error: `Could not open a terminal for ${spec.label}: the update command is not one Bulbboard runs.` };
    }
    const args = spec.kind === 'attach' ? ['attach', spec.target] : spec.kind === 'auth' ? ['auth', 'login'] : [];
    let pty: Pty;
    try {
      pty = update
        ? // The manager's own folder first, so npm finds the node beside it and brew its own tools, whatever PATH the login item has.
          this.#spawn(update.file, update.args, {
            cwd: this.#home,
            cols: 120,
            rows: 32,
            env: { PATH: `${update.dir}${path.delimiter}${process.env.PATH ?? ''}` },
          })
        : this.#spawn('claude', args, {
            cwd: spec.kind === 'claude' ? spec.cwd : this.#home,
            cols: 120,
            rows: 32,
          });
    } catch (err) {
      return { code: 'failed', error: `Could not open a terminal for ${spec.label}: ${reason(err)}` };
    }
    const terminal: Terminal = {
      info: {
        id: randomUUID(),
        kind: spec.kind,
        label: spec.label,
        target: spec.kind === 'attach' ? spec.target : null,
        cwd: spec.kind === 'claude' ? spec.cwd : null,
        command: update?.text ?? null,
        exited: false,
        exitCode: null,
        createdAt: this.#now(),
      },
      pty,
      scrollback: new Scrollback(SCROLLBACK),
      sockets: new Set(),
      endedAt: null,
      removal: null,
    };
    pty.onData((data) => {
      terminal.scrollback.push(data);
      broadcast(terminal, { t: 'o', d: data });
    });
    const command = update?.text ?? ['claude', ...args].join(' ');
    pty.onExit(({ exitCode }) => {
      terminal.info.exited = true;
      terminal.info.exitCode = exitCode;
      terminal.endedAt = this.#now();
      const ranMs = terminal.endedAt - terminal.info.createdAt;
      if (exitCode !== 0 && ranMs < EARLY_EXIT_MS) {
        const said = plainTail(terminal.scrollback.text());
        this.#log(
          `The terminal for ${spec.label} (${command}, in ${spec.kind === 'claude' ? spec.cwd : this.#home}) ended with exit code ${exitCode} ${ranMs} ms after it started. ` +
            `PATH: ${process.env.PATH ?? ''}. ${said ? `Its last output: ${said}` : 'It printed nothing.'}`,
        );
      }
      broadcast(terminal, { t: 'x', code: exitCode });
      this.#removeLater(terminal);
      this.#onChange();
      try {
        this.#onEnd({ ...terminal.info }, terminal.scrollback.text().slice(-END_OUTPUT));
      } catch {
        // A listener that throws must not stop the terminal's own cleanup.
      }
      this.#keepRecentEnded();
    });
    this.#terminals.set(terminal.info.id, terminal);
    this.#onChange();
    return { ...terminal.info };
  }

  /** Connects a page's socket. It first gets the scrollback, so a reload picks up where it was. */
  connect(id: string, socket: WebSocket): boolean {
    const terminal = this.#terminals.get(id);
    if (!terminal) return false;
    terminal.sockets.add(socket);
    this.#cancelRemoval(terminal);
    if (terminal.scrollback.held > 0) socket.send(JSON.stringify({ t: 'o', d: terminal.scrollback.text() }));
    if (terminal.info.exited) socket.send(JSON.stringify({ t: 'x', code: terminal.info.exitCode }));

    socket.on('message', (raw) => {
      if (terminal.info.exited) return;
      // ws still reports frames that arrive while a socket is closing (CLOSING 2, CLOSED 3), such as one
      // the server closed on a token rotation: those no longer reach the terminal.
      if (socket.readyState >= SOCKET_CLOSING) return;
      let message: unknown;
      try {
        message = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (typeof message !== 'object' || message === null) return;
      const m = message as { t?: unknown; d?: unknown; cols?: unknown; rows?: unknown };
      if (m.t === 'i' && typeof m.d === 'string') terminal.pty.write(m.d);
      else if (m.t === 'r' && isSize(m.cols) && isSize(m.rows)) terminal.pty.resize(m.cols, m.rows);
    });
    const drop = () => {
      if (!terminal.sockets.delete(socket)) return;
      this.#removeLater(terminal);
      if (terminal.info.exited && terminal.sockets.size === 0) this.#keepRecentEnded();
    };
    socket.on('close', drop);
    // ws reports a frame over maxPayload or a broken frame as 'error' and then closes the socket. An
    // 'error' nobody listens to would throw and end the server.
    socket.on('error', drop);
    return true;
  }

  close(id: string): boolean {
    const terminal = this.#terminals.get(id);
    if (!terminal) return false;
    this.#cancelRemoval(terminal);
    if (!terminal.info.exited) terminal.pty.kill();
    for (const socket of terminal.sockets) socket.close(1000, 'Terminal closed');
    this.#terminals.delete(id);
    this.#onChange();
    return true;
  }

  closeAll(): void {
    for (const id of [...this.#terminals.keys()]) this.close(id);
  }

  /** Without this an ended terminal and its scrollback stay until someone presses close. */
  #removeLater(terminal: Terminal): void {
    if (!terminal.info.exited || terminal.sockets.size > 0 || this.#terminals.get(terminal.info.id) !== terminal) return;
    this.#cancelRemoval(terminal);
    terminal.removal = setTimeout(() => this.close(terminal.info.id), ENDED_TTL_MS);
    terminal.removal.unref();
  }

  #cancelRemoval(terminal: Terminal): void {
    if (terminal.removal) clearTimeout(terminal.removal);
    terminal.removal = null;
  }

  /** Counts and closes only ended terminals no page shows; one a page shows waits until it lets go. */
  #keepRecentEnded(): void {
    const ended = [...this.#terminals.values()].filter((t) => t.info.exited && t.sockets.size === 0).sort((a, b) => b.endedAt! - a.endedAt!);
    for (const terminal of ended.slice(KEEP_ENDED)) this.close(terminal.info.id);
  }
}

function broadcast(terminal: Terminal, message: unknown): void {
  const text = JSON.stringify(message);
  for (const socket of terminal.sockets) {
    // Skipping output would leave the page's screen wrong without a sign; a reload replays the scrollback.
    if (socket.bufferedAmount > SLOW_PAGE_BYTES) {
      terminal.sockets.delete(socket);
      socket.close(1013, 'Too far behind; reload the page to catch up');
      continue;
    }
    socket.send(text);
  }
}

const reason = (err: unknown) => (err instanceof Error ? err.message : String(err));

function isSize(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 2 && value <= 500;
}
