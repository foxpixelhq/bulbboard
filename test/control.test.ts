import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type ControlOptions, SessionControl, stripAnsi, typeInto } from '../src/control.ts';
import type { Session } from '../src/parsers/agents.ts';
import { type Runner, run as realRun } from '../src/run.ts';
import { background, fakePtys, result, scratch } from './helpers.ts';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const FAST = { settleMs: 20, attachLimitMs: 500, finishLimitMs: 300 };

function setup(sessions: Session[], responses: Array<ReturnType<typeof result>> = [], extra: Partial<ControlOptions> = {}) {
  const calls: Array<{ args: string[]; cwd: string | undefined }> = [];
  const envs: Array<Record<string, string> | undefined> = [];
  let refreshes = 0;
  const run: Runner = async (_command, args, options) => {
    calls.push({ args, cwd: options.cwd });
    envs.push(options.env);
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
    afterChange: () => void refreshes++,
    typingTiming: FAST,
    ...extra,
  });
  return { control, calls, envs, refreshes: () => refreshes };
}

describe('SessionControl.start', () => {
  it('starts in the repo folder and keeps a dash-led prompt from becoming a flag', async () => {
    const { control, calls, refreshes } = setup([], [result({ stdout: fixture('claude-bg-start.recorded.txt') })]);
    const outcome = await control.start({ cwd: '/code/app', name: 'app-fix-login', prompt: '-x fix the login form' });
    assert.deepEqual(outcome, { ok: true, message: 'Started fixture-ada-ready in the background.', id: 'b1c2d3e4', name: 'app-fix-login' });
    assert.deepEqual(calls, [{ args: ['--bg', '-n', 'app-fix-login', '--', '-x fix the login form'], cwd: '/code/app' }]);
    assert.equal(refreshes(), 1);
  });

  it('starts without a prompt', async () => {
    const { control, calls } = setup([], [result({ stdout: 'backgrounded · 0cc8dae3 · app\n' })]);
    await control.start({ cwd: '/code/app', name: 'app', prompt: null });
    assert.deepEqual(calls[0]?.args, ['--bg', '-n', 'app']);
  });

  it('passes model and effort as flags and extra environment to the process', async () => {
    const { control, calls, envs } = setup([], [result({ stdout: 'backgrounded · 0cc8dae3 · app\n' })]);
    await control.start({
      cwd: '/code/app',
      name: 'app',
      prompt: 'go',
      model: 'opus[1m]',
      effort: 'high',
      env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '400000' },
    });
    // claude --bg hands the job to a spare process that keeps the daemon's environment, so the variable
    // also goes in as --settings {"env":…}, which does reach the worker (finding 20261112-084252).
    const settings = JSON.stringify({ env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '400000' } });
    assert.deepEqual(calls[0]?.args, ['--bg', '-n', 'app', '--model', 'opus[1m]', '--effort', 'high', '--settings', settings, '--', 'go']);
    assert.deepEqual(envs[0], { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '400000' });
  });

  it('leaves a session that brings its own --settings (a review sandbox) to that file', async () => {
    const { control, calls } = setup([], [result({ stdout: 'backgrounded · 0cc8dae3 · app\n' })]);
    await control.start({ cwd: '/code/app', name: 'app', prompt: null, env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '400000' }, extraArgs: ['--settings', '/r/s.json'] });
    assert.deepEqual(calls[0]?.args, ['--bg', '-n', 'app', '--settings', '/r/s.json']);
  });

  it('refuses a model or effort that could be read as something else', async () => {
    const { control, calls } = setup([]);
    const model = await control.start({ cwd: '/code/app', name: 'app', prompt: null, model: '--dangerously-skip-permissions' });
    const effort = await control.start({ cwd: '/code/app', name: 'app', prompt: null, effort: 'turbo' });
    assert.equal(!model.ok && model.code, 'invalid');
    assert.equal(!effort.ok && effort.code, 'invalid');
    assert.equal(calls.length, 0);
  });

  it('reports the trust refusal so the page can offer a terminal', async () => {
    const { control } = setup([], [result({ code: 1, stdout: fixture('claude-bg-untrusted.recorded.txt') })]);
    const outcome = await control.start({ cwd: '/code/new', name: 'new', prompt: null });
    assert.equal(outcome.ok, false);
    assert.equal(!outcome.ok && outcome.code, 'untrusted');
  });

  it('tells the trust watch which folder and session Claude Code refused, so Calls for you can offer Trust', async () => {
    const told: Array<[string, string | null]> = [];
    const { control } = setup([], [result({ code: 1, stdout: fixture('claude-bg-untrusted.recorded.txt') }), result({ stdout: 'backgrounded · 0cc8dae3 · ok\n' })], {
      untrusted: (cwd, name) => told.push([cwd, name]),
    });
    await control.start({ cwd: '/code/new', name: 'new-1', prompt: 'go' });
    await control.start({ cwd: '/code/ok', name: 'ok', prompt: null });
    assert.deepEqual(told, [['/code/new', 'new-1']], 'only the refused start');
  });

  it('refuses names that are not plain and stops at the cap, orchestrator not counted', async () => {
    const live = [
      background({ id: 'aaaaaaa1', name: 'one' }),
      background({ id: 'aaaaaaa2', name: 'two' }),
      background({ id: 'aaaaaaa3', name: 'bulbboard-orchestrator' }),
    ];
    const { control, calls } = setup(live);
    for (const name of ['', '-rf', 'a b', 'x;rm', 'a'.repeat(49)]) {
      const outcome = await control.start({ cwd: '/code/app', name, prompt: null });
      assert.equal(!outcome.ok && outcome.code, 'invalid', name);
    }
    const capped = await control.start({ cwd: '/code/app', name: 'three', prompt: null });
    assert.equal(!capped.ok && capped.code, 'limit');
    const reserved = await control.start({ cwd: '/o', name: 'bulbboard-orchestrator', prompt: null, reserved: true });
    assert.equal(reserved.ok, false); // the fake run printed no id, but the cap did not block it
    assert.equal(!reserved.ok && reserved.code, 'failed');
    assert.equal(calls.length, 1);
  });
});

