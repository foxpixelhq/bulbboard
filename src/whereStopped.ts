// "Where it stopped": one short line next to a worker that stopped (plan limit, API error, a question in its
// reply, stopped for good, or idle in the middle of its work), so the orchestrator sees in what state the
// work is before it types "continue" blind. It reads two things:
//   - the transcript tail Bulbboard already reads (TranscriptReader): the last tool and what it worked on,
//     and whether the last reply ends on a question;
//   - `git status --porcelain` of the session's own worktree, with a time limit and a short cache.
//
// git runs only in a worktree under .claude/worktrees (the folders workers work in): never in the main
// checkout of the person, and never for the orchestrator. A repo iCloud evicted can hang git; then the line
// says "worktree: unknown", and the answer is kept so the next poll does not wait for it again.
//
// What the transcript holds (a file name, a command) was written by the agent. cleanText makes it one short
// clean line and scrubs secrets; where the line goes into a session, the server wraps it in fence()
// (apiSession in state.ts).
import { safeGitEnv } from './gitSafe.ts';
import { type Runner } from './run.ts';
import { type ScrubSink, scrubFor } from './scrub.ts';
import { TIMING } from './timing.ts';
import { type ToolUse } from './transcripts.ts';

const TARGET_CHARS = 70;
const NAME_CHARS = 30;
/** How long a git answer holds. A hung or failing worktree keeps its answer ten times as long. */
export const WORKTREE_TTL_MS = 30_000;
const UNKNOWN_TTL_FACTOR = 10;
/** The grace after git's own time limit before the answer is given up on, in case the runner never returns. */
const GRACE_MS = 100;

/** Whether `cwd` is a worktree a worker works in: a folder below `<repo>/.claude/worktrees/`. */
export function isWorktreeCwd(cwd: string): boolean {
  return /\/\.claude\/worktrees\/[^/]+(?:\/|$)/.test(cwd);
}

/**
 * `text` as one short line the agent cannot dress up: secrets scrubbed first (before a cut could hide half of
 * one), white space folded, control, invisible and direction characters dropped, no backtick, cut to `max`.
 */
