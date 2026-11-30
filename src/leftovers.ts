// Processes a Claude Code session left running after it ended: test servers, watch loops, scripts in its
// ~/.claude/jobs/<id>/tmp folder, test runners, with their node and Chrome children. A session's Bash tool
// runs each command in a shell of its own (`zsh -c source <shell snapshot> ... eval '<command>'`), a child
// of the session's claude process; a command sent to the background, or one that ignores the end of its
// session, runs on once that process is gone, under pid 1. Nothing ends it: not Claude Code, not the
// person, who does not see it.
//
// Bulbboard ends them itself, in two places. When it stops or replaces a session (stop, stop all, remove,
// model switch, restart, take over), it reads the session's process tree first and, once the claude
// process ended, ends whatever of that tree still runs (afterStop). On server start and every few
// minutes it ends the trees under pid 1 that trace to a session no longer alive (sweep): by the session's
// job folder in the command line, CLAUDE_JOB_DIR or CLAUDE_CODE_SESSION_ID in the environment, a
// bulbboard heavy-run by its two marks (heavyRunOf), or a Bash tool shell whose session's claude process is gone. Which processes may be ended is decided here only,
// by pure functions (planSweep, leftAfterStop); the guards are listed at `Never`.
//
// Every trace names this Claude Code folder (claudeDir): a job folder or shell snapshot in it, or a session
// id it has (knownSessions). The process table is the whole Mac's, and a Bulbboard with another home (each
// one a test starts, with a made-up session list) once ended what the real sessions ran: the release gate's
// test run lost a process it had left under pid 1 for 300 ms, because its session id was on no list there.
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { isRecord, num, str } from './parsers/errors.ts';
import { type Proc, isClaudeCommand } from './outlived.ts';
import type { Runner } from './run.ts';
import { type ScrubSink, scrubFor } from './scrub.ts';
import { serial } from './serial.ts';
import { type Write, writeAtomically } from './store.ts';

/** How long a process gets after SIGTERM before SIGKILL. */
export const GRACE_MS = 5_000;
/** The check for processes of ended sessions runs on server start, then this long after each run. */
export const CHECK_EVERY_MS = 5 * 60_000;
/** How long afterStop waits for a stopped session's claude process to end before it gives up. */
export const STOP_WAIT_MS = 30_000;
/** Clean-ups kept in the log, newest first. */
export const KEEP_ENTRIES = 50;
/** At most this many environments read per check: a Mac with more candidates is read in part. */
const MAX_ENV_READS = 400;
/** How often a wait (for a stopped claude process, through the grace) looks again. */
const WAIT_STEP_MS = 250;
/** How long after SIGKILL a process gets to be gone before it counts as still running. */
const KILL_SETTLE_MS = 500;
/** A command is kept in the log up to this many characters. */
const COMMAND_CHARS = 200;
/** Shell snapshots whose session is remembered; the oldest are forgotten first. */
const MAX_SNAPSHOT_OWNERS = 500;
/** Clean-ups Health shows, newest first. */
const SHOWN_ENTRIES = 20;

/** Short ids as `claude agents` prints them and as ~/.claude/jobs names its folders. */
const JOB_ID = '[A-Za-z0-9]{4,32}';

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A claude process: the CLI by path or name, or Claude Code run by node from its package folder. */
export function isClaude(command: string): boolean {
  return isClaudeCommand(command) || /\/@anthropic-ai\/claude-code\//.test(command);
}

/** What ties a process to a Claude Code session. */
export interface Trace {
  /** Short ids of the sessions whose ~/.claude/jobs/<id> folder is in the command line or CLAUDE_JOB_DIR. */
  jobIds: string[];
  /** CLAUDE_CODE_SESSION_ID in the environment. */
  sessionIds: string[];
  /**
   * The shell snapshot a Bash tool shell sources (`zsh -c source <claudeDir>/shell-snapshots/<file> ...`),
   * as the file's name. Claude Code makes one per claude process and runs every such shell as that
   * process's own child.
   */
  snapshot: string | null;
  /**
   * The session of a `bulbboard heavy-run` (src/heavyRun.ts), known by both its marks together: `/bin/bulbboard.mjs
   * heavy-run --session=<id>` in its command line and BULBBOARD_HEAVY_RUN=<id> in its environment, the same id
   * in both (docs/cli.md, Heavy runs). Never by the command line alone.
   */
  heavyRun: string | null;
}

const NO_TRACE: Trace = { jobIds: [], sessionIds: [], snapshot: null, heavyRun: null };

/** Whether a trace names anything. */
const traced = (t: Trace) => t.jobIds.length > 0 || t.sessionIds.length > 0 || t.snapshot !== null || t.heavyRun !== null;

/** The session id of a heavy-run waiter or holder, when its command line and its environment both name the same one. */
export function heavyRunOf(command: string, env: string | null): string | null {
  if (!env) return null;
  const argv = /\/bin\/bulbboard\.mjs heavy-run --session=([0-9A-Za-z-]{8,64})(?= )/.exec(command);
  const mark = /(?:^|\s)BULBBOARD_HEAVY_RUN=([0-9A-Za-z-]{8,64})(?=\s|$)/.exec(env);
  return argv && mark && argv[1] === mark[1] ? argv[1]! : null;
}

