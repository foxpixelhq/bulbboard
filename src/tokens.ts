import { open, readdir, stat } from 'node:fs/promises';
import path from 'node:path';

/** Tokens of one local day, from every transcript on this machine. */
export interface DayTokens {
  /** Local date, YYYY-MM-DD. */
  day: string;
  /** New input: uncached input plus input written to the cache. */
  input: number;
  output: number;
  /** Input read back from the cache. Cheap, and much larger than the rest. */
  cacheRead: number;
  replies: number;
  /** input + output by model, for example "opus-5-5". */
  byModel: Record<string, number>;
}

/**
 * One session's tokens, from its transcript and its subagents' (`<sessionId>.jsonl` and
 * `<sessionId>/subagents/*.jsonl`). Numbers only: no text of a transcript is kept.
 */
export interface SessionTokens {
  /** Uncached input. */
  input: number;
  /** Input written to the cache. */
  cacheCreation: number;
  output: number;
  /** Input read back from the cache. Cheap, and much larger than the rest. */
  cacheRead: number;
  replies: number;
  /** The model that took most of the new tokens, for example "opus-5-5". */
  model: string | null;
  /** The context of the main transcript's latest reply; null when only subagents wrote. */
  context: number | null;
  /** The most output one reply wrote, in any of its transcripts. */
  maxOutput: number;
  /** New tokens by local day, YYYY-MM-DD. */
  byDay: Record<string, number>;
}

/** New tokens: what a session or a day added that was not read back from the cache. */
export const newTokens = (t: Pick<SessionTokens, 'input' | 'cacheCreation' | 'output'>): number => t.input + t.cacheCreation + t.output;

/** How many days of transcripts the per-session sums cover: a transcript last written longer ago is not read for them. */
export const SESSION_DAYS = 30;

/** The replies a transcript remembers for telling a repeat from a new one: a reply is written once per content block, next to each other. */
const RECENT = 256;

interface Reply {
  at: number;
  model: string;
  /** Uncached input. */
  fresh: number;
  cacheCreation: number;
  output: number;
  cacheRead: number;
}

/** What one transcript file adds to its session. Replaced, not added to, when the file is read again from its start. */
interface FileUse {
  session: string;
  /** The session's own transcript, not a subagent's. */
  main: boolean;
  fresh: number;
  cacheCreation: number;
  output: number;
  cacheRead: number;
  replies: number;
  maxOutput: number;
  context: { at: number; tokens: number } | null;
  /** The working folder the session's own transcript names first; null until a line names one (and for subagents). */
  cwd: string | null;
  byModel: Map<string, number>;
  byDay: Map<string, number>;
  /** The last replies by message id: a repeat takes the place of the reply it repeats. */
  recent: Map<string, Reply>;
}

interface FileState {
  size: number;
  /** Bytes read so far: at the end of a complete line, or inside one being skipped. */
  offset: number;
  /** Inside a line longer than one read block: its bytes are passed over up to its newline. */
  skipping?: boolean;
  use: FileUse;
  /** The file was written inside the daily chart's window: only then its replies go into the chart. */
  chart: boolean;
}

interface Found {
  size: number;
  mtime: number;
  session: string;
  main: boolean;
}

const CHUNK = 8 * 1024 * 1024;

const emptyUse = (session: string, main: boolean): FileUse => ({
  session,
  main,
  fresh: 0,
  cacheCreation: 0,
  output: 0,
  cacheRead: 0,
  replies: 0,
  maxOutput: 0,
  context: null,
  cwd: null,
  byModel: new Map(),
  byDay: new Map(),
  recent: new Map(),
});

/** Takes a reply into (sign 1) or out of (sign -1) a file's sums. */
function apply(use: FileUse, r: Reply, sign: 1 | -1): void {
  use.fresh += sign * r.fresh;
  use.cacheCreation += sign * r.cacheCreation;
  use.output += sign * r.output;
  use.cacheRead += sign * r.cacheRead;
  use.replies += sign;
  const added = r.fresh + r.cacheCreation + r.output;
  use.byModel.set(r.model, (use.byModel.get(r.model) ?? 0) + sign * added);
  const day = localDate(r.at);
  use.byDay.set(day, (use.byDay.get(day) ?? 0) + sign * added);
}

/** A reply into a file's sums. A repeat of a reply it still remembers replaces it: the latest usage of a message counts. */
function take(use: FileUse, id: string, r: Reply): void {
  const before = use.recent.get(id);
  if (before) apply(use, before, -1);
  use.recent.delete(id);
  use.recent.set(id, r);
  apply(use, r, 1);
  for (const old of use.recent.keys()) {
    if (use.recent.size <= RECENT) break;
    use.recent.delete(old);
  }
  use.maxOutput = Math.max(use.maxOutput, r.output);
  if (!use.context || r.at >= use.context.at) use.context = { at: r.at, tokens: r.fresh + r.cacheCreation + r.cacheRead };
}