export function cleanText(text: string, max: number, sink?: ScrubSink, where = 'where it stopped'): string {
  const plain = scrubFor(text, where, sink)
    .replace(/\s+/g, ' ')
    .replace(/[\p{Cc}\p{Cf}]/gu, '')
    .replace(/`/g, "'")
    .trim();
  return plain.length > max ? `${plain.slice(0, max - 1).trimEnd()}…` : plain;
}

export interface WorktreeStatusOptions {
  timeoutMs?: number;
  ttlMs?: number;
  now?: () => number;
}

/** How many files `git status` lists in a worktree; null when git failed or hung ("unknown"). Cached per folder. */
export class WorktreeStatus {
  #run: Runner;
  #timeoutMs: number;
  #ttlMs: number;
  #now: () => number;
  #cache = new Map<string, { at: number; files: number | null }>();
  #pending = new Map<string, Promise<number | null>>();

  constructor(run: Runner, options: WorktreeStatusOptions = {}) {
    this.#run = run;
    this.#timeoutMs = options.timeoutMs ?? TIMING.timeout.worktreeMs;
    this.#ttlMs = options.ttlMs ?? WORKTREE_TTL_MS;
    this.#now = options.now ?? Date.now;
  }

  async read(cwd: string): Promise<number | null> {
    const hit = this.#cache.get(cwd);
    if (hit && this.#now() - hit.at < (hit.files === null ? this.#ttlMs * UNKNOWN_TTL_FACTOR : this.#ttlMs)) return hit.files;
    const running = this.#pending.get(cwd);
    if (running) return running;
    const fetched = this.#fetch(cwd)
      .then((files) => {
        this.#cache.set(cwd, { at: this.#now(), files });
        return files;
      })
      .finally(() => this.#pending.delete(cwd));
    this.#pending.set(cwd, fetched);
    return fetched;
  }

  async #fetch(cwd: string): Promise<number | null> {
    let timer: NodeJS.Timeout | undefined;
    const gaveUp = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), this.#timeoutMs + GRACE_MS);
    });
    try {
      // The repo's filter drivers are read first (src/gitSafe.ts), within the same limit.
      const done = safeGitEnv(this.#run, cwd, this.#timeoutMs)
        .then((env) => this.#run('git', ['--no-optional-locks', '-C', cwd, 'status', '--porcelain'], { timeoutMs: this.#timeoutMs, env }))
        .then((r) => (r.code === 0 && !r.timedOut && r.spawnError === null ? r.stdout.split('\n').filter((l) => l.trim() !== '').length : null));
      return await Promise.race([done, gaveUp]);
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Forget worktrees whose session is gone. */
  keepOnly(cwds: Set<string>): void {
    for (const cwd of this.#cache.keys()) if (!cwds.has(cwd)) this.#cache.delete(cwd);
  }
}

export interface WhereParts {
  tool: ToolUse | null;
  /** Files `git status` lists; null = unknown; undefined = not read (not a worktree). */
  files?: number | null;
  question: boolean;
}

/** "last tool: Edit src/x.ts · worktree: 3 uncommitted files · open question"; '' when there is nothing to say. */
export function whereLine(parts: WhereParts, sink?: ScrubSink): string {
  const out: string[] = [];
  if (parts.tool) {
    const name = cleanText(parts.tool.name, NAME_CHARS, sink);
    const target = parts.tool.target ? cleanText(parts.tool.target, TARGET_CHARS, sink) : '';
    out.push(`last tool: ${[name, target].filter(Boolean).join(' ')}`);
  }
  if (parts.files === null) out.push('worktree: unknown');
  else if (parts.files === 0) out.push('worktree: clean');
  else if (parts.files !== undefined) out.push(`worktree: ${parts.files} uncommitted file${parts.files === 1 ? '' : 's'}`);
  if (parts.question) out.push('open question');
  return out.join(' · ');
}

/** What the line needs of a session. */
export interface StoppedSession {
  kind: string;
  cwd: string;
  activity: string;
  asked: boolean;
  orchestrator: boolean;
}

/** The transcript's part of the line. */
export interface TailReading {
  lastTool?: ToolUse | null;
  openQuestion?: boolean;
}

const STOPPED = new Set(['limited', 'interrupted', 'stopped']);

export class WhereStopped {
  #status: WorktreeStatus;
  #sink: ScrubSink | undefined;
  /** The tool last scrubbed per folder: a poll that reads the same tool again must not count its secret again. */
  #scrubbed = new Map<string, string>();

  constructor(status: WorktreeStatus, sink?: ScrubSink) {
    this.#status = status;
    this.#sink = sink;
  }

  /**
   * The line for a worker that stopped, or null: a worker that works, waits on a dialog or finished with a
   * clean tree has nothing to tell. An idle one counts only with files left or a question open.
   */
  async line(session: StoppedSession, tail: TailReading): Promise<string | null> {
    if (session.orchestrator || session.kind !== 'background') return null;
    const idle = session.activity === 'idle';
    if (!STOPPED.has(session.activity) && !session.asked && !idle) return null;
    const question = tail.openQuestion === true;
    const files = isWorktreeCwd(session.cwd) ? await this.#status.read(session.cwd) : undefined;
    if (idle && !question && !(typeof files === 'number' && files > 0)) return null;
    const tool = tail.lastTool ?? null;
    const key = `${tool?.name}\0${tool?.target}`;
    const fresh = this.#scrubbed.get(session.cwd) !== key;
    this.#scrubbed.set(session.cwd, key);
    const line = whereLine({ tool, files, question }, fresh ? this.#sink : undefined);
    return line === '' ? null : line;
  }

  keepOnly(cwds: Set<string>): void {
    for (const cwd of this.#scrubbed.keys()) if (!cwds.has(cwd)) this.#scrubbed.delete(cwd);
    this.#status.keepOnly(cwds);
  }
}