/**
 * What ties a process to a session, from its command line and, when it could be read, its environment
 * (`env`: the text `ps -E` prints after the command). Only paths under `claudeDir` count.
 */
export function traceOf(command: string, env: string | null, claudeDir: string): Trace {
  const dir = escape(claudeDir);
  const jobIds = new Set<string>();
  for (const m of command.matchAll(new RegExp(`${dir}/jobs/(${JOB_ID})(?=[/\\s'"]|$)`, 'g'))) jobIds.add(m[1]!);
  const sessionIds = new Set<string>();
  if (env) {
    for (const m of env.matchAll(new RegExp(`(?:^|\\s)CLAUDE_JOB_DIR=${dir}/jobs/(${JOB_ID})/?(?=\\s|$)`, 'g'))) jobIds.add(m[1]!);
    for (const m of env.matchAll(/(?:^|\s)CLAUDE_CODE_SESSION_ID=([0-9A-Za-z-]{8,64})(?=\s|$)/g)) sessionIds.add(m[1]!);
  }
  const shell = new RegExp(`^(?:\\S*/)?(?:zsh|bash|sh)\\s+-c\\s+source\\s+${dir}/shell-snapshots/(snapshot-[\\w.-]+\\.sh)(?=\\s)`).exec(command);
  return { jobIds: [...jobIds], sessionIds: [...sessionIds], snapshot: shell?.[1] ?? null, heavyRun: heavyRunOf(command, env) };
}

/** The sessions alive now: by short id and by session id. */
export interface LiveSessions {
  jobIds: Set<string>;
  sessionIds: Set<string>;
}

/** The session a shell snapshot belongs to, as seen while its claude process ran. */
export interface SnapshotOwner {
  jobId: string | null;
  sessionId: string | null;
}

/** Only this user's processes are signalled, never Bulbboard (`selfPid`). */
export interface Guard {
  uid: number;
  selfPid: number;
}

/** The session a clean-up ended processes of, as far as it is known. */
export interface DeadSession {
  jobId: string | null;
  sessionId: string | null;
  /** The shell snapshot of a Bash tool shell whose session is not known otherwise. */
  snapshot: string | null;
}

/** A tree of processes to end: its root (under pid 1) first, then the rest, parents before children. */
export interface Target {
  root: number;
  procs: Proc[];
  session: DeadSession;
  /** How it was traced to that session, in words. */
  why: string;
}

/** A tree under pid 1 traced to a session but left alone, and why. */
export interface Spared {
  root: number;
  why: string;
}

/** Children by parent pid. */
function childrenIndex(procs: Map<number, Proc>): Map<number, Proc[]> {
  const index = new Map<number, Proc[]>();
  for (const p of procs.values()) {
    if (p.pid === p.ppid) continue;
    const list = index.get(p.ppid) ?? [];
    list.push(p);
    index.set(p.ppid, list);
  }
  return index;
}

/** `pid` and everything under it, parents before children. Cycles in a broken table are cut. */
function subtree(pid: number, procs: Map<number, Proc>, index: Map<number, Proc[]>): Proc[] {
  const root = procs.get(pid);
  if (!root) return [];
  const out: Proc[] = [root];
  const seen = new Set([pid]);
  for (let i = 0; i < out.length; i++) {
    for (const child of index.get(out[i]!.pid) ?? []) {
      if (seen.has(child.pid)) continue;
      seen.add(child.pid);
      out.push(child);
    }
  }
  return out;
}

/** Everything under `pid`, without it. */
export function descendants(pid: number, procs: Map<number, Proc>): Proc[] {
  return subtree(pid, procs, childrenIndex(procs)).slice(1);
}

/**
 * Bulbboard, what runs above it and what runs under it: none of it is ever signalled. A server started
 * from a session's shell sits under that shell; ending the shell could end the server.
 */
function bulbboardItself(selfPid: number, procs: Map<number, Proc>, index: Map<number, Proc[]>): Set<number> {
  const out = new Set<number>([selfPid]);
  for (let p = procs.get(selfPid); p && p.ppid > 1 && !out.has(p.ppid); p = procs.get(p.ppid)) out.add(p.ppid);
  for (const d of subtree(selfPid, procs, index)) out.add(d.pid);
  return out;
}

/** Shell snapshots in use by a Bash tool shell whose parent is a claude process that still runs. */
function snapshotsInUse(procs: Map<number, Proc>, claudeDir: string): Set<string> {
  const used = new Set<string>();
  for (const p of procs.values()) {
    const snapshot = traceOf(p.command, null, claudeDir).snapshot;
    const parent = procs.get(p.ppid);
    if (snapshot && parent && isClaude(parent.command)) used.add(snapshot);
  }
  return used;
}

