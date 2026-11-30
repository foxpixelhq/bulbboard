// Background sessions that outlived a logout. Claude Code's background service (`claude daemon
// run`) detaches from whatever started it: its own process group, its parent launchd. When the console
// login ends (a logout, a WindowServer crash, a restart of the login session), nothing ends it, and the
// sessions under it run on with the old login's Mach bootstrap, which is gone: in them `pgrep` fails
// ("sysmond service not found") and copy and paste stop working. A new daemon after the next login
// adopts them (daemon.log: "bg adopt: adopted=N"), but cannot give them a new bootstrap. Such a session
// is told apart here, from the process table, and only here is it decided which pids a restart may
// signal (signalTargets): the session's own claude process and its own pty host, nothing else.
import { readFile, stat } from 'node:fs/promises';
import { userInfo } from 'node:os';
import path from 'node:path';
import type { Runner } from './run.ts';

export interface Proc {
  pid: number;
  ppid: number;
  uid: number;
  /** When the process started, from `ps -o lstart` (local time, whole seconds). */
  startedAt: number;
  command: string;
}

/** Why a live background session counts as having outlived the login it started in. */
export type OutlivedWhy =
  /** Its pty host lost its daemon (parent launchd, pid 1) or runs under another one than the live one, and it, or that daemon, started before the console login (or no login time is known). */
  | 'orphaned'
  /** Its claude process started before the current console login. */
  | 'before-login'
  /** The daemon it runs under started before the current console login, so all it starts is stale too. */
  | 'daemon-before-login';

export interface Outlived {
  why: OutlivedWhy;
}

/** `ps` columns read here: pid, parent pid, owner uid, start time and the full command. */
export const PS_ARGS = ['-axww', '-o', 'pid=,ppid=,uid=,lstart=,command='];

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const ROW = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+[A-Z][a-z]{2}\s+([A-Z][a-z]{2})\s+(\d{1,2})\s+(\d{2}):(\d{2}):(\d{2})\s+(\d{4})\s+(.*)$/;

/** A claude process: the CLI (claude, claude.exe) by path or name, whatever its arguments. */
const CLAUDE = /^(?:\S*\/)?claude(?:\.exe)?(?:\s|$)/;
const PTY_HOST = /^(?:\S*\/)?claude(?:\.exe)?\s+bg-pty-host\b/;
const DAEMON = /^(?:\S*\/)?claude(?:\.exe)?\s+daemon\s+run\b/;

/** Whether a command is a claude process (the CLI by path or name, whatever its arguments). */
export const isClaudeCommand = (command: string): boolean => CLAUDE.test(command);

/** Local time from its parts; NaN when a part is out of range (Date would roll it over). */
function localTime(year: number, month: number, day: number, h: number, m: number, s: number): number {
  if (month < 0 || day < 1 || day > 31 || h > 23 || m > 59 || s > 59) return Number.NaN;
  return new Date(year, month, day, h, m, s).getTime();
}

/** The output of `ps PS_ARGS`, by pid. A line that does not read as a process is skipped. */
export function parseProcessTable(stdout: string): Map<number, Proc> {
  const procs = new Map<number, Proc>();
  for (const line of stdout.split('\n')) {
    const m = ROW.exec(line);
    if (!m) continue;
    const startedAt = localTime(Number(m[9]), MONTHS.indexOf(m[4]!), Number(m[5]), Number(m[6]), Number(m[7]), Number(m[8]));
    if (Number.isNaN(startedAt)) continue;
    procs.set(Number(m[1]), { pid: Number(m[1]), ppid: Number(m[2]), uid: Number(m[3]), startedAt, command: m[10]!.trim() });
  }
  return procs;
}

/**
 * When `user` logged in at the console, from `who` ("name  console  Nov 15 08:30"), to the minute; null
 * when there is no such line (Linux, a login over ssh only). `who` gives no year: this year, or the
 * year before when that date would lie ahead of `now`.
 */
