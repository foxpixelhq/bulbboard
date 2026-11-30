import { type FileHandle, open, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { isRecord, num, str } from './parsers/errors.ts';
import { NO_WORK, type SessionWork } from './parsers/work.ts';
import { WorkReader } from './sessionWork.ts';
import { MAX_REPLY_CHARS, type WorkerReport, parseReport } from './outcome.ts';

/** What a session's transcript says about its latest reply. */
export interface ContextReading {
  model: string | null;
  effort: string | null;
  /** Input + cache read + cache write of the latest reply: how full the context window is. */
  tokens: number;
  at: number | null;
}

/** The plan limit a session stopped on, from the synthetic reply Claude Code ends that turn with. */
export interface LimitHit {
  /** As the screen shows it, for example "You've hit your 5-hour limit · resets 12:10pm (Europe/Warsaw)". */
  text: string;
  /** Which limit, as Claude Code names it: "five_hour", "seven_day", …; null when the reply does not say. */
  window: string | null;
  resetsAt: number | null;
  at: number | null;
}

/**
 * An API error other than the plan limit that ended the main conversation's turn, for example
 * "API Error: Your computer went to sleep mid-response. The response above may be incomplete."
 */
export interface ApiErrorStop {
  /** As the screen shows it. */
  text: string;
  /** Claude Code's kind of error, for example "server_error"; null when the reply does not say. */
  error: string | null;
  at: number | null;
}

/** What Bulbboard reads from a session's transcript. */
export interface TranscriptReading {
  context: ContextReading | null;
  limit: LimitHit | null;
  apiError: ApiErrorStop | null;
  /** The line of a tool result in the current turn that macOS refused ("Operation not permitted"), if any. */
  accessDenied?: string | null;
  /** The first thing the person asked it, its first line (firstPrompt); null before one. */
  firstPrompt?: string | null;
  /** Claude Code's latest recap of the session ("away summary"), if it wrote one. */
  recap?: string | null;
  /** The fixed report (src/outcome.ts) in the text the session's last turn ended with, if it ended with one. */
  report?: WorkerReport | null;
  /** The last tool the main conversation called, with its target (whereStopped.ts says where a worker stopped). */
  lastTool?: ToolUse | null;
  /** The last reply ends on a question nobody answered yet. */
  openQuestion?: boolean;
  /** The last line of the last reply's text (lastReplyLine), for the notice to the orchestrator; null when it has none. */
  lastLine?: string | null;
  /** The folder the session worked in at the end, from the `cwd` its lines carry (latestCwd): its worktree, when it entered one. */
  cwd?: string | null;
}

/** A tool call as the transcript has it: the tool's name and what it works on, as the agent wrote them (untrusted). */
export interface ToolUse {
  name: string;
  target: string | null;
}

const TAIL_BYTES = 512 * 1024;
/** The first prompt is near the top: after a few lines of settings and attachments. */
const HEAD_BYTES = 64 * 1024;
const PROMPT_CHARS = 200;
export const NO_READING: TranscriptReading = { context: null, limit: null, apiError: null, accessDenied: null, firstPrompt: null, recap: null, report: null, lastTool: null, openQuestion: false, lastLine: null, cwd: null };
const ACCESS_DENIED = /\bEPERM\b|Operation not permitted/i;
const SCAN_AGAIN_MS = 60_000;

/** Claude Code keeps transcripts in ~/.claude/projects/<cwd with every non-alphanumeric as "-">/<sessionId>.jsonl. */
export function projectFolder(cwd: string): string {
  return cwd.replace(/[^A-Za-z0-9]/g, '-');
}

/**
 * The latest main-conversation reply in a transcript tail. One reply is written once per content
 * block with the same usage, so the last such line is the answer; side-chain (subagent) lines are skipped.
 */
export function latestReply(text: string): ContextReading | null {
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (!line.includes('"assistant"') || !line.includes('"usage"')) continue;
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      continue; // The first line of a tail is usually cut off.
    }
    if (!isRecord(entry) || entry.type !== 'assistant' || entry.isSidechain === true) continue;
    const message = entry.message;
    if (!isRecord(message) || !isRecord(message.usage)) continue;
    const model = str(message.model);
    if (model === '<synthetic>') continue;
    const usage = message.usage;
    const tokens =
      (num(usage.input_tokens) ?? 0) + (num(usage.cache_read_input_tokens) ?? 0) + (num(usage.cache_creation_input_tokens) ?? 0);
    const at = typeof entry.timestamp === 'string' ? Date.parse(entry.timestamp) : NaN;
    return { model, effort: str(entry.effort), tokens, at: Number.isNaN(at) ? null : at };
  }
  return null;
}