/** Why a trace points at a live session, or null when nothing in it does. */
function liveIn(t: Trace, live: LiveSessions, used: Set<string>, owners: Map<string, SnapshotOwner>): string | null {
  if (t.heavyRun && live.sessionIds.has(t.heavyRun)) return `the session of heavy-run ${t.heavyRun.slice(0, 8)} is alive`;
  const job = t.jobIds.find((id) => live.jobIds.has(id));
  if (job) return `session ${job} is alive`;
  const sid = t.sessionIds.find((id) => live.sessionIds.has(id));
  if (sid) return `session ${sid.slice(0, 8)} is alive`;
  if (t.snapshot) {
    if (used.has(t.snapshot)) return `the claude process of shell snapshot ${t.snapshot} still runs`;
    const owner = owners.get(t.snapshot);
    if (owner?.jobId && live.jobIds.has(owner.jobId)) return `session ${owner.jobId} is alive`;
    if (owner?.sessionId && live.sessionIds.has(owner.sessionId)) return `session ${owner.sessionId.slice(0, 8)} is alive`;
  }
  return null;
}

/** How a dead trace was found, in words, and the session it names. */
function deadSession(t: Trace, env: boolean, owners: Map<string, SnapshotOwner>): { session: DeadSession; why: string } {
  const owner = t.snapshot ? owners.get(t.snapshot) : undefined;
  const jobId = t.jobIds[0] ?? owner?.jobId ?? null;
  const sessionId = t.heavyRun ?? t.sessionIds[0] ?? owner?.sessionId ?? null;
  const why = t.heavyRun
    ? `a bulbboard heavy-run of ended session ${t.heavyRun.slice(0, 8)} (its arguments and environment both name it)`
    : t.jobIds.length
    ? env
      ? `its environment names the job folder of ended session ${t.jobIds[0]}`
      : `its command line names the job folder of ended session ${t.jobIds[0]}`
    : t.sessionIds.length
      ? `its environment names ended session ${t.sessionIds[0]!.slice(0, 8)}`
      : `a Bash tool shell whose session's claude process ended (shell snapshot ${t.snapshot})`;
  return { session: { jobId, sessionId, snapshot: t.snapshot }, why };
}

export interface SweepInput {
  procs: Map<number, Proc>;
  /** The environment text of processes whose environment could be read, by pid. */
  env: Map<number, string>;
  live: LiveSessions;
  /** Shell snapshots and the sessions they belonged to, as seen while those ran. */
  owners: Map<string, SnapshotOwner>;
  /**
   * The session ids this Claude Code folder has (knownSessions). A session id in an environment, or a
   * heavy-run's, is a trace only when it is here: another folder's session is not this one to end.
   */
  known: ReadonlySet<string>;
  guard: Guard;
  claudeDir: string;
}

/** `t` without the session ids `known` lacks: another Claude Code folder's sessions trace to nothing here. */
const ownTrace = (t: Trace, known: ReadonlySet<string>): Trace => ({
  ...t,
  sessionIds: t.sessionIds.filter((id) => known.has(id)),
  heavyRun: t.heavyRun !== null && known.has(t.heavyRun) ? t.heavyRun : null,
});

/**
 * Of the session ids `named`, the ones with a transcript in `claudeDir` (`projects/<folder>/<id>.jsonl`,
 * which Claude Code writes for every session). Unreadable folders are skipped: an id not found is no trace.
 */
export async function withTranscript(claudeDir: string, named: Iterable<string>): Promise<Set<string>> {
  const wanted = new Set(named);
  const found = new Set<string>();
  if (wanted.size === 0) return found;
  const projects = path.join(claudeDir, 'projects');
  let folders: string[];
  try {
    folders = await readdir(projects);
  } catch {
    return found;
  }
  for (const folder of folders) {
    let names: string[];
    try {
      names = await readdir(path.join(projects, folder));
    } catch {
      continue;
    }
    for (const name of names) if (name.endsWith('.jsonl') && wanted.has(name.slice(0, -'.jsonl'.length))) found.add(name.slice(0, -'.jsonl'.length));
    if (found.size === wanted.size) break;
  }
  return found;
}

/**
 * The session ids of `claudeDir` among those the environments `env` name (CLAUDE_CODE_SESSION_ID, a
 * heavy-run's): each one on the session list (live or not), in a session file, behind a shell snapshot seen
 * while it ran, or with a transcript in the folder. Only the rest is looked up on disk.
 */
export async function knownSessions(claudeDir: string, procs: Map<number, Proc>, env: Map<number, string>, seen: Iterable<string>): Promise<Set<string>> {
  const known = new Set(seen);
  const named = new Set<string>();
  for (const [pid, text] of env) {
    const t = traceOf(procs.get(pid)?.command ?? '', text, claudeDir);
    for (const id of [...t.sessionIds, ...(t.heavyRun ? [t.heavyRun] : [])]) if (!known.has(id)) named.add(id);
  }
  for (const id of await withTranscript(claudeDir, named)) known.add(id);
  return known;
}

