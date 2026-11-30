// Sessions that outlived a logout (src/outlived.ts): reading the process table and the console login,
// telling such a session apart, and deciding which pids a restart may signal. Fakes only: no real
// process is read or signalled here.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  type Proc,
  consoleLoginAt,
  daemonStopTakesAny,
  hostLeftBehind,
  liveDaemonPid,
  outlivedBy,
  ownProcesses,
  parseProcessTable,
  readSnapshot,
  sessionOfPid,
  signalTargets,
} from '../src/outlived.ts';
import type { Runner } from '../src/run.ts';
import { result, scratch } from './helpers.ts';
import { OUTLIVED_CHECK, outlivedCheck } from '../src/checkup.ts';

const UID = 501;
const at = (text: string) => new Date(text).getTime();

/** A layout seen in practice: the orchestrator's pty host orphaned (ppid 1), a worker under the new daemon. */
const PS = [
  '    1     0     0 Sat Nov 14 08:00:00 2026     /sbin/launchd',
  ' 2748     1   501 Sun Nov 15 01:28:13 2026     /System/Library/CoreServices/loginwindow.app/Contents/MacOS/loginwindow',
  '23974     1   501 Sat Nov 14 20:50:59 2026     claude bg-pty-host --bg-pty-host /tmp/cc-daemon-501/x/spare/d97d2163.pty.sock 200 50 -- /opt/homebrew/bin/claude.exe',
  '23981 23974   501 Sat Nov 14 20:50:59 2026     claude bg-spare --bg-spare /tmp/cc-daemon-501/x/spare/d97d2163.claim.sock',
  '73883 23981   501 Sun Nov 15 08:48:59 2026     /bin/zsh -c source snapshot.sh && pgrep claude',
  '49751     1   501 Sun Nov 15 08:43:19 2026     /opt/homebrew/lib/node_modules/@anthropic-ai/claude-code/bin/claude.exe daemon run --origin transient --spawned-by {"label":"claude"}',
  '50631 49751   501 Sun Nov 15 08:46:20 2026     claude bg-pty-host --bg-pty-host /tmp/cc-daemon-501/x/spare/da37fd7b.pty.sock 200 50 -- /opt/homebrew/bin/claude.exe',
  '50639 50631   501 Sun Nov 15 08:46:20 2026     claude bg-spare --bg-spare /tmp/cc-daemon-501/x/spare/da37fd7b.claim.sock',
].join('\n');

const LOGIN = at('2026-11-15T08:30:00');

describe('parseProcessTable', () => {
  it('reads pid, parent, owner, start time and the whole command, spaces and all', () => {
    const procs = parseProcessTable(PS);
    assert.equal(procs.size, 8);
    const daemon = procs.get(49751)!;
    assert.equal(daemon.ppid, 1);
    assert.equal(daemon.uid, 501);
    assert.equal(daemon.startedAt, at('2026-11-15T08:43:19'));
    assert.match(daemon.command, /daemon run --origin transient --spawned-by \{"label":"claude"\}$/);
  });

  it('skips lines it cannot read instead of guessing', () => {
    const procs = parseProcessTable('  PID  PPID\nnonsense\n  12 1 501 Sun Nov 15 08:00:00 2026 /bin/sh\n 13 1 501 Xyz Abc 99 99:99:99 2026 /bin/sh');
    assert.deepEqual([...procs.keys()], [12]);
  });
});

describe('consoleLoginAt', () => {
  const now = at('2026-11-15T09:00:00');
  it('takes the console line of this user from who, in local time and this year', () => {
    const who = 'someone   console  Nov 15 07:00 \nada      console      Nov 15 08:30 \nada      ttys000      Nov 15 08:31 \n';
    assert.equal(consoleLoginAt(who, 'ada', now), at('2026-11-15T08:30:00'));
  });

  it('puts a date that would lie ahead of now in the year before (a login on Dec 31 read on Jan 1)', () => {
    assert.equal(consoleLoginAt('ada console Dec 31 23:50\n', 'ada', at('2027-01-01T00:10:00')), at('2026-12-31T23:50:00'));
  });

  it('is null without a console login of this user (Linux, a server, ssh only)', () => {
    assert.equal(consoleLoginAt('ada     pts/0   2026-11-15 08:30 (10.0.0.2)\n', 'ada', now), null);
    assert.equal(consoleLoginAt('', 'ada', now), null);
  });
});

