// Which process sent a request over the loopback: the process that holds the other end of a TCP
// connection to the server, found in the process table, never in anything the request says.
// src/sessionProof.ts asks it whether a request that names a session comes from inside that session (lookUp),
// and whether a request to a person-only route comes from inside any session at all (lookUpTrees).
// macOS asks ps and lsof; Linux reads /proc. Only this account's processes are seen (lsof and /proc/<pid>/fd
// show no other), and whatever cannot be told is no answer: the caller then counts as no session's.
// One look answers every request waiting for it: one process table, one lsof (or one pass over /proc) for all
// of them, so a flood of requests costs one look per turn, not one per request.
import { readFile, readdir, readlink } from 'node:fs/promises';
import { endianness } from 'node:os';
import path from 'node:path';
import type { Runner } from '../run.ts';
import { lsofPath } from './listenerOwner.ts';

/** A connection to the server, both ends on 127.0.0.1: the sender's port and the server's. */
export interface Connection {
  peerPort: number;
  serverPort: number;
}

/** One request to look up: its connection and the session it names. */
export interface Lookup {
  conn: Connection;
  /** The named session's claude process (its pid in `claude agents --json`). */
  root: number;
  /**
   * When the session started (`startedAt`, ms). A process that started later is another one that got the
   * pid after the session's ended. Claude Code starts a background session's process ahead (`claude bg-spare`)
   * and it takes the session later, so the process may be older, never younger.
   */
  startedAt: number;
  /** The other live sessions' processes: the named one may be none of them, nor a parent of one. */
  others: number[];
}

export interface PeerDeps {
  os: NodeJS.Platform;
  run: Runner;
  /** macOS: the lsof to run (lsofPath), null when there is none. */
  lsof: string | null;
  /** macOS: the system's ps by its path, null when there is none. */
  ps: string | null;
  /** Linux: where proc is mounted; tests pass a folder of their own. */
  procRoot: string;
  /** Linux: the byte order /proc/net/tcp writes addresses in; os.endianness() when left out. */
  endianness?: 'LE' | 'BE';
  /** Linux: clock ticks per second of /proc/<pid>/stat's start time (sysconf(_SC_CLK_TCK)); 100 on Linux as shipped. */
  ticksPerSecond?: number;
  /** This server's pid: it holds the connection's other end, and never counts as the sender. */
  self: number;
  /** The time limit of peerUnder, which looks up one request (tests and measurements). */
  timeoutMs: number;
}

/**
 * The sender and its parents, [sender, parent, …, the first process]; or why it was not found under the
 * session's process. `unsure`: the look did not finish (ps or lsof timed out or failed, /proc could not be
 * read, the time ran out), so asking again may give the answer; without it the answer is no.
 */
export type PeerAnswer = { chain: number[] } | { chain: null; why: string; unsure?: true };

/** Slack for comparing ps start times (whole seconds) with Claude Code's (milliseconds), as src/outlived.ts. */
export const CLOCK_SLACK_MS = 2000;

const PS_PATHS = ['/bin/ps', '/usr/bin/ps'];

/** The real machine, for whatever a caller does not pass. */
export function peerDeps(run: Runner, timeoutMs: number, over: Partial<PeerDeps> = {}): PeerDeps {
  return {
    os: process.platform,
    procRoot: '/proc',
    self: process.pid,
    ps: PS_PATHS[0]!,
    ...over,
    run,
    timeoutMs,
    lsof: over.lsof === undefined ? lsofPath() : over.lsof,
  };
}

/** Every process's parent and start time (ms); a process whose start could not be read has none. */
export interface ProcessTable {
  parents: Map<number, number>;
  started: Map<number, number>;
}

/**
 * Looks up every request at once, each answer in the place of its request. The sender is looked for among the
 * named session's process and the processes under it only, which keeps lsof to a few processes (all of them
 * would take it from about 20 ms to 150 ms on a Mac); the walk up from the one found gives the chain. A process
 * that left the tree (its parent ended and it moved under pid 1) is not under the session. Every program run
 * gets what is left until `deadline` and is stopped there (src/run.ts ends its process group).
 */
export async function lookUp(requests: Lookup[], deps: PeerDeps, deadline: number): Promise<PeerAnswer[]> {
  if (requests.length === 0) return [];
  if (deps.os === 'darwin') return byLsof(requests, deps, deadline);
  if (deps.os === 'linux') return byProc(requests, deps, deadline);
  return requests.map(() => ({ chain: null, why: `not available on ${deps.os}` }));
}