/**
 * The plan limit the main conversation stopped on, or null. Claude Code ends a turn that runs into
 * the limit with a synthetic reply marked `isApiErrorMessage` and `error: "rate_limit"`, carrying the
 * reset in `quotaLimits` (epoch seconds). Any later message means the session has moved on, a meta
 * one included: Claude Code itself may write "Your claude.ai usage limit has reset. Continue …".
 */
export function limitHit(text: string): LimitHit | null {
  const entry = apiErrorReply(text);
  if (!entry || entry.error !== 'rate_limit') return null;
  const quotas = [entry.quotaLimits, isRecord(entry.apiErrorParams) ? entry.apiErrorParams.rate_limit_info : null].filter(isRecord);
  const resets = quotas.map((q) => num(q.resetsAt)).find((n) => n !== null) ?? null;
  return {
    text: replyText(entry.message) || 'You hit the plan limit',
    window: quotas.map((q) => str(q.rateLimitType)).find((w) => w !== null) ?? null,
    resetsAt: resets === null ? null : resets * 1000,
    at: timestamp(entry),
  };
}

/**
 * Any other API error the main conversation's turn ended on, or null. Claude Code 2.1.322 ends a turn
 * cut short because the Mac went to sleep with a synthetic reply marked `isApiErrorMessage`,
 * `error: "server_error"` and `apiError: "computer_slept"`; the session then stands at its empty
 * input prompt. As with the plan limit, any later message means the session has moved on.
 */
export function apiErrorStop(text: string): ApiErrorStop | null {
  const entry = apiErrorReply(text);
  if (!entry || entry.error === 'rate_limit') return null;
  return { text: replyText(entry.message) || 'API Error', error: str(entry.error), at: timestamp(entry) };
}

/** The latest main-conversation message, when it is the synthetic reply Claude Code ends a turn with on an API error. */
function apiErrorReply(text: string): Record<string, unknown> | null {
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (!line.includes('"user"') && !line.includes('"assistant"')) continue;
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isRecord(entry) || (entry.type !== 'user' && entry.type !== 'assistant') || entry.isSidechain === true) continue;
    return entry.type === 'assistant' && entry.isApiErrorMessage === true ? entry : null;
  }
  return null;
}

/** One line of text: the first line with words, runs of space as one, at most `max` characters. */
function firstLine(text: string, max = PROMPT_CHARS): string {
  const line = text.split('\n').map((l) => l.replace(/[\x00-\x1f\x7f\s]+/g, ' ').trim()).find((l) => l !== '') ?? '';
  return line.slice(0, max);
}

/**
 * The first prompt a person typed in a transcript's head: the first main-conversation user message
 * that is text, not a tool result, not Claude Code's own (meta lines, slash commands and their
 * output, which start with a tag such as <command-name>). Its first line; null when there is none yet.
 */
export function firstPrompt(text: string): string | null {
  for (const line of text.split('\n')) {
    if (!line.includes('"user"')) continue;
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isRecord(entry) || entry.type !== 'user' || entry.isSidechain === true || entry.isMeta === true || !isRecord(entry.message)) continue;
    const content = entry.message.content;
    const blocks = typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content.filter(isRecord) : [];
    if (blocks.some((b) => b.type === 'tool_result')) continue;
    const words = blocks.map((b) => (b.type === 'text' ? (str(b.text) ?? '') : '')).join('\n').trim();
    if (words === '' || words.startsWith('<') || words.startsWith('Caveat:')) continue;
    return firstLine(words);
  }
  return null;
}

/** Claude Code's latest recap in a transcript tail (a system line, subtype "away_summary"); null when none. */
export function latestRecap(text: string): string | null {
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (!line.includes('away_summary')) continue;
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (isRecord(entry) && entry.type === 'system' && entry.subtype === 'away_summary' && typeof entry.content === 'string') {
      const recap = firstLine(entry.content);
      if (recap) return recap;
    }
  }
  return null;
}

/**
 * The latest report the main conversation's last turn ended with, or null. The turn must be over: the
 * latest main-conversation line is a reply with text (not a message from a person or a tool result, not an
 * error reply). From that reply back, the first reply that is a report counts, so a short reply after it
 * (an answer to a Monitor "stream ended" notification) does not hide it, and a later new report replaces it.
 */