describe('liveDaemonPid', () => {
  const procs = parseProcessTable(PS);
  it('takes the pid from daemon.lock when that process is a running daemon', () => {
    assert.equal(liveDaemonPid(procs, JSON.stringify({ pid: 49751 }), UID), 49751);
  });

  it('falls back to the newest daemon process of this user when the lock is missing or names a dead pid', () => {
    const two = parseProcessTable(`${PS}\n 6788     1   501 Sat Nov 14 18:26:00 2026     /opt/homebrew/bin/claude.exe daemon run --origin transient`);
    assert.equal(liveDaemonPid(two, null, UID), 49751);
    assert.equal(liveDaemonPid(two, JSON.stringify({ pid: 99999 }), UID), 49751);
    assert.equal(liveDaemonPid(two, JSON.stringify({ pid: 23974 }), UID), 49751, 'a lock naming a pty host does not make it the daemon');
  });

  it('is null when no daemon runs', () => {
    assert.equal(liveDaemonPid(new Map<number, Proc>(), null, UID), null);
  });
});

describe('outlivedBy', () => {
  const procs = parseProcessTable(PS);
  const daemon = 49751;

  it('flags the orchestrator whose pty host lost its daemon (ppid 1)', () => {
    assert.equal(outlivedBy({ pid: 23981 }, procs, daemon, LOGIN)?.why, 'orphaned');
    assert.equal(outlivedBy({ pid: 23981 }, procs, daemon, null)?.why, 'orphaned', 'without a login time too, as before: the layouts cannot be told apart');
  });

  it('leaves sessions a new service adopted after Claude Code upgraded itself (2026-11-26): pty hosts under pid 1, started after the login', () => {
    const upgraded = parseProcessTable(
      [
        '    1     0     0 Mon Nov 16 07:00:00 2026     /sbin/launchd',
        '31000     1   501 Thu Nov 26 11:55:09 2026     claude.exe daemon run',
        '30100     1   501 Thu Nov 26 10:40:00 2026     claude bg-pty-host --bg-pty-host a -- claude.exe',
        '30101 30100   501 Thu Nov 26 10:40:01 2026     claude bg-spare --bg-spare b',
        '30200     1   501 Wed Nov 25 09:00:00 2026     claude bg-pty-host --bg-pty-host c -- claude.exe',
        '30201 30200   501 Wed Nov 25 09:00:01 2026     claude bg-spare --bg-spare d',
      ].join('\n'),
    );
    const login = at('2026-11-16T08:30:00');
    assert.equal(outlivedBy({ pid: 30101 }, upgraded, 31000, login), null, 'adopted, started after the login');
    assert.equal(outlivedBy({ pid: 30201 }, upgraded, 31000, login), null, 'adopted, started the day before the upgrade but after the login');
    const real = at('2026-11-26T10:00:00');
    assert.equal(outlivedBy({ pid: 30201 }, upgraded, 31000, real)?.why, 'orphaned', 'a real login change after it still flags it');
  });

  it('leaves a session under the live daemon, started after the login, alone', () => {
    assert.equal(outlivedBy({ pid: 50639 }, procs, daemon, LOGIN), null);
  });

  it('flags a session under another daemon than the live one', () => {
    const other = parseProcessTable(`${PS}\n 6788     1   501 Sat Nov 14 18:26:00 2026     claude.exe daemon run\n 7000  6788   501 Sun Nov 15 08:31:00 2026     claude bg-pty-host --bg-pty-host a\n 7001  7000   501 Sun Nov 15 08:31:00 2026     claude bg-spare --bg-spare b`);
    assert.equal(outlivedBy({ pid: 7001 }, other, daemon, LOGIN)?.why, 'orphaned');
  });

  it('flags a session whose process started before the console login, under the live daemon', () => {
    const early = parseProcessTable(PS.replace('50639 50631   501 Sun Nov 15 08:46:20', '50639 50631   501 Sun Nov 15 08:20:00'));
    assert.equal(outlivedBy({ pid: 50639 }, early, daemon, LOGIN)?.why, 'before-login');
  });

  it('flags every session of a daemon that itself started before the login: what it starts inherits the old login', () => {
    assert.equal(outlivedBy({ pid: 50639 }, procs, daemon, at('2026-11-15T08:45:00'))?.why, 'daemon-before-login');
  });

  it('claims nothing about a layout it does not know: no pid, a pid not in the table, a parent that is not a pty host', () => {
    assert.equal(outlivedBy({ pid: null }, procs, daemon, LOGIN), null);
    assert.equal(outlivedBy({ pid: 4242 }, procs, daemon, LOGIN), null);
    assert.equal(outlivedBy({ pid: 73883 }, procs, daemon, LOGIN), null, 'a shell under a session is not a session');
  });
});

