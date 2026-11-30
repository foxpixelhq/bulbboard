// Who listens on Bulbboard's port: you, someone else, nobody, or it cannot be told. The CLI and npm
// start send the token there only when it is you (src/launch.ts, listenerProblem). macOS asks lsof, as
// it always has. Linux asks lsof when it is installed, else ss, else reads /proc, and when none of them
// can tell, asks the listener to prove it holds the token (/api/hello, the page's handshake), which
// sends the token to nobody. Windows is not here yet; it asks lsof as before.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { accessSync, constants, readFileSync, readdirSync, readlinkSync } from 'node:fs';
import { availableParallelism, endianness, loadavg } from 'node:os';
import path from 'node:path';
import { CLI } from '../brand.ts';
import { type Runner, describeFailure } from '../run.ts';
import { whichIn } from './index.ts';

export type ListenerOwner =
  | { owner: 'mine' | 'theirs' | 'nobody'; by: 'lsof' | 'ss' | 'proc' | 'hello' }
  /** `problem` is the whole sentence for the person: why it could not be told, and that the token was not sent. */
  | { owner: 'unknown'; problem: string };

export interface OwnerDeps {
  os: NodeJS.Platform;
  run: Runner;
  timeoutMs: number;
  /** The pause before lsof is asked once more when it did not finish. */
  pauseMs: number;
  /** Yours: process.getuid(), undefined where there is none. */
  uid: number | undefined;
  /** The lsof to run (lsofPath), or null when there is none. */
  lsof: string | null;
  /** Linux: the ss to run (ssPath), or null. */
  ss: string | null;
  /** Linux: where proc is mounted; tests pass a folder of their own. */
  procRoot: string;
  /** Linux: the machine's byte order, which /proc/net/tcp writes addresses in; os.endianness() when left out. */
  endianness?: 'LE' | 'BE';
  /** The token, for the proof when nothing else can tell; null or left out when there is none. */
  token?: () => string | null;
}

/** Where macOS keeps lsof, and where most Linux distributions do too. */
export const LSOF_FIXED = '/usr/sbin/lsof';
/** Where Linux distributions keep ss (iproute2): /usr/sbin on Debian and Fedora, /usr/bin on Arch. */
const SS_FIXED = ['/usr/sbin/ss', '/usr/bin/ss', '/sbin/ss', '/bin/ss'];