/** One request alone, with no start time to hold the process to and no other session: for tests and measurements. */
export async function peerUnder(conn: Connection, root: number, deps: PeerDeps): Promise<PeerAnswer> {
  return (await lookUp([{ conn, root, startedAt: Number.POSITIVE_INFINITY, others: [] }], deps, Date.now() + deps.timeoutMs))[0]!;
}

const LATE: PeerAnswer = { chain: null, why: 'the time ran out', unsure: true };
const NOT_UNDER: PeerAnswer = { chain: null, why: 'the sender does not run under the session' };
const left = (deadline: number) => deadline - Date.now();

/** `root` and every process under it in `parents` (pid to parent pid). */
export function treeOf(root: number, parents: ReadonlyMap<number, number>): number[] {
  const children = new Map<number, number[]>();
  for (const [pid, ppid] of parents) if (pid !== ppid) children.set(ppid, [...(children.get(ppid) ?? []), pid]);
  const tree: number[] = [];
  const seen = new Set<number>();
  for (const todo = [root]; todo.length > 0; ) {
    const pid = todo.pop()!;
    if (seen.has(pid)) continue;
    seen.add(pid);
    tree.push(pid);
    todo.push(...(children.get(pid) ?? []));
  }
  return tree;
}

/** `pid` and its parents up to the first process, from `parents`. */
export function chainOf(pid: number, parents: ReadonlyMap<number, number>): number[] {
  const chain: number[] = [];
  const seen = new Set<number>();
  for (let at: number | undefined = pid; at !== undefined && at > 0 && !seen.has(at); at = parents.get(at)) {
    chain.push(at);
    seen.add(at);
  }
  return chain;
}

/**
 * Why the named session's process cannot stand for it, or null when it can: pid 1 or less, a process that is
 * gone, one whose start is unknown or later than the session's (its pid was reused), one another live session
 * has too, and one another session runs under (a session started from its shell, which would speak as it).
 */
export function rootProblem(request: Lookup, table: ProcessTable): string | null {
  const { root } = request;
  if (!Number.isInteger(root) || root <= 1) return `no process to look under (${root})`;
  if (!table.parents.has(root)) return `process ${root} is gone`;
  const started = table.started.get(root);
  if (started === undefined) return `the start of process ${root} could not be read`;
  if (started > request.startedAt + CLOCK_SLACK_MS) return `process ${root} started after the session did: another process has its pid`;
  if (request.others.includes(root)) return `another session has the same process ${root}`;
  if (request.others.some((other) => chainOf(other, table.parents).slice(1).includes(root))) return `another session runs under process ${root}`;
  return null;
}

/** The answer of each request whose sender is among `holders` (pids that hold its end), from one shared table. */
function answers(requests: Lookup[], problems: Array<string | null>, holders: (request: Lookup, i: number) => number[], table: ProcessTable, self: number): PeerAnswer[] {
  const trees = new Map<number, Set<number>>();
  return requests.map((request, i) => {
    if (problems[i] !== null) return { chain: null, why: problems[i]! };
    if (!trees.has(request.root)) trees.set(request.root, new Set(treeOf(request.root, table.parents)));
    const tree = trees.get(request.root)!;
    const peer = holders(request, i).find((pid) => pid !== self && tree.has(pid));
    return peer === undefined ? NOT_UNDER : { chain: chainOf(peer, table.parents) };
  });
}

/** The processes to look at: the named sessions' trees, together, without the server. */
function treesOf(requests: Lookup[], problems: Array<string | null>, table: ProcessTable, self: number): number[] {
  const pids = new Set<number>();
  for (const [i, request] of requests.entries()) if (problems[i] === null) for (const pid of treeOf(request.root, table.parents)) if (pid !== self) pids.add(pid);
  return [...pids];
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `ps -A -o pid=,ppid=,lstart=` in the C locale: parents, and start times in local time to the second. */
export function parsePsTable(stdout: string): ProcessTable {
  const table: ProcessTable = { parents: new Map(), started: new Map() };
  for (const line of stdout.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)(?:\s+[A-Z][a-z]{2}\s+([A-Z][a-z]{2})\s+(\d{1,2})\s+(\d{2}):(\d{2}):(\d{2})\s+(\d{4}))?\s*$/.exec(line);
    if (!m) continue;
    table.parents.set(Number(m[1]), Number(m[2]));
    const month = MONTHS.indexOf(m[3] ?? '');
    if (month >= 0) table.started.set(Number(m[1]), new Date(Number(m[8]), month, Number(m[4]), Number(m[5]), Number(m[6]), Number(m[7])).getTime());
  }
  return table;
}

