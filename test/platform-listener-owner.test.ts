import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { type Server, createServer as createHttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listenerGuard, listenerProblem, ownListener } from '../src/launch.ts';
import { type OwnerDeps, helloSignature, listenerOwner, parseProcNetTcp, parseSs, ssPath } from '../src/platform/listenerOwner.ts';
import type { RunResult, Runner } from '../src/run.ts';
import { CLI } from '../src/brand.ts';
import { createServer, helloProof } from '../src/server.ts';
import type { DashboardState } from '../src/state.ts';
import { noSessions, result, scratch, SERVER_MODULES } from './helpers.ts';

const ME = 1000;
const PORT = 4747;
const LSOF = '/fake/lsof';
const SS = '/fake/ss';

/**
 * ss -ltne as iproute2 prints it (ss(8): -l listening, -t TCP, -n numeric, -e extended,
 * which adds uid:<n> when the socket's owner is not root, ino: and sk:). Written by hand from the man page.
 */
const SS_HEADER = 'State  Recv-Q Send-Q Local Address:Port Peer Address:Port Process';
const ssLine = (local: string, extra: string) => `LISTEN 0      511        ${local}      0.0.0.0:*    ${extra}`;

/**
 * /proc/net/tcp as the kernel prints it (Documentation/networking/proc_net_tcp.rst): addresses in hex,
 * 127.0.0.1 as 0100007F on a little-endian machine, the port as 4 hex digits (4747 = 128B), st 0A LISTEN,
 * then uid and inode. Written by hand.
 */
const TCP_HEADER = '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode';
const tcpLine = (sl: number, local: string, st: string, uid: number, inode: number) =>
  `   ${sl}: ${local} 00000000:0000 ${st} 00000000:00000000 00:00000000 00000000  ${uid}        0 ${inode} 1 0000000000000000 100 0 0 10 0`;

/** A /proc in a temp folder: net/tcp, and for each process its status (Uid line) and fd links. */
function fakeProc(tcp: string | null, processes: Array<{ pid: number; uid: number; sockets: number[] }> = []): string {
  const root = scratch(null, 'proc');
  if (tcp !== null) {
    mkdirSync(path.join(root, 'net'));
    writeFileSync(path.join(root, 'net', 'tcp'), tcp);
  }
  for (const p of processes) {
    const dir = path.join(root, String(p.pid));
    mkdirSync(path.join(dir, 'fd'), { recursive: true });
    writeFileSync(path.join(dir, 'status'), `Name:\tnode\nPid:\t${p.pid}\nUid:\t${p.uid}\t${p.uid}\t${p.uid}\t${p.uid}\nGid:\t${p.uid}\t${p.uid}\t${p.uid}\t${p.uid}\n`);
    symlinkSync('/dev/null', path.join(dir, 'fd', '0'));
    p.sockets.forEach((inode, i) => symlinkSync(`socket:[${inode}]`, path.join(dir, 'fd', String(20 + i))));
  }
  // Not a process: proc's other entries must not trip the scan.
  writeFileSync(path.join(root, 'meminfo'), 'MemTotal: 1 kB\n');
  return root;
}

/** A runner that answers each program from `answers` and writes down every call. */
function runner(answers: Record<string, RunResult>) {
  const calls: Array<{ command: string; args: string[] }> = [];
  const run: Runner = async (command, args) => {
    calls.push({ command, args });
    return answers[command] ?? result({ code: null, spawnError: `spawn ${command} ENOENT` });
  };
  return { run, calls };
}

function deps(over: Partial<OwnerDeps>): OwnerDeps {
  return { os: 'linux', run: runner({}).run, timeoutMs: 1000, pauseMs: 0, uid: ME, lsof: null, ss: null, procRoot: fakeProc(null), endianness: 'LE', ...over };
}