describe('signalTargets', () => {
  const procs = parseProcessTable(PS);
  const orchestrator = { pid: 23981, sessionId: 'sid-orch', startedAt: at('2026-11-14T21:05:47') };
  const guard = { uid: UID, daemonPid: 49751, selfPid: 777 };

  it('names the session’s claude process, then its own pty host, and nothing else (not the shell it runs)', () => {
    assert.deepEqual(signalTargets(orchestrator, procs, 'sid-orch', guard), { pids: [23981, 23974] });
  });

  it('refuses when Claude Code’s session file does not say the pid belongs to this session', () => {
    assert.ok('refused' in signalTargets({ ...orchestrator, sessionId: 'sid-other' }, procs, 'sid-orch', guard));
    assert.ok('refused' in signalTargets(orchestrator, procs, null, guard), 'no session file: refused');
  });

  it('refuses a pid that is not a claude process, belongs to another user, or started after the session (a reused pid)', () => {
    const shell = parseProcessTable(PS.replace('claude bg-spare --bg-spare /tmp/cc-daemon-501/x/spare/d97d2163.claim.sock', '/usr/bin/vim notes.txt'));
    assert.ok('refused' in signalTargets(orchestrator, shell, 'sid-orch', guard), 'not claude');
    const root = parseProcessTable(PS.replace('23981 23974   501', '23981 23974     0'));
    assert.ok('refused' in signalTargets(orchestrator, root, 'sid-orch', guard), 'another user');
    assert.ok('refused' in signalTargets({ ...orchestrator, startedAt: at('2026-11-14T20:00:00') }, procs, 'sid-orch', guard), 'process newer than the session');
  });

  it('refuses when the session’s start time is not known: nothing would tell a reused pid', () => {
    const outcome = signalTargets({ ...orchestrator, startedAt: null }, procs, 'sid-orch', guard);
    assert.ok('refused' in outcome);
    assert.match(outcome.refused, /start time/);
  });

  it('never names pid 1, the live daemon or Bulbboard itself', () => {
    assert.ok('refused' in signalTargets({ ...orchestrator, pid: 1 }, procs, 'sid-orch', guard));
    assert.ok('refused' in signalTargets({ ...orchestrator, pid: 49751 }, procs, 'sid-orch', guard));
    assert.ok('refused' in signalTargets(orchestrator, procs, 'sid-orch', { ...guard, selfPid: 23981 }));
  });

  it('leaves the pty host out when it is not a pty host, hosts another claude process too, or is the live daemon', () => {
    const notHost = parseProcessTable(PS.replace('claude bg-pty-host --bg-pty-host /tmp/cc-daemon-501/x/spare/d97d2163.pty.sock', '/bin/zsh -l'));
    assert.deepEqual(signalTargets(orchestrator, notHost, 'sid-orch', guard), { pids: [23981] });
    const crowded = parseProcessTable(`${PS}\n23990 23974   501 Sat Nov 14 20:51:00 2026     claude bg-spare --bg-spare other`);
    assert.deepEqual(signalTargets(orchestrator, crowded, 'sid-orch', guard), { pids: [23981] });
    assert.deepEqual(signalTargets({ pid: 50639, sessionId: 'sid-worker', startedAt: at('2026-11-15T08:48:56') }, procs, 'sid-worker', { ...guard, daemonPid: 50631 }), { pids: [50639] });
  });

  it('leaves the pty host out when it belongs to another user, or started later than the process beyond the clock slack', () => {
    const foreign = parseProcessTable(PS.replace('23974     1   501', '23974     1   502'));
    assert.deepEqual(signalTargets(orchestrator, foreign, 'sid-orch', guard), { pids: [23981] });
    const newer = parseProcessTable(PS.replace('23974     1   501 Sat Nov 14 20:50:59 2026', '23974     1   501 Sat Nov 14 20:51:02 2026'));
    assert.deepEqual(signalTargets(orchestrator, newer, 'sid-orch', guard), { pids: [23981] });
    const within = parseProcessTable(PS.replace('23974     1   501 Sat Nov 14 20:50:59 2026', '23974     1   501 Sat Nov 14 20:51:01 2026'));
    assert.deepEqual(signalTargets(orchestrator, within, 'sid-orch', guard), { pids: [23981, 23974] }, 'two seconds later is within the slack');
  });

  it('names nothing when the process is gone already, and refuses a session without a pid', () => {
    assert.deepEqual(signalTargets({ ...orchestrator, pid: 4242 }, procs, 'sid-orch', guard), { pids: [] });
    assert.ok('refused' in signalTargets({ ...orchestrator, pid: null }, procs, 'sid-orch', guard));
  });
});