/** The pids that hold each socket in lsof -Fpn output, by its name (local->remote). */
export function parseLsofEnds(stdout: string): Map<string, number[]> {
  const ends = new Map<string, number[]>();
  let pid: number | null = null;
  for (const line of stdout.split('\n')) {
    if (line.startsWith('p')) pid = /^p(\d+)$/.test(line) ? Number(line.slice(1)) : null;
    else if (line.startsWith('n') && pid !== null && !(ends.get(line.slice(1)) ?? []).includes(pid)) ends.set(line.slice(1), [...(ends.get(line.slice(1)) ?? []), pid]);
  }
  return ends;
}

/** The sender's end of `conn` as lsof names it; the server's own end is the other way round. */
export const senderEnd = (conn: Connection) => `127.0.0.1:${conn.peerPort}->127.0.0.1:${conn.serverPort}`;

async function byLsof(requests: Lookup[], deps: PeerDeps, deadline: number): Promise<PeerAnswer[]> {
  const all = (answer: PeerAnswer) => requests.map(() => answer);
  if (deps.lsof === null) return all({ chain: null, why: 'lsof was not found' });
  if (deps.ps === null) return all({ chain: null, why: 'ps was not found' });
  if (left(deadline) <= 0) return all(LATE);
  const ps = await deps.run(deps.ps, ['-A', '-o', 'pid=,ppid=,lstart='], { timeoutMs: left(deadline), env: { LC_ALL: 'C' } });
  if (ps.code !== 0) return all({ chain: null, why: ps.timedOut ? 'ps did not finish in time' : 'ps failed', unsure: true });
  const table = parsePsTable(ps.stdout);
  const problems = requests.map((r) => rootProblem(r, table));
  const pids = treesOf(requests, problems, table, deps.self);
  if (pids.length === 0) return answers(requests, problems, () => [], table, deps.self);
  if (left(deadline) <= 0) return requests.map((_, i) => (problems[i] === null ? LATE : { chain: null, why: problems[i]! }));
  // Every loopback socket of those processes at once: -a makes -p and -i both hold.
  const lsof = await deps.run(deps.lsof, ['-nP', '-a', '-p', pids.join(','), '-iTCP@127.0.0.1', '-Fpn'], { timeoutMs: left(deadline), env: { LC_ALL: 'C' } });
  if (lsof.timedOut || lsof.spawnError) {
    const why = lsof.timedOut ? 'lsof did not finish in time' : 'lsof could not start';
    return requests.map((_, i) => (problems[i] === null ? { chain: null, why, unsure: true } : { chain: null, why: problems[i]! }));
  }
  const ends = parseLsofEnds(lsof.stdout);
  return answers(requests, problems, (r) => ends.get(senderEnd(r.conn)) ?? [], table, deps.self);
}

/**
 * The parent and the start (clock ticks after boot) in the text of /proc/<pid>/stat: fields 4 and 22, counted
 * after the command in parentheses, which may hold spaces and parentheses itself.
 */
export function parseStat(stat: string): { ppid: number; startTicks: number } | null {
  const close = stat.lastIndexOf(')');
  if (close < 0) return null;
  const fields = stat.slice(close + 1).trim().split(/\s+/);
  // fields[0] is field 3 (the state), so field n is fields[n - 3].
  const ppid = fields[1] ?? '';
  const start = fields[19] ?? '';
  return /^\d+$/.test(ppid) && /^\d+$/.test(start) ? { ppid: Number(ppid), startTicks: Number(start) } : null;
}

/** The boot time (s) in the text of /proc/stat (its btime line); null when it has none. */
export function bootTime(text: string): number | null {
  const m = /^btime\s+(\d+)\s*$/m.exec(text);
  return m ? Number(m[1]) : null;
}

