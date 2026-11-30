// The sender of a loopback connection, found by its process (src/platform/peerProcess.ts): the parsers, the
// walks, the checks of the session's process, Linux's /proc from fixtures (it runs on macOS too: CI has no
// Linux run yet), macOS's ps and lsof on a fake runner, and the real machine with the time it takes.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { type Server, createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import {
  type Connection,
  type Lookup,
  type PeerDeps,
  type ProcessTable,
  type TreeAnswer,
  type TreeLookup,
  bootTime,
  chainOf,
  lookUp,
  isClaudeCode,
  lookUpTrees,
  processName,
  parseLsofEnds,
  parsePsTable,
  parseStat,
  peerDeps,
  peerUnder,
  rootProblem,
  senderEnd,
  senderInode,
  treeOf,
} from '../src/platform/peerProcess.ts';
import { type RunResult, type Runner, run } from '../src/run.ts';
import { scratch } from './helpers.ts';

const CONN: Connection = { peerPort: 52344, serverPort: 4747 };
const ran = (over: Partial<RunResult>): RunResult => ({ code: 0, stdout: '', stderr: '', timedOut: false, spawnError: null, durationMs: 1, truncated: false, ...over });
const fixture = (name: string) => readFileSync(new URL(`fixtures/${name}`, import.meta.url), 'utf8');

