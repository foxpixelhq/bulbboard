// SessionControl and src/leftovers.ts: every way Bulbboard stops or replaces a session reads the tree
// under its claude process before, and hands it to the leftover clean-up after, as "stopped" or
// "replaced"; a stop that failed hands nothing. A wake of a stopped session hands it over to end what it
// left running. Fakes only: no real process is read or signalled.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { type ControlOptions, SessionControl } from '../src/control.ts';
import type { Recorded } from '../src/leftovers.ts';
import type { Session } from '../src/parsers/agents.ts';
import type { Runner } from '../src/run.ts';
import { background, fakePtys, result } from './helpers.ts';

function setup(sessions: Session[], options: { stop?: ReturnType<typeof result>; extra?: Partial<ControlOptions> } = {}) {
  const events: string[] = [];
  const reaped: Array<{ recorded: Recorded | null; id: string | null; reason: string }> = [];
  const run: Runner = async (command, args) => {
    events.push(`${command} ${args.slice(0, 2).join(' ')}`);
    if (command === 'ps') return result({ stdout: 'claude\n' });
    if (args[0] === 'stop') return options.stop ?? result({});
    if (args[0] === '--bg') return result({ stdout: 'backgrounded · ccccccc1 · worker\n' });
    return result({});
  };
  const control = new SessionControl({
    run,
    spawnPty: fakePtys().spawn,
    home: '/home/dev',
    timeoutMs: 1000,
    maxBackground: () => 5,
    sessions: () => sessions,
    isReserved: (s) => s.name === 'bulbboard-orchestrator',
    afterChange: () => {},
    processes: { alive: () => false, terminate: (pid) => void events.push(`SIGTERM ${pid}`) },
    stopWaitMs: 20,
    leftovers: {
      record: async (s) => {
        events.push(`record ${s.pid}`);
        return { pid: s.pid!, startedAt: 1, tree: [{ pid: 9001, ppid: s.pid!, uid: 501, startedAt: 2, command: 'node srv.ts' }] };
      },
      afterStop: async (recorded, s, reason) => {
        events.push(`afterStop ${reason}`);
        reaped.push({ recorded, id: s.id, reason });
      },
      beforeWake: async (s) => {
        events.push(`beforeWake ${s.id}`);
      },
    },
    ...options.extra,
  });
  return { control, events, reaped };
}

const worker = () => background({ id: 'aaaaaaa1', name: 'worker-a', pid: 4242, sessionId: 'conversation-a' });