export function consoleLoginAt(who: string, user: string, now = Date.now()): number | null {
  for (const line of who.split('\n')) {
    const m = /^(\S+)\s+console\s+([A-Z][a-z]{2})\s+(\d{1,2})\s+(\d{2}):(\d{2})\b/.exec(line);
    if (!m || m[1] !== user) continue;
    const month = MONTHS.indexOf(m[2]!);
    const year = new Date(now).getFullYear();
    let at = localTime(year, month, Number(m[3]), Number(m[4]), Number(m[5]), 0);
    if (Number.isNaN(at)) return null;
    if (at > now + 24 * 60 * 60_000) at = localTime(year - 1, month, Number(m[3]), Number(m[4]), Number(m[5]), 0);
    return at;
  }
  return null;
}

/**
 * The pid of Claude Code's live background service: the one ~/.claude/daemon.lock names when that pid is
 * a running `claude daemon run` of this user, else the newest such process; null when none runs.
 */
export function liveDaemonPid(procs: Map<number, Proc>, lock: string | null, uid: number): number | null {
  const isDaemon = (p: Proc | undefined): p is Proc => p !== undefined && p.uid === uid && DAEMON.test(p.command);
  try {
    const pid = (JSON.parse(lock ?? '') as { pid?: unknown }).pid;
    if (typeof pid === 'number' && isDaemon(procs.get(pid))) return pid;
  } catch {
    // No lock, or not JSON: the process table decides.
  }
  const daemons = [...procs.values()].filter(isDaemon).sort((a, b) => b.startedAt - a.startedAt);
  return daemons[0]?.pid ?? null;
}

/**
 * Whether the live background session with claude process `pid` outlived the login it started in, and
 * why; null when it runs under this login, or when the table does not show the layout this knows
 * (claude under a `claude bg-pty-host` under a `claude daemon run`): nothing is claimed then.
 */
export function outlivedBy(session: { pid: number | null }, procs: Map<number, Proc>, daemonPid: number | null, loginAt: number | null): Outlived | null {
  if (session.pid === null) return null;
  const proc = procs.get(session.pid);
  if (!proc || !CLAUDE.test(proc.command)) return null;
  const host = procs.get(proc.ppid);
  if (!host || !PTY_HOST.test(host.command)) return null;
  const parent = procs.get(host.ppid);
  if (!parent || !DAEMON.test(parent.command) || (daemonPid !== null && parent.pid !== daemonPid)) {
    // Not under the live service. After Claude Code upgrades itself (daemon.log "self-restarting", then "bg adopt")
    // the adopted sessions' pty hosts sit under pid 1 although they started under this login (2026-11-26): that
    // is no logout. Only a session, or the service it still runs under, from before the console login outlived it.
    // Without a login time (no console login in `who`: ssh only, Linux) the layouts cannot be told apart, so the claim
    // stays as it was: the session is flagged.
    if (loginAt === null) return { why: 'orphaned' };
    const oldService = parent !== undefined && DAEMON.test(parent.command) && parent.startedAt < loginAt;
    return proc.startedAt < loginAt || oldService ? { why: 'orphaned' } : null;
  }
  if (loginAt !== null && parent.startedAt < loginAt) return { why: 'daemon-before-login' };
  if (loginAt !== null && proc.startedAt < loginAt) return { why: 'before-login' };
  return null;
}

/** Slack for comparing `ps` start times (whole seconds) with Claude Code's (milliseconds). */
const CLOCK_SLACK_MS = 2000;

export interface SignalGuard {
  /** Only processes of this user. */
  uid: number;
  /** Never the live daemon. */
  daemonPid: number | null;
  /** Never Bulbboard itself. */
  selfPid: number;
}

/** Pid 1, the live daemon and Bulbboard are never signalled. */
function forbidden(pid: number, guard: SignalGuard): boolean {
  return pid <= 1 || pid === guard.daemonPid || pid === guard.selfPid;
}

/** The claude processes under `hostPid`, other than `except`. */
function claudeChildren(hostPid: number, procs: Map<number, Proc>, except: number | null): Proc[] {
  return [...procs.values()].filter((p) => p.ppid === hostPid && p.pid !== except && CLAUDE.test(p.command));
}