describe('SessionControl, two calls at once', () => {
  const started = (id: string) => result({ stdout: `backgrounded · ${id} · worker\n` });
  const resumes = (calls: Array<{ args: string[] }>) => calls.filter((c) => c.args.includes('--resume')).length;

  it('counts a start under way toward the cap, so two starts at once cannot both take the last slot', async () => {
    const { control, calls } = setup([background({ id: 'aaaaaaa1', name: 'one' })], [started('0cc8dae1'), started('0cc8dae2')]);
    const [a, b] = await Promise.all([
      control.start({ cwd: '/code/app', name: 'two', prompt: null }),
      control.start({ cwd: '/code/app', name: 'three', prompt: null }),
    ]);
    assert.equal(a.ok, true);
    assert.deepEqual(b, { ok: false, code: 'limit', message: '2 background sessions are running or starting, the limit is 2. Stop one first.' });
    assert.equal(calls.length, 1, 'only one claude --bg ran');
  });

  it('counts a session it started until the session list shows it', async () => {
    const sessions = [background({ id: 'aaaaaaa1', name: 'one' })];
    const { control } = setup(sessions, [started('0cc8dae1'), started('0cc8dae2')]);
    assert.equal((await control.start({ cwd: '/code/app', name: 'two', prompt: null })).ok, true);
    // The list is read again only every few seconds; until then the new session is not on it.
    const early = await control.start({ cwd: '/code/app', name: 'three', prompt: null });
    assert.equal(!early.ok && early.code, 'limit');
    sessions.push(background({ id: '0cc8dae1', name: 'two', live: false, pid: null }));
    assert.equal((await control.start({ cwd: '/code/app', name: 'three', prompt: null })).ok, true, 'listed and already ended: the slot is free');
  });

  it('stops counting a started session the list never shows after a minute', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
    const { control } = setup([background({ id: 'aaaaaaa1', name: 'one' })], [started('0cc8dae1'), started('0cc8dae2')]);
    assert.equal((await control.start({ cwd: '/code/app', name: 'two', prompt: null })).ok, true);
    assert.notEqual(control.atCapacity(), null);
    t.mock.timers.tick(61_000);
    assert.equal(control.atCapacity(), null);
  });

  it('says when the cap is reached, for callers that check before costly work', () => {
    assert.equal(setup([background({ id: 'aaaaaaa1' })]).control.atCapacity(), null);
    const full = setup([background({ id: 'aaaaaaa1' }), background({ id: 'aaaaaaa2' }), background({ id: 'aaaaaaa3', name: 'bulbboard-orchestrator' })]);
    assert.equal(full.control.atCapacity(), '2 background sessions are already running, the limit is 2.');
  });

  it('resumes a conversation once when it is woken twice at once', async () => {
    const stopped = background({ id: 'bbbbbbb1', live: false, pid: null, sessionId: 'conversation-1' });
    const { control, calls } = setup([stopped], [started('ccccccc1'), started('ccccccc2')]);
    const [a, b] = await Promise.all([control.wake('bbbbbbb1'), control.wake('bbbbbbb1')]);
    assert.equal(a.ok && a.id, 'ccccccc1');
    assert.deepEqual(b, { ok: false, code: 'invalid', message: 'worker is already running as ccccccc1.' });
    assert.equal(resumes(calls), 1);
  });

  it('does not wake a conversation again while it runs under its new id, listed or not yet', async () => {
    const sessions = [background({ id: 'bbbbbbb1', live: false, pid: null, sessionId: 'conversation-1' })];
    const { control, calls } = setup(sessions, [started('ccccccc1'), started('ccccccc2')]);
    assert.equal((await control.wake('bbbbbbb1')).ok, true);
    const unlisted = await control.wake('bbbbbbb1');
    assert.deepEqual(unlisted, { ok: false, code: 'invalid', message: 'worker is already running as ccccccc1.' });
    sessions.push(background({ id: 'ccccccc1', sessionId: 'conversation-1' }));
    const listed = await control.wake('bbbbbbb1');
    assert.deepEqual(listed, { ok: false, code: 'invalid', message: 'worker is already running as ccccccc1.' });
    assert.equal(resumes(calls), 1);
    sessions[1] = background({ id: 'ccccccc1', sessionId: 'conversation-1', live: false, pid: null });
    assert.equal((await control.wake('ccccccc1')).ok, true, 'stopped again, it wakes again');
  });
});