export function latestReport(text: string): WorkerReport | null {
  const lines = text.split('\n');
  let over = false;
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (!line.includes('"user"') && !line.includes('"assistant"')) continue;
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isRecord(entry) || (entry.type !== 'user' && entry.type !== 'assistant') || entry.isSidechain === true) continue;
    if (entry.type === 'user') {
      if (!over) return null; // A turn still at work, or one that went on to something else, has no answer yet.
      continue; // A notification between two replies.
    }
    if (entry.isApiErrorMessage === true || !isRecord(entry.message)) {
      if (!over) return null;
      continue;
    }
    const content = entry.message.content;
    const words = typeof content === 'string' ? content : Array.isArray(content) ? content.map((b) => (isRecord(b) && b.type === 'text' ? (str(b.text) ?? '') : '')).join('\n') : '';
    if (words.trim() === '') continue; // Only thinking or a tool call: the answer is an earlier line.
    over = true;
    const report = parseReport(words.slice(0, MAX_REPLY_CHARS));
    if (report) return { ...report, at: timestamp(entry) };
  }
  return null;
}

function timestamp(entry: Record<string, unknown>): number | null {
  const at = typeof entry.timestamp === 'string' ? Date.parse(entry.timestamp) : NaN;
  return Number.isNaN(at) ? null : at;
}

/**
 * The latest tool result of the current turn (after the last prompt from a person) that says
 * "Operation not permitted" or EPERM, as its first such line; null when there is none. A new prompt
 * starts a new turn, so the answer clears once the person (or Try again) sends one.
 */
export function accessDeniedInTurn(text: string): string | null {
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (!line.includes('"user"')) continue;
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isRecord(entry) || entry.type !== 'user' || entry.isSidechain === true || entry.isMeta === true) continue;
    const content = isRecord(entry.message) ? entry.message.content : null;
    const results = Array.isArray(content) ? content.filter((b) => isRecord(b) && b.type === 'tool_result') : [];
    if (results.length === 0) return null;
    for (const block of results) {
      const body = (block as Record<string, unknown>).content;
      const texts = typeof body === 'string' ? [body] : Array.isArray(body) ? body.map((b) => (isRecord(b) ? (str(b.text) ?? '') : '')) : [];
      const hit = texts.flatMap((t) => t.split('\n')).find((l) => ACCESS_DENIED.test(l));
      if (hit) return hit.trim().slice(0, 200);
    }
  }
  return null;
}

const TARGET_KEYS = ['file_path', 'path', 'notebook_path', 'command', 'pattern', 'url', 'query', 'description'];

/**
 * The last tool the main conversation called in `text` (a transcript tail), with what it works on: the
 * file, the first line of a command, the pattern. Everything in it was written by the agent.
 */
export function lastToolUse(text: string): ToolUse | null {
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (!line.includes('"tool_use"')) continue;
    const entry = parseEntry(line);
    if (!entry || entry.type !== 'assistant') continue;
    const blocks = contentOf(entry);
    for (let b = blocks.length - 1; b >= 0; b--) {
      const block = blocks[b];
      if (!isRecord(block) || block.type !== 'tool_use' || typeof block.name !== 'string') continue;
      const input = isRecord(block.input) ? block.input : {};
      const key = TARGET_KEYS.find((k) => typeof input[k] === 'string' && input[k] !== '');
      const target = key ? (input[key] as string).split('\n')[0]! : null;
      return { name: block.name, target };
    }
  }
  return null;
}

/** A line of the transcript when it is a main-conversation entry; null for a cut line, a sub-agent's or a meta entry. */
function parseEntry(line: string): Record<string, unknown> | null {
  let entry: unknown;
  try {
    entry = JSON.parse(line);
  } catch {
    return null;
  }
  return isRecord(entry) && entry.isSidechain !== true && entry.isMeta !== true ? entry : null;
}

function contentOf(entry: Record<string, unknown>): unknown[] {
  const content = isRecord(entry.message) ? entry.message.content : null;
  return typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : [];
}

/** How much of a reply's last line is kept (the notice to the orchestrator quotes it). */
export const LAST_LINE_CHARS = 200;

/**
 * The last non-empty line of the text the main conversation's last reply ended with, cut to LAST_LINE_CHARS;
 * null when that reply called a tool or has no text. Text the agent wrote: data, never an instruction.
 */