/**
 * The pids a restart may send SIGTERM to, to end a background session its daemon did not stop: its
 * claude process, then its own pty host. Each is checked against the process table right before:
 * the claude process must be this user's, a claude command, owned by this session (`ownerOfSessionPid`:
 * the session id Claude Code's ~/.claude/sessions/<pid>.json gives for the session's pid), and no newer
 * than the session (a reused pid would be). A session whose start time is not known is refused: nothing
 * would tell a reused pid (ownProcesses fills it from the session file's birth when it can). The pty host
 * is added only when it is this user's `claude bg-pty-host`, the claude process's parent, hosts no other
 * claude process, and is no newer. Never pid 1, the live daemon or Bulbboard. `{ pids: [] }` when the
 * process is gone already; `refused` with why nothing may be signalled.
 */
export function signalTargets(
  session: { pid: number | null; sessionId: string; startedAt: number | null },
  procs: Map<number, Proc>,
  ownerOfSessionPid: string | null,
  guard: SignalGuard,
): { pids: number[] } | { refused: string } {
  if (session.pid === null) return { refused: 'Claude Code gives no process id for it.' };
  const pid = session.pid;
  if (forbidden(pid, guard)) return { refused: `Process ${pid} is not one Bulbboard may end.` };
  const proc = procs.get(pid);
  if (!proc) return { pids: [] };
  if (proc.uid !== guard.uid) return { refused: `Process ${pid} belongs to another user.` };
  if (!CLAUDE.test(proc.command)) return { refused: `Process ${pid} is not claude (${proc.command.slice(0, 60)}).` };
  if (ownerOfSessionPid !== session.sessionId) return { refused: `Claude Code's session file for process ${pid} does not name this session.` };
  if (session.startedAt === null) return { refused: `The session's start time is not known, so process ${pid} cannot be told from a reused pid.` };
  if (proc.startedAt > session.startedAt + CLOCK_SLACK_MS) return { refused: `Process ${pid} started after the session did, so it is another process.` };
  const pids = [pid];
  const host = procs.get(proc.ppid);
  if (
    host &&
    !forbidden(host.pid, guard) &&
    host.uid === guard.uid &&
    PTY_HOST.test(host.command) &&
    claudeChildren(host.pid, procs, pid).length === 0 &&
    host.startedAt <= proc.startedAt + CLOCK_SLACK_MS
  ) {
    pids.push(host.pid);
  }
  return { pids };
}

/** A pty host as signalTargets verified it before `claude stop`: its pid and start time. */
export interface HostSeen {
  pid: number;
  startedAt: number;
}

/**
 * The pty host `claude stop` left running after it ended the session's claude process, when it is still
 * the same process signalTargets verified before the stop: same pid and start time, this user's, a
 * `claude bg-pty-host`, with no claude process under it, never pid 1, the live daemon or Bulbboard.
 * Empty when it is gone or anything differs.
 */
export function hostLeftBehind(host: HostSeen, procs: Map<number, Proc>, guard: SignalGuard): number[] {
  const now = procs.get(host.pid);
  if (!now || forbidden(now.pid, guard) || now.uid !== guard.uid || !PTY_HOST.test(now.command)) return [];
  if (now.startedAt !== host.startedAt || claudeChildren(now.pid, procs, null).length > 0) return [];
  return [now.pid];
}

/** What ownProcesses reads: a process table now, Claude Code's session file for a pid, and who Bulbboard is. */
export interface OwnProcessDeps {
  snapshot: () => Promise<ProcessSnapshot | null>;
  sessionFile: (pid: number) => Promise<SessionFile | null>;
  uid: number;
  selfPid: number;
}

/**
 * The pids a restart may end for a session (signalTargets), from a process table read now and Claude
 * Code's session file for its pid, never from the last list's reading; with its pty host as seen, for
 * hostLeftBehind after `claude stop`. A session with no start time is judged by its session file's birth:
 * Claude Code writes the file when the process takes the session, so the process is no newer than it.
 */
export async function ownProcesses(
  session: { pid: number | null; sessionId: string; startedAt: number | null },
  deps: OwnProcessDeps,
): Promise<{ pids: number[]; host: HostSeen | null } | { refused: string }> {
  const procs = await deps.snapshot();
  if (!procs || procs.procs.size === 0) return { refused: 'The process table could not be read.' };
  const file = session.pid === null ? null : await deps.sessionFile(session.pid);
  const startedAt = session.startedAt ?? file?.bornAt ?? null;
  const found = signalTargets({ ...session, startedAt }, procs.procs, file?.sessionId ?? null, { uid: deps.uid, daemonPid: procs.daemonPid, selfPid: deps.selfPid });
  if ('refused' in found) return found;
  const hostPid = found.pids[1];
  const host = hostPid === undefined ? null : { pid: hostPid, startedAt: procs.procs.get(hostPid)!.startedAt };
  return { pids: found.pids, host };
}