describe('SessionControl, the cap and one resume per conversation for wake, model switch and take over', () => {
  /**
   * A control whose claude answers by command: `ps` names claude, `stop` succeeds, and each
   * `claude --bg` prints the next id. A process asked to stop has ended.
   */
  function fake(sessions: Session[], ids = ['ccccccc1', 'ccccccc2'], extra: Partial<ControlOptions> = {}) {
    const calls: string[][] = [];
    const run: Runner = async (command, args) => {
      calls.push([command, ...args]);
      if (command === 'ps') return result({ stdout: 'claude\n' });
      if (args[0] === '--bg') return result({ stdout: `backgrounded · ${ids.shift()} · worker\n` });
      return result({});
    };
    const { control } = setup(sessions, [], { run, processes: { alive: () => false, terminate: () => {} }, ...extra });
    return { control, calls, resumes: () => calls.filter((c) => c.includes('--resume')) };
  }
  const two = () => [background({ id: 'aaaaaaa1', name: 'one' }), background({ id: 'aaaaaaa2', name: 'two' })];
  const stopped = (extra: Partial<Session> = {}) => background({ id: 'bbbbbbb1', live: false, pid: null, activity: 'stopped', sessionId: 'conversation-1', ...extra });
  const FULL = '2 background sessions are already running, the limit is 2. Stop one first.';

  it('refuses a wake at the cap with the message a start gets, and runs nothing', async () => {
    const { control, calls } = fake([...two(), stopped()]);
    assert.deepEqual(await control.wake('bbbbbbb1'), { ok: false, code: 'limit', message: FULL });
    assert.deepEqual(calls, []);
  });

  it('counts a wake under way, so a wake and a start at once cannot both take the last slot', async () => {
    const { control, calls } = fake([background({ id: 'aaaaaaa1', name: 'one' }), stopped()]);
    const outcomes = await Promise.all([control.wake('bbbbbbb1'), control.start({ cwd: '/code/app', name: 'three', prompt: null })]);
    assert.equal(outcomes.filter((o) => o.ok).length, 1, JSON.stringify(outcomes));
    assert.deepEqual(
      outcomes.find((o) => !o.ok),
      { ok: false, code: 'limit', message: '2 background sessions are running or starting, the limit is 2. Stop one first.' },
    );
    assert.equal(calls.length, 1, 'claude ran once');
  });

  it('counts a session it woke until the list shows it', async () => {
    const { control } = fake([background({ id: 'aaaaaaa1', name: 'one' }), stopped()]);
    assert.equal((await control.wake('bbbbbbb1')).ok, true);
    assert.equal(control.atCapacity(), '2 background sessions are running or starting, the limit is 2.');
  });

  it('wakes the orchestrator at the cap: it is not counted', async () => {
    const { control } = fake([...two(), stopped({ name: 'bulbboard-orchestrator' })]);
    assert.equal((await control.wake('bbbbbbb1')).ok, true);
  });

  // one gate for every wake and model switch, not only the actions (the queue and Try again call these).
  it('refuses to wake or move a session with no conversation yet, and resumes nothing', async () => {
    const blank = background({ id: 'aaaaaaa1', name: 'blank', status: 'idle', state: 'blocked', activity: 'waiting', sessionId: 'conversation-b' });
    const { control, calls } = fake([stopped({ name: 'early' }), blank], undefined, { hasConversation: () => false });
    assert.deepEqual(await control.wake('bbbbbbb1'), {
      ok: false,
      code: 'invalid',
      message: 'early stopped before its first reply, so it has no conversation to continue: a wake would start an empty session, without its task, model and effort. Start it again with bulbboard start.',
    });
    assert.deepEqual(await control.switchModel('bbbbbbb1', 'sonnet'), {
      ok: false,
      code: 'invalid',
      message: 'early stopped before its first reply, so it has no conversation to continue on sonnet. Start it again with bulbboard start --model sonnet.',
    });
    assert.deepEqual(await control.switchModel('aaaaaaa1', 'sonnet', 'high'), {
      ok: false,
      code: 'invalid',
      message: 'blank has not replied yet, so it has no conversation to continue on sonnet. Stop it and start it again with bulbboard start --model sonnet --effort high.',
    });
    assert.deepEqual(calls, [], 'nothing stopped, nothing resumed');
  });

  // what still runs is read again right before the stop, not taken from the last session list.
  it('reads again what still runs right before a model switch stops the session, and refuses while something does', async () => {
    const idle = () => [background({ id: 'aaaaaaa1', name: 'left', sessionId: 'conversation-l' })];
    const asked: string[] = [];
    const running = fake(idle(), undefined, { leftRunning: async (s) => (asked.push(s.id!), '2 shell commands') });
    assert.deepEqual(await running.control.switchModel('aaaaaaa1', 'sonnet'), {
      ok: false,
      code: 'busy',
      message: 'left still runs 2 shell commands in the background: a model switch stops it and cuts that work off. Switch its model once the work has ended (bulbboard sessions shows it), or stop left first if it may be cut off.',
    });
    assert.deepEqual(asked, ['aaaaaaa1']);
    assert.deepEqual(running.calls, [], 'not stopped');

    // Nothing runs, or the job file cannot be read: best effort, the switch goes ahead.
    const unknown = fake(idle(), undefined, { leftRunning: async () => null });
    assert.equal((await unknown.control.switchModel('aaaaaaa1', 'sonnet')).ok, true);
    assert.deepEqual(unknown.calls.map((c) => c.slice(1, 3)), [['stop', 'aaaaaaa1'], ['--bg', '--resume']]);
  });

  it('does not wake a session that is running, and resumes nothing', async () => {
    const { control, calls } = fake(two());
    assert.deepEqual(await control.wake('aaaaaaa2'), { ok: false, code: 'invalid', message: 'two is already running.' });
    assert.deepEqual(calls, [], 'nothing resumed');
  });

  it('does not resume a model switch while the stopped session is still running', async () => {
    const { control, calls, resumes } = fake(two(), undefined, { processes: { alive: () => true, terminate: () => {} }, stopWaitMs: 1 });
    assert.deepEqual(await control.switchModel('aaaaaaa2', 'opus'), {
      ok: false,
      code: 'failed',
      message: 'two was asked to stop but is still running. Try again in a moment.',
    });
    assert.equal(resumes().length, 0, 'the conversation is not run twice');
    assert.ok(calls.some((c) => c[1] === 'stop'), 'it was asked to stop');
  });

  it('switches the model of a running session at the cap: the new session replaces it', async () => {
    const { control, resumes } = fake(two());
    const moved = await control.switchModel('aaaaaaa2', 'opus');
    assert.equal(moved.ok, true, moved.ok ? '' : moved.message);
    assert.equal(resumes().length, 1);
    assert.equal(control.atCapacity(), '2 background sessions are already running, the limit is 2.', 'counted once while the list still shows the old id');
  });

  it('refuses at the cap to switch the model of a stopped session: that starts one, as a wake does', async () => {
    const { control, calls } = fake([...two(), stopped()]);
    assert.deepEqual(await control.switchModel('bbbbbbb1', 'opus'), { ok: false, code: 'limit', message: FULL });
    assert.deepEqual(calls, []);
  });

  it('takes over a session from another terminal at the cap: it moves, nothing is added', async () => {
    const mine = background({ kind: 'interactive', id: null, name: 'mine', pid: 777, sessionId: 'conversation-t' });
    const { control, resumes } = fake([...two(), mine]);
    const moved = await control.takeOver('conversation-t', 'mine');
    assert.equal(moved.ok, true, moved.ok ? '' : moved.message);
    assert.deepEqual(resumes(), [['claude', '--bg', '--resume', 'conversation-t', '-n', 'mine']], 'the conversation itself moves, once');
  });

  it('resumes a conversation once when its model is switched twice at once', async () => {
    const { control, resumes } = fake([background({ id: 'aaaaaaa1', name: 'one', sessionId: 'conversation-1' })]);
    const [a, b] = await Promise.all([control.switchModel('aaaaaaa1', 'opus'), control.switchModel('aaaaaaa1', 'sonnet')]);
    assert.equal(a.ok && a.id, 'ccccccc1');
    assert.deepEqual(b, { ok: false, code: 'invalid', message: 'one is already running as ccccccc1.' });
    assert.equal(resumes().length, 1);
  });

  it('resumes a stopped conversation once when it is woken and its model switched at once', async () => {
    const { control, resumes } = fake([stopped()]);
    const [a, b] = await Promise.all([control.wake('bbbbbbb1'), control.switchModel('bbbbbbb1', 'opus')]);
    assert.equal(a.ok && a.id, 'ccccccc1');
    assert.deepEqual(b, { ok: false, code: 'invalid', message: 'worker is already running as ccccccc1.' });
    assert.equal(resumes().length, 1);
  });

  it('does not wake a conversation whose model was switched a moment ago, before the list shows the new id', async () => {
    const live = background({ id: 'aaaaaaa1', name: 'one', sessionId: 'conversation-1' });
    const sessions = [live];
    const { control, resumes } = fake(sessions);
    assert.equal((await control.switchModel('aaaaaaa1', 'opus')).ok, true);
    sessions[0] = { ...live, live: false, pid: null, activity: 'stopped' };
    assert.deepEqual(await control.wake('aaaaaaa1'), { ok: false, code: 'invalid', message: 'one is already running as ccccccc1.' });
    assert.equal(resumes().length, 1);
  });

  it('takes a session over once when that is asked twice at once', async () => {
    const mine = background({ kind: 'interactive', id: null, name: 'mine', pid: 777, sessionId: 'conversation-t' });
    const { control, resumes } = fake([mine]);
    const [a, b] = await Promise.all([control.takeOver('conversation-t', 'mine'), control.takeOver('conversation-t', 'mine')]);
    assert.equal(a.ok && a.id, 'ccccccc1');
    assert.deepEqual(b, { ok: false, code: 'invalid', message: 'mine already runs in the background as ccccccc1.' });
    assert.equal(resumes().length, 1);
  });

  it('keeps the session name through a model switch, so the name reaches the new session', async () => {
    const { control, resumes } = fake([background({ id: 'aaaaaaa1', name: 'bulbboard-token-reverify', sessionId: 'conversation-1' })]);
    assert.equal((await control.switchModel('aaaaaaa1', 'sonnet', 'high')).ok, true);
    assert.deepEqual(resumes()[0], ['claude', '--bg', '--resume', 'conversation-1', '-n', 'bulbboard-token-reverify', '--model', 'sonnet', '--effort', 'high']);
  });

  // 2026-11-12: a wake of bulbboard-menubar without -n came up as "bulbboard-menubar-quit".
  it('keeps the session name through a wake, so the name reaches the woken session', async () => {
    const { control, resumes } = fake([stopped({ name: 'bulbboard-menubar' })]);
    assert.equal((await control.wake('bbbbbbb1')).ok, true);
    assert.deepEqual(resumes()[0], ['claude', '--bg', '--resume', 'conversation-1', '-n', 'bulbboard-menubar']);
  });

  it('wakes a session whose name cannot go on the command line without -n, as a model switch does', async () => {
    const { control, resumes } = fake([stopped({ name: '-rf everything' })]);
    assert.equal((await control.wake('bbbbbbb1')).ok, true);
    assert.deepEqual(resumes()[0], ['claude', '--bg', '--resume', 'conversation-1']);
  });

  it('wakes a review session with its name first and its sandbox flags after', async () => {
    const calls: string[][] = [];
    const run: Runner = async (command, args) => {
      calls.push([command, ...args]);
      return args[0] === '--bg' ? result({ stdout: 'backgrounded · ccccccc1 · review\n' }) : result({});
    };
    const { control } = setup([stopped({ name: 'review-app-42' })], [], { run, resumeArgs: async () => ({ args: ['--settings', '/r/s.json'] }) });
    assert.equal((await control.wake('bbbbbbb1')).ok, true);
    assert.deepEqual(calls.at(-1), ['claude', '--bg', '--resume', 'conversation-1', '-n', 'review-app-42', '--settings', '/r/s.json']);
  });

  // A review's sandbox is its own --settings file; Compact at has to reach a woken review too, so both go in
  // as the one --settings (finding: the wake of a sandboxed review lost compactAt).
  it('merges Compact at into the sandbox --settings of a woken review, a model switch and a take-over', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'bulbboard-review-settings-'));
    try {
      const file = path.join(dir, 'session-settings.json');
      const sandbox = { permissions: { allow: ['Write(/r/report.md)'], deny: ['Bash'] }, env: { KEPT: '1' } };
      await writeFile(file, JSON.stringify(sandbox));
      const calls: string[][] = [];
      const run: Runner = async (command, args) => {
        calls.push([command, ...args]);
        if (command === 'ps') return result({ stdout: 'claude\n' });
        return args[0] === '--bg' ? result({ stdout: 'backgrounded · ccccccc1 · review\n' }) : result({});
      };
      const sessionEnv = () => ({ CLAUDE_CODE_AUTO_COMPACT_WINDOW: '400000' });
      const resumeArgs = async () => ({ args: ['--safe-mode', '--settings', file] });
      const mine = background({ kind: 'interactive', id: null, name: 'mine', pid: 777, sessionId: 'conversation-t' });
      const { control } = setup([stopped({ name: 'review-app-42' }), background({ id: 'aaaaaaa1', name: 'w2', sessionId: 'conversation-2' }), mine], [], {
        run,
        sessionEnv,
        resumeArgs,
        processes: { alive: () => false, terminate: () => {} },
      });
      assert.equal((await control.wake('bbbbbbb1')).ok, true);
      assert.equal((await control.switchModel('aaaaaaa1', 'opus')).ok, true);
      assert.equal((await control.takeOver('conversation-t', 'mine')).ok, true);
      const resumed = calls.filter((c) => c.includes('--resume'));
      assert.equal(resumed.length, 3);
      for (const c of resumed) {
        assert.equal(c.filter((a) => a === '--settings').length, 1, `one --settings: ${c.join(' ')}`);
        assert.ok(c.includes('--safe-mode'), 'the sandbox flags stay');
        const value = c[c.indexOf('--settings') + 1]!;
        assert.deepEqual(JSON.parse(value), { ...sandbox, env: { KEPT: '1', CLAUDE_CODE_AUTO_COMPACT_WINDOW: '400000' } }, 'the sandbox settings and the env, in one');
      }
      // A settings file that cannot be read stays as it is: the sandbox is never dropped for the env.
      const gone = setup([stopped({ name: 'review-app-42' })], [], { run, sessionEnv, resumeArgs: async () => ({ args: ['--settings', path.join(dir, 'missing.json')] }) });
      assert.equal((await gone.control.wake('bbbbbbb1')).ok, true);
      assert.deepEqual(calls.at(-1)!.slice(-2), ['--settings', path.join(dir, 'missing.json')]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  // A resumed conversation gets Compact at as a new start does, through --settings (claude --bg's spare process drops the environment).
  it('gives a wake, a model switch and a take-over the same --settings env as a start', async () => {
    const calls: string[][] = [];
    const run: Runner = async (command, args) => {
      calls.push([command, ...args]);
      if (command === 'ps') return result({ stdout: 'claude\n' });
      return args[0] === '--bg' ? result({ stdout: 'backgrounded · ccccccc1 · worker\n' }) : result({});
    };
    const sessionEnv = () => ({ CLAUDE_CODE_AUTO_COMPACT_WINDOW: '400000' });
    const settings = JSON.stringify({ env: sessionEnv() });
    const mine = background({ kind: 'interactive', id: null, name: 'mine', pid: 777, sessionId: 'conversation-t' });
    const { control } = setup([stopped({ name: 'w1' }), background({ id: 'aaaaaaa1', name: 'w2', sessionId: 'conversation-2' }), mine], [], { run, sessionEnv, processes: { alive: () => false, terminate: () => {} } });
    assert.equal((await control.wake('bbbbbbb1')).ok, true);
    assert.equal((await control.switchModel('aaaaaaa1', 'opus')).ok, true);
    assert.equal((await control.takeOver('conversation-t', 'mine')).ok, true);
    const resumed = calls.filter((c) => c.includes('--resume'));
    assert.equal(resumed.length, 3);
    for (const c of resumed) assert.deepEqual(c.slice(c.indexOf('--settings')), ['--settings', settings], c.join(' '));
  });
});

describe('SessionControl and the orchestrator\'s anchor hook (sessionSettings)', () => {
  const HOOKS = { hooks: { SessionStart: [{ matcher: 'compact', hooks: [{ type: 'command', command: 'anchor --hook || true', timeout: 6 }] }] } };
  const hooksFor = (cwd: string) => (cwd === '/orch' ? { settings: HOOKS } : {});
  const settingsOf = (args: string[] | undefined) => {
    const at = args?.indexOf('--settings') ?? -1;
    return at === -1 ? null : (JSON.parse(args![at + 1]!) as unknown);
  };
  const started = result({ stdout: 'backgrounded · 0cc8dae3 · orchestrator\n' });

  it('starts the orchestrator with the hook, merged with the env block in one --settings, and no other folder', async () => {
    const sessionEnv = () => ({ CLAUDE_CODE_AUTO_COMPACT_WINDOW: '400000' });
    const { control, calls } = setup([], [started, started], { sessionSettings: hooksFor, sessionEnv });
    await control.start({ cwd: '/orch', name: 'bulbboard-orchestrator', prompt: null, reserved: true, env: sessionEnv() });
    await control.start({ cwd: '/code/app', name: 'app', prompt: null, env: sessionEnv() });
    assert.equal(calls[0]!.args.filter((a) => a === '--settings').length, 1);
    assert.deepEqual(settingsOf(calls[0]!.args), { ...HOOKS, env: sessionEnv() });
    assert.deepEqual(settingsOf(calls[1]!.args), { env: sessionEnv() }, 'a worker never gets the hook');
  });

  it('gives the hook without any env block, and leaves a session with its own --settings alone', async () => {
    const { control, calls } = setup([], [started, started], { sessionSettings: hooksFor });
    await control.start({ cwd: '/orch', name: 'bulbboard-orchestrator', prompt: null, reserved: true });
    assert.deepEqual(settingsOf(calls[0]!.args), HOOKS);
    await control.start({ cwd: '/orch', name: 'review-x', prompt: null, extraArgs: ['--settings', '/r/s.json'] });
    assert.deepEqual(calls[1]!.args, ['--bg', '-n', 'review-x', '--settings', '/r/s.json'], 'a sandbox file is not touched');
  });

  it('keeps the hook through a wake, a model switch and a take-over of the orchestrator, and gives workers none', async () => {
    const calls: string[][] = [];
    const run: Runner = async (command, args) => {
      calls.push([command, ...args]);
      if (command === 'ps') return result({ stdout: 'claude\n' });
      return args[0] === '--bg' ? result({ stdout: 'backgrounded · ccccccc1 · x\n' }) : result({});
    };
    const orch = (extra: Partial<Session>) => background({ cwd: '/orch', name: 'bulbboard-orchestrator', ...extra });
    const sessions = [
      orch({ id: 'bbbbbbb1', live: false, pid: null, activity: 'stopped', sessionId: 'conversation-1' }),
      orch({ id: 'aaaaaaa1', sessionId: 'conversation-2' }),
      background({ id: 'ddddddd1', cwd: '/code/app', name: 'worker', live: false, pid: null, activity: 'stopped', sessionId: 'conversation-3' }),
    ];
    const { control } = setup(sessions, [], { run, sessionSettings: hooksFor, processes: { alive: () => false, terminate: () => {} } });
    assert.equal((await control.wake('bbbbbbb1')).ok, true);
    assert.equal((await control.switchModel('aaaaaaa1', 'opus')).ok, true);
    assert.equal((await control.wake('ddddddd1')).ok, true);
    const resumed = calls.filter((c) => c.includes('--resume'));
    assert.equal(resumed.length, 3);
    assert.deepEqual(settingsOf(resumed[0]), HOOKS);
    assert.deepEqual(settingsOf(resumed[1]), HOOKS);
    assert.equal(settingsOf(resumed[2]), null, 'a worker resumes without the hook');
  });
});

describe('SessionControl and the room the Mac has (Adapt to the Mac)', () => {
  const started = (id: string) => result({ stdout: `backgrounded · ${id} · worker\n` });
  const room = (allowed: number, limitedBy: string | null = 'load 11.0 on 12 cores') => ({ allowed, summary: 'load 4.2 on 12 cores, 61% of memory free', limitedBy });

  it('holds a start while the Mac has no room, says why, and runs nothing', async () => {
    const { control, calls } = setup([], [], { machineRoom: () => room(0) });
    assert.deepEqual(await control.start({ cwd: '/code/app', name: 'two', prompt: null }), {
      ok: false,
      code: 'limit',
      message: 'The Mac is busy: load 11.0 on 12 cores. Try again in a few minutes.',
    });
    assert.equal(calls.length, 0);
    assert.deepEqual(control.capacity().full, { cause: 'machine', message: 'The Mac is busy: load 11.0 on 12 cores.' });
  });

  it('counts sessions started in the last 3 minutes against the room, since the load does not show them yet', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
    const sessions: Session[] = [];
    const { control } = setup(sessions, [started('0cc8dae1'), started('0cc8dae2'), started('0cc8dae3')], { maxBackground: () => 6, machineRoom: () => room(2, null) });
    assert.equal((await control.start({ cwd: '/code/app', name: 'one', prompt: null })).ok, true);
    assert.equal((await control.start({ cwd: '/code/app', name: 'two', prompt: null })).ok, true);
    // Listed by now, as the list shows them after a few seconds: the Mac's room still counts them.
    sessions.push(background({ id: '0cc8dae1', name: 'one' }), background({ id: '0cc8dae2', name: 'two' }));
    const third = await control.start({ cwd: '/code/app', name: 'three', prompt: null });
    assert.deepEqual(third, {
      ok: false,
      code: 'limit',
      message: 'The Mac is busy: load 4.2 on 12 cores, 61% of memory free, and 2 sessions started in the last 3 minutes. Try again in a few minutes.',
    });
    assert.equal(control.capacity().free, 0);
    t.mock.timers.tick(3 * 60_000 + 1);
    assert.equal(control.capacity().free, 2, 'the readings show them now');
    assert.equal((await control.start({ cwd: '/code/app', name: 'three', prompt: null })).ok, true);
  });

  it('lets two starts at once take only the one slot the Mac has', async () => {
    const { control, calls } = setup([], [started('0cc8dae1'), started('0cc8dae2')], { maxBackground: () => 6, machineRoom: () => room(1) });
    const outcomes = await Promise.all([control.start({ cwd: '/code/app', name: 'one', prompt: null }), control.start({ cwd: '/code/app', name: 'two', prompt: null })]);
    assert.equal(outcomes.filter((o) => o.ok).length, 1);
    assert.equal(calls.length, 1, 'claude --bg ran once');
  });

  it('keeps the ceiling first, with its own words, however much room the Mac has', async () => {
    const live = [background({ id: 'aaaaaaa1', name: 'one' }), background({ id: 'aaaaaaa2', name: 'two' })];
    const { control } = setup(live, [], { machineRoom: () => room(5, null) });
    assert.deepEqual(await control.start({ cwd: '/code/app', name: 'three', prompt: null }), {
      ok: false,
      code: 'limit',
      message: '2 background sessions are already running, the limit is 2. Stop one first.',
    });
    assert.deepEqual(control.capacity(), {
      used: 2,
      max: 2,
      free: 0,
      full: { cause: 'limit', message: '2 background sessions are already running, the limit is 2.' },
      machine: room(5, null),
    });
  });

  it('holds a wake too, and never the orchestrator', async () => {
    const stopped = background({ id: 'bbbbbbb1', live: false, pid: null, activity: 'stopped' });
    const { control, calls } = setup([stopped], [result({ stdout: 'backgrounded · 0cc8dae3 · o\n' })], { machineRoom: () => room(0) });
    const woken = await control.wake('bbbbbbb1');
    assert.equal(!woken.ok && woken.code, 'limit');
    assert.equal((await control.start({ cwd: '/o', name: 'bulbboard-orchestrator', prompt: null, reserved: true })).ok, true);
    assert.equal(calls.length, 1);
  });

  it('with Adapt to the Mac off (no room function), only the ceiling counts', () => {
    const { control } = setup([background({ id: 'aaaaaaa1' })]);
    assert.deepEqual(control.capacity(), { used: 1, max: 2, free: 1, full: null, machine: null });
  });
});