describe('hostLeftBehind (after claude stop ended the claude process)', () => {
  const guard = { uid: UID, daemonPid: 49751, selfPid: 777 };
  const host = { pid: 23974, startedAt: at('2026-11-14T20:50:59') };
  const drop = (table: string) => table.split('\n').filter((l) => !l.startsWith('23981')).join('\n');
  const withoutClaude = parseProcessTable(drop(PS));

  it('names the pty host when it is still the same process, with no claude process under it', () => {
    assert.deepEqual(hostLeftBehind(host, withoutClaude, guard), [23974]);
  });

  it('names nothing when it is gone, another process now (another start time), another user’s, not a pty host, still hosts claude, or is forbidden', () => {
    assert.deepEqual(hostLeftBehind({ ...host, pid: 4242 }, withoutClaude, guard), [], 'gone');
    assert.deepEqual(hostLeftBehind({ ...host, startedAt: host.startedAt - 60_000 }, withoutClaude, guard), [], 'a reused pid');
    assert.deepEqual(hostLeftBehind(host, parseProcessTable(drop(PS).replace('23974     1   501', '23974     1   502')), guard), [], 'another user');
    assert.deepEqual(hostLeftBehind(host, parseProcessTable(drop(PS).replace('claude bg-pty-host --bg-pty-host /tmp/cc-daemon-501/x/spare/d97d2163.pty.sock', '/bin/zsh -l')), guard), [], 'not a pty host');
    assert.deepEqual(hostLeftBehind(host, parseProcessTable(PS), guard), [], 'its claude process still runs');
    assert.deepEqual(hostLeftBehind(host, withoutClaude, { ...guard, selfPid: 23974 }), [], 'forbidden');
  });
});

describe('sessionOfPid', () => {
  it('gives the session id and when the file was made, only when the file names the same pid', async (t) => {
    const dir = scratch(t, 'sessions');
    await mkdir(path.join(dir, 'sessions'));
    await writeFile(path.join(dir, 'sessions', '23981.json'), JSON.stringify({ pid: 23981, sessionId: 'sid-orch' }));
    await writeFile(path.join(dir, 'sessions', '50639.json'), JSON.stringify({ pid: 4242, sessionId: 'sid-other' }));
    await writeFile(path.join(dir, 'sessions', '73629.json'), '{not json');
    const file = await sessionOfPid(dir, 23981);
    assert.equal(file?.sessionId, 'sid-orch');
    assert.ok(file && file.bornAt > Date.now() - 60_000 && file.bornAt <= Date.now() + 1000, `its birth time: ${file?.bornAt}`);
    assert.equal(await sessionOfPid(dir, 50639), null, 'a file for another pid');
    assert.equal(await sessionOfPid(dir, 73629), null, 'not JSON');
    assert.equal(await sessionOfPid(dir, 11111), null, 'no file');
  });
});

