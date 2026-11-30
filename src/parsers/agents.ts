import { ParseError, isRecord, num, str } from './errors.ts';

const COMMAND = 'claude agents --json';

/** The `waitingFor` Bulbboard gives a session that stands on a startup dialog; Claude Code's --json names none. */
export const STARTUP_DIALOG = 'startup dialog';

export type SessionKind = 'interactive' | 'background' | 'unknown';

/**
 * Normalised activity. `Session.status` and `Session.state` keep the raw values the CLI printed.
 * "limited" and "interrupted" never come from `claude agents`: Bulbboard sets them when the
 * transcript shows the session's turn ended on the plan limit or on another API error, such as the
 * Mac going to sleep mid-response (see `sessionView` in state.ts).
 */
export type Activity = 'busy' | 'idle' | 'waiting' | 'limited' | 'interrupted' | 'stopped' | 'unknown';

export interface Session {
  sessionId: string;
  /** Short id of a background session, the one `claude attach`, `logs` and `stop` take. */
  id: string | null;
  name: string | null;
  cwd: string;
  kind: SessionKind;
  /** Display value: `status`, else `state`, else "unknown". */
  status: string;
  /** Background sessions only, for example "done" or "blocked". */
  state: string | null;
  /**
   * What an open dialog asks for, for example "permission prompt" or "dialog open". Claude Code sets
   * it only next to status "waiting"; null otherwise.
   */
  waitingFor: string | null;
  activity: Activity;
  /** False for a background session that is stopped or finished (listed by --all, no process). */
  live: boolean;
  pid: number | null;
  startedAt: number | null;
}

export interface AgentsResult {
  sessions: Session[];
  /** Entries without a sessionId or cwd. They cannot be placed on a repo. */
  skipped: number;
}

// Values not listed here stay visible as their raw text with activity "unknown".
const ACTIVITY: Record<string, Activity> = {
  busy: 'busy',
  running: 'busy',
  working: 'busy',
  idle: 'idle',
  ready: 'idle',
  done: 'idle',
  blocked: 'waiting',
  waiting: 'waiting',
  needs_input: 'waiting',
  awaiting_permission: 'waiting',
  stopped: 'stopped',
  completed: 'stopped',
  exited: 'stopped',
  failed: 'stopped',
};

// State wins when it says waiting. Claude Code (2.1.316 to 2.1.326) reports state "blocked" with
// status "idle" and no `waitingFor` while a session waits at its input field: for its first task,
// after a reply that asks a question in its text, or after an API error such as the plan limit.
// A dialog or permission prompt open on the screen is status "waiting" with `waitingFor` (recorded on
// 2.1.322, seen again on 2.1.326 for a permission prompt opened by an ask rule in auto mode). Both are
// activity "waiting"; sessionView in state.ts tells them apart (`asked`, `fresh`, limited, interrupted).
const WAITING_STATES = new Set(['blocked', 'waiting', 'needs_input', 'awaiting_permission']);
/**
 * Statuses and states that name a dialog themselves. Claude Code (up to 2.1.326) was seen only with
 * "waiting" (status) for one; the others are kept as a dialog in case.
 */
const DIALOG_WORDS = new Set(['waiting', 'needs_input', 'awaiting_permission']);

/**
 * Whether `claude agents` reports a dialog or permission prompt open: a status or a state that names
 * one (in any case), or a `waitingFor`. Such a session waits on a person, whatever its transcript
 * holds: it is never at its free input field, so it is never sent text.
 */
export function dialogOpen(s: Pick<Session, 'status' | 'state' | 'waitingFor'>): boolean {
  return s.waitingFor !== null || DIALOG_WORDS.has(s.status.toLowerCase()) || (s.state !== null && DIALOG_WORDS.has(s.state.toLowerCase()));
}

/**
 * What each `waitingFor` value means, in words for a person. The values are the ones the Claude Code docs
 * list (https://code.claude.com/docs/en/agent-view#list-sessions-as-json, read 2026-11-24): `permission
 * prompt` for an approval, `input needed` for a question from Claude or an MCP server's input request,
 * `sandbox request`, `worker request`, `dialog open`. A value not listed (a newer Claude Code) is shown as printed.
 */
const WAITING_FOR_TEXT: Record<string, string> = {
  'permission prompt': 'permission prompt',
  'input needed': 'a question or an input request from an MCP server',
  'sandbox request': 'a sandbox decision',
  'dialog open': 'a dialog',
  // Not from Claude Code's --json: Bulbboard's name for a session whose job file asks for a person at its startup screen (startupDialog in macAccess.ts).
  [STARTUP_DIALOG]: 'a startup dialog (for example an MCP server to approve)',
};

/** `waitingFor` in words for a person; "a dialog" when Claude Code named nothing. */
export function waitingForText(waitingFor: string | null): string {
  return waitingFor === null ? 'a dialog' : (WAITING_FOR_TEXT[waitingFor] ?? waitingFor);
}

const WORKTREE_FOLDER = /\/\.claude\/worktrees\/[^/]+(?:\/|$)/;

/**
 * The folder a session worked in. `claude agents --json` lists a live session started with `-w` in its worktree, and
 * the same session once stopped (--all) in the folder it was started from (Claude Code 2.1.331), though its work
 * and its files are in the worktree. Its transcript's last `cwd` (`seen`) names the worktree; a stopped session
 * with one is placed there. Any other session keeps the folder `claude agents` lists.
 */
export function workedIn(s: Pick<Session, 'cwd' | 'kind' | 'live'>, seen: string | null): string {
  return s.kind === 'background' && !s.live && seen !== null && seen !== s.cwd && WORKTREE_FOLDER.test(seen) ? seen.replace(/\/+$/, '') : s.cwd;
}

export function parseAgents(stdout: string): AgentsResult {
  let raw: unknown;
  try {
    raw = JSON.parse(stdout);
  } catch {
    throw new ParseError(COMMAND, 'output is not JSON');
  }
  if (!Array.isArray(raw)) throw new ParseError(COMMAND, 'expected a JSON array');

  const sessions: Session[] = [];
  let skipped = 0;
  for (const item of raw) {
    if (!isRecord(item) || typeof item.sessionId !== 'string' || typeof item.cwd !== 'string') {
      skipped++;
      continue;
    }
    const kind: SessionKind = item.kind === 'interactive' || item.kind === 'background' ? item.kind : 'unknown';
    const pid = num(item.pid);
    const state = str(item.state);
    const status = str(item.status) ?? state ?? 'unknown';
    const live = kind !== 'background' || pid !== null;
    sessions.push({
      sessionId: item.sessionId,
      id: str(item.id),
      name: str(item.name),
      cwd: item.cwd,
      kind,
      status,
      state,
      waitingFor: str(item.waitingFor),
      activity: activityOf(status, state, live),
      live,
      pid,
      startedAt: num(item.startedAt),
    });
  }
  return { sessions, skipped };
}

function activityOf(status: string, state: string | null, live: boolean): Activity {
  if (!live) return 'stopped';
  if (state && WAITING_STATES.has(state.toLowerCase())) return 'waiting';
  return ACTIVITY[status.toLowerCase()] ?? (state ? ACTIVITY[state.toLowerCase()] : undefined) ?? 'unknown';
}