describe('who listens on the port, on Linux', () => {
  it('asks lsof first when there is one, with the same arguments as on a Mac, and nothing else', async () => {
    const { run, calls } = runner({ [LSOF]: result({ stdout: `p4242\nu${ME}\nf14\n` }) });
    const answer = await listenerOwner(PORT, deps({ run, lsof: LSOF, ss: SS }));
    assert.deepEqual(answer, { owner: 'mine', by: 'lsof' });
    assert.deepEqual(calls, [{ command: LSOF, args: ['-nP', '-iTCP@127.0.0.1:4747', '-sTCP:LISTEN', '-Fu'] }]);
  });

  it('asks ss -ltne for the port when there is no lsof, and takes the socket’s uid from it', async () => {
    const yours = [SS_HEADER, ssLine('127.0.0.1:4747', `uid:${ME} ino:48213 sk:9 cgroup:/user.slice <->`)].join('\n');
    const { run, calls } = runner({ [SS]: result({ stdout: yours }) });
    assert.deepEqual(await listenerOwner(PORT, deps({ run, ss: SS })), { owner: 'mine', by: 'ss' });
    assert.deepEqual(calls, [{ command: SS, args: ['-ltne', 'sport', '=', ':4747'] }]);
  });

  it('holds ss’s socket to the same rule as /proc’s: the processes you can see holding it count, else its uid', async () => {
    const yours = [SS_HEADER, ssLine('127.0.0.1:4747', `uid:${ME} ino:48213 sk:9 <->`)].join('\n');
    const { run } = runner({ [SS]: result({ stdout: yours }) });
    // Made by you, handed over to another account's process: theirs, as /proc says.
    const handedOver = fakeProc(null, [{ pid: 2345, uid: 1001, sockets: [48213] }]);
    assert.deepEqual(await listenerOwner(PORT, deps({ run, ss: SS, procRoot: handedOver })), { owner: 'theirs', by: 'ss' });
    const held = fakeProc(null, [{ pid: 2345, uid: ME, sockets: [48213] }]);
    assert.deepEqual(await listenerOwner(PORT, deps({ run, ss: SS, procRoot: held })), { owner: 'mine', by: 'ss' });
  });

  it('reads ss: the socket’s uid and inode, only on 127.0.0.1 at the port, and a line that does not say', () => {
    const line = (local: string, extra: string) => [SS_HEADER, ssLine(local, extra)].join('\n');
    assert.deepEqual(parseSs(line('127.0.0.1:4747', `uid:${ME} ino:1 sk:2 <->`), PORT), [{ uid: ME, inode: 1 }]);
    assert.deepEqual(parseSs(line('127.0.0.1:4747', 'uid:1001 ino:7 sk:2 <->'), PORT), [{ uid: 1001, inode: 7 }]);
    assert.deepEqual(parseSs(line('0.0.0.0:4747', `uid:${ME} ino:1 sk:2 <->`), PORT), [], '* or 0.0.0.0 may sit beside another one on 127.0.0.1');
    assert.deepEqual(parseSs(line('127.0.0.1:47470', `uid:${ME} ino:1 sk:2 <->`), PORT), []);
    assert.deepEqual(parseSs(SS_HEADER, PORT), []);
    assert.deepEqual(parseSs('', PORT), []);
    // A root socket: ss leaves uid out when it is 0.
    assert.deepEqual(parseSs(line('127.0.0.1:4747', 'ino:1 sk:2 <->'), PORT), null);
  });

  it('says ss’s yours, theirs and nobody from those sockets', async () => {
    const answer = async (out: string) => listenerOwner(PORT, deps({ run: runner({ [SS]: result({ stdout: out }) }).run, ss: SS }));
    assert.deepEqual(await answer([SS_HEADER, ssLine('127.0.0.1:4747', 'uid:1001 ino:7 sk:2 <->')].join('\n')), { owner: 'theirs', by: 'ss' });
    assert.deepEqual(await answer(SS_HEADER), { owner: 'nobody', by: 'ss' });
  });

  it('takes the uid only right before ino:, and not from a line with two, such as a cgroup path that holds one', () => {
    const line = (extra: string) => [SS_HEADER, ssLine('127.0.0.1:4747', extra)].join('\n');
    // A root socket (no uid of its own) in a cgroup whose name a delegated account chose.
    assert.deepEqual(parseSs(line(`ino:1 sk:2 cgroup:/user.slice/x uid:${ME} y <->`), PORT), null);
    assert.deepEqual(parseSs(line(`uid:1001 ino:1 sk:2 cgroup:/x uid:${ME} ino:5 <->`), PORT), null);
    assert.deepEqual(parseSs(line(`ino:1 uid:${ME} sk:2 <->`), PORT), null, 'uid after ino: not where ss prints it');
    assert.deepEqual(parseSs(line(`uid:${ME} ino:1 sk:2 cgroup:/user.slice/user-${ME}.slice <->`), PORT), [{ uid: ME, inode: 1 }]);
  });

  it('reads /proc when neither lsof nor ss is there: the process that holds the socket and its Uid', async () => {
    const tcp = [TCP_HEADER, tcpLine(0, '0100007F:128B', '0A', ME, 48213)].join('\n');
    const mine = fakeProc(tcp, [{ pid: 2345, uid: ME, sockets: [48213] }]);
    assert.deepEqual(await listenerOwner(PORT, deps({ procRoot: mine })), { owner: 'mine', by: 'proc' });
    // The socket says yours, the process holding it is not (it was handed over): the process counts.
    const handedOver = fakeProc(tcp, [{ pid: 2345, uid: 1001, sockets: [48213] }]);
    assert.deepEqual(await listenerOwner(PORT, deps({ procRoot: handedOver })), { owner: 'theirs', by: 'proc' });
  });

  it('reads /proc/net/tcp’s uid when no process of yours holds the socket (another account’s fds are not readable)', async () => {
    const theirs = [TCP_HEADER, tcpLine(0, '0100007F:128B', '0A', 1001, 777)].join('\n');
    assert.deepEqual(await listenerOwner(PORT, deps({ procRoot: fakeProc(theirs, [{ pid: 9, uid: ME, sockets: [5] }]) })), { owner: 'theirs', by: 'proc' });
    const root = [TCP_HEADER, tcpLine(0, '0100007F:128B', '0A', 0, 777)].join('\n');
    assert.deepEqual(await listenerOwner(PORT, deps({ procRoot: fakeProc(root) })), { owner: 'theirs', by: 'proc' });
  });

  it('decides socket by socket: one held by a process of yours does not vouch for another account’s beside it', async () => {
    // Two listeners on 127.0.0.1:4747: 777 another account's (its fds are not readable), 48213 yours.
    const tcp = [TCP_HEADER, tcpLine(0, '0100007F:128B', '0A', 1001, 777), tcpLine(1, '0100007F:128B', '0A', ME, 48213)].join('\n');
    const both = fakeProc(tcp, [{ pid: 2345, uid: ME, sockets: [48213] }]);
    assert.deepEqual(await listenerOwner(PORT, deps({ procRoot: both })), { owner: 'theirs', by: 'proc' });
    // A socket that says yours with no process you can see beside one held by your process: yours.
    const yoursTwice = [TCP_HEADER, tcpLine(0, '0100007F:128B', '0A', ME, 777), tcpLine(1, '0100007F:128B', '0A', ME, 48213)].join('\n');
    assert.deepEqual(await listenerOwner(PORT, deps({ procRoot: fakeProc(yoursTwice, [{ pid: 2345, uid: ME, sockets: [48213] }]) })), { owner: 'mine', by: 'proc' });
    // A socket held by two processes, one of them another account's: theirs.
    const one = [TCP_HEADER, tcpLine(0, '0100007F:128B', '0A', ME, 48213)].join('\n');
    const shared = fakeProc(one, [{ pid: 2345, uid: ME, sockets: [48213] }, { pid: 2346, uid: 1001, sockets: [48213] }]);
    assert.deepEqual(await listenerOwner(PORT, deps({ procRoot: shared })), { owner: 'theirs', by: 'proc' });
  });

  it('reads 127.0.0.1 in the machine’s own byte order only: 7F000001 is 1.0.0.127 on a little-endian one', async () => {
    const le = [TCP_HEADER, tcpLine(0, '0100007F:128B', '0A', ME, 4)].join('\n');
    const be = [TCP_HEADER, tcpLine(0, '7F000001:128B', '0A', ME, 9)].join('\n');
    assert.deepEqual(parseProcNetTcp(le, PORT, 'LE'), [{ uid: ME, inode: 4 }]);
    assert.deepEqual(parseProcNetTcp(be, PORT, 'LE'), []);
    assert.deepEqual(parseProcNetTcp(be, PORT, 'BE'), [{ uid: ME, inode: 9 }]);
    assert.deepEqual(parseProcNetTcp(le, PORT, 'BE'), []);
    assert.deepEqual(await listenerOwner(PORT, deps({ procRoot: fakeProc(be), endianness: 'LE' })), { owner: 'nobody', by: 'proc' });
  });

  it('reads /proc/net/tcp lines: only LISTEN on 127.0.0.1 at the port counts', () => {
    const tcp = [
      TCP_HEADER,
      tcpLine(0, '00000000:128B', '0A', 1001, 1), // 0.0.0.0
      tcpLine(1, '0100007F:128B', '01', 1001, 2), // ESTABLISHED
      tcpLine(2, '0100007F:128C', '0A', 1001, 3), // port 4748
      tcpLine(3, '0100007F:128B', '0A', ME, 4),
    ].join('\n');
    assert.deepEqual(parseProcNetTcp(tcp, PORT, 'LE'), [{ uid: ME, inode: 4 }]);
    assert.deepEqual(parseProcNetTcp(TCP_HEADER, PORT, 'LE'), []);
  });

  it('says nobody when /proc/net/tcp has no listener there', async () => {
    const tcp = [TCP_HEADER, tcpLine(0, '0100007F:1F90', '0A', ME, 1)].join('\n');
    assert.deepEqual(await listenerOwner(PORT, deps({ procRoot: fakeProc(tcp) })), { owner: 'nobody', by: 'proc' });
  });

  it('goes on to the next way when one cannot answer: lsof that does not start, ss that fails, then /proc', async () => {
    const { run, calls } = runner({ [LSOF]: result({ code: null, spawnError: 'spawn /fake/lsof EACCES' }), [SS]: result({ code: 1, stderr: 'Cannot open netlink socket' }) });
    const tcp = [TCP_HEADER, tcpLine(0, '0100007F:128B', '0A', 1001, 3)].join('\n');
    assert.deepEqual(await listenerOwner(PORT, deps({ run, lsof: LSOF, ss: SS, procRoot: fakeProc(tcp) })), { owner: 'theirs', by: 'proc' });
    assert.deepEqual(calls.map((c) => c.command), [LSOF, SS]);
  });

  it('goes on past an lsof that did not finish twice, and past an ss line that does not say whose it is', async () => {
    const root = [SS_HEADER, ssLine('127.0.0.1:4747', 'ino:1 sk:2 <->')].join('\n');
    const { run, calls } = runner({ [LSOF]: result({ code: null, timedOut: true }), [SS]: result({ stdout: root }) });
    const tcp = [TCP_HEADER, tcpLine(0, '0100007F:128B', '0A', 0, 3)].join('\n');
    assert.deepEqual(await listenerOwner(PORT, deps({ run, lsof: LSOF, ss: SS, procRoot: fakeProc(tcp) })), { owner: 'theirs', by: 'proc' });
    assert.deepEqual(calls.map((c) => c.command), [LSOF, LSOF, SS]);
  });

  it('cannot tell when none of the three works and there is no token to ask with, and says what it tried', async () => {
    const answer = await listenerOwner(PORT, deps({}));
    assert.equal(answer.owner, 'unknown');
    assert.match(answer.owner === 'unknown' ? answer.problem : '', /^Could not check who listens on port 4747: no lsof, no ss, and \/proc\/net\/tcp could not be read\b.*so the token was not sent\.$/);
  });
});

