import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Room } from '../src/capacity.ts';
import { type ActionResult, type ControlOptions, MAX_PROMPT, SessionControl, type StartInput } from '../src/control.ts';
import type { Session } from '../src/parsers/agents.ts';
import type { Runner } from '../src/run.ts';
import type { PackageChecker } from '../src/sources/packages.ts';
import { EDIT_MS, type QueueEntry, type QueueView, StartQueue, type StartQueueDeps } from '../src/startQueue.ts';
import { type StateInputs, apiArriving, apiQueued, buildState } from '../src/state.ts';
import { writeAtomically } from '../src/store.ts';
import { background, fakePtys, result, scratch } from './helpers.ts';

const queueFile = () => path.join(scratch(null, 'queue'), 'start-queue.json');
const busy: Room = { allowed: 0, summary: 'load 11.0 on 12 cores, 61% of memory free', limitedBy: 'load 11.0 on 12 cores' };
const roomy: Room = { allowed: 4, summary: 'load 2.0 on 12 cores, 61% of memory free', limitedBy: null };
const input = (name: string, prompt: string | null = `do ${name}`): StartInput => ({ cwd: '/code/app', name, prompt, model: 'sonnet' });
const page = { by: null, fromPage: true };
const orchestrator = { by: 'orchestrator-session', fromPage: false };

/**
 * A queue over a real SessionControl whose claude prints a new id for each `claude --bg`, after
 * `delayMs`, or once `hold` settles. `mac.room` is what the Mac takes now; `sessions` is the session list.
 */
function setup(
  options: {
    file?: string;
    sessions?: Session[];
    max?: number;
    delayMs?: number;
    hold?: Promise<void>;
    deps?: Partial<StartQueueDeps>;
    failWith?: string;
    onRun?: (args: string[]) => void;
    control?: Partial<ControlOptions>;
  } = {},
) {
  const file = options.file ?? queueFile();
  const sessions = options.sessions ?? [];
  const mac = { room: busy };
  const calls: Array<{ args: string[]; env: Record<string, string> | undefined }> = [];
  let next = 0;
  const run: Runner = async (_command, args, runOptions) => {
    calls.push({ args, env: runOptions.env });
    options.onRun?.(args);
    if (options.delayMs) await new Promise((r) => setTimeout(r, options.delayMs));
    await options.hold;
    if (options.failWith) return result({ code: 1, stdout: options.failWith });
    return result({ stdout: `backgrounded · 0cc8dae${++next} · worker\n` });
  };
  const control = new SessionControl({
    run,
    spawnPty: fakePtys().spawn,
    home: '/home/dev',
    timeoutMs: 1000,
    maxBackground: () => options.max ?? 6,
    machineRoom: () => mac.room,
    sessions: () => sessions,
    isReserved: () => false,
    afterChange: () => {},
    ...options.control,
  });
  const settled: Array<{ entry: QueueEntry; result: ActionResult }> = [];
  const log: string[] = [];
  const deps: StartQueueDeps = {
    file,
    control,
    sessions: () => sessions,
    // The environment is added when the session starts, from the settings as they are then.
    prepare: async (_entry, start) => ({ ...start, env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '400000' } }),
    settled: async (entry, outcome) => void settled.push({ entry, result: outcome }),
    log: (line) => void log.push(line),
    ...options.deps,
  };
  return { file, sessions, mac, calls, control, settled, log, deps, load: () => StartQueue.load(deps) };
}

const started = (calls: Array<{ args: string[] }>) => calls.filter((c) => c.args[0] === '--bg').map((c) => c.args[c.args.indexOf('-n') + 1]);