/**
 * The trees under pid 1 to end because they trace to a session no longer alive, and the ones traced to a
 * session but spared, with why. Never:
 * - a process of another user, a claude process (Claude Code's background service and its pty hosts
 *   among them), or a tree with either in it;
 * - Bulbboard, what runs above it or under it, or a tree with any of them;
 * - a tree with any process traced to a live session (by job folder, session id, or a shell snapshot
 *   whose claude process still runs or whose session is alive), the orchestrator included;
 * - a process traced to nothing.
 * A root's trace is its own: a process somewhere in a tree never makes the tree's root a target.
 */
export function planSweep(input: SweepInput): { targets: Target[]; spared: Spared[] } {
  const { procs, env, live, owners, known, guard, claudeDir } = input;
  const index = childrenIndex(procs);
  const itself = bulbboardItself(guard.selfPid, procs, index);
  const used = snapshotsInUse(procs, claudeDir);
  const targets: Target[] = [];
  const spared: Spared[] = [];
  for (const root of procs.values()) {
    if (root.ppid !== 1 || root.pid <= 1 || root.uid !== guard.uid || isClaude(root.command)) continue;
    const trace = ownTrace(traceOf(root.command, env.get(root.pid) ?? null, claudeDir), known);
    if (!traced(trace)) continue;
    const tree = subtree(root.pid, procs, index);
    const why = ((): string | null => {
      const own = liveIn(trace, live, used, owners);
      if (own) return own;
      for (const p of tree) {
        if (p.uid !== guard.uid) return `process ${p.pid} under it belongs to another user`;
        if (isClaude(p.command)) return `claude process ${p.pid} runs under it`;
        if (itself.has(p.pid)) return `Bulbboard (process ${guard.selfPid}) runs in it`;
        if (p === root) continue;
        const inner = liveIn(traceOf(p.command, env.get(p.pid) ?? null, claudeDir), live, used, owners);
        if (inner) return `process ${p.pid} under it belongs to a live session: ${inner}`;
      }
      return null;
    })();
    if (why) {
      spared.push({ root: root.pid, why });
      continue;
    }
    const fromCommand = traceOf(root.command, null, claudeDir);
    targets.push({ root: root.pid, procs: tree, ...deadSession(traced(fromCommand) ? fromCommand : trace, !traced(fromCommand), owners) });
  }
  return { targets, spared };
}

/**
 * The pids whose environment a sweep reads: every process of this user under pid 1 that is not claude,
 * and everything under it. Apps (a .app bundle) and system programs are left out: macOS starts them with
 * launchd's environment, and they would only make the reading large.
 */
export function envWanted(procs: Map<number, Proc>, guard: Guard): number[] {
  const index = childrenIndex(procs);
  const system = /^(?:\/System\/|\/usr\/libexec\/|\/usr\/sbin\/|\/sbin\/|\/Library\/|\/Applications\/)|\.app\/Contents\//;
  const out: number[] = [];
  for (const root of procs.values()) {
    if (root.ppid !== 1 || root.uid !== guard.uid || isClaude(root.command) || system.test(root.command)) continue;
    for (const p of subtree(root.pid, procs, index)) if (!system.test(p.command)) out.push(p.pid);
  }
  return out.slice(0, MAX_ENV_READS);
}

/**
 * The shell snapshots of Bash tool shells under live claude processes, with the session each process
 * runs (`sessionOfPid`), so a shell left behind later can be named and, while its session lives on in
 * another process, spared.
 */
export function snapshotOwners(procs: Map<number, Proc>, claudeDir: string, sessionOfPid: (pid: number) => SnapshotOwner | null): Map<string, SnapshotOwner> {
  const out = new Map<string, SnapshotOwner>();
  for (const p of procs.values()) {
    const snapshot = traceOf(p.command, null, claudeDir).snapshot;
    const parent = procs.get(p.ppid);
    if (!snapshot || !parent || !isClaude(parent.command)) continue;
    const owner = sessionOfPid(parent.pid);
    if (owner) out.set(snapshot, owner);
  }
  return out;
}

/** A session's process tree as read right before Bulbboard stopped or replaced it. */
export interface Recorded {
  /** The session's claude process. */
  pid: number;
  startedAt: number;
  /** Everything that ran under it then. */
  tree: Proc[];
}

/** The tree under a session's claude process `pid`, from a table read right before it is stopped. */
export function recordTree(pid: number, procs: Map<number, Proc>): Recorded | null {
  const proc = procs.get(pid);
  if (!proc) return null;
  return { pid, startedAt: proc.startedAt, tree: descendants(pid, procs) };
}

/**
 * What of a stopped session's recorded tree still runs once its claude process ended, with whatever runs
 * under those now: each the same process as recorded (pid, owner and start time), never claude, never
 * Bulbboard or what runs above or under it, never another user's. Empty while the
 * claude process still runs (the session is not stopped) or when the table could not be read.
 */
