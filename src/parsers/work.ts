// What a session runs besides its own turn: subagents and background shells.
//
// Source, chosen over the others (see CHANGELOG and src/sessionWork.ts):
//   - `claude agents --json` has no field for either (recorded: pid, id, cwd, kind, startedAt, sessionId,
//     name, status, state), and the job file's `inFlight` is a bare count, background sessions only.
//   - Subagents: ~/.claude/projects/<folder>/<session id>/subagents/agent-<id>.meta.json, which Claude Code
//     writes per subagent with its type, description and, once it ends, `finished: true`; the
//     agent-<id>.jsonl beside it is its own transcript (start time, tokens).
//   - Background shells: the session's transcript. A Bash call with `run_in_background` whose result carries a
//     `backgroundTaskId` starts one; a `<task-notification>` naming its tool use id and a final status ends it.
// All of it is text the agent or its tools wrote: it is shown as data, never followed.
import { cleanText } from './clean.ts';
import { isRecord, str } from './errors.ts';

/** What is kept of text an agent wrote (src/parsers/clean.ts cuts and scrubs it where it is parsed). */
export const MAX_TYPE = 60;
export const MAX_DESCRIPTION = 200;
export const MAX_COMMAND = 300;
/** A transcript line longer than this is not parsed: no tool call or usage line of the shapes read here is that long. */
const MAX_LINE = 1024 * 1024;
/** How far past "<task-notification>" a line is looked at for the ids and the status. */
const NOTIFICATION_WINDOW = 8192;

export interface WorkAgent {
  /** The subagent's id, as in its file name (agent-<id>). */
  id: string;
  /** Its type, for example "general-purpose" or "Explore". */
  type: string;
  description: string;
  startedAt: number | null;
  /** What it has written so far ("↓" in Claude Code's own list). */
  tokens: number;
}

export interface WorkShell {
  taskId: string;
  toolUseId: string;
  /** The command as the agent wrote it (untrusted); `shortCommand` shortens it for display. */
  command: string;
  startedAt: number | null;
}

export interface SessionWork {
  agents: WorkAgent[];
  shells: WorkShell[];
}

export const NO_WORK: SessionWork = { agents: [], shells: [] };

export interface AgentMeta {
  type: string;
  description: string;
  toolUseId: string | null;
  /** True once the subagent ended; null while it runs and in versions that never write the flag. */
  finished: boolean | null;
}

/** A subagent's meta file; null when the text is not one. */
export function parseAgentMeta(text: string): AgentMeta | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(raw)) return null;
  const type = cleanText(raw.agentType, MAX_TYPE);
  if (type === '') return null;
  return {
    type,
    description: cleanText(raw.description, MAX_DESCRIPTION),
    toolUseId: str(raw.toolUseId),
    finished: raw.finished === true ? true : null,
  };
}

/** The time of the first line of a subagent's transcript, which is when it started. */
export function agentStartedAt(text: string): number | null {
  const first = text.slice(0, text.indexOf('\n') === -1 ? undefined : text.indexOf('\n'));
  try {
    const entry: unknown = JSON.parse(first);
    return isRecord(entry) ? time(entry.timestamp) : null;
  } catch {
    return null;
  }
}

/**
 * Tokens a subagent's replies wrote. One reply is logged once per content block with the same usage, so
 * each message id counts once, at its largest figure.
 */
export function outputTokens(text: string, seen: Map<string, number> = new Map()): number {
  for (const line of text.split('\n')) {
    if (line.length > MAX_LINE || !line.includes('"output_tokens"')) continue;
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isRecord(entry) || !isRecord(entry.message) || !isRecord(entry.message.usage)) continue;
    const out = entry.message.usage.output_tokens;
    const id = str(entry.message.id) ?? str(entry.uuid);
    if (typeof out !== 'number' || id === null) continue;
    seen.set(id, Math.max(seen.get(id) ?? 0, out));
  }
  let total = 0;
  for (const n of seen.values()) total += n;
  return total;
}

