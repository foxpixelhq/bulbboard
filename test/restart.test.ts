// SessionControl.restart: a background session that outlived a logout is stopped, through its
// daemon first and by its own verified processes when the daemon does not stop it, and woken under the
// current login with its conversation kept. Fakes only: no real process is signalled.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { type ControlOptions, type Processes, SessionControl } from '../src/control.ts';
import { type Outlived, leftBehind, ownProcesses, parseProcessTable } from '../src/outlived.ts';
import type { Session } from '../src/parsers/agents.ts';
import type { Runner } from '../src/run.ts';
import { background, fakePtys, result } from './helpers.ts';

const RESUMED = 'backgrounded · 1234abcd · orchestrator\n';
const HOST = 4000;

/**
 * Processes that record every signal. A terminated one ends unless it is in `stubborn`; `claude stop`
 * ends what the test says it does.
 */
function fakeProcesses(alive: number[], stubborn: number[] = []): Processes & { signalled: number[]; running: Set<number> } {
  const running = new Set(alive);
  const signalled: number[] = [];
  return {
    signalled,
    running,
    alive: (pid) => running.has(pid),
    terminate: (pid) => {
      signalled.push(pid);
      if (!stubborn.includes(pid)) running.delete(pid);
    },
  };
}

interface SetupOptions {
  stop?: ReturnType<typeof result>;
  /** What a successful `claude stop` ends: the claude process, or it and its pty host. */
  stopEnds?: 'claude' | 'both';
  outlived?: Outlived | null;
  processes?: ReturnType<typeof fakeProcesses>;
  extra?: Partial<ControlOptions>;
}

function setup(session: Session, options: SetupOptions = {}) {
  const calls: string[][] = [];
  const processes = options.processes ?? fakeProcesses([session.pid ?? 0, HOST]);
  const run: Runner = async (_command, args) => {
    calls.push(args);
    if (args[0] === 'stop') {
      if (options.stopEnds) processes.running.delete(session.pid ?? 0);
      if (options.stopEnds === 'both') processes.running.delete(HOST);
      return options.stop ?? result({});
    }
    if (args[0] === '--bg') return result({ stdout: RESUMED });
    return result({});
  };
  const owned: string[] = [];
  const control = new SessionControl({
    run,
    spawnPty: fakePtys().spawn,
    home: '/home/dev',
    timeoutMs: 1000,
    maxBackground: () => 0,
    sessions: () => [session],
    isReserved: (s) => s.name === 'bulbboard-orchestrator',
    afterChange: () => {},
    processes,
    stopWaitMs: 50,
    outlived: () => (options.outlived === undefined ? { why: 'orphaned' } : options.outlived),
    ownProcesses: async (s) => {
      owned.push(s.sessionId);
      return { pids: [s.pid!, HOST], host: { pid: HOST, startedAt: 0 } };
    },
    leftBehind: async (host) => (processes.alive(host.pid) ? [host.pid] : []),
    ...options.extra,
  });
  return { control, calls, processes, owned };
}

const orchestrator = background({ id: 'orchorch', name: 'bulbboard-orchestrator', sessionId: 'sid-orch', pid: 23981, activity: 'busy', status: 'busy' });