export function leftAfterStop(recorded: Recorded, procs: Map<number, Proc>, guard: Guard): Proc[] {
  if (procs.size === 0) return [];
  const session = procs.get(recorded.pid);
  if (session && session.startedAt === recorded.startedAt) return [];
  const index = childrenIndex(procs);
  const itself = bulbboardItself(guard.selfPid, procs, index);
  const ok = (p: Proc) => p.pid > 1 && p.uid === guard.uid && !isClaude(p.command) && !itself.has(p.pid);
  const out = new Map<number, Proc>();
  for (const was of recorded.tree) {
    const now = procs.get(was.pid);
    if (!now || now.startedAt !== was.startedAt || now.uid !== was.uid || !ok(now) || out.has(now.pid)) continue;
    for (const p of subtree(now.pid, procs, index)) if (ok(p)) out.set(p.pid, p);
  }
  return [...out.values()];
}

/** The text `ps -E` prints after each command (the environment), by pid. */
export function parseEnvTable(stdout: string, procs: Map<number, Proc>): Map<number, string> {
  const out = new Map<number, string>();
  for (const line of stdout.split('\n')) {
    const m = /^\s*(\d+)\s(.*)$/.exec(line);
    if (!m) continue;
    const pid = Number(m[1]);
    const rest = m[2]!.trimStart();
    const command = procs.get(pid)?.command;
    out.set(pid, command && rest.startsWith(command) ? rest.slice(command.length) : rest);
  }
  return out;
}

/**
 * The environments of `pids` (macOS `ps -E`). macOS shows no environment for its own programs (zsh, sh,
 * lockf): those are traced by their command line or their children. Best effort: empty when unreadable.
 */
export async function readEnvs(run: Runner, pids: number[], procs: Map<number, Proc>, timeoutMs: number): Promise<Map<number, string>> {
  if (pids.length === 0) return new Map();
  const out = await run('ps', ['-E', '-ww', '-o', 'pid=,command=', '-p', pids.join(',')], { timeoutMs, env: { LC_ALL: 'C' } }).catch(() => null);
  // ps exits 1 when one of the pids ended meanwhile; what it printed still holds.
  return out && out.stdout ? parseEnvTable(out.stdout, procs) : new Map();
}

/**
 * The sessions Claude Code's ~/.claude/sessions/<pid>.json files give for claude processes that run now:
 * by pid, with their short id (jobId) and session id. Unreadable files are skipped.
 */
export async function sessionFiles(claudeDir: string, procs: Map<number, Proc>): Promise<Map<number, SnapshotOwner>> {
  const out = new Map<number, SnapshotOwner>();
  const dir = path.join(claudeDir, 'sessions');
  const names = await readdir(dir).catch(() => [] as string[]);
  await Promise.all(
    names.map(async (name) => {
      const m = /^(\d+)\.json$/.exec(name);
      if (!m) return;
      const pid = Number(m[1]);
      const proc = procs.get(pid);
      if (!proc || !isClaude(proc.command)) return;
      try {
        const data = JSON.parse(await readFile(path.join(dir, name), 'utf8')) as unknown;
        if (!isRecord(data) || data.pid !== pid) return;
        out.set(pid, { jobId: str(data.jobId), sessionId: str(data.sessionId) });
      } catch {
        // Being written or removed: the next check reads it.
      }
    }),
  );
  return out;
}

/** A session as the list shows it: what tells it alive, and its name for the log. */
export interface ListedSession {
  id: string | null;
  sessionId: string;
  name: string | null;
  live: boolean;
  pid: number | null;
}

/** Why Bulbboard itself ended a session: stop, stop all, remove; or model switch, restart, take over. */
export type StopReason = 'stopped' | 'replaced';

/** Why processes were ended: their session was stopped or replaced here, or had ended before. */
export type LeftoverReason = StopReason | 'ended';

/** What found the processes of a session that had ended: the check on start, a later one, or a wake of it. */
export type Trigger = 'start' | 'check' | 'wake';

/** One clean-up, as the log keeps it and Health shows it. */
export interface LeftoverEntry {
  at: number;
  reason: LeftoverReason;
  /** For `ended`: what found them. */
  trigger: Trigger | null;
  session: DeadSession & { name: string | null };
  /** How the processes were traced to the session, in words. */
  why: string;
  /** Each process signalled, with its command (home as ~, shortened). */
  ended: Array<{ pid: number; command: string }>;
  /** The ones that needed SIGKILL after the grace. */
  killed: number[];
  /** The ones still running after SIGKILL, or that could not be signalled. */
  survived: number[];
}

export interface LeftoversView {
  everyMs: number;
  graceMs: number;
  /** The latest clean-ups, newest first. */
  entries: LeftoverEntry[];
  /** When the last check ran, and how many trees it ended; null before the first. */
  lastCheck: { at: number; ended: number } | null;
  error: string | null;
}

export type Signal = 'SIGTERM' | 'SIGKILL';

export interface ReaperDeps {
  /** The process table, read now; null where it cannot be read (not macOS). */
  snapshot: () => Promise<{ procs: Map<number, Proc> } | null>;
  /** The environments of these pids (readEnvs). */
  envOf: (pids: number[], procs: Map<number, Proc>) => Promise<Map<number, string>>;
  /** The session list as last read; null before the first read, and then nothing is checked. */
  sessions: () => ListedSession[] | null;
  signal: (pid: number, signal: Signal) => void;
  alive: (pid: number) => boolean;
  uid: number;
  selfPid: number;
  claudeDir: string;
  home: string;
  stateFile: string;
  write?: Write;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  graceMs?: number;
  everyMs?: number;
  stopWaitMs?: number;
  log?: (line: string) => void;
  /** Told what scrub() took out of the commands kept in the log (the Redactions ledger). */
  onScrub?: ScrubSink;
}