describe('StartQueue: a start without room waits in the queue instead of being refused', () => {
  it('queues a start while the Mac has no room, says why and what happens next, and runs nothing', async () => {
    const { calls, load, file } = setup();
    const queue = await load();
    const answer = await queue.start(input('app-fix'), orchestrator);
    assert.deepEqual(answer, {
      ok: true,
      queued: true,
      name: 'app-fix',
      message: 'Queued app-fix: it starts by itself when the Mac has room. The Mac is busy: load 11.0 on 12 cores.',
    });
    assert.equal(calls.length, 0);
    assert.deepEqual(queue.entries().map((e) => [e.name, e.work.kind, e.by, e.fromPage, e.startingAt]), [['app-fix', 'start', 'orchestrator-session', false, null]]);
    assert.match(readFileSync(file, 'utf8'), /"app-fix"/);
  });

  it('starts at once while there is room and nothing is queued', async () => {
    const { calls, load, mac } = setup();
    mac.room = roomy;
    const queue = await load();
    const answer = await queue.start(input('app-fix'), page);
    assert.equal(answer.ok && answer.id, '0cc8dae1');
    assert.deepEqual(started(calls), ['app-fix']);
    assert.deepEqual(queue.entries(), []);
  });

  it('queues at the ceiling too, with its words', async () => {
    const live = [background({ id: 'aaaaaaa1', name: 'one' }), background({ id: 'aaaaaaa2', name: 'two' })];
    const { load, mac } = setup({ sessions: live, max: 2 });
    mac.room = roomy;
    const answer = await (await load()).start(input('three'), page);
    assert.equal(
      answer.message,
      'Queued three: it starts by itself when a background session stops. 2 background sessions are already running, the limit is 2.',
    );
  });

  it('refuses, not queues, a start that could never run, and a second one with a queued name', async () => {
    const { load, calls } = setup();
    const queue = await load();
    const bad = await queue.start(input('a b'), page);
    assert.equal(!bad.ok && bad.code, 'invalid');
    assert.equal((await queue.start(input('app-fix'), page)).ok, true);
    assert.deepEqual(await queue.start(input('app-fix'), page), { ok: false, code: 'invalid', message: 'app-fix is already queued.' });
    assert.equal(queue.entries().length, 1);
    assert.equal(calls.length, 0);
  });
});