describe('SessionControl.stop and wake', () => {
  it('stops only running background sessions it knows', async () => {
    const { control, calls } = setup([background({ id: 'aaaaaaa1' }), background({ id: 'bbbbbbb1', live: false, pid: null })]);
    assert.equal((await control.stop('aaaaaaa1')).ok, true);
    assert.deepEqual(calls[0], { args: ['stop', 'aaaaaaa1'], cwd: '/home/dev' });
    const stopped = await control.stop('bbbbbbb1');
    assert.equal(!stopped.ok && stopped.code, 'not-found');
    const unknown = await control.stop('--all');
    assert.equal(!unknown.ok && unknown.code, 'not-found');
    assert.equal(calls.length, 1);
  });

  it('wakes a stopped session with --resume in its own folder', async () => {
    const stopped = background({ id: 'bbbbbbb1', live: false, pid: null, cwd: '/code/api', sessionId: 'full-session-id' });
    const { control, calls } = setup([stopped], [result({ stdout: 'backgrounded · bbbbbbb1 · worker\n' })]);
    const outcome = await control.wake('bbbbbbb1');
    assert.equal(outcome.ok, true);
    assert.deepEqual(calls[0], { args: ['--bg', '--resume', 'full-session-id', '-n', 'worker'], cwd: '/code/api' });
    const running = await setup([background({ id: 'aaaaaaa1' })]).control.wake('aaaaaaa1');
    assert.equal(!running.ok && running.code, 'invalid');
  });

  it('stops every background session except reserved ones', async () => {
    const { control, calls } = setup([
      background({ id: 'aaaaaaa1', name: 'one' }),
      background({ id: 'aaaaaaa2', name: 'bulbboard-orchestrator' }),
      background({ id: 'aaaaaaa3', name: 'three' }),
      background({ id: 'ccccccc1', kind: 'interactive', name: 'tty' }),
    ]);
    const outcome = await control.stopAll();
    assert.equal(outcome.ok, true);
    assert.deepEqual(
      calls.map((c) => c.args),
      [
        ['stop', 'aaaaaaa1'],
        ['stop', 'aaaaaaa3'],
      ],
    );
  });
});