/** Every process's parent and start, from /proc/<pid>/stat and /proc/stat. */
async function procTable(procRoot: string, ticksPerSecond: number): Promise<ProcessTable> {
  const table: ProcessTable = { parents: new Map(), started: new Map() };
  const boot = bootTime((await readFile(path.join(procRoot, 'stat'), 'utf8').catch(() => '')));
  const pids = (await readdir(procRoot).catch(() => [] as string[])).filter((name) => /^\d+$/.test(name));
  await Promise.all(
    pids.map(async (pid) => {
      const stat = await readFile(path.join(procRoot, pid, 'stat'), 'utf8').catch(() => null);
      const parsed = stat === null ? null : parseStat(stat);
      if (parsed === null) return;
      table.parents.set(Number(pid), parsed.ppid);
      if (boot !== null) table.started.set(Number(pid), (boot + parsed.startTicks / ticksPerSecond) * 1000);
    }),
  );
  return table;
}

/**
 * The inode of the sender's socket of `conn` in /proc/net/tcp (proc_net_tcp in the kernel's docs): local
 * address 127.0.0.1:<peer>, remote 127.0.0.1:<server>, state 01 (established), in hex and the machine's byte
 * order. null when no line is that socket. The server listens on 127.0.0.1 only, so the sender's end is IPv4.
 */
export function senderInode(text: string, conn: Connection, order: 'LE' | 'BE' = endianness()): number | null {
  const host = order === 'LE' ? '0100007F' : '7F000001';
  const at = (port: number) => `${host}:${port.toString(16).toUpperCase().padStart(4, '0')}`;
  for (const line of text.split('\n')) {
    const f = line.trim().split(/\s+/);
    if (!/^\d+:$/.test(f[0] ?? '') || (f[1] ?? '').toUpperCase() !== at(conn.peerPort) || (f[2] ?? '').toUpperCase() !== at(conn.serverPort)) continue;
    if (f[3] !== '01' || !/^\d+$/.test(f[9] ?? '')) continue;
    return Number(f[9]);
  }
  return null;
}

/** For each of `inodes`, the pids among `pids` that hold it (one of their fds links to socket:[inode]). */
async function holdersOf(procRoot: string, pids: number[], inodes: Set<number>, deadline: number): Promise<Map<number, number[]> | null> {
  const held = new Map<number, number[]>();
  for (const pid of pids) {
    if (left(deadline) <= 0) return null;
    const dir = path.join(procRoot, String(pid), 'fd');
    for (const fd of await readdir(dir).catch(() => [] as string[])) {
      const inode = Number(/^socket:\[(\d+)\]$/.exec(await readlink(path.join(dir, fd)).catch(() => ''))?.[1]);
      if (inodes.has(inode) && !(held.get(inode) ?? []).includes(pid)) held.set(inode, [...(held.get(inode) ?? []), pid]);
    }
  }
  return held;
}

/** One request of lookUpTrees: its connection, and every live session's process with when the session started. */
export interface TreeLookup {
  conn: Connection;
  sessions: Array<{ root: number; startedAt: number | null }>;
  /** The session list could not be read: a Claude Code process among the sender's parents counts as a session too. */
  byName?: boolean;
}

/**
 * Whether the sender runs under one of the sessions: `under` is that session's process, or null when it runs under
 * none of them; `sender` is the process found holding the sender's end. Without a sender found, or a look that did
 * not finish, there is no answer (`unsure`): the caller then refuses, as for a session's.
 */
export type TreeAnswer = { sender: number; under: number | null; name?: string | null } | { sender?: undefined; why: string; unsure: true };

/**
 * A process's name from its command line, for a log line: the last part of its program's path, never an argument
 * (one may hold a token). A path with a blank in it is cut at the blank.
 */
export function parseCommands(stdout: string): Map<number, string> {
  const out = new Map<number, string>();
  for (const line of stdout.split('\n')) {
    const m = /^\s*(\d+)\s+(\S.*)$/.exec(line);
    if (m) out.set(Number(m[1]), m[2]!.trim());
  }
  return out;
}

export function nameOfCommand(command: string): string | null {
  const program = command.trim().split(/\s/)[0] ?? '';
  return path.basename(program) || null;
}

/**
 * Whether each request's sender runs under any of its sessions (src/sessionProof.ts, fromSession): the person-only
 * routes refuse any request from inside a session, whichever session it names or none. Unlike lookUp, the sender is
 * looked for among every process, not only under the sessions: a sender that cannot be found is no answer, never
 * "outside". A session's process that is gone, or younger than its session (its pid was reused), stands for no tree;
 * one whose start is unknown still does.
 */