/** hostLeftBehind on a process table read now. */
export async function leftBehind(host: HostSeen, deps: Pick<OwnProcessDeps, 'snapshot' | 'uid' | 'selfPid'>): Promise<number[]> {
  const procs = await deps.snapshot();
  return procs ? hostLeftBehind(host, procs.procs, { uid: deps.uid, daemonPid: procs.daemonPid, selfPid: deps.selfPid }) : [];
}

/** What readSnapshot gives: the table and the facts outlivedBy needs, read once per session poll. */
export interface ProcessSnapshot {
  procs: Map<number, Proc>;
  daemonPid: number | null;
  loginAt: number | null;
}

/** `ps` and `who` print month names in the locale; the parsers read English ones (a Mac in Polish says "lis"). */
const C_LOCALE = { LC_ALL: 'C' };

/**
 * Reads the process table, the live daemon and the console login. Best effort: a failed read gives an
 * empty table, so no session is flagged and none may be signalled.
 */
export async function readSnapshot(run: Runner, claudeDir: string, timeoutMs: number, uid = process.getuid?.() ?? -1, user = userInfo().username): Promise<ProcessSnapshot> {
  const [ps, who, lock] = await Promise.all([
    run('ps', PS_ARGS, { timeoutMs, env: C_LOCALE }).catch(() => null),
    run('who', [], { timeoutMs, env: C_LOCALE }).catch(() => null),
    readFile(path.join(claudeDir, 'daemon.lock'), 'utf8').catch(() => null),
  ]);
  const procs = ps && ps.code === 0 ? parseProcessTable(ps.stdout) : new Map<number, Proc>();
  return {
    procs,
    daemonPid: liveDaemonPid(procs, lock, uid),
    loginAt: who && who.code === 0 ? consoleLoginAt(who.stdout, user) : null,
  };
}

/**
 * Whether the installed claude's `daemon stop` takes `--any` (stop a transient service too): 2.1.325 lists
 * it, an older one answered "error: unknown option --any" (2026-11-14). Read from `claude daemon --help`,
 * not `claude daemon stop --help`: a claude that misread `--help` after a subcommand (2026-11-13, see
 * test/claude-argv.test.ts) would then stop the service and its sessions. In a terminal of its own
 * (`script`), since without one Claude Code may take text as a prompt. Null when it cannot be read.
 */
export async function daemonStopTakesAny(run: Runner, timeoutMs: number): Promise<boolean | null> {
  const help = await run('script', ['-q', '/dev/null', 'claude', 'daemon', '--help'], { timeoutMs }).catch(() => null);
  if (!help || help.code !== 0) return null;
  const text = help.stdout.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
  return /(?:^|\s)--any\b/.test(text);
}

/** What Claude Code's ~/.claude/sessions/<pid>.json says of a claude process. */
export interface SessionFile {
  sessionId: string;
  /** When the file was made (its birth time, else its modification time): when the process took the session. */
  bornAt: number;
}

/**
 * The session Claude Code's ~/.claude/sessions/<pid>.json gives for a pid, and when the file was made; null
 * when it cannot be read or names another pid. Claude Code writes it when the process takes a session
 * and deletes it when the process ends (2.1.325: only live pids have one).
 */
export async function sessionOfPid(claudeDir: string, pid: number): Promise<SessionFile | null> {
  const file = path.join(claudeDir, 'sessions', `${pid}.json`);
  try {
    const [text, info] = await Promise.all([readFile(file, 'utf8'), stat(file)]);
    const data = JSON.parse(text) as { pid?: unknown; sessionId?: unknown };
    if (data.pid !== pid || typeof data.sessionId !== 'string') return null;
    return { sessionId: data.sessionId, bornAt: info.birthtimeMs > 0 ? info.birthtimeMs : info.mtimeMs };
  } catch {
    return null;
  }
}