describe('SessionControl.remove', () => {
  it('removes a stopped session with claude rm and says which worktree Claude Code deleted with it', async () => {
    const stopped = background({ id: 'bbbbbbb1', name: 'fix-login', live: false, pid: null, activity: 'stopped' });
    const { control, calls, refreshes } = setup([stopped], [result({ stdout: fixture('claude-rm.recorded.txt') })]);
    const outcome = await control.remove('bbbbbbb1');
    assert.deepEqual(calls, [{ args: ['rm', 'bbbbbbb1'], cwd: '/home/dev' }]);
    assert.equal(outcome.ok, true);
    assert.equal(
      outcome.message,
      'Removed fix-login. Its folder ~/.claude/jobs/bbbbbbb1 was deleted, with any files it left in tmp/. ' +
        'Its worktree /Users/ada/code/storefront/.claude/worktrees/fix-login had nothing unsaved and was deleted. ' +
        'The conversation stays on disk as session bbbbbbb1-0000-4000-8000-000000000000, but Bulbboard can no longer wake it.',
    );
    assert.equal(refreshes(), 1);
  });

  it('stops and removes a running session in one call', async () => {
    const { control, calls } = setup([background({ id: 'aaaaaaa1', name: 'worker' })], [result({ stdout: 'removed aaaaaaa1\n' })]);
    const outcome = await control.remove('aaaaaaa1');
    assert.deepEqual(calls.map((c) => c.args), [['rm', 'aaaaaaa1']]);
    assert.deepEqual(outcome, {
      ok: true,
      message:
        'Stopped and removed worker. Its folder ~/.claude/jobs/aaaaaaa1 was deleted, with any files it left in tmp/. ' +
        'The conversation stays on disk as session aaaaaaa1-0000-4000-8000-000000000000, but Bulbboard can no longer wake it.',
      id: 'aaaaaaa1',
    });
  });

  it('passes on a refusal to delete uncommitted work, and offers no way to discard it', async () => {
    const { control } = setup([background({ id: 'aaaaaaa1', name: 'checkout-copy' })], [result({ code: 1, stdout: fixture('claude-rm-kept.recorded.txt') })]);
    const outcome = await control.remove('aaaaaaa1');
    const reason =
      'The worktree has uncommitted changes. Deleting it would lose them. Nothing was deleted, and it is stopped now. ' +
      'Commit and push the work in /Users/ada/code/storefront/.claude/worktrees/checkout-copy, then remove it again.';
    // The reason goes on its own field too: the cleanup report reads it from there, not from the sentence.
    assert.deepEqual(outcome, { ok: false, code: 'kept', message: `Kept checkout-copy: ${reason}`, reason });
    assert.doesNotMatch(outcome.message, /ctrl\+x|discard/i);
  });

  it('passes on a refusal to delete unpushed commits, without the command that discards them', async () => {
    const stopped = background({ id: '958e4708', name: 'checkout-totals', live: false, pid: null, activity: 'stopped' });
    const { control } = setup([stopped], [result({ code: 1, stdout: fixture('claude-rm-unpushed.recorded.txt') })]);
    const outcome = await control.remove('958e4708');
    assert.equal(!outcome.ok && outcome.code, 'kept');
    assert.equal(
      outcome.message,
      'Kept checkout-totals: 1 unpushed commit on “worktree-checkout-totals”: 4ee8e3f “probe”. It exists on no remote, so deleting the worktree would lose it. ' +
        'Nothing was deleted. Commit and push the work in /Users/ada/code/storefront/.claude/worktrees/checkout-totals, then remove it again.',
    );
    assert.doesNotMatch(outcome.message, /--discard-unpushed|discard/i);
  });

  it('says unpushed commits would not be lost only when git shows each of them on the local default branch, the tree clean', async (t) => {
    const refusal = fixture('claude-rm-unpushed.recorded.txt');
    const recorded = '/Users/ada/code/storefront/.claude/worktrees/checkout-totals';
    const branch = 'worktree-checkout-totals';
    type Git = (...args: string[]) => Promise<void>;
    const cases: Array<{ name: string; safe: boolean; main?: string; prepare?: (git: Git, tree: string, repo: string) => Promise<void>; gitRun?: Runner; gone?: boolean; line?: string }> = [
      { name: 'every commit is on main', safe: true },
      { name: 'a commit subject says discard', safe: true, line: '1 unpushed commit on “worktree-checkout-totals”: 4ee8e3f “Discard stale drafts”.' },
      // Several commits, as seen in the Inbox (not recorded): the list is cut short, the branch is named with or without quotes.
      { name: 'several commits', safe: true, line: '75 unpushed commits on worktree-checkout-totals: 4ee8e3f “probe” ...' },
      { name: 'several commits, the branch in quotes', safe: true, line: '2 unpushed commits on “worktree-checkout-totals”: 4ee8e3f “probe”, 1a2b3c4 “more”.' },
      { name: 'the default branch is the one origin/HEAD names', safe: true, main: 'trunk', prepare: (git) => git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/trunk') },
      { name: 'one commit is on no other branch', safe: false, prepare: (git, tree) => git('-C', tree, 'commit', '-q', '--allow-empty', '-m', 'only here') },
      {
        name: 'the worktree moved off its branch, which holds a commit of its own',
        safe: false,
        prepare: async (git, tree) => {
          await git('-C', tree, 'commit', '-q', '--allow-empty', '-m', 'only here');
          await git('-C', tree, 'checkout', '-q', '--detach', 'main');
        },
      },
      { name: 'a file is changed', safe: false, prepare: (_git, tree) => writeFile(path.join(tree, 'a.txt'), 'changed\n') },
      {
        name: 'a file is untracked, also where git status hides those',
        safe: false,
        prepare: async (git, tree) => {
          await git('config', 'status.showUntrackedFiles', 'no');
          await writeFile(path.join(tree, 'new.txt'), 'new\n');
        },
      },
      { name: 'the default branch is unknown', safe: false, main: 'trunk' },
      // The branch that goes with the worktree cannot be the one that keeps its commits.
      {
        name: 'origin/HEAD names the worktree’s own branch',
        safe: false,
        prepare: async (git, tree) => {
          await git('symbolic-ref', 'refs/remotes/origin/HEAD', `refs/remotes/origin/${branch}`);
          await git('-C', tree, 'checkout', '-q', '--detach');
        },
      },
      { name: 'the worktree is on the default branch itself', safe: false, prepare: (git, tree) => git('-C', tree, 'checkout', '-q', '--ignore-other-worktrees', 'main') },
      {
        // git status in a submodule would run what the submodule's own config names.
        name: 'the worktree has a submodule',
        safe: false,
        prepare: async (git, tree) => {
          await mkdir(path.join(tree, 'sub'));
          await git('-C', tree, 'update-index', '--add', '--cacheinfo', `160000,${'1'.repeat(40)},sub`);
          await git('-C', tree, 'commit', '-q', '-m', 'submodule');
          await git('merge', '-q', '--no-ff', '-m', 'merge submodule', branch);
        },
      },
      { name: 'git fails', safe: false, gone: true },
      { name: 'git is too slow', safe: false, gitRun: async () => result({ code: null, timedOut: true }) },
    ];

    for (const row of cases) {
      const root = scratch(t, 'bulbboard-kept-');
      const repo = path.join(root, 'repo');
      const tree = path.join(root, 'checkout-totals');
      const git: Git = async (...args) => {
        const done = await realRun('git', ['-c', 'user.name=ada', '-c', 'user.email=ada@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, timeoutMs: 10_000 });
        assert.equal(done.code, 0, `${row.name}: git ${args.join(' ')}: ${done.stderr}`);
      };
      const main = row.main ?? 'main';
      await mkdir(repo);
      await git('init', '-q', '-b', main);
      await writeFile(path.join(repo, 'a.txt'), 'a\n');
      await git('add', 'a.txt');
      await git('commit', '-q', '-m', 'first');
      await git('worktree', 'add', '-q', '-b', branch, tree);
      await git('-C', tree, 'commit', '-q', '--allow-empty', '-m', 'probe');
      await git('merge', '-q', '--no-ff', '-m', 'merge', branch);
      await row.prepare?.(git, tree, repo);

      const where = row.gone ? path.join(root, 'gone') : tree;
      const stopped = background({ id: '958e4708', name: 'checkout-totals', live: false, pid: null, activity: 'stopped' });
      const commits = row.line ?? '1 unpushed commit on “worktree-checkout-totals”: 4ee8e3f “probe”.';
      const loss = commits.startsWith('1 ') ? 'It exists on no remote, so deleting the worktree would lose it.' : 'They exist on no remote, so deleting the worktree would lose them.';
      const said = refusal.replace(recorded, where).replace(/^ {2}1 unpushed commit .*$/m, `  ${commits} ${loss}`);
      const transports: Array<string | undefined> = [];
      const run: Runner = async (command, args, options) => {
        if (command !== 'git') return result({ code: 1, stdout: said });
        // All but safeGitEnv's read of the config: in a partial clone these could fetch, through a program the repo names.
        if (args[0] !== '-C') transports.push(`${options.env?.GIT_NO_LAZY_FETCH}:${options.env?.GIT_ALLOW_PROTOCOL}`);
        return (row.gitRun ?? realRun)(command, args, options);
      };
      const outcome = await setup([stopped], [], { run }).control.remove('958e4708');
      assert.deepEqual([...new Set(transports)], ['1:'], `${row.name}: no lazy fetch and no transport`);

      const reason = row.safe
        ? `${commits} Every one of these commits is also on the local branch ${main}, so deleting the worktree would not lose them. ` +
          `Nothing was deleted. Claude Code keeps it while they are on no remote: push ${main}, then remove it again.`
        : `${commits} ${loss} Nothing was deleted. Commit and push the work in ${where}, then remove it again.`;
      assert.deepEqual(outcome, { ok: false, code: 'kept', message: `Kept checkout-totals: ${reason}`, reason, ...(row.safe ? { onBranch: main } : {}) }, row.name);
    }
  });

  it('asks for no commit when the worktree is kept for another reason', async () => {
    // Synthetic: the reason line is Claude Code 2.1.316's text for a worktree another session claims.
    const kept =
      'kept aaaaaaa1 — its worktree is still at “/code/app/.claude/worktrees/fix”\n' +
      "  Another running background session bbbbbbb2 claims this worktree, so it isn't this session's to remove.\n";
    const { control } = setup([background({ id: 'aaaaaaa1', name: 'worker' })], [result({ code: 1, stdout: kept })]);
    const outcome = await control.remove('aaaaaaa1');
    assert.equal(!outcome.ok && outcome.code, 'kept');
    assert.equal(
      outcome.message,
      "Kept worker: Another running background session bbbbbbb2 claims this worktree, so it isn't this session's to remove. " +
        'Nothing was deleted, and it is stopped now. Remove it again once that is resolved.',
    );
  });

  it('removes only background sessions it knows, never a reserved one', async () => {
    const { control, calls } = setup([
      background({ id: 'aaaaaaa1', name: 'bulbboard-orchestrator' }),
      background({ id: 'ccccccc1', kind: 'interactive', name: 'tty' }),
    ]);
    const reserved = await control.remove('aaaaaaa1');
    assert.equal(!reserved.ok && reserved.code, 'forbidden');
    for (const id of ['ccccccc1', '--all', 'zzzzzzzz']) {
      const outcome = await control.remove(id);
      assert.equal(!outcome.ok && outcome.code, 'not-found', id);
    }
    assert.equal(calls.length, 0);
  });

  it('reports a failure it cannot read as one', async () => {
    const stopped = background({ id: 'bbbbbbb1', live: false, pid: null });
    const failed = await setup([stopped], [result({ code: 2, stderr: 'error: unknown command rm\n' })]).control.remove('bbbbbbb1');
    assert.equal(!failed.ok && failed.code, 'failed');
    assert.match(failed.message, /claude rm exited with code 2: error: unknown command rm/);
  });
});

describe('fleet commands', () => {
  it('types into idle sessions only and refuses commands not on the list', async () => {
    const ptys = fakePtys((pty) => {
      pty.emit('\x1b[2J❯ ');
      const original = pty.write;
      pty.write = (d) => {
        original(d);
        if (d === '\r') setTimeout(() => pty.emit('⎿ Reloaded: 9 plugins · 54 skills'), 10);
      };
    });
    const { control } = setup(
      [
        background({ id: 'aaaaaaa1', name: 'idle-one' }),
        background({ id: 'aaaaaaa2', name: 'busy-one', status: 'busy', activity: 'busy' }),
        background({ id: 'aaaaaaa3', name: 'asking', state: 'blocked', activity: 'waiting' }),
        background({ id: 'aaaaaaa4', name: 'gone', live: false, pid: null, activity: 'stopped' }),
      ],
      [],
      { spawnPty: ptys.spawn },
    );
    const refused = await control.fleet('/clear');
    assert.equal(!refused.ok && refused.code, 'invalid');

    const outcome = await control.fleet('/reload-plugins');
    assert.equal(outcome.ok, true);
    assert.equal(ptys.spawned.length, 1);
    assert.deepEqual(ptys.spawned[0]?.args, ['attach', 'aaaaaaa1']);
    assert.deepEqual(ptys.spawned[0]?.writes, ['/reload-plugins', '\r']);
    assert.equal(ptys.spawned[0]?.killed, true);
    assert.deepEqual(outcome.ok && outcome.details, [
      'idle-one: done',
      'busy-one: skipped, busy',
      'asking: skipped, waiting for input or a permission answer',
    ]);
  });

  it('reports a session that never draws a screen as not attached, and types nothing', async () => {
    const silent = fakePtys();
    const outcome = await typeInto(silent.spawn, '/home', 'aaaaaaa1', { keys: '/reload-plugins' }, /Reloaded:/, FAST);
    assert.equal(outcome, 'failed');
    assert.deepEqual(silent.spawned[0]?.writes, []);
    assert.equal(silent.spawned[0]?.killed, true);
  });

  it('says "sent" when the confirmation never shows', async () => {
    const quiet = fakePtys((pty) => pty.emit('❯ '));
    assert.equal(await typeInto(quiet.spawn, '/home', 'aaaaaaa1', { keys: '/reload-plugins' }, /Reloaded:/, FAST), 'sent');
  });

  it('strips terminal escapes before matching', () => {
    assert.equal(stripAnsi('\x1b[1mReloaded:\x1b[22m 9\x1b]0;title\x07'), 'Reloaded: 9');
  });
});

describe('SessionControl.send', () => {
  it('pastes the text as one message and presses Enter, only into an idle session', async () => {
    const ptys = fakePtys((pty) => pty.emit('❯ '));
    const sessions = [
      background({ id: 'aaaaaaa1', name: 'idle-one' }),
      background({ id: 'aaaaaaa2', name: 'asking', activity: 'waiting' }),
    ];
    const { control } = setup(sessions, [], { spawnPty: ptys.spawn });

    const sent = await control.send('aaaaaaa1', 'line one\nline two');
    assert.deepEqual(sent, { ok: true, message: 'Sent to idle-one.', id: 'aaaaaaa1' });
    assert.deepEqual(ptys.spawned[0]?.writes, ['\x1b[200~line one\nline two\x1b[201~', '\r']);

    const refused = await control.send('aaaaaaa2', 'yes');
    assert.equal(!refused.ok && refused.code, 'busy');
    assert.match(!refused.ok ? refused.message : '', /waiting for an answer from you/);
    assert.equal(ptys.spawned.length, 1);
  });
});