describe('readSnapshot', () => {
  it('runs ps and who in the C locale, reads daemon.lock, and gives the table, the live daemon and the login', async (t) => {
    const dir = scratch(t, 'claude');
    await writeFile(path.join(dir, 'daemon.lock'), JSON.stringify({ pid: 49751 }));
    const calls: unknown[] = [];
    const run: Runner = async (command, args, options) => {
      calls.push([command, args, options?.env]);
      return result({ stdout: command === 'ps' ? PS : 'ada      console      Nov 15 08:30 \n' });
    };
    const snapshot = await readSnapshot(run, dir, 1000, UID, 'ada');
    assert.deepEqual(calls, [
      ['ps', ['-axww', '-o', 'pid=,ppid=,uid=,lstart=,command='], { LC_ALL: 'C' }],
      ['who', [], { LC_ALL: 'C' }],
    ]);
    assert.equal(snapshot.procs.size, 8);
    assert.equal(snapshot.daemonPid, 49751);
    assert.equal(snapshot.loginAt, consoleLoginAt('ada console Nov 15 08:30', 'ada'));
  });

  it('gives an empty table when ps fails, so nothing is flagged and nothing may be signalled', async (t) => {
    const dir = scratch(t, 'claude');
    const snapshot = await readSnapshot(async (command) => result({ code: command === 'ps' ? 1 : 0, stdout: '' }), dir, 1000, UID, 'ada');
    assert.equal(snapshot.procs.size, 0);
    assert.equal(snapshot.daemonPid, null);
    assert.equal(snapshot.loginAt, null);
  });

  it('cannot read month names of another locale, which is why ps and who run in the C locale', () => {
    assert.equal(parseProcessTable('23981 23974   501 sob 14 lis 20:50:59 2026     claude bg-spare --bg-spare x').size, 0);
    assert.equal(consoleLoginAt('ada      console      lis 15 08:30\n', 'ada'), null);
  });
});

describe('ownProcesses', () => {
  const deps = { uid: UID, selfPid: 777, snapshot: async () => ({ procs: parseProcessTable(PS), daemonPid: 49751, loginAt: null }) };
  const file = (sessionId: string, bornAt: number) => async () => ({ sessionId, bornAt });

  it('names the verified pids from a table read now, with the pty host as it was, for a check after claude stop', async () => {
    const outcome = await ownProcesses({ pid: 23981, sessionId: 'sid-orch', startedAt: at('2026-11-14T21:05:47') }, { ...deps, sessionFile: file('sid-orch', at('2026-11-14T21:05:47')) });
    assert.deepEqual(outcome, { pids: [23981, 23974], host: { pid: 23974, startedAt: at('2026-11-14T20:50:59') } });
  });

  it('takes the session file’s birth for a session with no start time: a process newer than the file is another one', async () => {
    const session = { pid: 23981, sessionId: 'sid-orch', startedAt: null };
    assert.deepEqual(await ownProcesses(session, { ...deps, sessionFile: file('sid-orch', at('2026-11-14T21:05:47')) }), { pids: [23981, 23974], host: { pid: 23974, startedAt: at('2026-11-14T20:50:59') } });
    assert.ok('refused' in (await ownProcesses(session, { ...deps, sessionFile: file('sid-orch', at('2026-11-14T20:00:00')) })), 'the process started after its file');
    assert.ok('refused' in (await ownProcesses(session, { ...deps, sessionFile: async () => null })), 'neither time is known');
  });

  it('refuses when the process table could not be read', async () => {
    const session = { pid: 23981, sessionId: 'sid-orch', startedAt: 1 };
    assert.ok('refused' in (await ownProcesses(session, { ...deps, snapshot: async () => ({ procs: new Map<number, Proc>(), daemonPid: null, loginAt: null }), sessionFile: file('sid-orch', 1) })));
    assert.ok('refused' in (await ownProcesses(session, { ...deps, snapshot: async () => null, sessionFile: file('sid-orch', 1) })));
  });
});

