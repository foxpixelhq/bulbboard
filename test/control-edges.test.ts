// SessionControl cases that test/control.test.ts leaves open; each closes a gap that
// scripts/mutation-check.ts found. The harness is the one of control.test.ts, in short.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { type ControlOptions, SessionControl } from '../src/control.ts';
import type { Session } from '../src/parsers/agents.ts';
import type { Runner } from '../src/run.ts';
import { background, fakePtys, result } from './helpers.ts';

const FAST = { settleMs: 20, attachLimitMs: 200, finishLimitMs: 200 };
const STARTED = 'backgrounded · 0cc8dae3 · app\n';

function setup(sessions: Session[], responses: Array<ReturnType<typeof result>> = [], extra: Partial<ControlOptions> = {}) {
  const calls: string[][] = [];
  const run: Runner = async (_command, args) => {
    calls.push(args);
    return responses.shift() ?? result({});
  };
  const control = new SessionControl({
    run,
    spawnPty: fakePtys().spawn,
    home: '/home/dev',
    timeoutMs: 1000,
    maxBackground: () => 2,
    sessions: () => sessions,
    isReserved: (s) => s.name === 'bulbboard-orchestrator',
    afterChange: () => {},
    typingTiming: FAST,
    ...extra,
  });
  return { control, calls };
}

describe('SessionControl.start edges', () => {
  it('passes extra flags (a review sandbox) between the model flags and the task', async () => {
    const { control, calls } = setup([], [result({ stdout: STARTED })]);
    await control.start({ cwd: '/code/app', name: 'app', prompt: 'go', model: 'sonnet', extraArgs: ['--settings', '{"sandbox":true}'] });
    assert.deepEqual(calls[0], ['--bg', '-n', 'app', '--model', 'sonnet', '--settings', '{"sandbox":true}', '--', 'go']);
  });

  it('does not count the orchestrator toward the cap, and counts a worker', async () => {
    const orchestrator = background({ id: 'oooooooo', name: 'bulbboard-orchestrator' });
    const worker = background({ id: 'wwwwwwww', name: 'w1', sessionId: 'sid-w1' });
    const other = background({ id: 'xxxxxxxx', name: 'w2', sessionId: 'sid-w2' });
    const free = setup([orchestrator, worker], [result({ stdout: STARTED })]);
    assert.equal((await free.control.start({ cwd: '/code/app', name: 'app', prompt: null })).ok, true, 'one worker and the orchestrator: below the cap of 2');
    const full = setup([orchestrator, worker, other]);
    const refused = await full.control.start({ cwd: '/code/app', name: 'app', prompt: null });
    assert.equal(!refused.ok && refused.code, 'limit');
    assert.equal(full.calls.length, 0);
  });

  it('does not let a reserved start be refused by the cap', async () => {
    const full = setup([background({ id: 'aaaaaaaa', name: 'a' }), background({ id: 'bbbbbbbb', name: 'b', sessionId: 'sid-b' })], [result({ stdout: STARTED })]);
    assert.equal((await full.control.start({ cwd: '/code/app', name: 'orch', prompt: null, reserved: true })).ok, true);
  });
});

describe('SessionControl.send edges', () => {
  it('refuses text for a waiting session whose screen shows a question, even when it has never replied', async () => {
    const waiting = background({ id: 'aaaaaaaa', name: 'new', status: 'idle', state: 'blocked', activity: 'waiting' });
    const { control } = setup([waiting], [result({ stdout: 'Do you want to proceed?\n❯ 1. Yes\n  2. No\n' })], { atFirstPrompt: () => true });
    const outcome = await control.send('aaaaaaaa', 'hello');
    assert.equal(!outcome.ok && outcome.code, 'busy');
  });
});