describe('SessionControl and leftovers', () => {
  it('stop: reads the tree before `claude stop`, hands it over as stopped after', async () => {
    const { control, events, reaped } = setup([worker()]);
    assert.equal((await control.stop('aaaaaaa1')).ok, true);
    assert.deepEqual(events, ['record 4242', 'claude stop aaaaaaa1', 'afterStop stopped']);
    assert.equal(reaped[0]!.recorded!.tree[0]!.pid, 9001);
    assert.equal(reaped[0]!.id, 'aaaaaaa1');
  });

  it('a stop that failed hands nothing over: the session may still run', async () => {
    const { control, events, reaped } = setup([worker()], { stop: result({ code: 1, stderr: 'no such session' }) });
    assert.equal((await control.stop('aaaaaaa1')).ok, false);
    assert.deepEqual(reaped, []);
    assert.ok(!events.some((e) => e.startsWith('afterStop')));
  });

  it('stop all: each one, as stopped; never the orchestrator', async () => {
    const orchestrator = background({ id: 'orch0001', name: 'bulbboard-orchestrator', pid: 70859, sessionId: 'conversation-o' });
    const { control, reaped } = setup([worker(), background({ id: 'bbbbbbb1', name: 'worker-b', pid: 4343, sessionId: 'conversation-b' }), orchestrator]);
    await control.stopAll();
    assert.deepEqual(reaped.map((r) => [r.id, r.reason]), [['aaaaaaa1', 'stopped'], ['bbbbbbb1', 'stopped']]);
  });

  it('a model switch replaces the session: handed over as replaced, before the resume', async () => {
    const { control, events } = setup([worker()]);
    assert.equal((await control.switchModel('aaaaaaa1', 'sonnet')).ok, true);
    assert.deepEqual(events.slice(0, 3), ['record 4242', 'claude stop aaaaaaa1', 'afterStop replaced']);
    assert.ok(events.indexOf('claude --bg --resume') > events.indexOf('afterStop replaced'));
  });

  it('remove of a running session stops it: handed over as stopped; a stopped one reads nothing', async () => {
    const running = setup([worker()]);
    await running.control.remove('aaaaaaa1');
    assert.deepEqual(running.events, ['record 4242', 'claude rm aaaaaaa1', 'afterStop stopped']);
    const stopped = setup([background({ id: 'aaaaaaa1', name: 'worker-a', live: false, pid: null, activity: 'stopped', sessionId: 'conversation-a' })]);
    await stopped.control.remove('aaaaaaa1');
    assert.deepEqual(stopped.events, ['claude rm aaaaaaa1']);
  });

  it('take over ends the session in its terminal: handed over as replaced once it ended', async () => {
    const mine = background({ kind: 'interactive', id: null, name: 'mine', pid: 777, sessionId: 'conversation-t' });
    const { control, events, reaped } = setup([mine]);
    assert.equal((await control.takeOver('conversation-t', 'mine')).ok, true);
    assert.deepEqual(events.slice(-3), ['record 777', 'SIGTERM 777', 'afterStop replaced']);
    assert.equal(reaped[0]!.recorded!.pid, 777);
  });

  it('a restart replaces the session that outlived a login: handed over as replaced, before the resume', async () => {
    const { control, events } = setup([worker()], {
      extra: {
        outlived: () => ({ why: 'orphaned' }),
        ownProcesses: async (s) => ({ pids: [s.pid!], host: null }),
        leftBehind: async () => [],
      },
    });
    const outcome = await control.restart('aaaaaaa1');
    assert.equal(outcome.ok, true, outcome.ok ? '' : outcome.message);
    assert.deepEqual(events.slice(0, 3), ['record 4242', 'claude stop aaaaaaa1', 'afterStop replaced']);
    assert.ok(events.indexOf('claude --bg --resume') > events.indexOf('afterStop replaced'));
  });

  it('a restart that could not end the session hands nothing over', async () => {
    const { control, reaped } = setup([worker()], {
      stop: result({ code: 1 }),
      extra: {
        outlived: () => ({ why: 'orphaned' }),
        ownProcesses: async () => ({ refused: 'Not ours.' }),
        processes: { alive: () => true, terminate: () => {} },
      },
    });
    assert.equal((await control.restart('aaaaaaa1')).ok, false);
    assert.deepEqual(reaped, []);
  });

  it('a restart whose processes did not end after SIGTERM hands nothing over', async () => {
    const { control, reaped } = setup([worker()], {
      extra: {
        outlived: () => ({ why: 'orphaned' }),
        ownProcesses: async (s) => ({ pids: [s.pid!], host: null }),
        processes: { alive: () => true, terminate: () => {} },
      },
    });
    const outcome = await control.restart('aaaaaaa1');
    assert.equal(outcome.ok, false);
    assert.match(outcome.ok ? '' : outcome.message, /did not end after SIGTERM/);
    assert.deepEqual(reaped, []);
  });

  it('a clean-up that fails never fails the stop', async () => {
    const { control } = setup([worker()], {
      extra: {
        leftovers: {
          record: async () => {
            throw new Error('ps failed');
          },
          afterStop: async () => {
            throw new Error('never called');
          },
          beforeWake: async () => {
            throw new Error('ps failed');
          },
        },
      },
    });
    assert.equal((await control.stop('aaaaaaa1')).ok, true);
    const stopped = background({ id: 'bbbbbbb1', name: 'worker-b', live: false, pid: null, activity: 'stopped', sessionId: 'conversation-b' });
    const woken = setup([stopped], { extra: { leftovers: { record: async () => null, afterStop: async () => null, beforeWake: async () => Promise.reject(new Error('ps failed')) } } });
    assert.equal((await woken.control.wake('bbbbbbb1')).ok, true);
  });

  it('a wake hands the stopped session over before it resumes it, and so does a model switch of a stopped one', async () => {
    const stopped = () => background({ id: 'bbbbbbb1', name: 'worker-b', live: false, pid: null, activity: 'stopped', sessionId: 'conversation-b' });
    const woken = setup([stopped()]);
    assert.equal((await woken.control.wake('bbbbbbb1')).ok, true);
    assert.deepEqual(woken.events, ['beforeWake bbbbbbb1', 'claude --bg --resume']);
    const switched = setup([stopped()]);
    assert.equal((await switched.control.switchModel('bbbbbbb1', 'sonnet')).ok, true);
    assert.deepEqual(switched.events, ['beforeWake bbbbbbb1', 'claude --bg --resume']);
    // A running session's model switch goes the replace way: no wake hand-over.
    const running = setup([worker()]);
    await running.control.switchModel('aaaaaaa1', 'sonnet');
    assert.ok(!running.events.some((e) => e.startsWith('beforeWake')));
  });

  it('a wake that is refused hands nothing over', async () => {
    const live = setup([worker()]);
    assert.equal((await live.control.wake('aaaaaaa1')).ok, false);
    const refused = setup([background({ id: 'bbbbbbb1', name: 'worker-b', live: false, pid: null, activity: 'stopped', sessionId: 'conversation-b' })], {
      extra: { resumeArgs: async () => ({ refused: 'Not here.' }) },
    });
    assert.equal((await refused.control.wake('bbbbbbb1')).ok, false);
    assert.deepEqual([...live.events, ...refused.events].filter((e) => e.startsWith('beforeWake')), []);
  });
});