describe('StartQueue: starting from the queue', () => {
  it('starts a queued session by itself once there is room, with what it needs then, and only once', async () => {
    const { calls, control, load, mac, sessions, settled, log } = setup();
    const queue = await load();
    await queue.start(input('app-fix'), orchestrator);
    assert.equal(await queue.drain(), null, 'no room yet');
    assert.equal(calls.length, 0);
    assert.deepEqual(control.arriving(), [], 'nothing queued is arriving');
    mac.room = roomy;
    const outcome = await queue.drain();
    assert.equal(outcome?.ok, true);
    // Off the queue and not on the session list yet: `wait` reads the name as arriving (not settled) until the list shows it running.
    assert.deepEqual(control.arriving().map((a) => [a.id, a.name, a.cwd]), [['0cc8dae1', 'app-fix', '/code/app']]);
    sessions.push(background({ id: '0cc8dae1', name: 'app-fix', startedAt: Date.now() }));
    assert.deepEqual(control.arriving(), [], 'the list shows it running');
    assert.deepEqual(calls, [{ args: ['--bg', '-n', 'app-fix', '--model', 'sonnet', '--settings', '{"env":{"CLAUDE_CODE_AUTO_COMPACT_WINDOW":"400000"}}', '--', 'do app-fix'], env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '400000' } }]);
    assert.deepEqual(queue.entries(), []);
    assert.equal(settled.length, 1);
    assert.equal(settled[0]!.result.ok && settled[0]!.result.id, '0cc8dae1');
    assert.equal(settled[0]!.entry.by, 'orchestrator-session');
    assert.match(log.join('\n'), /\[queue\] started app-fix \(0cc8dae1\)/);
    assert.equal(await queue.drain(), null);
    assert.equal(calls.length, 1);
    assert.equal(queue.outcomes()[0]?.name, 'app-fix');
  });

  it('starts queued sessions in the order they came, one per drain, and a new start waits behind them', async () => {
    const { calls, load, mac } = setup();
    const queue = await load();
    await queue.start(input('first'), page);
    await queue.start(input('second'), page);
    mac.room = roomy;
    const third = await queue.start(input('third'), page);
    assert.equal(third.ok && third.message, 'Queued third behind 2 others: it starts by itself when there is room.');
    assert.equal(calls.length, 0);
    await queue.drain();
    await queue.drain();
    await queue.drain();
    assert.deepEqual(started(calls), ['first', 'second', 'third']);
  });

  it('never starts one entry twice, however many drains run at once', async () => {
    const { calls, load, mac } = setup({ delayMs: 30 });
    const queue = await load();
    await queue.start(input('only'), page);
    mac.room = roomy;
    await Promise.all([queue.drain(), queue.drain(), queue.drain(), queue.drain()]);
    assert.deepEqual(started(calls), ['only']);
  });

  it('settles a start once, also when the session list shows the new session before claude --bg answers', async () => {
    const sessions: Session[] = [];
    // The session is up and listed while claude --bg still prints its id: the second drain comes then,
    // whatever the timers of a busy Mac do, and claude answers only after it.
    const { promise: listed, resolve: list } = Promise.withResolvers<void>();
    const { promise: hold, resolve: answer } = Promise.withResolvers<void>();
    const onRun = (args: string[]) => {
      sessions.push(background({ id: '0cc8dae1', name: args[2], startedAt: Date.now() }));
      list();
    };
    const { load, mac, settled } = setup({ sessions, hold, onRun });
    const queue = await load();
    await queue.start(input('only'), orchestrator);
    mac.room = roomy;
    const first = queue.drain();
    await listed;
    const second = queue.drain();
    answer();
    await Promise.all([first, second]);
    assert.equal(settled.length, 1, 'who started it and its record are written once');
    assert.equal(queue.outcomes().length, 1);
  });

  it('lets drains at once start no more than the Mac takes', async () => {
    const { calls, load, mac } = setup({ delayMs: 30 });
    const queue = await load();
    for (const name of ['a', 'b', 'c']) await queue.start(input(name), page);
    mac.room = { ...roomy, allowed: 1 };
    await Promise.all([queue.drain(), queue.drain(), queue.drain()]);
    assert.deepEqual(started(calls), ['a']);
    assert.deepEqual(queue.entries().map((e) => e.name), ['b', 'c']);
  });

  it('wakes a queued stopped session when there is room', async () => {
    const stopped = background({ id: 'bbbbbbb1', name: 'worker', live: false, pid: null, activity: 'stopped', sessionId: 'conversation-1' });
    const { calls, load, mac, settled } = setup({ sessions: [stopped] });
    const queue = await load();
    const answer = await queue.wake(stopped, orchestrator);
    assert.equal(answer.ok && answer.message, 'Queued worker: it starts by itself when the Mac has room. The Mac is busy: load 11.0 on 12 cores.');
    assert.deepEqual(await queue.wake(stopped, orchestrator), { ok: false, code: 'invalid', message: 'worker is already queued.' });
    mac.room = roomy;
    await queue.drain();
    assert.deepEqual(calls.map((c) => c.args), [['--bg', '--resume', 'conversation-1', '-n', 'worker']]);
    assert.equal(settled[0]!.entry.work.kind, 'wake');
  });

  it('queues a model switch of a stopped session like a wake, and runs it on that model when there is room', async () => {
    const stopped = background({ id: 'bbbbbbb1', name: 'worker', live: false, pid: null, activity: 'stopped', sessionId: 'conversation-1' });
    const { calls, load, mac, settled } = setup({ sessions: [stopped] });
    const queue = await load();
    const answer = await queue.model(stopped, 'opus', 'high', orchestrator);
    assert.equal(answer.ok && answer.message, 'Queued worker: it starts by itself when the Mac has room. The Mac is busy: load 11.0 on 12 cores.');
    assert.equal(calls.length, 0);
    assert.deepEqual(await queue.wake(stopped, orchestrator), { ok: false, code: 'invalid', message: 'worker is already queued.' });
    assert.deepEqual(queue.waitingToWake(), new Set(['bbbbbbb1', 'conversation-1']));
    const bad = await queue.model(stopped, '--dangerously-skip-permissions', undefined, orchestrator);
    assert.equal(!bad.ok && bad.code, 'invalid');
    mac.room = roomy;
    await queue.drain();
    assert.deepEqual(calls.map((c) => c.args), [['--bg', '--resume', 'conversation-1', '-n', 'worker', '--model', 'opus', '--effort', 'high']]);
    assert.equal(settled[0]!.entry.work.kind, 'model');
    assert.deepEqual(queue.waitingToWake(), new Set());
  });

  it('never queues the model switch of a running session, which replaces it rather than adding one', async () => {
    const running = background({ id: 'bbbbbbb1', name: 'worker', sessionId: 'conversation-1', pid: 999_999 });
    const { calls, load } = setup({ sessions: [running] });
    const queue = await load();
    await queue.start(input('waiting'), page);
    const answer = await queue.model(running, 'opus', undefined, orchestrator);
    assert.equal(answer.ok, true, JSON.stringify(answer));
    assert.equal(answer.ok && answer.queued, undefined);
    assert.deepEqual(calls.map((c) => c.args[0] === 'stop' ? 'stop' : c.args.slice(0, 3).join(' ')), ['stop', '--bg --resume conversation-1']);
  });

  it('holds an entry while held says why, and starts the next one meanwhile', async () => {
    const paused = (e: QueueEntry) => (e.fromPage ? null : 'New work is paused at 82% plan usage.');
    const { calls, load, mac } = setup({ deps: { held: paused } });
    const queue = await load();
    await queue.start(input('from-cli'), orchestrator);
    await queue.start(input('from-page'), page);
    mac.room = roomy;
    await queue.drain();
    assert.deepEqual(started(calls), ['from-page']);
    assert.equal(queue.view()[0]?.why, 'New work is paused at 82% plan usage.');
    assert.equal(await queue.drain(), null);
  });

  it('takes a start that fails for good off the queue and keeps it as failed', async () => {
    // What a read of the session list (`wait` polling) finds while the file is written after the entry left: the failure, not nothing.
    let during: { entries: number; failed: string[] } | null = null;
    const watch = (read: () => { entries: number; failed: string[] }): Pick<StartQueueDeps, 'write'> => ({
      write: async (file, text) => {
        if ((JSON.parse(text) as { entries: unknown[] }).entries.length === 0) during = read();
        await writeAtomically(file, text);
      },
    });
    let queue!: StartQueue;
    const { load, mac, settled, control } = setup({
      failWith: 'Error: workspace not trusted. Run claude in /code/app once to accept the trust prompt.',
      deps: watch(() => ({ entries: queue.entries().length, failed: queue.outcomes().filter((o) => !o.ok).map((o) => o.name) })),
    });
    queue = await load();
    await queue.start(input('app-fix'), page);
    mac.room = roomy;
    const outcome = await queue.drain();
    assert.equal(outcome?.ok, false);
    assert.deepEqual(queue.entries(), []);
    assert.equal(queue.outcomes()[0]?.ok, false);
    assert.equal(settled[0]!.result.ok, false);
    assert.deepEqual(during, { entries: 0, failed: ['app-fix'] }, 'the entry left and its failure is kept in the same step');
    assert.deepEqual(control.arriving(), [], 'a start that failed is not arriving');
  });

  // `bulbboard sessions` and `wait` tell a failed queued wake from it (bin/bulbboard.mjs standingFailures):
  // later starts that worked must not push it out of the list.
  it('keeps a failed start in its outcomes however many starts that worked come after it', async () => {
    const options = { failWith: 'Error: workspace not trusted.' as string | undefined, max: 100 };
    const { load, mac } = setup(options);
    const queue = await load();
    await queue.start(input('app-fix'), page);
    mac.room = roomy;
    assert.equal((await queue.drain())?.ok, false);
    options.failWith = undefined;
    for (let i = 0; i < 12; i++) {
      mac.room = busy; // no room: the start waits in the queue, and its outcome comes from the drain
      await queue.start(input(`later-${i}`), page);
      mac.room = { ...roomy, allowed: 100 }; // the Mac allows only a few starts in three minutes otherwise
      assert.equal((await queue.drain())?.ok, true, `start ${i}`);
    }
    const kept = queue.outcomes();
    assert.deepEqual(kept.filter((o) => !o.ok).map((o) => o.name), ['app-fix']);
    assert.equal(kept.filter((o) => o.ok).length, 10, 'what started is still cut at ten');
  });

  it('starts nothing before the first session list, when it cannot count what runs', async () => {
    const { calls, load, mac, deps } = setup();
    const queue = await StartQueue.load({ ...deps, sessions: () => null });
    void load;
    await queue.start(input('app-fix'), page);
    mac.room = roomy;
    assert.equal(await queue.drain(), null);
    assert.equal(calls.length, 0);
  });

  it('cancels a queued entry by name, and says when there is none', async () => {
    const { load } = setup();
    const queue = await load();
    await queue.start(input('app-fix'), page);
    assert.deepEqual(queue.cancel('app-fix'), { ok: true, message: 'Took app-fix off the queue. It never started.' });
    assert.deepEqual(queue.entries(), []);
    assert.equal(queue.cancel('app-fix'), null);
  });
});