describe('SessionControl.restart', () => {
  it('stops it through claude stop and, once it and its pty host ended, resumes the same conversation under its name, outside the cap', async () => {
    const { control, calls, processes } = setup(orchestrator, { stopEnds: 'both' });
    const outcome = await control.restart('orchorch');
    assert.equal(outcome.ok, true, outcome.message);
    assert.deepEqual(calls[0], ['stop', 'orchorch']);
    assert.deepEqual(calls[1]!.slice(0, 5), ['--bg', '--resume', 'sid-orch', '-n', 'bulbboard-orchestrator']);
    assert.deepEqual(processes.signalled, [], 'the daemon stopped both: nothing was signalled');
    assert.match(outcome.message, /Restarted bulbboard-orchestrator.*same conversation.*1234abcd/);
  });

  it('ends the pty host claude stop left behind, then resumes', async () => {
    const { control, calls, processes } = setup(orchestrator, { stopEnds: 'claude' });
    const outcome = await control.restart('orchorch');
    assert.equal(outcome.ok, true, outcome.message);
    assert.deepEqual(processes.signalled, [HOST], 'only the pty host, as verified before the stop');
    assert.equal(calls.filter((c) => c[0] === '--bg').length, 1);
  });

  it('does not resume when the pty host claude stop left behind does not end', async () => {
    const processes = fakeProcesses([23981, HOST], [HOST]);
    const { control, calls } = setup(orchestrator, { stopEnds: 'claude', processes });
    const outcome = await control.restart('orchorch');
    assert.equal(!outcome.ok && outcome.code, 'failed');
    assert.match(outcome.message, new RegExp(`process ${HOST} did not end`));
    assert.deepEqual(processes.signalled, [HOST]);
    assert.ok(!calls.some((c) => c[0] === '--bg'));
  });

  it('ends its own processes when its daemon does not know it (claude stop fails), then resumes it', async () => {
    const { control, calls, processes, owned } = setup(orchestrator, { stop: result({ code: 1, stderr: 'No such session' }) });
    const outcome = await control.restart('orchorch');
    assert.equal(outcome.ok, true, outcome.message);
    assert.deepEqual(owned, ['sid-orch', 'sid-orch'], 'looked up before the stop, and again right before the signals');
    assert.deepEqual(processes.signalled, [23981, HOST], 'the claude process first, then its pty host');
    assert.equal(calls.filter((c) => c[0] === '--bg').length, 1);
  });

  it('ends its own processes when claude stop answers but the process does not end', async () => {
    const { control, processes } = setup(orchestrator);
    assert.equal((await control.restart('orchorch')).ok, true);
    assert.deepEqual(processes.signalled, [23981, HOST]);
  });

  it('signals nothing and resumes nothing when its processes cannot be confirmed as its own', async () => {
    const { control, calls, processes } = setup(orchestrator, {
      stop: result({ code: 1 }),
      extra: { ownProcesses: async () => ({ refused: 'Claude Code’s session file for process 23981 does not name this session.' }) },
    });
    const outcome = await control.restart('orchorch');
    assert.equal(!outcome.ok && outcome.code, 'failed');
    assert.match(outcome.message, /does not name this session.*Nothing was signalled/);
    assert.deepEqual(processes.signalled, []);
    assert.ok(!calls.some((c) => c[0] === '--bg'), 'not resumed: the conversation would run twice');
  });

  it('does not resume when a signalled process does not end', async () => {
    const processes = fakeProcesses([23981, HOST], [23981, HOST]);
    const { control, calls } = setup(orchestrator, { stop: result({ code: 1 }), processes });
    const outcome = await control.restart('orchorch');
    assert.equal(!outcome.ok && outcome.code, 'failed');
    assert.match(outcome.message, /still running/);
    assert.ok(!calls.some((c) => c[0] === '--bg'));
    assert.deepEqual(processes.signalled, [23981, HOST], 'both were asked to end, neither did');
  });

  it('refuses a session that runs under this login: Restart is only for one that outlived a logout', async () => {
    const { control, calls } = setup(orchestrator, { outlived: null });
    const outcome = await control.restart('orchorch');
    assert.equal(!outcome.ok && outcome.code, 'invalid');
    assert.equal(calls.length, 0);
  });

  it('refuses while the daemon itself predates the login: a session restarted under it would be no better', async () => {
    const { control, calls } = setup(orchestrator, { outlived: { why: 'daemon-before-login' } });
    const outcome = await control.restart('orchorch');
    assert.equal(!outcome.ok && outcome.code, 'failed');
    assert.match(outcome.message, /background service.*Health/);
    assert.equal(calls.length, 0);
  });

  it('refuses one with no conversation yet before stopping it, and one that is not running', async () => {
    const { control, calls } = setup(orchestrator, { extra: { hasConversation: () => false } });
    assert.equal((await control.restart('orchorch')).ok, false);
    assert.equal(calls.length, 0);
    const stopped = setup(background({ id: 'orchorch', live: false, pid: null }));
    const outcome = await stopped.control.restart('orchorch');
    assert.equal(!outcome.ok && outcome.code, 'not-found');
  });

  it('refuses a review that may not be resumed, before anything is stopped', async () => {
    const { control, calls } = setup(orchestrator, { extra: { resumeArgs: async () => ({ refused: 'not in its sandbox' }) } });
    const outcome = await control.restart('orchorch');
    assert.equal(!outcome.ok && outcome.code, 'forbidden');
    assert.equal(calls.length, 0);
  });
});

describe('SessionControl.restart through ownProcesses and leftBehind (src/outlived.ts)', () => {
  /** The layout of 2026-11-15: the orchestrator's pty host orphaned, a shell it runs, the live daemon, a worker. */
  const PS = [
    '    1     0     0 Sat Nov 14 08:00:00 2026     /sbin/launchd',
    '23974     1   501 Sat Nov 14 20:50:59 2026     claude bg-pty-host --bg-pty-host /tmp/x/d97d2163.pty.sock 200 50 -- /opt/homebrew/bin/claude.exe',
    '23981 23974   501 Sat Nov 14 20:50:59 2026     claude bg-spare --bg-spare /tmp/x/d97d2163.claim.sock',
    '73883 23981   501 Sun Nov 15 08:48:59 2026     /bin/zsh -c npm test',
    '49751     1   501 Sun Nov 15 08:43:19 2026     /opt/homebrew/bin/claude.exe daemon run --origin transient',
    '50631 49751   501 Sun Nov 15 08:46:20 2026     claude bg-pty-host --bg-pty-host /tmp/x/da37fd7b.pty.sock',
    '50639 50631   501 Sun Nov 15 08:46:20 2026     claude bg-spare --bg-spare /tmp/x/da37fd7b.claim.sock',
  ].join('\n');
  const session = { ...orchestrator, startedAt: new Date('2026-11-14T21:05:47').getTime() };

  it('signals only the session’s claude process and its pty host: not the shell it runs, the daemon, another session or launchd', async () => {
    const processes = fakeProcesses([1, 23974, 23981, 73883, 49751, 50631, 50639]);
    // The table read now: what the fake processes say still runs.
    const table = () => PS.split('\n').filter((line) => processes.running.has(Number(line.trim().split(/\s+/)[0]))).join('\n');
    const deps = {
      uid: 501,
      selfPid: 777,
      snapshot: async () => ({ procs: parseProcessTable(table()), daemonPid: 49751, loginAt: null }),
      sessionFile: async (pid: number) => (pid === 23981 ? { sessionId: session.sessionId, bornAt: session.startedAt } : null),
    };
    const { control } = setup(session, {
      stop: result({ code: 1, stderr: 'No such session' }),
      processes,
      extra: { ownProcesses: (s) => ownProcesses(s, deps), leftBehind: (host) => leftBehind(host, deps) },
    });
    const outcome = await control.restart('orchorch');
    assert.equal(outcome.ok, true, outcome.message);
    assert.deepEqual(processes.signalled, [23981, 23974]);
  });
});