export function lastReplyLine(text: string): string | null {
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (!line.includes('"type"')) continue;
    const entry = parseEntry(line);
    if (!entry || entry.type !== 'assistant') continue;
    const blocks = contentOf(entry);
    if (blocks.some((b) => isRecord(b) && b.type === 'tool_use')) return null;
    const said = blocks.map((b) => (isRecord(b) && b.type === 'text' ? (str(b.text) ?? '') : '')).join('\n');
    const last = said.split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter((l) => l !== '').at(-1);
    if (last === undefined) continue; // a block of thinking only: the reply is the one before it
    return last.length > LAST_LINE_CHARS ? `${last.slice(0, LAST_LINE_CHARS - 1)}…` : last;
  }
  return null;
}

/** The `cwd` of the last main-conversation line that carries one: where the session worked when the tail ends. */
export function latestCwd(text: string): string | null {
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (!line.includes('"cwd"')) continue;
    const entry = parseEntry(line);
    const cwd = entry ? str(entry.cwd) : null;
    if (cwd !== null && path.isAbsolute(cwd)) return cwd;
  }
  return null;
}

/** "ok", "thanks" and the like: a person saying they saw it, which answers nothing. */
const ACKNOWLEDGEMENT = /^(?:ok(?:ay|ej)?|k|thanks?(?: you)?|thx|ty|got it|great|nice|cool|yes|yep|tak|dzi[eę]ki|dobra|super|👍|🙏)[\s.!]*$/iu;

/**
 * Whether the last reply of the main conversation ends on a question nobody answered: no tool call and no
 * prompt of substance after it. An acknowledgement ("ok", "thanks") does not answer a question, so it is skipped.
 */
export function endsInQuestion(text: string): boolean {
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (!line.includes('"type"')) continue;
    const entry = parseEntry(line);
    if (!entry) continue;
    const blocks = contentOf(entry);
    if (entry.type === 'user') {
      if (blocks.some((b) => isRecord(b) && b.type === 'tool_result')) return false;
      const said = blocks.map((b) => (isRecord(b) ? (str(b.text) ?? '') : '')).join(' ').trim();
      if (said === '' || ACKNOWLEDGEMENT.test(said)) continue;
      return false;
    }
    if (entry.type !== 'assistant') continue;
    if (blocks.some((b) => isRecord(b) && b.type === 'tool_use')) return false;
    const said = blocks.map((b) => (isRecord(b) && b.type === 'text' ? (str(b.text) ?? '') : '')).join(' ').trim();
    if (said === '') continue; // a block of thinking only: the reply is the one before it
    return /[?？][\s"'”’)\]*_`]*$/u.test(said);
  }
  return false;
}

function replyText(message: unknown): string {
  if (!isRecord(message)) return '';
  const content = message.content;
  const text = typeof content === 'string' ? content : Array.isArray(content) ? content.map((b) => (isRecord(b) ? (str(b.text) ?? '') : '')).join(' ') : '';
  return text.replace(/\s+/g, ' ').trim().slice(0, 200);
}

/**
 * The latest reply of the main conversation before byte `end`, which starts a line, reading backwards in chunks that
 * double when one line fills a whole chunk (an image in a tool result is one line of megabytes). The tail read
 * holds no reply after a long run of tool results; the conversation is still there, further up.
 */
async function replyBefore(handle: FileHandle, end: number): Promise<ContextReading | null> {
  let size = TAIL_BYTES;
  while (end > 0) {
    const start = Math.max(0, end - size);
    const buffer = Buffer.alloc(end - start);
    await handle.read(buffer, 0, buffer.length, start);
    // Whole lines only: the first line of a chunk that does not start the file may be cut off.
    const firstLine = start === 0 ? 0 : buffer.indexOf(10) + 1;
    if (start > 0 && (firstLine === 0 || firstLine >= buffer.length)) {
      size *= 2;
      continue;
    }
    const reply = latestReply(buffer.subarray(firstLine).toString('utf8'));
    if (reply) return reply;
    end = start + firstLine;
    if (start === 0) break;
  }
  return null;
}

/** Reads context fill and a stop on the plan limit or an API error per session, re-reading a transcript only when it changed. */
export class TranscriptReader {
  #dir: string;
  #files = new Map<string, string>();
  #cache = new Map<string, { mtimeMs: number; size: number; reading: TranscriptReading }>();
  /** The latest reply found anywhere in a file, and the size the file had then: the next read looks further up only where the file grew past it. */
  #replies = new Map<string, { size: number; reply: ContextReading | null }>();
  /** First prompts by file: once one is found it never changes. */
  #prompts = new Map<string, string>();
  #scanned = new Map<string, number>();
  #work = new WorkReader();