describe('StartQueue across a restart of Bulbboard', () => {
  it('reads the queue back from its file and starts from it', async () => {
    const first = setup();
    const before = await first.load();
    await before.start(input('app-fix'), orchestrator);
    const stopped = background({ id: 'bbbbbbb1', name: 'worker', live: false, pid: null, activity: 'stopped', sessionId: 'conversation-1' });
    first.sessions.push(stopped);
    await before.wake(stopped, page);

    const second = setup({ file: first.file, sessions: [stopped] });
    const after = await second.load();
    assert.deepEqual(after.entries(), before.entries());
    second.mac.room = roomy;
    await after.drain();
    await after.drain();
    assert.deepEqual(second.calls.map((c) => c.args[1] === '--resume' ? 'wake' : c.args[2]), ['app-fix', 'wake']);
  });

  // a wake or model switch queued before Bulbboard knew better (or before this check existed) runs
  // from the file through the same gate as one asked for now, and never resumes a conversation that is not there.
  it('refuses a queued wake or model switch read back from the file for a session with no conversation', async () => {
    const early = background({ id: 'bbbbbbb1', name: 'early', live: false, pid: null, activity: 'stopped', sessionId: 'conversation-e' });
    const other = background({ id: 'bbbbbbb2', name: 'other', live: false, pid: null, activity: 'stopped', sessionId: 'conversation-o' });
    const first = setup({ sessions: [early, other] });
    const before = await first.load();
    assert.equal((await before.wake(early, orchestrator)).ok, true);
    assert.equal((await before.model(other, 'sonnet', 'high', orchestrator)).ok, true);

    const second = setup({ file: first.file, sessions: [early, other], control: { hasConversation: () => false } });
    const after = await second.load();
    assert.equal(after.entries().length, 2);
    second.mac.room = roomy;
    await after.drain();
    await after.drain();
    assert.deepEqual(second.calls, [], 'nothing resumed');
    assert.deepEqual(
      second.settled.map((x) => x.result),
      [
        { ok: false, code: 'invalid', message: 'early stopped before its first reply, so it has no conversation to continue: a wake would start an empty session, without its task, model and effort. Start it again with bulbboard start.' },
        { ok: false, code: 'invalid', message: 'other stopped before its first reply, so it has no conversation to continue on sonnet. Start it again with bulbboard start --model sonnet --effort high.' },
      ],
    );

    // Asked for now, it is refused at once instead of queued.
    assert.equal((await after.wake(early, orchestrator)).ok, false);
    assert.equal((await after.model(other, 'sonnet', undefined, orchestrator)).ok, false);
    assert.deepEqual(after.entries(), []);
  });

  it('does not start again an entry that was starting when Bulbboard stopped and has started since', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
    const first = setup();
    const before = await first.load();
    await before.start(input('app-fix'), page);
    // Bulbboard stopped in the middle of this entry's start: it is saved as starting.
    const saved = JSON.parse(readFileSync(first.file, 'utf8'));
    saved.entries[0].startingAt = Date.now();
    writeFileSync(first.file, JSON.stringify(saved));

    t.mock.timers.tick(10_000);
    const listed = background({ id: '0cc8dae9', name: 'app-fix', startedAt: Date.now() - 8_000 });
    const second = setup({ file: first.file, sessions: [listed] });
    second.mac.room = roomy;
    const after = await second.load();
    const outcome = await after.drain();
    assert.equal(second.calls.length, 0, 'not started twice');
    assert.deepEqual(after.entries(), []);
    assert.equal(outcome?.ok, true);
    assert.equal(second.settled[0]!.result.ok && second.settled[0]!.result.id, '0cc8dae9');
  });

  it('waits two minutes for an entry that was starting and is not listed, then starts it again', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
    const first = setup();
    await (await first.load()).start(input('app-fix'), page);
    const saved = JSON.parse(readFileSync(first.file, 'utf8'));
    saved.entries[0].startingAt = Date.now();
    writeFileSync(first.file, JSON.stringify(saved));

    const second = setup({ file: first.file });
    second.mac.room = roomy;
    const after = await second.load();
    t.mock.timers.tick(30_000);
    assert.equal(await after.drain(), null);
    assert.match(after.view()[0]!.why, /was starting when Bulbboard stopped/);
    t.mock.timers.tick(2 * 60_000);
    await after.drain();
    assert.deepEqual(started(second.calls), ['app-fix']);
  });

  it('drops entries in the file that are not well formed, and keeps the rest', async () => {
    const file = queueFile();
    const good = { key: 'q-0123abcd', name: 'ok', cwd: '/code/app', queuedAt: 1, by: null, fromPage: true, startingAt: null, work: { kind: 'start', input: { cwd: '/code/app', name: 'ok', prompt: 'go' } } };
    const bad = [{ ...good, key: 'q-1', name: 'x;rm' }, { ...good, key: 'q-0123abce', work: { kind: 'start', input: { cwd: 'relative', name: 'ok', prompt: 'go' } } }, { ...good, key: 'q-0123abcf', work: { kind: 'shell' } }];
    writeFileSync(file, JSON.stringify({ entries: [good, ...bad] }));
    const { load, log } = setup({ file });
    const queue = await load();
    assert.deepEqual(queue.entries().map((e) => e.name), ['ok']);
    assert.match(log.join('\n'), /3 entries/);
  });
});