interface Saved {
  entries: LeftoverEntry[];
  lastCheck: { at: number; ended: number } | null;
}

const REASONS: readonly LeftoverReason[] = ['stopped', 'replaced', 'ended'];
const TRIGGERS: readonly Trigger[] = ['start', 'check', 'wake'];
const pidList = (value: unknown): number[] => (Array.isArray(value) ? value.filter((n): n is number => Number.isInteger(n) && n > 0) : []);

/**
 * A saved clean-up as Health draws it, every field filled; null when it lacks what makes it one (a time, a
 * known reason, the processes it ended). A file from an older or a broken write never stops the page.
 */
function toEntry(e: unknown): LeftoverEntry | null {
  if (!isRecord(e) || num(e.at) === null || !REASONS.includes(e.reason as LeftoverReason) || !Array.isArray(e.ended)) return null;
  const ended = e.ended
    .filter((p): p is { pid: number; command: string } => isRecord(p) && Number.isInteger(p.pid) && typeof p.command === 'string')
    .map((p) => ({ pid: p.pid, command: p.command }));
  if (ended.length === 0) return null;
  const session = isRecord(e.session) ? e.session : {};
  return {
    at: num(e.at)!,
    reason: e.reason as LeftoverReason,
    trigger: TRIGGERS.includes(e.trigger as Trigger) ? (e.trigger as Trigger) : null,
    session: { jobId: str(session.jobId), sessionId: str(session.sessionId), snapshot: str(session.snapshot), name: str(session.name) },
    why: str(e.why) ?? '',
    ended,
    killed: pidList(e.killed),
    survived: pidList(e.survived),
  };
}

function toSaved(raw: unknown): Saved {
  if (!isRecord(raw)) return { entries: [], lastCheck: null };
  const entries = Array.isArray(raw.entries) ? raw.entries.map(toEntry).filter((e): e is LeftoverEntry => e !== null) : [];
  const last = isRecord(raw.lastCheck) && num(raw.lastCheck.at) !== null ? { at: num(raw.lastCheck.at)!, ended: num(raw.lastCheck.ended) ?? 0 } : null;
  return { entries: entries.slice(0, KEEP_ENTRIES), lastCheck: last };
}