describe('the HMAC proof as the last way, when lsof, ss and /proc cannot tell', () => {
  const TOKEN = 'test-token-0123456789';
  const page = (token: string) =>
    createServer({
      token,
      publicDir: fileURLToPath(new URL('../public', import.meta.url)),
      ...SERVER_MODULES,
      getState: () => ({ generatedAt: 1 }) as unknown as DashboardState,
      getSessions: noSessions,
      operator: () => 'Ada',
      refresh: () => true,
      actions: {},
      connectTerminal: () => false,
    });
  const servers: Server[] = [];
  const listen = (server: Server) =>
    new Promise<number>((resolve) => {
      servers.push(server);
      server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
    });
  let yours = 0;
  let anotherToken = 0;
  let stranger = 0;
  let closed = 0;
  let padded = 0;
  /** What reached the stranger: it must never see the token. */
  const strangerSaw: string[] = [];
  before(async () => {
    yours = await listen(page(TOKEN));
    anotherToken = await listen(page('another-token-0123456789'));
    stranger = await listen(
      createHttpServer((req, res) => {
        strangerSaw.push(`${req.url} ${req.headers.authorization ?? ''}`);
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ proof: '00'.repeat(32) }));
      }),
    );
    // Holds the token and proves it, in an answer padded past 4 KB.
    padded = await listen(
      createHttpServer((req, res) => {
        const nonce = new URL(req.url ?? '/', 'http://127.0.0.1').searchParams.get('nonce') ?? '';
        const proof = helloProof(TOKEN, padded, nonce, CLI);
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(`{"proof":"${proof}"}${' '.repeat(5000)}`);
      }),
    );
    const gone = createHttpServer();
    closed = await listen(gone);
    await new Promise((resolve) => gone.close(resolve));
  });
  after(() => {
    for (const s of servers) {
      s.closeAllConnections?.();
      s.close();
    }
  });

  it('signs the way the server does', () => {
    assert.equal(helloSignature(TOKEN, 4747, 'ab'.repeat(16)), helloProof(TOKEN, 4747, 'ab'.repeat(16), CLI));
  });

  it('says yours when the listener proves it holds your token, and never sends the token', async () => {
    assert.deepEqual(await listenerOwner(yours, deps({ token: () => TOKEN })), { owner: 'mine', by: 'hello' });
  });

  it('says theirs when the listener cannot prove it (another token, a stranger), and the stranger never sees the token', async () => {
    assert.deepEqual(await listenerOwner(anotherToken, deps({ token: () => TOKEN })), { owner: 'theirs', by: 'hello' });
    assert.deepEqual(await listenerOwner(stranger, deps({ token: () => TOKEN })), { owner: 'theirs', by: 'hello' });
    assert.equal(strangerSaw.length, 1);
    assert.match(strangerSaw[0]!, /^\/api\/hello\?nonce=[0-9a-f]{64}&name=bulbboard $/);
    assert.ok(!strangerSaw[0]!.includes(TOKEN));
  });

  it('reads at most 4 KB of the answer: a longer one counts as theirs, whatever it holds', async () => {
    assert.deepEqual(await listenerOwner(padded, deps({ token: () => TOKEN })), { owner: 'theirs', by: 'hello' });
  });

  it('says nobody when nothing listens on the port', async () => {
    assert.deepEqual(await listenerOwner(closed, deps({ token: () => TOKEN })), { owner: 'nobody', by: 'hello' });
  });

  it('reaches the CLI’s guard and the start’s probe, which hand it the token', async () => {
    const linux = { os: 'linux' as const, uid: ME, ss: null, procRoot: fakeProc(null) };
    const nothing = runner({}).run;
    assert.equal(await listenerGuard(yours, nothing, 1000, { ...linux, token: () => TOKEN }).problem(), null);
    assert.match((await listenerGuard(yours, nothing, 1000, linux).problem()) ?? '', /^Could not check who listens/, 'no token, no proof');
    assert.equal(await ownListener(yours, nothing, 1000, { ...linux, token: () => TOKEN }), true);
  });

  it('is not asked while lsof, ss or /proc can answer', async () => {
    const tcp = [TCP_HEADER, tcpLine(0, '0100007F:128B', '0A', 1001, 3)].join('\n');
    let asked = 0;
    const answer = await listenerOwner(PORT, deps({ procRoot: fakeProc(tcp), token: () => (asked++, TOKEN) }));
    assert.deepEqual(answer, { owner: 'theirs', by: 'proc' });
    assert.equal(asked, 0);
  });
});