describe('the start queue on the page and in the session list', () => {
  const view = (name: string, why: string): QueueView => ({ key: `q-0000000${name.length}`, name, cwd: '/code/app', kind: 'start', queuedAt: 1, fromPage: false, editable: true, editing: false, why });
  function state(fleet: StateInputs['fleet']) {
    const snap = <T>(data: T) => ({ data, updatedAt: 1, attemptedAt: 1, error: null, running: false });
    return buildState({
      roots: ['/code'],
      repos: snap([]),
      hiddenRepos: [],
      sessions: snap({ sessions: [], skipped: 0 }),
      mcp: snap({ servers: [], unparsed: [] }),
      findings: snap(null),
      tokensSource: snap(null),
      packages: { status: () => null, queue: { running: 0, queued: 0 } } as unknown as PackageChecker,
      orchestratorDir: '/o',
      terminals: [],
      fleet,
      limits: { fiveHour: null, sevenDay: null, readAt: null },
      pause: { paused: false, window: null, usedPercent: null, resetsAt: null, resumed: false },
      settings: { values: { pauseAtFiveHour: 90, pauseAtWeek: 90 }, restartNeeded: [], specs: [] } as unknown as StateInputs['settings'],
      setup: null,
      checkup: null,
      tokens: null,
      guardrails: { file: '', max: 40, items: [] },
      operator: 'Ada',
    } as StateInputs);
  }

  it('puts the queue in Calls for you with why the first one waits, and the room and the Mac on Activity', () => {
    const why = 'The Mac is busy: load 11.0 on 12 cores.';
    const capacity = { used: 2, max: 6, free: 0, full: { cause: 'machine' as const, message: why }, machine: busy };
    const outcome = { key: 'q-00000009', name: 'earlier', kind: 'start' as const, at: 5, ok: true, message: 'Started earlier in the background.' };
    const shown = state({ maxBackground: 6, busy: false, capacity, queue: [view('app-fix', why), view('docs', why)], started: [outcome] });
    assert.deepEqual(shown.needsYou, [{ kind: 'queued', names: ['app-fix', 'docs'], why, weight: 'informational' }]);
    assert.equal(shown.fleet.free, 0);
    assert.deepEqual(shown.fleet.machine, busy);
    assert.deepEqual(shown.fleet.queue.map((e) => e.name), ['app-fix', 'docs']);
    assert.deepEqual(shown.fleet.started, [outcome]);
  });

  it('says nothing in Calls for you while nothing waits', () => {
    const shown = state({ maxBackground: 6, busy: false });
    assert.deepEqual(shown.needsYou, []);
    assert.deepEqual(shown.fleet.queue, []);
    assert.equal(shown.fleet.free, null);
  });

  it('lists a queued start for the CLI as a row with activity "queued", not live', () => {
    const row = apiQueued(view('app-fix', 'The Mac is busy.'), 'app');
    assert.equal(row.activity, 'queued');
    assert.equal(row.live, false);
    assert.equal(row.id, null);
    assert.deepEqual(row.queued, { since: 1, why: 'The Mac is busy.', kind: 'start' });
    assert.equal(row.repo, 'app');
    // A start off the queue that the list does not show running yet is told the same way, so `wait` does not settle on it.
    const arriving = apiArriving({ id: '0cc8dae1', name: 'app-fix', cwd: '/code/app', at: 7 }, 'app');
    assert.deepEqual([arriving.name, arriving.activity, arriving.live, arriving.id, arriving.queued.since], ['app-fix', 'queued', false, null, 7]);
  });
});