describe('peerProcess parsers', () => {
  it('reads the pids that hold each socket from lsof -Fpn, and the sender\'s end of a connection only', () => {
    const rows: Array<[string, string, number[]]> = [
      ['the sender', 'p102\nf13\nn127.0.0.1:52344->127.0.0.1:4747\n', [102]],
      ['the server\'s own end is not the sender', 'p50\nf9\nn127.0.0.1:4747->127.0.0.1:52344\n', []],
      ['another port pair', 'p7\nf3\nn127.0.0.1:52345->127.0.0.1:4747\nn127.0.0.1:52344->127.0.0.1:4748\n', []],
      ['two holders (an inherited fd), each once', 'p102\nn127.0.0.1:52344->127.0.0.1:4747\nn127.0.0.1:52344->127.0.0.1:4747\np103\nn127.0.0.1:52344->127.0.0.1:4747\n', [102, 103]],
      ['a name under a broken pid line counts for nobody', 'p102\nf3\npabc\nn127.0.0.1:52344->127.0.0.1:4747\n', []],
      ['a name with more after it is another socket', 'p9\nn127.0.0.1:52344->127.0.0.1:4747 (ESTABLISHED)\n', []],
    ];
    for (const [what, stdout, want] of rows) assert.deepEqual(parseLsofEnds(stdout).get(senderEnd(CONN)) ?? [], want, what);
  });

  it('reads parents and start times from ps -o pid=,ppid=,lstart= in the C locale', () => {
    const table = parsePsTable('    1     0 Mon Nov 23 08:00:01 2026\n  100     1 Thu Nov 26 22:10:05 2026\n  101   100\n junk line\n');
    assert.deepEqual([...table.parents], [[1, 0], [100, 1], [101, 100]]);
    assert.equal(table.started.get(100), new Date(2026, 10, 26, 22, 10, 5).getTime());
    assert.equal(table.started.has(101), false, 'a start it cannot read is no start');
  });

  it('reads the parent and the start from /proc/<pid>/stat, whatever the command name holds, and the boot time from /proc/stat', () => {
    const lines = fixture('proc-stat-lines.synthetic.txt').trim().split('\n');
    const rows: Array<[string, { ppid: number; startTicks: number } | null]> = [
      [lines[3]!, { ppid: 900, startTicks: 120000 }],
      [lines[4]!, { ppid: 1000, startTicks: 125000 }], // (bash (login)): spaces and parentheses in the name
      ['102 (a\nb) S 5 1 1', null], // too few fields for a start
      ['not a stat line', null],
    ];
    for (const [stat, want] of rows) assert.deepEqual(parseStat(stat), want, stat.slice(0, 30));
    assert.equal(bootTime(fixture('proc-stat.synthetic.txt')), 1795700000);
    assert.equal(bootTime('cpu 1 2 3\n'), null);
  });

  it('finds the sender\'s socket in /proc/net/tcp: both ends on 127.0.0.1, established, in the machine\'s byte order', () => {
    const tcp = fixture('proc-net-tcp.synthetic.txt');
    const rows: Array<[string, Connection, 'LE' | 'BE', number | null]> = [
      ['the sender of one connection', CONN, 'LE', 777],
      ['the sender of another', { peerPort: 52345, serverPort: 4747 }, 'LE', 888],
      ['the other byte order is another address', CONN, 'BE', null],
      ['a socket in TIME_WAIT is no sender', { peerPort: 52346, serverPort: 4747 }, 'LE', null],
    ];
    for (const [what, conn, order, want] of rows) assert.equal(senderInode(tcp, conn, order), want, what);
    const be = '   1: 7F000001:CC78 7F000001:128B 01 00000000:00000000 00:00000000 00000000  1000        0 556 1\n';
    assert.equal(senderInode(be, CONN, 'BE'), 556, 'big-endian');
    assert.equal(senderInode(be.replace(' 01 ', ' 0A '), CONN, 'BE'), null, 'a listener is no sender');
  });

  it('walks a tree down from a root and a chain up from a process, through loops and missing parents', () => {
    const parents = new Map([[1, 0], [100, 1], [101, 100], [102, 101], [103, 100], [200, 1], [300, 301], [301, 300]]);
    assert.deepEqual(treeOf(100, parents).sort(), [100, 101, 102, 103]);
    assert.deepEqual(treeOf(300, parents).sort(), [300, 301], 'a loop ends the walk down');
    assert.deepEqual(treeOf(999, parents), [999], 'a root with nothing under it is the tree');
    assert.deepEqual(chainOf(102, parents), [102, 101, 100, 1]);
    assert.deepEqual(chainOf(300, parents), [300, 301], 'a loop ends the walk up');
    assert.deepEqual(chainOf(999, parents), [999]);
  });

  it('refuses a session process that is pid 1, gone, younger than the session, shared with another session or a parent of one', () => {
    const table: ProcessTable = {
      parents: new Map([[1, 0], [100, 1], [101, 100], [103, 101], [200, 1], [300, 1]]),
      started: new Map([[100, 10_000], [101, 11_000], [103, 12_000], [200, 20_000]]),
    };
    const at = (over: Partial<Lookup>): Lookup => ({ conn: CONN, root: 100, startedAt: 12_000, others: [200], ...over });
    const rows: Array<[string, Lookup, RegExp | null]> = [
      ['its own process, older than the session (a spare that took the session)', at({}), null],
      ['started within the clock slack', at({ startedAt: 9_000 }), null],
      ['pid 1', at({ root: 1 }), /no process to look under/],
      ['gone', at({ root: 400 }), /process 400 is gone/],
      ['a start it could not read', at({ root: 300 }), /start of process 300 could not be read/],
      ['started after the session: its pid was reused', at({ startedAt: 7_999 }), /started after the session did/],
      ['another session has the same process', at({ others: [100] }), /another session has the same process 100/],
      ['another session runs under it', at({ others: [103] }), /another session runs under process 100/],
    ];
    for (const [what, request, want] of rows) {
      const problem = rootProblem(request, table);
      if (want === null) assert.equal(problem, null, what);
      else assert.match(problem ?? '', want, what);
    }
  });
});