/**
 * Token use from Claude Code transcripts (`~/.claude/projects/**.jsonl`, subagents included): by local
 * day, and by session. One reply is written once per content block with the same usage, so replies are
 * counted once by message id. Files are read incrementally: each update reads only what was appended since
 * the last. Per transcript the memory holds its sums and its last few reply ids, not its replies, so the
 * per-session map stays small however long a session ran; transcripts last written before the session
 * window are not read and fall out of it.
 */
export class TokenLedger {
  #dir: string;
  #days: number;
  #sessionDays: number;
  #files = new Map<string, FileState>();
  #replies = new Map<string, Reply>();
  #sessions: ReadonlyMap<string, SessionTokens> = new Map();
  #folders: ReadonlyMap<string, string> = new Map();
  #tracked: ReadonlySet<string> = new Set();

  /** `days`: the daily chart; `sessionDays`: how far back a transcript still counts for its session (never fewer than `days`). */
  constructor(projectsDir: string, days = 14, sessionDays = SESSION_DAYS) {
    this.#dir = projectsDir;
    this.#days = days;
    this.#sessionDays = Math.max(days, sessionDays);
  }

  /**
   * Sessions whose transcripts are read whatever their age: the ones tasks recorded, so a finished task
   * keeps its totals after the session window. Counted for their session only, not in the daily chart.
   */
  track(sessionIds: Iterable<string>): void {
    this.#tracked = new Set(sessionIds);
  }