describe('StartQueue: a start that waits can be edited without losing its place', () => {
  const order = (queue: StartQueue) => queue.entries().map((e) => e.name);

  async function three(options: Parameters<typeof setup>[0] = {}) {
    const s = setup(options);
    const clock = { at: 1_000_000 };
    const queue = await StartQueue.load({ ...s.deps, now: () => clock.at });
    for (const name of ['first', 'second', 'third']) await queue.start(input(name), page);
    return { ...s, queue, clock };
  }

  it('hands the editable text out, and marks the entry as being edited in the view', async () => {
    const { queue } = await three();
    const key = queue.entries()[0]!.key;
    const begun = queue.beginEdit(key);
    assert.deepEqual(begun, { ok: true, message: 'Editing first. It keeps its place in the queue.', data: { edit: { name: 'first', prompt: 'do first', model: 'sonnet', effort: '' } } });
    const view = queue.view();
    assert.deepEqual(view.map((v) => [v.name, v.editable, v.editing]), [['first', true, true], ['second', true, false], ['third', true, false]]);
    assert.match(view[0]!.why, /being edited/i);
  });

  it('skips the entry being edited: the next one starts, and the edited one keeps its place', async () => {
    const { queue, calls, mac } = await three();
    queue.beginEdit(queue.entries()[0]!.key);
    mac.room = roomy;
    const outcome = await queue.drain();
    assert.equal(outcome?.name, 'second');
    assert.deepEqual(started(calls), ['second']);
    assert.deepEqual(order(queue), ['first', 'third']);
  });

  it('starts nothing while the only waiting entry is being edited', async () => {
    const s = setup();
    const queue = await s.load();
    await queue.start(input('only'), page);
    queue.beginEdit(queue.entries()[0]!.key);
    s.mac.room = roomy;
    assert.equal(await queue.drain(), null);
    assert.equal(s.calls.length, 0);
  });

  it('saves the new text, model and effort in the same place, and the next start goes out with them', async () => {
    const { queue, calls, mac, file } = await three();
    const key = queue.entries()[0]!.key;
    queue.beginEdit(key);
    const saved = await queue.saveEdit(key, { prompt: 'do first, better', model: 'opus', effort: 'high' });
    assert.deepEqual(saved, { ok: true, name: 'first', message: 'Saved first. It waits in the same place.' });
    assert.deepEqual(order(queue), ['first', 'second', 'third']);
    assert.equal(queue.view()[0]!.editing, false);
    assert.match(readFileSync(file, 'utf8'), /do first, better/);
    mac.room = roomy;
    assert.equal((await queue.drain())?.name, 'first');
    const args = calls[0]!.args;
    assert.equal(args[args.indexOf('--model') + 1], 'opus');
    assert.equal(args[args.indexOf('--effort') + 1], 'high');
    assert.ok(args.some((a) => a.includes('do first, better')), args.join(' '));
  });

  it('keeps the name, the brief and the cwd of the entry; an empty model or effort is taken out', async () => {
    const s = setup();
    const queue = await s.load();
    await queue.start({ ...input('app-fix'), brief: 'the brief', effort: 'low' }, page);
    const key = queue.entries()[0]!.key;
    await queue.saveEdit(key, { prompt: 'new', model: '', effort: '' });
    const [entry] = queue.entries();
    assert.deepEqual(entry!.work.kind === 'start' ? entry!.work.input : null, { cwd: '/code/app', name: 'app-fix', prompt: 'new', brief: 'the brief' });
  });

  it('cancelling the edit returns the entry to the queue unchanged', async () => {
    const { queue, calls, mac } = await three();
    const key = queue.entries()[0]!.key;
    const before = JSON.stringify(queue.entries());
    queue.beginEdit(key);
    assert.deepEqual(queue.cancelEdit(key), { ok: true, message: 'Left first as it was.' });
    assert.equal(JSON.stringify(queue.entries()), before);
    mac.room = roomy;
    assert.equal((await queue.drain())?.name, 'first');
    assert.deepEqual(started(calls), ['first']);
  });

  it('an abandoned edit does not block the start for ever: after the time limit it is back, unchanged', async () => {
    const { queue, calls, mac, clock } = await three();
    queue.beginEdit(queue.entries()[0]!.key);
    mac.room = roomy;
    clock.at += EDIT_MS - 1;
    assert.equal((await queue.drain())?.name, 'second', 'still being edited just before the limit');
    clock.at += 2;
    assert.equal(queue.view()[0]!.editing, false);
    assert.equal((await queue.drain())?.name, 'first', 'the abandoned edit started, from its first place');
    assert.deepEqual(started(calls), ['second', 'first']);
  });

  it('beginning again (the page reopened) renews the time limit', async () => {
    const { queue, clock } = await three();
    const key = queue.entries()[0]!.key;
    queue.beginEdit(key);
    clock.at += EDIT_MS - 1;
    assert.equal(queue.beginEdit(key).ok, true);
    clock.at += EDIT_MS - 1;
    assert.equal(queue.view()[0]!.editing, true);
  });

  it('refuses a save that was let in meanwhile, says so, and changes nothing about the running session', async () => {
    let release = () => {};
    const hold = new Promise<void>((r) => (release = r));
    const { queue, calls, mac } = await three({ hold });
    const key = queue.entries()[0]!.key;
    mac.room = roomy;
    const draining = queue.drain(); // `first` is taken and starting
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(queue.beginEdit(key).ok, false, 'no edit of an entry that is starting');
    const saving = queue.saveEdit(key, { prompt: 'too late', model: 'opus', effort: 'high' });
    release();
    await draining;
    const answer = await saving;
    assert.equal(answer.ok, false);
    assert.equal(!answer.ok && answer.code, 'busy');
    assert.match(answer.message, /already started|starting now/i);
    assert.ok(!calls[0]!.args.join(' ').includes('too late'));
    assert.deepEqual(order(queue), ['second', 'third']);
  });

  it('refuses a save for an entry that is no longer queued, or never was', async () => {
    const { queue } = await three();
    const answer = await queue.saveEdit('q-deadbeef', { prompt: 'x', model: '', effort: '' });
    assert.equal(!answer.ok && answer.code, 'not-found');
    assert.deepEqual(queue.beginEdit('q-deadbeef'), { ok: false, code: 'not-found', message: 'Nothing is queued under that name.' });
  });

  it('applies the start limits: a text over the limit, a bad model or effort, an empty text', async () => {
    const { queue } = await three();
    const key = queue.entries()[0]!.key;
    queue.beginEdit(key);
    const long = await queue.saveEdit(key, { prompt: 'x'.repeat(MAX_PROMPT + 1), model: '', effort: '' });
    assert.equal(!long.ok && long.code, 'invalid');
    assert.match(long.message, /under 20000 characters/);
    assert.equal((await queue.saveEdit(key, { prompt: 'ok', model: 'No Such!', effort: '' })).ok, false);
    assert.equal((await queue.saveEdit(key, { prompt: 'ok', model: '', effort: 'huge' })).ok, false);
    assert.equal((await queue.saveEdit(key, { prompt: '  ', model: '', effort: '' })).ok, false);
    const [first] = queue.entries();
    assert.equal(first!.work.kind === 'start' && first!.work.input.prompt, 'do first', 'nothing was changed');
    assert.equal(queue.view()[0]!.editing, true, 'a refused save leaves the edit open');
  });

  it('only a start can be edited: a review, a wake and a model switch cannot', async () => {
    const s = setup();
    const queue = await s.load();
    await queue.start(input('rev'), page, 'review-1');
    s.sessions.push(background({ id: 'bbbbbbb1', name: 'old', live: false, sessionId: 'conv-old' }));
    await queue.wake(s.sessions[0]!, page);
    const [review, wake] = queue.entries();
    assert.equal(queue.beginEdit(review!.key).ok, false);
    assert.equal(queue.beginEdit(wake!.key).ok, false);
    assert.deepEqual(queue.view().map((v) => v.editable), [false, false]);
  });

  it('an edit is not kept across a restart: the entry comes back as it was saved', async () => {
    const s = setup();
    const queue = await s.load();
    await queue.start(input('app-fix'), page);
    queue.beginEdit(queue.entries()[0]!.key);
    const again = await s.load();
    assert.equal(again.view()[0]!.editing, false);
  });
});