describe('who listens on the port, on a Mac', () => {
  it('asks only lsof, as before: no ss, no /proc, no HMAC proof', async () => {
    const { run, calls } = runner({ [SS]: result({ stdout: [SS_HEADER, ssLine('127.0.0.1:4747', `uid:${ME}`)].join('\n') }) });
    const tcp = [TCP_HEADER, tcpLine(0, '0100007F:128B', '0A', ME, 3)].join('\n');
    let asked = 0;
    const answer = await listenerOwner(PORT, deps({ os: 'darwin', run, ss: SS, procRoot: fakeProc(tcp), token: () => (asked++, 'tok') }));
    assert.equal(answer.owner, 'unknown');
    assert.match(answer.owner === 'unknown' ? answer.problem : '', /^Could not check who listens on port 4747: lsof was not found/);
    assert.deepEqual(calls, []);
    assert.equal(asked, 0);
  });
});

describe('listenerProblem on Linux', () => {
  it('sends the token only to yours, and says nothing of yours listens for theirs and nobody', async () => {
    const at = (uid: number) => fakeProc([TCP_HEADER, tcpLine(0, '0100007F:128B', '0A', uid, 3)].join('\n'));
    const none = runner({}).run;
    assert.equal(await listenerProblem(PORT, none, 1000, 0, null, { os: 'linux', uid: ME, ss: null, endianness: 'LE', procRoot: at(ME) }), null);
    assert.equal(
      await listenerProblem(PORT, none, 1000, 0, null, { os: 'linux', uid: ME, ss: null, endianness: 'LE', procRoot: at(1001) }),
      'Nothing of yours listens on 127.0.0.1:4747 (is Bulbboard running?), so the token was not sent there.',
    );
    assert.match((await listenerProblem(PORT, none, 1000, 0, null, { os: 'linux', uid: ME, ss: null, procRoot: fakeProc(null) })) ?? '', /^Could not check who listens on port 4747: no lsof, no ss/);
  });
});

describe('where ss lives', () => {
  let bin = '';
  let missing = '';
  before(() => {
    const dir = scratch(null, 'ss');
    bin = path.join(dir, 'bin');
    mkdirSync(bin);
    writeFileSync(path.join(bin, 'ss'), '#!/bin/sh\n');
    chmodSync(path.join(bin, 'ss'), 0o755);
    missing = path.join(dir, 'no-such', 'ss');
  });

  it('is one of the fixed places first, whatever PATH holds', () => {
    assert.equal(ssPath({ PATH: '/nowhere' }, [missing, path.join(bin, 'ss')]), path.join(bin, 'ss'));
  });

  it('is found on PATH, split with the platform’s delimiter, when it is in none of them', () => {
    assert.equal(ssPath({ PATH: ['/nowhere', 'relative', bin].join(path.delimiter) }, [missing]), path.join(bin, 'ss'));
    assert.equal(ssPath({ PATH: 'relative' }, [missing]), null);
  });
});