/** Whether `p` still runs as the same process in `procs`: same pid, start time and owner. */
function sameProcess(p: Proc, procs: Map<number, Proc> | undefined): boolean {
  const now = procs?.get(p.pid);
  return now !== undefined && now.startedAt === p.startedAt && now.uid === p.uid;
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Ends the processes of ended sessions (see the top of this file) and keeps a log of each clean-up for
 * Health. Never asks: it only informs.
 */
export class LeftoverReaper {
  #deps: ReaperDeps;
  #saved: Saved;
  #saves = serial();
  /** One clean-up at a time, so a check and a stop never end the same tree twice. */
  #work = serial();
  #owners = new Map<string, SnapshotOwner>();
  #timer: NodeJS.Timeout | null = null;
  #started = false;
  #error: string | null = null;

  private constructor(deps: ReaperDeps, saved: Saved) {
    this.#deps = deps;
    this.#saved = saved;
  }

  static async load(deps: ReaperDeps): Promise<LeftoverReaper> {
    let saved: Saved = { entries: [], lastCheck: null };
    try {
      saved = toSaved(JSON.parse(await readFile(deps.stateFile, 'utf8')));
    } catch {
      // Nothing ended yet.
    }
    return new LeftoverReaper(deps, saved);
  }

  #now(): number {
    return (this.#deps.now ?? Date.now)();
  }

  #log(line: string): void {
    (this.#deps.log ?? ((l: string) => console.log(l)))(`${new Date(this.#now()).toISOString()} [leftovers] ${line}`);
  }

  get #guard(): Guard {
    return { uid: this.#deps.uid, selfPid: this.#deps.selfPid };
  }

  /** The check on server start, now, then one every few minutes after each ends. Calling it again does nothing. */
  start(): void {
    if (this.#started) return;
    this.#started = true;
    let trigger: 'start' | 'check' = 'start';
    const tick = async () => {
      await this.sweep(trigger).catch(() => []);
      trigger = 'check';
      if (this.#started) this.#timer = setTimeout(() => void tick(), this.#deps.everyMs ?? CHECK_EVERY_MS);
    };
    void tick();
  }

  stop(): void {
    this.#started = false;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
  }

  /** The sessions alive now: the list's live ones and every claude process with a session file. */
  #live(files: Map<number, SnapshotOwner>, listed: ListedSession[]): LiveSessions {
    const live: LiveSessions = { jobIds: new Set(), sessionIds: new Set() };
    for (const s of listed) {
      if (!s.live) continue;
      if (s.id) live.jobIds.add(s.id);
      live.sessionIds.add(s.sessionId);
    }
    for (const f of files.values()) {
      if (f.jobId) live.jobIds.add(f.jobId);
      if (f.sessionId) live.sessionIds.add(f.sessionId);
    }
    return live;
  }

  /**
   * What a check would end now, and what it spares and why, without signalling anything; null when the
   * process table or the session list is not known yet. `ours`: session ids known to be this folder's
   * besides those knownSessions finds (a session Bulbboard wakes).
   */
  async plan(ours: string[] = []): Promise<{ targets: Target[]; spared: Spared[] } | null> {
    const listed = this.#deps.sessions();
    if (!listed) return null;
    const table = await this.#deps.snapshot();
    if (!table || table.procs.size === 0) return null;
    const { procs } = table;
    const guard = this.#guard;
    const files = await sessionFiles(this.#deps.claudeDir, procs);
    const byPid = new Map(listed.filter((s) => s.live && s.pid !== null).map((s) => [s.pid!, { jobId: s.id, sessionId: s.sessionId }]));
    for (const [snapshot, owner] of snapshotOwners(procs, this.#deps.claudeDir, (pid) => files.get(pid) ?? byPid.get(pid) ?? null)) this.#remember(snapshot, owner);
    const env = await this.#deps.envOf(envWanted(procs, guard), procs);
    const seen = [...ours, ...listed.map((s) => s.sessionId), ...[...files.values(), ...this.#owners.values()].flatMap((o) => (o.sessionId ? [o.sessionId] : []))];
    const known = await knownSessions(this.#deps.claudeDir, procs, env, seen);
    return planSweep({ procs, env, live: this.#live(files, listed), owners: this.#owners, known, guard, claudeDir: this.#deps.claudeDir });
  }

  #remember(snapshot: string, owner: SnapshotOwner): void {
    this.#owners.delete(snapshot);
    this.#owners.set(snapshot, owner);
    // The oldest go first: a snapshot's session is needed only until its leftovers are gone.
    while (this.#owners.size > MAX_SNAPSHOT_OWNERS) this.#owners.delete(this.#owners.keys().next().value!);
  }

  /** One check: ends every tree planSweep chooses, logs each. The trees it ended. */
  sweep(trigger: 'start' | 'check'): Promise<Target[]> {
    return this.#work(async () => {
      try {
        const plan = await this.plan();
        if (!plan) return [];
        const ended: Target[] = [];
        for (const t of plan.targets) if (await this.#end(t.procs, 'ended', trigger, t.session, t.why)) ended.push(t);
        this.#saved.lastCheck = { at: this.#now(), ended: ended.length };
        this.#error = null;
        await this.#save();
        return ended;
      } catch (err) {
        this.#error = message(err);
        this.#log(`check failed: ${this.#error}`);
        return [];
      }
    });
  }

  /**
   * When Bulbboard wakes a stopped session: ends at once what that session left running, the trees
   * planSweep traces to it (by its short id or session id), instead of at the next check. The woken
   * session runs under new ids, so the old ones stay ended. The trees it ended.
   */
  beforeWake(session: { id: string | null; sessionId: string; name: string | null }): Promise<Target[]> {
    return this.#work(async () => {
      try {
        // Bulbboard wakes it, so it is this folder's session, listed or not.
        const plan = await this.plan([session.sessionId]);
        if (!plan) return [];
        const mine = plan.targets.filter((t) => (session.id !== null && t.session.jobId === session.id) || t.session.sessionId === session.sessionId);
        const ended: Target[] = [];
        for (const t of mine) if (await this.#end(t.procs, 'ended', 'wake', t.session, t.why)) ended.push(t);
        if (ended.length) await this.#save();
        return ended;
      } catch (err) {
        this.#error = message(err);
        this.#log(`clean-up before waking ${session.name ?? session.id ?? session.sessionId.slice(0, 8)} failed: ${this.#error}`);
        return [];
      }
    });
  }

  /** The tree under a session's claude process, read right before Bulbboard stops or replaces it. */
  async record(session: { pid: number | null }): Promise<Recorded | null> {
    if (session.pid === null) return null;
    const table = await this.#deps.snapshot().catch(() => null);
    return table ? recordTree(session.pid, table.procs) : null;
  }

  /**
   * After Bulbboard stopped or replaced a session: waits for its claude process to end, then ends what
   * of the recorded tree still runs (leftAfterStop). The entry it logged; null when nothing was left, or
   * the claude process did not end in time (the session was not stopped, so nothing is touched).
   */
  async afterStop(recorded: Recorded | null, session: { id: string | null; sessionId: string; name: string | null }, reason: StopReason): Promise<LeftoverEntry | null> {
    if (!recorded || recorded.tree.length === 0) return null;
    const label = session.name ?? session.id ?? 'the session';
    try {
      const sleep = this.#deps.sleep ?? realSleep;
      // Counted in steps, not by the clock: a step may take longer than its sleep.
      for (let steps = Math.ceil((this.#deps.stopWaitMs ?? STOP_WAIT_MS) / WAIT_STEP_MS); steps > 0 && this.#deps.alive(recorded.pid); steps--) await sleep(WAIT_STEP_MS);
      return await this.#work(async () => {
        const table = await this.#deps.snapshot().catch(() => null);
        if (!table) return null;
        const left = leftAfterStop(recorded, table.procs, this.#guard);
        if (left.length === 0) return null;
        const entry = await this.#end(left, reason, null, { jobId: session.id, sessionId: session.sessionId, snapshot: null }, `they ran under ${label} when it was ${reason}`);
        if (entry) await this.#save();
        return entry;
      });
    } catch (err) {
      this.#error = message(err);
      this.#log(`clean-up after ${label} was ${reason} failed: ${this.#error}`);
      return null;
    }
  }

  /**
   * SIGTERM to each still running as the same process (pid, start time and owner, from a table read right
   * before), parents first; after the grace, SIGKILL to each still running as the same process (from a
   * table read then). The entry it logged; null when none of them ran any more, or the table could not
   * be read (nothing is signalled then).
   */
  async #end(planned: Proc[], reason: LeftoverReason, trigger: Trigger | null, session: DeadSession, why: string): Promise<LeftoverEntry | null> {
    const sleep = this.#deps.sleep ?? realSleep;
    // A sweep ends its targets one after another, each with its grace: a pid may have been taken since.
    const before = await this.#deps.snapshot().catch(() => null);
    const procs = planned.filter((p) => sameProcess(p, before?.procs));
    if (procs.length === 0) return null;
    const survived = new Set<number>();
    for (const p of procs) {
      try {
        this.#deps.signal(p.pid, 'SIGTERM');
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ESRCH') survived.add(p.pid);
      }
    }
    const grace = this.#deps.graceMs ?? GRACE_MS;
    const step = Math.min(WAIT_STEP_MS, grace);
    for (let steps = Math.ceil(grace / step); steps > 0 && procs.some((p) => !survived.has(p.pid) && this.#deps.alive(p.pid)); steps--) await sleep(step);
    const killed: number[] = [];
    if (procs.some((p) => this.#deps.alive(p.pid))) {
      const table = await this.#deps.snapshot().catch(() => null);
      for (const p of procs) {
        if (!sameProcess(p, table?.procs)) continue;
        try {
          this.#deps.signal(p.pid, 'SIGKILL');
          killed.push(p.pid);
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== 'ESRCH') survived.add(p.pid);
        }
      }
      if (killed.length) await sleep(Math.min(KILL_SETTLE_MS, grace));
      for (const pid of killed) if (this.#deps.alive(pid)) survived.add(pid);
    }
    const name = this.#nameOf(session);
    const entry: LeftoverEntry = {
      at: this.#now(),
      reason,
      trigger,
      session: { ...session, name },
      why,
      ended: procs.map((p) => ({ pid: p.pid, command: this.#short(p.command) })),
      killed,
      survived: [...survived],
    };
    this.#saved.entries = [entry, ...this.#saved.entries].slice(0, KEEP_ENTRIES);
    const who = name ?? session.jobId ?? session.sessionId?.slice(0, 8) ?? session.snapshot ?? 'an ended session';
    this.#log(
      `ended ${procs.length} process${procs.length === 1 ? '' : 'es'} of ${who} (${reason}${trigger ? `, ${trigger}` : ''}): pids ${procs.map((p) => p.pid).join(', ')}; ${why}` +
        (killed.length ? `; SIGKILL after ${grace} ms: ${killed.join(', ')}` : '') +
        (survived.size ? `; still running: ${[...survived].join(', ')}` : ''),
    );
    return entry;
  }

  #nameOf(session: DeadSession): string | null {
    const list = this.#deps.sessions() ?? [];
    const hit = list.find((s) => (session.jobId !== null && s.id === session.jobId) || (session.sessionId !== null && s.sessionId === session.sessionId));
    return hit?.name ?? null;
  }

  /**
   * A command for the log: secrets taken out (scrub, before it is cut, so no part of one stays), home as
   * ~, at most COMMAND_CHARS characters.
   */
  #short(command: string): string {
    const home = this.#deps.home;
    const clean = scrubFor(command, 'leftover processes (Health)', this.#deps.onScrub);
    const text = home && home !== '/' ? clean.split(home).join('~') : clean;
    return text.length > COMMAND_CHARS ? `${text.slice(0, COMMAND_CHARS - 1)}…` : text;
  }

  async #save(): Promise<void> {
    await this.#saves(() => (this.#deps.write ?? writeAtomically)(this.#deps.stateFile, `${JSON.stringify(this.#saved, null, 2)}\n`)).catch((err) =>
      this.#log(`could not save ${this.#deps.stateFile}: ${message(err)}`),
    );
  }

  view(): LeftoversView {
    return {
      everyMs: this.#deps.everyMs ?? CHECK_EVERY_MS,
      graceMs: this.#deps.graceMs ?? GRACE_MS,
      entries: this.#saved.entries.slice(0, SHOWN_ENTRIES),
      lastCheck: this.#saved.lastCheck,
      error: this.#error,
    };
  }
}