describe('outlivedCheck (Health)', () => {
  it('passes when every live background session started under this login', () => {
    assert.deepEqual(outlivedCheck({ sessions: [] }), { surface: OUTLIVED_CHECK, ok: true, detail: 'Every live background session started under this login.' });
  });

  it('names the sessions that outlived the login and points to Restart on their lines', () => {
    const check = outlivedCheck({ sessions: [{ name: 'the orchestrator', why: 'orphaned' }, { name: 'w1', why: 'before-login' }] });
    assert.equal(check.ok, false);
    assert.match(check.detail, /^the orchestrator, w1 started before you logged in again.*pgrep and copy and paste fail in them\. Restart, on each line/);
  });

  const stale = [{ name: 'w1', why: 'daemon-before-login' as const }];

  it('names claude daemon stop --any --keep-workers when the installed claude lists --any', () => {
    const check = outlivedCheck({ sessions: stale, daemon: { pid: 6788, stopAny: true } });
    assert.equal(check.ok, false);
    assert.match(check.detail, /background service \(process 6788\) started before you logged in again/);
    assert.match(check.detail, /Run claude daemon stop --any --keep-workers in a terminal: the background sessions keep running\. Then restart each one on the page/);
    assert.doesNotMatch(check.detail, /kill 6788/);
  });

  it('names kill <pid> of the old service when the installed claude does not list --any, or cannot be asked', () => {
    for (const stopAny of [false, null]) {
      const check = outlivedCheck({ sessions: stale, daemon: { pid: 6788, stopAny } });
      assert.match(check.detail, /Run kill 6788 in a terminal: the background sessions keep running\. Then restart each one on the page/, String(stopAny));
      assert.doesNotMatch(check.detail, /--any/);
    }
  });

  it('says how to find the pid when the service’s pid is not known either', () => {
    const check = outlivedCheck({ sessions: stale, daemon: { pid: null, stopAny: false } });
    assert.match(check.detail, /claude daemon status shows its pid; run kill <pid> in a terminal/);
  });
});

describe('daemonStopTakesAny', () => {
  /** claude daemon --help as 2.1.325 prints it. */
  const HELP_325 = [
    'Usage: claude daemon [subcommand] [options]',
    '',
    'Service lifecycle:',
    '  stop              Shut down the supervisor and terminate background sessions',
    '                      --any           also stop a transient (non-service) daemon',
    '                      --keep-workers  leave detached sessions running',
  ].join('\n');
  /** An older claude, whose stop knew no --any ("error: unknown option --any"). */
  const HELP_OLD = 'Usage: claude daemon [subcommand] [options]\n\n  stop              Shut down the supervisor\n                      --keep-workers  leave detached sessions running\n';

  it('reads the help in a terminal of its own (script), with the subcommand first and nothing that stops anything', async () => {
    const calls: Array<[string, string[]]> = [];
    const run: Runner = async (command, args) => {
      calls.push([command, args]);
      return result({ stdout: `\x1b[1m${HELP_325}\x1b[0m` });
    };
    assert.equal(await daemonStopTakesAny(run, 1000), true);
    assert.deepEqual(calls, [['script', ['-q', '/dev/null', 'claude', 'daemon', '--help']]]);
  });

  it('is false for a help text without --any, and null when it cannot be read', async () => {
    const answer = (stdout: string, code = 0): Runner => async () => result({ code, stdout });
    assert.equal(await daemonStopTakesAny(answer(HELP_OLD), 1000), false);
    assert.equal(await daemonStopTakesAny(answer('', 1), 1000), null);
    assert.equal(await daemonStopTakesAny(async () => Promise.reject(new Error('spawn script ENOENT')), 1000), null);
  });
});