  async update(now = Date.now()): Promise<DayTokens[]> {
    const since = startOfDay(now, -(this.#days - 1));
    const files = await this.#list(startOfDay(now, -(this.#sessionDays - 1)));
    for (const [file, found] of files) await this.#read(file, found, found.mtime >= since);
    for (const file of [...this.#files.keys()]) if (!files.has(file)) this.#files.delete(file);
    for (const [id, reply] of this.#replies) if (reply.at < since) this.#replies.delete(id);
    this.#sessions = this.#bySession();
    this.#folders = this.#foldersBySession();
    return this.#summary(since);
  }

  /** Tokens by session id as of the last update. A session with no counted reply is not in it: its tokens are unknown, not zero. */
  sessions(): ReadonlyMap<string, SessionTokens> {
    return this.#sessions;
  }

  /** The working folder each session's transcript names, as of the last update: how a session Claude Code no longer lists still finds its repo. */
  folders(): ReadonlyMap<string, string> {
    return this.#folders;
  }

  /** Transcripts changed since `since`, with their sizes and the session each belongs to. */
  async #list(since: number): Promise<Map<string, Found>> {
    const found = new Map<string, Found>();
    const consider = async (file: string, session: string, main: boolean) => {
      const info = await stat(file).catch(() => null);
      if (info?.isFile() && (info.mtimeMs >= since || this.#tracked.has(session))) found.set(file, { size: info.size, mtime: info.mtimeMs, session, main });
    };
    const projects = await readdir(this.#dir, { withFileTypes: true }).catch(() => []);
    for (const project of projects) {
      if (!project.isDirectory()) continue;
      const folder = path.join(this.#dir, project.name);
      const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        if (entry.isFile() && entry.name.endsWith('.jsonl')) await consider(path.join(folder, entry.name), entry.name.slice(0, -'.jsonl'.length), true);
        else if (entry.isDirectory()) {
          const subagents = path.join(folder, entry.name, 'subagents');
          for (const name of await readdir(subagents).catch(() => [])) {
            if (name.endsWith('.jsonl')) await consider(path.join(subagents, name), entry.name, false);
          }
        }
      }
    }
    return found;
  }

  async #read(file: string, { size, session, main }: Found, chart: boolean): Promise<void> {
    let state = this.#files.get(file);
    if (!state || size < state.offset) state = { size: 0, offset: 0, use: emptyUse(session, main), chart };
    state.chart = chart;
    this.#files.set(file, state);
    if (size === state.size) return;
    state.size = size;
    const handle = await open(file, 'r').catch(() => null);
    if (!handle) return;
    try {
      while (state.offset < size) {
        const length = Math.min(CHUNK, size - state.offset);
        const buffer = Buffer.alloc(length);
        const { bytesRead } = await handle.read(buffer, 0, length, state.offset);
        if (bytesRead === 0) break;
        const read = buffer.subarray(0, bytesRead);
        if (state.skipping) {
          // The rest of a line too long to hold (a tool result, not a reply): pass over it to its newline.
          const next = read.indexOf(0x0a);
          state.offset += next < 0 ? bytesRead : next + 1;
          if (next >= 0) state.skipping = false;
          continue;
        }
        // A newline byte never sits inside a multi-byte character, so cutting there keeps text whole.
        const end = read.lastIndexOf(0x0a);
        if (end < 0) {
          // A short tail waits for its newline; a full block without one is a line longer than the block.
          if (bytesRead < CHUNK) break;
          state.offset += bytesRead;
          state.skipping = true;
          continue;
        }
        for (const line of read.subarray(0, end).toString('utf8').split('\n')) this.#take(line, state);
        state.offset += end + 1;
      }
    } finally {
      await handle.close();
    }
  }

  #take(line: string, state: FileState): void {
    if (state.use.main && state.use.cwd === null && line.includes('"cwd"')) {
      const folder = /"cwd":("(?:[^"\\]|\\.)*")/.exec(line)?.[1];
      if (folder) {
        try {
          const cwd: unknown = JSON.parse(folder);
          if (typeof cwd === 'string' && cwd !== '') state.use.cwd = cwd;
        } catch {
          // A cut or odd string: a later line names the folder again.
        }
      }
    }
    if (!line.includes('"usage"') || !line.includes('"assistant"')) return;
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      return;
    }
    const reply = toReply(entry);
    if (!reply) return;
    take(state.use, reply.id, reply);
    if (state.chart) this.#replies.set(reply.id, reply);
  }

  /** The files' sums joined by session: a subagent's transcript counts with the session it belongs to. */
  #bySession(): Map<string, SessionTokens> {
    const joined = new Map<string, { total: SessionTokens; models: Map<string, number> }>();
    for (const { use } of this.#files.values()) {
      if (use.replies <= 0) continue;
      let entry = joined.get(use.session);
      if (!entry) {
        const total: SessionTokens = { input: 0, cacheCreation: 0, output: 0, cacheRead: 0, replies: 0, model: null, context: null, maxOutput: 0, byDay: {} };
        entry = { total, models: new Map() };
        joined.set(use.session, entry);
      }
      const { total } = entry;
      total.input += use.fresh;
      total.cacheCreation += use.cacheCreation;
      total.output += use.output;
      total.cacheRead += use.cacheRead;
      total.replies += use.replies;
      total.maxOutput = Math.max(total.maxOutput, use.maxOutput);
      if (use.main) total.context = use.context?.tokens ?? null;
      for (const [day, n] of use.byDay) if (n !== 0) total.byDay[day] = (total.byDay[day] ?? 0) + n;
      for (const [model, n] of use.byModel) entry.models.set(model, (entry.models.get(model) ?? 0) + n);
    }
    const out = new Map<string, SessionTokens>();
    for (const [session, { total, models }] of joined) {
      total.model = [...models].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
      out.set(session, total);
    }
    return out;
  }

  #foldersBySession(): Map<string, string> {
    const out = new Map<string, string>();
    for (const { use } of this.#files.values()) if (use.main && use.cwd !== null && use.replies > 0) out.set(use.session, use.cwd);
    return out;
  }

  #summary(since: number): DayTokens[] {
    const days: DayTokens[] = [];
    const byDay = new Map<string, DayTokens>();
    for (let i = 0; i < this.#days; i++) {
      const day: DayTokens = { day: localDate(startOfDay(since, i)), input: 0, output: 0, cacheRead: 0, replies: 0, byModel: {} };
      days.push(day);
      byDay.set(day.day, day);
    }
    for (const reply of this.#replies.values()) {
      const day = byDay.get(localDate(reply.at));
      if (!day) continue;
      const input = reply.fresh + reply.cacheCreation;
      day.input += input;
      day.output += reply.output;
      day.cacheRead += reply.cacheRead;
      day.replies += 1;
      day.byModel[reply.model] = (day.byModel[reply.model] ?? 0) + input + reply.output;
    }
    return days;
  }
}

function toReply(entry: unknown): (Reply & { id: string }) | null {
  if (typeof entry !== 'object' || entry === null) return null;
  const e = entry as { type?: unknown; timestamp?: unknown; message?: { id?: unknown; model?: unknown; usage?: Record<string, unknown> } };
  const usage = e.message?.usage;
  if (e.type !== 'assistant' || typeof e.message?.id !== 'string' || !usage || typeof e.message.model !== 'string') return null;
  if (e.message.model === '<synthetic>') return null;
  const at = typeof e.timestamp === 'string' ? Date.parse(e.timestamp) : NaN;
  if (Number.isNaN(at)) return null;
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  return {
    id: e.message.id,
    at,
    model: e.message.model.replace(/^claude-/, '').replace(/-\d{8}$/, ''),
    fresh: n(usage.input_tokens),
    cacheCreation: n(usage.cache_creation_input_tokens),
    output: n(usage.output_tokens),
    cacheRead: n(usage.cache_read_input_tokens),
  };
}

/**
 * Local midnight that starts the day `ts` falls on, moved by `days` calendar days. Counted on the
 * calendar, not in 24-hour steps: the day the clocks change is 23 or 25 hours long.
 */
export function startOfDay(ts: number, days = 0): number {
  const d = new Date(ts);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days).getTime();
}

export function localDate(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