export async function lookUpTrees(requests: TreeLookup[], deps: PeerDeps, deadline: number): Promise<TreeAnswer[]> {
  if (requests.length === 0) return [];
  const all = (why: string): TreeAnswer[] => requests.map(() => ({ why, unsure: true }));
  if (deps.os !== 'darwin' && deps.os !== 'linux') return all(`not available on ${deps.os}`);
  if (left(deadline) <= 0) return all('the time ran out');
  let table: ProcessTable;
  let holders: (request: TreeLookup) => number[];
  /** A process's command line; '' when it is gone, null when the command lines could not be read. */
  let commandOf: (pid: number) => Promise<string | null>;
  /** The name of a sender found inside a session (src/personOnly.ts logs it); null when it is not known. */
  let nameOf: (pid: number) => Promise<string | null>;
  if (deps.os === 'darwin') {
    if (deps.lsof === null) return all('lsof was not found');
    if (deps.ps === null) return all('ps was not found');
    const psPath = deps.ps;
    const ps = await deps.run(psPath, ['-A', '-o', 'pid=,ppid=,lstart='], { timeoutMs: left(deadline), env: { LC_ALL: 'C' } });
    if (ps.code !== 0) return all(ps.timedOut ? 'ps did not finish in time' : 'ps failed');
    table = parsePsTable(ps.stdout);
    if (left(deadline) <= 0) return all('the time ran out');
    // Every process's sockets to the server's ports: one -i per port, which lsof joins with "or".
    const ports = [...new Set(requests.map((r) => r.conn.serverPort))];
    const lsofArgs = ['-nP', ...ports.map((p) => `-iTCP@127.0.0.1:${p}`), '-Fpn'];
    // Under a load far beyond the cores lsof can stall once (it scans every process): it gets half the time left,
    // and once more the rest.
    let lsof = await deps.run(deps.lsof, lsofArgs, { timeoutMs: left(deadline) / 2, env: { LC_ALL: 'C' } });
    if (lsof.timedOut && left(deadline) > 0) lsof = await deps.run(deps.lsof, lsofArgs, { timeoutMs: left(deadline), env: { LC_ALL: 'C' } });
    if (lsof.timedOut || lsof.spawnError) return all(lsof.timedOut ? 'lsof did not finish in time' : 'lsof could not start');
    const ends = parseLsofEnds(lsof.stdout);
    holders = (r) => ends.get(senderEnd(r.conn)) ?? [];
    // The command lines of the senders and their parents only, never every process's (an argument may hold a secret):
    // for byName, and the sender's name for the log. One ps for all; a failed one leaves byName unsure.
    const chains = new Set(requests.flatMap((r) => holders(r).filter((pid) => pid !== deps.self).flatMap((pid) => chainOf(pid, table.parents))).filter((p) => p > 1));
    let commands: Map<number, string> | null = new Map();
    if (chains.size > 0) {
      const named = left(deadline) > 0 ? await deps.run(psPath, ['-o', 'pid=,command=', '-p', [...chains].join(',')], { timeoutMs: left(deadline), env: { LC_ALL: 'C' } }) : null;
      // ps exits 1 when one of the processes has ended since; what it printed for the others still holds.
      commands = named === null || named.timedOut || named.spawnError || (named.code !== 0 && named.stdout.trim() === '') ? null : parseCommands(named.stdout);
    }
    commandOf = async (pid) => (commands === null ? null : (commands.get(pid) ?? ''));
    nameOf = async (pid) => (commands?.has(pid) ? nameOfCommand(commands.get(pid)!) : null);
  } else {
    const tcp = await readFile(path.join(deps.procRoot, 'net', 'tcp'), 'utf8').catch(() => null);
    if (tcp === null) return all('/proc/net/tcp could not be read');
    table = await procTable(deps.procRoot, deps.ticksPerSecond ?? 100);
    const inodes = requests.map((r) => senderInode(tcp, r.conn, deps.endianness));
    const held = await holdersOf(deps.procRoot, [...table.parents.keys()].filter((pid) => pid !== deps.self), new Set(inodes.filter((i) => i !== null)), deadline);
    if (held === null) return all('the time ran out');
    holders = (r) => {
      const inode = inodes[requests.indexOf(r)];
      return inode === null || inode === undefined ? [] : (held.get(inode) ?? []);
    };
    const procRoot = deps.procRoot;
    commandOf = async (pid) => (await readFile(path.join(procRoot, String(pid), 'cmdline'), 'utf8').catch(() => '')).replaceAll('\0', ' ').trim();
    nameOf = async (pid) => (await readFile(path.join(procRoot, String(pid), 'comm'), 'utf8').catch(() => '')).trim() || null;
  }
  return Promise.all(
    requests.map(async (request): Promise<TreeAnswer> => {
      const senders = holders(request).filter((pid) => pid !== deps.self);
      if (senders.length === 0) return { why: 'the sender was not found', unsure: true };
      const roots = request.sessions.filter((s) => standsFor(s, table)).map((s) => s.root);
      // Any holder counts: a sender that handed its connection to a child is still that child's.
      for (const pid of senders) {
        const under = chainOf(pid, table.parents).find((p) => roots.includes(p));
        if (under !== undefined) return { sender: pid, under, name: await nameOf(pid) };
      }
      // Beside the list: a Claude Code process among the sender's parents (or the sender itself) is a session's.
      if (request.byName) {
        for (const pid of senders) {
          for (const p of chainOf(pid, table.parents)) {
            if (p <= 1) continue;
            const command = await commandOf(p);
            if (command === null) return { why: 'the names of its parents could not be read', unsure: true };
            if (isClaudeCode(command)) return { sender: pid, under: p, name: await nameOf(pid) };
          }
        }
      }
      return { sender: senders[0]!, under: null };
    }),
  );
}