const NOTIFICATION = /<tool-use-id>([^<]+)<\/tool-use-id>[\s\S]*?<status>([a-z_]+)<\/status>/g;
/** Statuses after which a task no longer runs. A notification may fire again if the task is resumed. */
const ENDED = new Set(['completed', 'failed', 'killed', 'stopped', 'cancelled', 'error']);
const BACKGROUND_ID = /running in background with ID: ([A-Za-z0-9_-]+)/;

/**
 * The background shells a main transcript says are still running, folded from its lines as they are
 * written: feed it the text in order, in any chunks (a line cut at the end of a chunk is kept until the rest comes).
 */
export class ShellTracker {
  #rest = '';
  /** Bash calls with run_in_background, by tool use id, until their result says Claude Code started them. */
  #pending = new Map<string, { command: string; startedAt: number | null }>();
  #running = new Map<string, WorkShell>();
  /** Tool use ids a notification ended, so a result read after its notification does not start a shell again. */
  #ended = new Set<string>();

  get shells(): WorkShell[] {
    return [...this.#running.values()];
  }

  feed(text: string): void {
    const lines = (this.#rest + text).split('\n');
    this.#rest = lines.pop() ?? '';
    for (const line of lines) this.#line(line);
  }

  #line(line: string): void {
    const note = line.indexOf('<task-notification>');
    if (note !== -1) this.#notifications(line.slice(note, note + NOTIFICATION_WINDOW));
    if (line.length > MAX_LINE) return;
    if (!line.includes('run_in_background') && !line.includes('running in background')) return;
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      return;
    }
    if (!isRecord(entry) || entry.isSidechain === true || !isRecord(entry.message) || !Array.isArray(entry.message.content)) return;
    for (const block of entry.message.content) {
      if (!isRecord(block)) continue;
      if (block.type === 'tool_use' && block.name === 'Bash' && isRecord(block.input) && block.input.run_in_background === true) {
        const id = str(block.id);
        if (id !== null) this.#remember(id, { command: cleanText(block.input.command, MAX_COMMAND), startedAt: time(entry.timestamp) });
      } else if (block.type === 'tool_result') {
        const id = str(block.tool_use_id);
        const call = id === null ? undefined : this.#pending.get(id);
        if (id === null || !call) continue;
        this.#pending.delete(id);
        const taskId = (isRecord(entry.toolUseResult) ? str(entry.toolUseResult.backgroundTaskId) : null) ?? BACKGROUND_ID.exec(resultText(block.content))?.[1] ?? null;
        if (taskId !== null && !this.#ended.has(id)) this.#running.set(id, { taskId, toolUseId: id, ...call });
      }
    }
  }

  /** A start whose result never comes (Claude Code refused it) is not kept forever. */
  #remember(id: string, call: { command: string; startedAt: number | null }): void {
    this.#pending.set(id, call);
    if (this.#pending.size > 1000) this.#pending.delete(this.#pending.keys().next().value!);
  }

  #notifications(line: string): void {
    for (const m of line.matchAll(NOTIFICATION)) {
      if (!ENDED.has(m[2]!)) continue;
      this.#running.delete(m[1]!);
      this.#ended.add(m[1]!);
      if (this.#ended.size > 1000) this.#ended.delete(this.#ended.values().next().value!);
    }
  }
}

function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  return Array.isArray(content) ? content.map((b) => (isRecord(b) ? (str(b.text) ?? '') : '')).join(' ') : '';
}

function time(value: unknown): number | null {
  const ms = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isNaN(ms) ? null : ms;
}

/** A command on one line, at most `max` characters, for a place that is small. */
export function shortCommand(command: string, max = 60): string {
  const one = command.replace(/\s+/g, ' ').trim();
  return one.length <= max ? one : `${one.slice(0, max - 1).trimEnd()}…`;
}

/** "2 agents · 1 shell"; an empty string when nothing runs, so a place that shows it shows nothing. */
export function workWords(work: SessionWork): string {
  const parts: string[] = [];
  if (work.agents.length > 0) parts.push(`${work.agents.length} ${work.agents.length === 1 ? 'agent' : 'agents'}`);
  if (work.shells.length > 0) parts.push(`${work.shells.length} ${work.shells.length === 1 ? 'shell' : 'shells'}`);
  return parts.join(' · ');
}