const canRun = (file: string): boolean => {
  try {
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

/**
 * A program from the first of `fixed` that can run, else the first on PATH (absolute entries only).
 * The fixed places come first: this check decides whether the token is sent, so it does not depend on
 * PATH where the program is in its usual place.
 */
function programPath(name: string, fixed: string[], env: NodeJS.ProcessEnv): string | null {
  return fixed.find(canRun) ?? whichIn(env, name, canRun);
}

/**
 * The lsof that tells who listens on the port, or null when there is none. /usr/sbin/lsof first when it
 * is there, so on a Mac it never depends on PATH. Where lsof lives elsewhere (some Linux distributions,
 * Nix), the first lsof on PATH.
 */
export function lsofPath(env: NodeJS.ProcessEnv = process.env, fixed: string = LSOF_FIXED): string | null {
  return programPath('lsof', [fixed], env);
}

/** The ss to ask on Linux, or null: one of its usual places, else the first on PATH. */
export function ssPath(env: NodeJS.ProcessEnv = process.env, fixed: string[] = SS_FIXED): string | null {
  return programPath('ss', fixed, env);
}

/** The real machine, for whatever a caller does not pass. */
export function ownerDeps(run: Runner, timeoutMs: number, over: Partial<OwnerDeps> = {}): OwnerDeps {
  const os = over.os ?? process.platform;
  return {
    pauseMs: 2_000,
    uid: process.getuid?.(),
    procRoot: '/proc',
    ...over,
    os,
    run,
    timeoutMs,
    lsof: over.lsof === undefined ? lsofPath() : over.lsof,
    // Looked for only where it is asked.
    ss: over.ss === undefined ? (os === 'linux' ? ssPath() : null) : over.ss,
  };
}

/** Who listens on 127.0.0.1 at `port`, where the probe connects (not ::1 or *, which may sit beside another one). */
export async function listenerOwner(port: number, deps: OwnerDeps): Promise<ListenerOwner> {
  if (deps.os !== 'linux') return byLsof(port, deps);
  const tried: string[] = [];
  const lsof = await byLsof(port, deps);
  if (lsof.owner !== 'unknown') return lsof;
  tried.push(deps.lsof === null ? 'no lsof' : lsof.problem);
  const ss = await bySs(port, deps);
  if (typeof ss !== 'string') return ss;
  tried.push(ss);
  const proc = byProc(port, deps);
  if (typeof proc !== 'string') return proc;
  tried.push(proc);
  const token = deps.token?.() ?? null;
  if (token === null) {
    return {
      owner: 'unknown',
      problem:
        `Could not check who listens on port ${port}: ${and(tried)}. Install lsof or ss (iproute2); ` +
        'until then nothing of yours is confirmed there, so the token was not sent.',
    };
  }
  return byHello(port, token, deps.timeoutMs, tried);
}

const and = (parts: string[]) => (parts.length > 1 ? `${parts.slice(0, -1).join(', ')}, and ${parts.at(-1)}` : (parts[0] ?? ''));

/**
 * lsof's answer. The token keeps out other users, so one of theirs holding the port must not be sent
 * it; lsof lists theirs only to root, and the uid settles it then. An lsof that did not finish (a
 * machine under heavy load) is asked once more after the pause; only an answer counts. On a Mac the
 * problems are the whole answer; on Linux they say why the next way is asked.
 */
async function byLsof(port: number, deps: OwnerDeps): Promise<ListenerOwner> {
  const { run, timeoutMs } = deps;
  if (deps.lsof === null) {
    return {
      owner: 'unknown',
      problem:
        `Could not check who listens on port ${port}: lsof was not found (looked at ${LSOF_FIXED} and in PATH). ` +
        'Install lsof (your package manager has it); until then nothing of yours is confirmed there, so the token was not sent.',
    };
  }
  const command = deps.lsof;
  const lsof = () => run(command, ['-nP', `-iTCP@127.0.0.1:${port}`, '-sTCP:LISTEN', '-Fu'], { timeoutMs });
  let result = await lsof();
  if (result.timedOut) {
    await new Promise((resolve) => setTimeout(resolve, deps.pauseMs));
    result = await lsof();
    if (result.timedOut) {
      if (deps.os === 'linux') return { owner: 'unknown', problem: `lsof did not finish within ${Math.round(timeoutMs / 1000)} s, twice` };
      const load = `load average ${loadavg()[0]!.toFixed(1)} on ${availableParallelism()} cores`;
      return {
        owner: 'unknown',
        problem:
          `Could not check who listens on port ${port}: lsof did not finish within ${Math.round(timeoutMs / 1000)} s, twice. ` +
          `The Mac is likely under heavy load (${load}); try again when it eases. Nothing of yours was confirmed there, so the token was not sent.`,
      };
    }
  }
  if (result.spawnError || result.timedOut) {
    const failure = describeFailure('lsof', result, timeoutMs);
    if (deps.os === 'linux') return { owner: 'unknown', problem: failure };
    return { owner: 'unknown', problem: `Could not check who listens on port ${port} (${failure}), so the token was not sent.` };
  }
  const lines = result.code === 0 ? result.stdout.split('\n') : [];
  if (lines.some((line) => line === `u${deps.uid}`)) return { owner: 'mine', by: 'lsof' };
  return { owner: lines.some((line) => line.startsWith('u')) ? 'theirs' : 'nobody', by: 'lsof' };
}

/**
 * The socket in one line of `ss -e`, which prints its owner's uid as uid:<n> right before ino:<n> (and
 * leaves the uid out for root). Null unless the line has exactly one uid: and one ino:, in that order:
 * the rest of the line (a cgroup path, which a delegated account may name) cannot pass for them.
 */
function ssSocket(line: string): { uid: number; inode: number } | null {
  const fields = line.trim().split(/\s+/);
  const uids = fields.filter((f) => f.startsWith('uid:'));
  const inodes = fields.filter((f) => f.startsWith('ino:'));
  if (uids.length !== 1 || inodes.length !== 1) return null;
  const at = fields.indexOf(uids[0]!);
  const uid = /^uid:(\d+)$/.exec(uids[0]!)?.[1];
  const inode = /^ino:(\d+)$/.exec(inodes[0]!)?.[1];
  if (fields[at + 1] !== inodes[0] || uid === undefined || inode === undefined) return null;
  return { uid: Number(uid), inode: Number(inode) };
}

/**
 * Reads `ss -ltne` (iproute2, ss(8)): the sockets whose local address is 127.0.0.1:<port>, each with
 * the uid the kernel keeps for it and its inode (ssSocket); none when nothing listens there. Null when
 * a line does not say whose its socket is.
 */
export function parseSs(text: string, port: number): Array<{ uid: number; inode: number }> | null {
  const local = `127.0.0.1:${port}`;
  const sockets = text
    .split('\n')
    .filter((line) => line.trim().split(/\s+/).includes(local))
    .map(ssSocket);
  return sockets.every((s) => s !== null) ? sockets : null;
}

/** ss's answer, or why it gave none. Its sockets are held to the same rule as /proc's (allMine). */
async function bySs(port: number, deps: OwnerDeps): Promise<ListenerOwner | string> {
  if (deps.ss === null) return 'no ss';
  const result = await deps.run(deps.ss, ['-ltne', 'sport', '=', `:${port}`], { timeoutMs: deps.timeoutMs });
  if (result.code !== 0) return describeFailure('ss', result, deps.timeoutMs);
  const sockets = parseSs(result.stdout, port);
  if (sockets === null) return 'ss did not say whose the socket is';
  if (sockets.length === 0) return { owner: 'nobody', by: 'ss' };
  return { owner: allMine(sockets, deps) ? 'mine' : 'theirs', by: 'ss' };
}

/**
 * The listening sockets on 127.0.0.1 at `port` in /proc/net/tcp (proc_net_tcp in the kernel's docs):
 * local address and port in hex, the address in the machine's byte order (127.0.0.1 is 0100007F on a
 * little-endian machine, 7F000001 on a big-endian one; the other form is another address, 1.0.0.127),
 * st 0A for LISTEN, then the socket owner's uid and its inode.
 */
export function parseProcNetTcp(text: string, port: number, order: 'LE' | 'BE' = endianness()): Array<{ uid: number; inode: number }> {
  const local = `${order === 'LE' ? '0100007F' : '7F000001'}:${port.toString(16).toUpperCase().padStart(4, '0')}`;
  const sockets: Array<{ uid: number; inode: number }> = [];
  for (const line of text.split('\n')) {
    const f = line.trim().split(/\s+/);
    if (!/^\d+:$/.test(f[0] ?? '') || (f[1] ?? '').toUpperCase() !== local || f[3] !== '0A') continue;
    if (!/^\d+$/.test(f[7] ?? '') || !/^\d+$/.test(f[9] ?? '')) continue;
    sockets.push({ uid: Number(f[7]), inode: Number(f[9]) });
  }
  return sockets;
}

/** For each socket inode, the pids of the processes whose fds you can read (your own) that hold it. */
function holders(procRoot: string, inodes: Set<number>): Map<number, number[]> {
  const pids = new Map<number, number[]>();
  let entries: string[] = [];
  try {
    entries = readdirSync(procRoot).filter((name) => /^\d+$/.test(name));
  } catch {
    return pids;
  }
  for (const pid of entries) {
    const fdDir = path.join(procRoot, pid, 'fd');
    let fds: string[];
    try {
      fds = readdirSync(fdDir);
    } catch {
      continue; // Another account's process, or gone.
    }
    for (const fd of fds) {
      let target = '';
      try {
        target = readlinkSync(path.join(fdDir, fd));
      } catch {
        continue;
      }
      const inode = Number(/^socket:\[(\d+)\]$/.exec(target)?.[1]);
      if (inodes.has(inode) && !pids.get(inode)?.includes(Number(pid))) pids.set(inode, [...(pids.get(inode) ?? []), Number(pid)]);
    }
  }
  return pids;
}

/** A process's real and effective uid, from the Uid: line of /proc/<pid>/status; null when unreadable. */
function processUids(procRoot: string, pid: number): number[] | null {
  try {
    const line = /^Uid:\s+(\d+)\s+(\d+)/m.exec(readFileSync(path.join(procRoot, String(pid), 'status'), 'utf8'));
    return line ? [Number(line[1]), Number(line[2])] : null;
  } catch {
    return null;
  }
}

/**
 * Whether every socket is yours, one by one. A socket held by processes you can see (/proc/<pid>/fd,
 * readable for your own processes only) is yours when each of them runs as you (their Uid: line): one
 * held by a process of another account counts as theirs, even one you made. A socket no process you can
 * see holds is yours when the kernel names you its owner (the uid in /proc/net/tcp).
 */
function allMine(sockets: Array<{ uid: number; inode: number }>, deps: OwnerDeps): boolean {
  const held = holders(deps.procRoot, new Set(sockets.map((s) => s.inode)));
  return sockets.every((socket) => {
    const pids = held.get(socket.inode) ?? [];
    if (pids.length === 0) return socket.uid === deps.uid;
    return pids.every((pid) => processUids(deps.procRoot, pid)?.every((uid) => uid === deps.uid) === true);
  });
}

/** /proc's answer, or why it gave none: the sockets' lines in /proc/net/tcp, then allMine. */
function byProc(port: number, deps: OwnerDeps): ListenerOwner | string {
  let text: string;
  try {
    text = readFileSync(path.join(deps.procRoot, 'net', 'tcp'), 'utf8');
  } catch {
    return '/proc/net/tcp could not be read';
  }
  const sockets = parseProcNetTcp(text, port, deps.endianness);
  if (sockets.length === 0) return { owner: 'nobody', by: 'proc' };
  return { owner: allMine(sockets, deps) ? 'mine' : 'theirs', by: 'proc' };
}

/** What /api/hello?name=<CLI> answers (helloProof in src/server.ts, public/handshake.js): HMAC-SHA256 under the token. */
export function helloSignature(token: string, port: number, nonce: string): string {
  return createHmac('sha256', token).update(`${CLI}-hello:${port}:${nonce}`).digest('hex');
}

/**
 * Asks the listener to prove it holds the token, with a fresh nonce: the proof says nothing of the
 * token, and the token is not sent. A refused connection is nobody; an answer without the proof (a
 * stranger, or a Bulbboard with another token) is theirs.
 */
/** /api/hello's answer is under 100 bytes; whatever answers on the port gets this much read, no more. */
const HELLO_MAX_BYTES = 4096;

/** The body's text, or null when it is longer than `max` bytes (the rest is not read) or cannot be read. */
async function readAtMost(res: Response, max: number): Promise<string | null> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks).toString('utf8');
      size += value.byteLength;
      if (size > max) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  }
}