/**
 * Whether a command line is Claude Code's: the `claude` binary by any path (`claude bg-pty-host` as its background
 * processes name themselves), the Claude desktop app, or Claude Code run by node from its npm package.
 */
export function isClaudeCode(command: string): boolean {
  return /^(?:\S*\/)?claude(?:\.exe)?(?:\s|$)/i.test(command) || /\/Claude\.app\/Contents\/MacOS\/Claude(?:\s|$)/.test(command) || /@anthropic-ai\/claude-code\//.test(command);
}

/** Whether a session's process still stands for its tree: there, more than pid 1, and not younger than the session. */
function standsFor(session: { root: number; startedAt: number | null }, table: ProcessTable): boolean {
  if (!Number.isInteger(session.root) || session.root <= 1 || !table.parents.has(session.root)) return false;
  const started = table.started.get(session.root);
  return started === undefined || session.startedAt === null || started <= session.startedAt + CLOCK_SLACK_MS;
}

/** A process's name for a log line (macOS: ps's comm; Linux: /proc/<pid>/comm), or null when it cannot be read. */
export async function processName(pid: number, deps: PeerDeps): Promise<string | null> {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  if (deps.os === 'linux') return (await readFile(path.join(deps.procRoot, String(pid), 'comm'), 'utf8').catch(() => '')).trim() || null;
  if (deps.os !== 'darwin' || deps.ps === null) return null;
  const ps = await deps.run(deps.ps, ['-o', 'comm=', '-p', String(pid)], { timeoutMs: deps.timeoutMs, env: { LC_ALL: 'C' } });
  const name = ps.code === 0 ? path.basename(ps.stdout.trim()) : '';
  return name === '' ? null : name;
}

async function byProc(requests: Lookup[], deps: PeerDeps, deadline: number): Promise<PeerAnswer[]> {
  const tcp = await readFile(path.join(deps.procRoot, 'net', 'tcp'), 'utf8').catch(() => null);
  if (tcp === null) return requests.map(() => ({ chain: null, why: '/proc/net/tcp could not be read', unsure: true }));
  const table = await procTable(deps.procRoot, deps.ticksPerSecond ?? 100);
  const problems = requests.map((r) => rootProblem(r, table));
  const inodes = requests.map((r) => senderInode(tcp, r.conn, deps.endianness));
  const held = await holdersOf(deps.procRoot, treesOf(requests, problems, table, deps.self), new Set(inodes.filter((i) => i !== null)), deadline);
  if (held === null) return requests.map((_, i) => (problems[i] === null ? LATE : { chain: null, why: problems[i]! }));
  return answers(requests, problems, (_, i) => (inodes[i] === null ? [] : (held.get(inodes[i]!) ?? [])), table, deps.self);
}