describe('SessionControl failures and refusals', () => {
  const idle = (extra: Partial<Session> = {}) => background({ id: 'aaaaaaaa', name: 'worker', ...extra });
  const prompt = () => fakePtys((pty) => pty.emit('❯ '));

  it('refuses a message over 20000 characters, and reads the list again after sending', async () => {
    let changes = 0;
    const ptys = prompt();
    const { control } = setup([idle()], [], { spawnPty: ptys.spawn, afterChange: () => void changes++ });
    const long = await control.send('aaaaaaaa', 'x'.repeat(20_001));
    assert.equal(!long.ok && long.code, 'invalid');
    assert.equal(ptys.spawned.length, 0, 'nothing was typed');
    assert.equal((await control.send('aaaaaaaa', 'x'.repeat(20_000))).ok, true, 'exactly 20000 is fine');
    assert.equal(changes, 1);
  });

  it('reports a failed claude stop and a failed claude logs as failures', async () => {
    const { control } = setup([idle()], [result({ code: 1, stderr: 'boom' }), result({ code: 1, stderr: 'no logs' })]);
    const stopped = await control.stop('aaaaaaaa');
    assert.equal(!stopped.ok && stopped.code, 'failed');
    assert.match(stopped.message, /boom/);
    const read = await control.read('aaaaaaaa');
    assert.equal(!read.ok && read.code, 'failed');
    assert.match(read.message, /no logs/);
  });

  it('says which stops failed when stopping all', async () => {
    const sessions = [idle(), idle({ id: 'bbbbbbbb', name: 'other', sessionId: 'sid-b' })];
    const { control } = setup(sessions, [result({}), result({ code: 1, stderr: 'boom' })]);
    const outcome = await control.stopAll();
    assert.equal(!outcome.ok && outcome.code, 'failed');
    assert.match(outcome.message, /1 of 2 could not be stopped/);
  });

  it('asks for a model name when switching, and leaves a session running when its stop fails', async () => {
    const { control, calls } = setup([idle()], [result({ code: 1, stderr: 'cannot stop' })]);
    const none = await control.switchModel('aaaaaaaa', '');
    assert.equal(!none.ok && none.code, 'invalid');
    assert.match(none.message, /Name a model/);
    const failed = await control.switchModel('aaaaaaaa', 'opus');
    assert.equal(failed.ok, false);
    assert.equal(calls.length, 1, 'only the stop ran, no resume after it');
  });
});

describe('SessionControl.takeOver refusals', () => {
  const terminal = (extra: Partial<Session> = {}) => background({ id: null, kind: 'interactive', name: 'tty', sessionId: 'sid-tty', pid: 777, status: 'idle', state: null, activity: 'idle', ...extra });

  it('refuses a name that is not plain, a session without a pid and one that is not in a terminal', async () => {
    const { control, calls } = setup([terminal({ pid: null }), background({ id: 'bbbbbbbb', sessionId: 'sid-bg' })]);
    const badName = await control.takeOver('sid-tty', 'bad name!');
    assert.equal(!badName.ok && badName.code, 'invalid');
    const noPid = await control.takeOver('sid-tty', 'mine');
    assert.equal(!noPid.ok && noPid.code, 'not-found');
    const inBackground = await control.takeOver('sid-bg', 'mine');
    assert.equal(!inBackground.ok && inBackground.code, 'not-found');
    assert.equal(calls.length, 0);
  });

  it('ends nothing when the process behind the pid is not claude', async () => {
    const ended: number[] = [];
    const { control } = setup([terminal()], [result({ stdout: 'bash\n' })], { processes: { alive: () => false, terminate: (pid) => void ended.push(pid) } });
    const outcome = await control.takeOver('sid-tty', 'mine');
    assert.equal(!outcome.ok && outcome.code, 'failed');
    assert.match(outcome.message, /is not claude \(bash\)/);
    assert.deepEqual(ended, []);
  });
});

describe('SessionControl.fleet bookkeeping', () => {
  it('runs one fleet command at a time, is free again afterwards, and counts only attached sessions', async () => {
    const silent = fakePtys();
    const { control } = setup([background({ id: 'aaaaaaaa', name: 'one' })], [], { spawnPty: silent.spawn });
    const first = control.fleet('/reload-plugins');
    const second = await control.fleet('/reload-plugins');
    assert.equal(!second.ok && second.code, 'busy');
    const done = await first;
    assert.match(done.message, /sent to 0 of 1 sessions/, 'a session that never drew a screen was not reached');
    const third = await control.fleet('/reload-plugins');
    assert.equal(third.ok, true, 'free again after the first finished');
  });
});