async function byHello(port: number, token: string, timeoutMs: number, tried: string[]): Promise<ListenerOwner> {
  const nonce = randomBytes(32).toString('hex');
  let body: unknown;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/hello?nonce=${nonce}&name=${CLI}`, { signal: AbortSignal.timeout(timeoutMs), redirect: 'error' });
    if (res.status === 200) {
      const text = await readAtMost(res, HELLO_MAX_BYTES);
      try {
        body = text === null ? null : JSON.parse(text);
      } catch {
        body = null;
      }
    } else {
      await res.body?.cancel().catch(() => {});
    }
  } catch (err) {
    const code = (err as { cause?: { code?: unknown } }).cause?.code;
    if (code === 'ECONNREFUSED') return { owner: 'nobody', by: 'hello' };
    return {
      owner: 'unknown',
      problem:
        `Could not check who listens on port ${port}: ${and(tried)}, and the listener did not answer whether it holds your token ` +
        `(${err instanceof Error ? err.message : String(err)}). Nothing of yours was confirmed there, so the token was not sent.`,
    };
  }
  const proof = (body as { proof?: unknown } | null)?.proof;
  const expected = Buffer.from(helloSignature(token, port, nonce));
  const given = Buffer.from(typeof proof === 'string' ? proof : '');
  const proven = given.length === expected.length && timingSafeEqual(given, expected);
  return { owner: proven ? 'mine' : 'theirs', by: 'hello' };
}