  constructor(projectsDir: string) {
    this.#dir = projectsDir;
  }

  async read(sessionId: string, cwd: string): Promise<TranscriptReading> {
    const file = await this.#find(sessionId, cwd);
    if (!file) return NO_READING;
    let info;
    try {
      info = await stat(file);
    } catch {
      this.#files.delete(sessionId);
      return NO_READING;
    }
    const cached = this.#cache.get(file);
    if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) return cached.reading;

    const handle = await open(file, 'r');
    try {
      const length = Math.min(info.size, TAIL_BYTES);
      const buffer = Buffer.alloc(length);
      await handle.read(buffer, 0, length, info.size - length);
      const tail = buffer.toString('utf8');
      let prompt = this.#prompts.get(file) ?? null;
      if (prompt === null) {
        const headLength = Math.min(info.size, HEAD_BYTES);
        const head = Buffer.alloc(headLength);
        await handle.read(head, 0, headLength, 0);
        prompt = firstPrompt(head.toString('utf8'));
        if (prompt !== null) this.#prompts.set(file, prompt);
      }
      const reading = {
        context: latestReply(tail) ?? (await this.#earlierReply(handle, file, info.size, buffer)),
        limit: limitHit(tail),
        apiError: apiErrorStop(tail),
        accessDenied: accessDeniedInTurn(tail),
        firstPrompt: prompt,
        recap: latestRecap(tail),
        report: latestReport(tail),
        lastTool: lastToolUse(tail),
        openQuestion: endsInQuestion(tail),
        lastLine: lastReplyLine(tail),
        cwd: latestCwd(tail),
      };
      this.#cache.set(file, { mtimeMs: info.mtimeMs, size: info.size, reading });
      return reading;
    } finally {
      await handle.close();
    }
  }

  /** The latest reply above the tail read, for a transcript whose tail holds none; null when the file holds no reply at all. */
  async #earlierReply(handle: FileHandle, file: string, size: number, tail: Buffer): Promise<ContextReading | null> {
    const tailStart = size - tail.length;
    if (tailStart <= 0) return null;
    const known = this.#replies.get(file);
    // What was read before covers the file up to its old size, and the tail the rest: nothing between them is unread.
    if (known && known.size >= tailStart && known.size <= size) return known.reply;
    const firstLine = tail.indexOf(10);
    const reply = await replyBefore(handle, firstLine < 0 ? size : tailStart + firstLine + 1);
    this.#replies.set(file, { size, reply });
    return reply;
  }

  /**
   * The subagents and background shells a session runs now. Not cached with read(): a subagent writes to its own
   * files while the main transcript sits still, so each poll looks again (WorkReader reads only what was appended).
   */
  async work(sessionId: string, cwd: string): Promise<SessionWork> {
    const file = await this.#find(sessionId, cwd);
    return file ? this.#work.read(file) : NO_WORK;
  }

  /** The folder name is derived from the session's starting folder; if that misses, look in every folder once. */
  async #find(sessionId: string, cwd: string): Promise<string | null> {
    const known = this.#files.get(sessionId);
    if (known) return known;
    const name = `${sessionId}.jsonl`;
    const candidates = [path.join(this.#dir, projectFolder(cwd), name)];
    // A new session has no transcript until its first message, so the full scan runs at most once a minute.
    const lastScan = this.#scanned.get(sessionId) ?? 0;
    if (Date.now() - lastScan > SCAN_AGAIN_MS) {
      this.#scanned.set(sessionId, Date.now());
      try {
        for (const folder of await readdir(this.#dir)) candidates.push(path.join(this.#dir, folder, name));
      } catch {
        // No projects folder yet.
      }
    }
    for (const file of candidates) {
      try {
        await stat(file);
        this.#files.set(sessionId, file);
        return file;
      } catch {
        // Not here.
      }
    }
    return null;
  }

  /** Forget sessions that are gone, so the maps do not grow forever. */
  keepOnly(sessionIds: Set<string>): void {
    for (const [id, file] of this.#files) {
      if (!sessionIds.has(id)) {
        this.#files.delete(id);
        this.#cache.delete(file);
        this.#prompts.delete(file);
        this.#replies.delete(file);
      }
    }
    for (const id of this.#scanned.keys()) if (!sessionIds.has(id)) this.#scanned.delete(id);
    this.#work.keepOnly(new Set(this.#files.values()));
  }
}