describe('lookUp', () => {
  /** /proc from the fixtures: net/tcp, stat and each process's stat line, and the fds (made here: links cannot be fixtures). */
  function fixtureProc(dir: string, { tcp = true, boot = true } = {}): string {
    const root = path.join(dir, 'proc');
    mkdirSync(path.join(root, 'net'), { recursive: true });
    if (tcp) writeFileSync(path.join(root, 'net', 'tcp'), fixture('proc-net-tcp.synthetic.txt'));
    if (boot) writeFileSync(path.join(root, 'stat'), fixture('proc-stat.synthetic.txt'));
    for (const line of fixture('proc-stat-lines.synthetic.txt').trim().split('\n')) {
      const pid = line.split(' ')[0]!;
      mkdirSync(path.join(root, pid, 'fd'), { recursive: true });
      writeFileSync(path.join(root, pid, 'stat'), `${line}\n`);
    }
    const sockets: Record<string, number[]> = { 500: [600, 778, 889], 1002: [777], 2001: [888] };
    for (const [pid, inodes] of Object.entries(sockets)) for (const [i, inode] of inodes.entries()) symlinkSync(`socket:[${inode}]`, path.join(root, pid, 'fd', String(i + 3)));
    symlinkSync('/dev/null', path.join(root, '1002', 'fd', '0'));
    return root;
  }
  const linux = (procRoot: string): PeerDeps => ({ os: 'linux', run: async () => ran({}), lsof: null, ps: null, procRoot, endianness: 'LE', self: 500, timeoutMs: 1000 });
  // From the fixtures: btime 1795700000 s; the orchestrator's process (1000) started 120000 ticks (100 a second)
  // after boot, the CLI under it (1002) 126000, the worker's (2000) 130000.
  const startOf = (ticks: number) => (1795700000 + ticks / 100) * 1000;
  const ORCH_START = startOf(120000);
  const A: Connection = { peerPort: 52344, serverPort: 4747 }; // sent by 1002, under 1000
  const B: Connection = { peerPort: 52345, serverPort: 4747 }; // sent by 2001, under 2000
  const ask = (conn: Connection, root: number, over: Partial<Lookup> = {}): Lookup => ({ conn, root, startedAt: ORCH_START + 5_000, others: [], ...over });

  it('on Linux, answers every request of one look from /proc, each in its place', async (t) => {
    const deps = linux(fixtureProc(scratch(t, 'peer-proc')));
    const rows: Array<[string, Lookup, number[] | null, RegExp | null]> = [
      ['the orchestrator\'s CLI under the orchestrator', ask(A, 1000), [1002, 1001, 1000, 900, 1], null],
      ['the sender itself as the root', ask(A, 1002, { startedAt: startOf(126000) + 1_000 }), [1002, 1001, 1000, 900, 1], null],
      ['a worker that names the orchestrator', ask(B, 1000), null, /does not run under the session/],
      ['the worker under its own session', ask(B, 2000, { startedAt: startOf(130000) + 1_000 }), [2001, 2000, 1], null],
      ['a pid reused after the session', ask(A, 1000, { startedAt: ORCH_START - 10_000 }), null, /started after the session did/],
      ['a session another session runs under', ask(A, 1000, { others: [1003] }), null, /another session runs under process 1000/],
      ['a root that is gone', ask(A, 4000), null, /process 4000 is gone/],
      ['a connection /proc/net/tcp does not list', ask({ peerPort: 52399, serverPort: 4747 }, 1000), null, /does not run under the session/],
    ];
    const answers = await lookUp(rows.map((r) => r[1]), deps, Date.now() + 5_000);
    for (const [i, [what, , chain, why]] of rows.entries()) {
      const answer = answers[i]!;
      assert.deepEqual(answer.chain, chain, what);
      if (why) assert.match(answer.chain === null ? answer.why : '', why, what);
      assert.equal(answer.chain === null && answer.unsure === true, false, `${what}: an answer, not a failure`);
    }
  });

  it('on Linux, fails closed when /proc cannot tell', async (t) => {
    assert.deepEqual(await lookUp([ask(A, 1000)], linux(fixtureProc(scratch(t, 'no-tcp'), { tcp: false })), Date.now() + 5_000), [{ chain: null, why: '/proc/net/tcp could not be read', unsure: true }]);
    assert.deepEqual(await lookUp([ask(A, 1000)], linux(fixtureProc(scratch(t, 'no-boot'), { boot: false })), Date.now() + 5_000), [{ chain: null, why: 'the start of process 1000 could not be read' }]);
    assert.deepEqual(await lookUp([ask(A, 1000)], linux(fixtureProc(scratch(t, 'late'))), Date.now() - 1), [{ chain: null, why: 'the time ran out', unsure: true }]);
  });

  it('on macOS, asks ps once and lsof once for every request, about the sessions\' processes only, and fails closed on each failure', async () => {
    const ps = '    1     0 Mon Nov 23 08:00:01 2026\n   50     1 Thu Nov 26 22:00:00 2026\n  100     1 Thu Nov 26 22:10:05 2026\n  101   100 Thu Nov 26 22:11:00 2026\n  102   101 Thu Nov 26 22:12:00 2026\n  200     1 Thu Nov 26 22:20:00 2026\n  201   200 Thu Nov 26 22:21:00 2026\n';
    const lsofOut = 'p102\nf13\nn127.0.0.1:52344->127.0.0.1:4747\np201\nf9\nn127.0.0.1:52345->127.0.0.1:4747\n';
    const late = new Date(2026, 10, 27).getTime();
    const two = [ask(A, 100, { startedAt: late }), ask(B, 100, { startedAt: late }), ask(B, 200, { startedAt: late })];
    // The last column: a failure that asking again may mend (unsure), or an answer.
    const rows: Array<[string, RunResult, RunResult, Array<number[] | null>, boolean]> = [
      ['found: the orchestrator\'s CLI, a forged request, the worker\'s own', ran({ stdout: ps }), ran({ stdout: lsofOut }), [[102, 101, 100, 1], null, [201, 200, 1]], false],
      ['lsof finds nothing under the roots', ran({ stdout: ps }), ran({ code: 1 }), [null, null, null], false],
      ['ps fails', ran({ code: 1 }), ran({ stdout: lsofOut }), [null, null, null], true],
      ['ps does not finish', ran({ code: null, timedOut: true }), ran({ stdout: lsofOut }), [null, null, null], true],
      ['lsof does not finish', ran({ stdout: ps }), ran({ code: null, timedOut: true, stdout: lsofOut }), [null, null, null], true],
      ['lsof cannot start', ran({ stdout: ps }), ran({ code: null, spawnError: 'ENOENT' }), [null, null, null], true],
    ];
    for (const [what, psAnswer, lsofAnswer, want, unsure] of rows) {
      const calls: Array<[string, string[], number]> = [];
      const fake: Runner = async (command, args, options) => (calls.push([command, args, options.timeoutMs]), command === '/bin/ps' ? psAnswer : lsofAnswer);
      const deps: PeerDeps = { os: 'darwin', run: fake, lsof: '/usr/sbin/lsof', ps: '/bin/ps', procRoot: '/nowhere', self: 50, timeoutMs: 10_000 };
      const answers = await lookUp(two, deps, Date.now() + 3_000);
      assert.deepEqual(answers.map((a) => a.chain), want, what);
      assert.deepEqual(answers.map((a) => a.chain === null && a.unsure === true), want.map((w) => w === null && unsure), `${what}: unsure`);
      assert.ok(calls.length <= 2 && calls.filter(([c]) => c === '/bin/ps').length === 1, `${what}: one ps and at most one lsof for all three`);
      assert.ok(calls.every(([, , ms]) => ms > 0 && ms <= 3_000), `${what}: each program gets what is left of the deadline`);
      if (what.startsWith('found')) {
        const lsofArgs = calls.find(([c]) => c === '/usr/sbin/lsof')![1];
        assert.deepEqual(lsofArgs.slice(0, 3), ['-nP', '-a', '-p']);
        assert.deepEqual(lsofArgs[3]!.split(',').map(Number).sort(), [100, 101, 102, 200, 201], 'only the sessions\' processes, never the server');
        assert.deepEqual(lsofArgs.slice(4), ['-iTCP@127.0.0.1', '-Fpn']);
      }
    }
    const none: PeerDeps = { os: 'darwin', run: async () => ran({}), lsof: null, ps: '/bin/ps', procRoot: '/nowhere', self: 50, timeoutMs: 1000 };
    assert.deepEqual(await lookUp([ask(A, 100)], none, Date.now() + 1000), [{ chain: null, why: 'lsof was not found' }]);
    assert.deepEqual(await lookUp([ask(A, 100)], { ...none, os: 'win32', lsof: '/usr/sbin/lsof' }, Date.now() + 1000), [{ chain: null, why: 'not available on win32' }]);
    assert.deepEqual(await lookUp([ask(A, 100)], { ...none, lsof: '/usr/sbin/lsof' }, Date.now() - 1), [{ chain: null, why: 'the time ran out', unsure: true }], 'past the deadline nothing runs');
  });

  it('tells whether a sender runs under any session: the sender found among every process, no answer without one', async (t) => {
    // Linux, from the fixtures: A is sent by 1002 under the orchestrator 1000, B by 2001 under the worker 2000.
    const deps = linux(fixtureProc(scratch(t, 'peer-trees')));
    // Without a list (byName): 1000 is Claude Code's background process, 2000 a shell.
    writeFileSync(path.join(deps.procRoot, '1000', 'cmdline'), 'claude\0bg-pty-host\0');
    writeFileSync(path.join(deps.procRoot, '2000', 'cmdline'), '/bin/zsh\0-l\0');
    // The sender's name for the log comes with a refusal: 1002's from /proc, 2001 has none.
    writeFileSync(path.join(deps.procRoot, '1002', 'comm'), 'curl\n');
    const live = (...roots: number[]) => roots.map((root) => ({ root, startedAt: startOf(130000) + 5_000 }));
    const rows: Array<[string, TreeLookup, TreeAnswer]> = [
      ['under the orchestrator', { conn: A, sessions: live(1000, 2000) }, { sender: 1002, under: 1000, name: 'curl' }],
      ['under the worker', { conn: B, sessions: live(1000, 2000) }, { sender: 2001, under: 2000, name: null }],
      ['under none of the sessions', { conn: B, sessions: live(1000) }, { sender: 2001, under: null }],
      ['no session at all', { conn: B, sessions: [] }, { sender: 2001, under: null }],
      ['a session process that is gone stands for no tree', { conn: A, sessions: live(4000) }, { sender: 1002, under: null }],
      ['nor pid 1', { conn: A, sessions: [{ root: 1, startedAt: null }] }, { sender: 1002, under: null }],
      ['nor a pid reused after the session started', { conn: A, sessions: [{ root: 1000, startedAt: ORCH_START - 10_000 }] }, { sender: 1002, under: null }],
      ['a session whose start is not known still does', { conn: A, sessions: [{ root: 1000, startedAt: null }] }, { sender: 1002, under: 1000, name: 'curl' }],
      ['a connection whose sender is not found: no answer, never "outside"', { conn: { peerPort: 52399, serverPort: 4747 }, sessions: live(1000) }, { why: 'the sender was not found', unsure: true }],
      ['no list: a claude process among the parents is a session\'s', { conn: A, sessions: [], byName: true }, { sender: 1002, under: 1000, name: 'curl' }],
      ['no list: none among them is outside', { conn: B, sessions: [], byName: true }, { sender: 2001, under: null }],
      ['the name counts only without a list', { conn: A, sessions: [] }, { sender: 1002, under: null }],
    ];
    const answers = await lookUpTrees(rows.map((r) => r[1]), deps, Date.now() + 5_000);
    rows.forEach(([what, , want], i) => assert.deepEqual(answers[i], want, what));
    const one: TreeLookup[] = [{ conn: A, sessions: live(1000) }];
    assert.deepEqual(await lookUpTrees(one, linux(fixtureProc(scratch(t, 'trees-no-tcp'), { tcp: false })), Date.now() + 5_000), [{ why: '/proc/net/tcp could not be read', unsure: true }]);
    assert.deepEqual(await lookUpTrees(one, deps, Date.now() - 1), [{ why: 'the time ran out', unsure: true }]);
    assert.deepEqual(await lookUpTrees(one, { ...deps, os: 'win32' }, Date.now() + 5_000), [{ why: 'not available on win32', unsure: true }]);

    // macOS: one ps, one lsof over every process's sockets to the server's port; each failure is no answer.
    const ps = '    1     0 Mon Nov 23 08:00:01 2026\n   50     1 Thu Nov 26 22:00:00 2026\n  100     1 Thu Nov 26 22:10:05 2026\n  101   100 Thu Nov 26 22:11:00 2026\n  102   101 Thu Nov 26 22:12:00 2026\n  300     1 Thu Nov 26 22:30:00 2026\n';
    const lsofOut = 'p50\nn127.0.0.1:4747->127.0.0.1:52344\nn127.0.0.1:4747->127.0.0.1:52345\np102\nn127.0.0.1:52344->127.0.0.1:4747\np300\nn127.0.0.1:52345->127.0.0.1:4747\n';
    const late = new Date(2026, 10, 27).getTime();
    const two: TreeLookup[] = [{ conn: A, sessions: [{ root: 100, startedAt: late }] }, { conn: B, sessions: [{ root: 100, startedAt: late }] }];
    const macRows: Array<[string, RunResult, RunResult | RunResult[], TreeAnswer[]]> = [
      ['lsof stalls once: asked again with the time left', ran({ stdout: ps }), [ran({ code: null, timedOut: true }), ran({ stdout: lsofOut })], [{ sender: 102, under: 100, name: null }, { sender: 300, under: null }]],
      ['the CLI under the session, and a process outside it', ran({ stdout: ps }), ran({ stdout: lsofOut }), [{ sender: 102, under: 100, name: null }, { sender: 300, under: null }]],
      ['only the server holds the ends: no sender', ran({ stdout: ps }), ran({ stdout: 'p50\nn127.0.0.1:4747->127.0.0.1:52344\n' }), two.map(() => ({ why: 'the sender was not found', unsure: true }))],
      ['lsof finds nothing', ran({ stdout: ps }), ran({ code: 1 }), two.map(() => ({ why: 'the sender was not found', unsure: true }))],
      ['ps fails', ran({ code: 1 }), ran({ stdout: lsofOut }), two.map(() => ({ why: 'ps failed', unsure: true }))],
      ['lsof does not finish', ran({ stdout: ps }), ran({ code: null, timedOut: true, stdout: lsofOut }), two.map(() => ({ why: 'lsof did not finish in time', unsure: true }))],
    ];
    for (const [what, psAnswer, lsofAnswer, want] of macRows) {
      const calls: Array<[string, string[]]> = [];
      const lsofs = Array.isArray(lsofAnswer) ? [...lsofAnswer] : null;
      const fake: Runner = async (command, args) => (calls.push([command, args]), command === '/bin/ps' ? (args.includes('pid=,command=') ? ran({}) : psAnswer) : (lsofs?.shift() ?? (lsofAnswer as RunResult)));
      const mac: PeerDeps = { os: 'darwin', run: fake, lsof: '/usr/sbin/lsof', ps: '/bin/ps', procRoot: '/nowhere', self: 50, timeoutMs: 10_000 };
      assert.deepEqual(await lookUpTrees(two, mac, Date.now() + 3_000), want, what);
      const lsofRuns = calls.filter(([c]) => c === '/usr/sbin/lsof').length;
      assert.equal(lsofRuns, what.startsWith('lsof stalls') || what === 'lsof does not finish' ? 2 : what === 'ps fails' ? 0 : 1, `${what}: lsof runs`);
      if (what.startsWith('the CLI')) assert.deepEqual(calls.find(([c]) => c === '/usr/sbin/lsof')![1], ['-nP', '-iTCP@127.0.0.1:4747', '-Fpn'], 'every process, by the server\'s port');
    }

    // macOS by name: a second ps reads the command lines of the senders and their parents only, and a claude among
    // the parents makes it a session's. When that ps fails, a by-name answer cannot be given: unsure, never outside.
    const commandLines = '  100 claude bg-pty-host\n  101 /bin/zsh -l\n  102 /usr/bin/curl -s http://127.0.0.1:4747\n  300 /Applications/Bulbboard.app/Contents/MacOS/Bulbboard\n';
    const namedRows: Array<[string, RunResult, TreeAnswer[]]> = [
      ['the names read', ran({ stdout: commandLines }), [{ sender: 102, under: 100, name: 'curl' }, { sender: 300, under: null }]],
      ['one of them ended meanwhile: the others still count', ran({ code: 1, stdout: '  100 claude bg-pty-host\n  102 /usr/bin/curl -s x\n' }), [{ sender: 102, under: 100, name: 'curl' }, { sender: 300, under: null }]],
      ['the names could not be read', ran({ code: 1 }), two.map(() => ({ why: 'the names of its parents could not be read', unsure: true }))],
      ['that ps does not finish', ran({ code: null, timedOut: true }), two.map(() => ({ why: 'the names of its parents could not be read', unsure: true }))],
    ];
    for (const [what, namesAnswer, want] of namedRows) {
      const namedCalls: string[][] = [];
      const byNameRun: Runner = async (command, args) => (namedCalls.push(args), command !== '/bin/ps' ? ran({ stdout: lsofOut }) : args.includes('pid=,command=') ? namesAnswer : ran({ stdout: ps }));
      const macNamed: PeerDeps = { os: 'darwin', run: byNameRun, lsof: '/usr/sbin/lsof', ps: '/bin/ps', procRoot: '/nowhere', self: 50, timeoutMs: 10_000 };
      assert.deepEqual(await lookUpTrees(two.map((r) => ({ ...r, sessions: [], byName: true })), macNamed, Date.now() + 3_000), want, `${what}: its name from the program alone, never an argument`);
      assert.deepEqual(namedCalls[0], ['-A', '-o', 'pid=,ppid=,lstart='], `${what}: no command lines in the table of every process`);
      assert.deepEqual(namedCalls[2], ['-o', 'pid=,command=', '-p', '102,101,100,300'], `${what}: the command lines of the senders and their parents only`);
    }
    const claudeRows: Array<[string, boolean]> = [
      ['claude bg-pty-host', true],
      ['/opt/homebrew/bin/claude --bg', true],
      ['/Users/ada/.local/bin/claude.exe', true],
      ['/Applications/Claude.app/Contents/MacOS/Claude', true],
      ['node /usr/local/lib/node_modules/@anthropic-ai/claude-code/cli.js', true],
      ['/bin/zsh -l', false],
      ['/usr/bin/grep claude', false],
      ['/Applications/Claude.app/Contents/Helpers/chrome-native-host', false],
      ['claudette', false],
    ];
    for (const [command, is] of claudeRows) assert.equal(isClaudeCode(command), is, command);

    // The sender's name for the log line.
    const named: Runner = async (_command, args) => ran({ stdout: args.includes('102') ? '/usr/bin/curl\n' : '' });
    const mac: PeerDeps = { os: 'darwin', run: named, lsof: null, ps: '/bin/ps', procRoot: '/nowhere', self: 50, timeoutMs: 1_000 };
    assert.deepEqual([await processName(102, mac), await processName(103, mac), await processName(0, mac)], ['curl', null, null]);
    writeFileSync(path.join(deps.procRoot, '1002', 'comm'), 'node\n');
    assert.deepEqual([await processName(1002, deps), await processName(2001, deps)], ['node', null]);
  });

  it('on this machine, finds the process that really sent the request, not under one it does not run under, and says how long it took', async (t) => {
    if (process.platform !== 'darwin' && process.platform !== 'linux') return t.skip('only macOS and Linux');
    // A child that sleeps: a real process the sender does not run under.
    const other = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)'], { stdio: 'ignore' });
    t.after(() => other.kill('SIGKILL'));
    await new Promise((r) => other.once('spawn', r));
    const deps = peerDeps(run, 5_000, { self: process.pid + 1_000_000 });
    const took: number[] = [];
    const answers: Array<Promise<void>> = [];
    const server: Server = createServer((req, res) => {
      const conn = { peerPort: req.socket.remotePort!, serverPort: req.socket.localPort! };
      answers.push(
        (async () => {
          const started = performance.now();
          assert.equal((await peerUnder(conn, process.pid, deps)).chain?.[0], process.pid, 'the test process sent it');
          took.push(performance.now() - started);
          assert.equal((await peerUnder(conn, other.pid!, deps)).chain, null, 'the sleeping child did not');
        })().finally(() => res.end('ok')),
      );
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    t.after(() => server.close());
    for (let i = 0; i < 10; i++) {
      await new Promise<void>((resolve, reject) => {
        const req = request({ host: '127.0.0.1', port: (server.address() as AddressInfo).port, agent: false }, (res) => res.resume().on('end', resolve));
        req.on('error', reject);
        req.end();
      });
    }
    await Promise.all(answers);
    // What docs/security-model.md gives as the cost of one look, measured here each run.
    const sorted = [...took].sort((a, b) => a - b);
    t.diagnostic(`one look on ${process.platform}: median ${sorted[5]!.toFixed(0)} ms, slowest ${sorted.at(-1)!.toFixed(0)} ms of ${sorted.length}`);
    assert.equal(took.length, 10);
  });
});
