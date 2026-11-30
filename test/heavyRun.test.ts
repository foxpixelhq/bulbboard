import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, closeSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { heavyRunCli } from '../src/heavyRunCli.ts';
import path from 'node:path';
import { once } from 'node:events';
import {
  EXCLUSIVE_FILE,
  EXIT,
  HELD_ENV,
  type Held,
  type QueueDeps,
  type QueueLimits,
  SESSION_ENV,
  TRY_EVERY_MS,
  type Taken,
  UnsafeLock,
  commandEnv,
  heavyRunsNow,
  heldBy,
  memoryHoldsBack,
  parseHeavyArgs,
  parseParents,
  runCommand,
  sessionGone,
  slotFile,
  slotFolder,
  takeAll,
  takeSlot,
  tryLock,
} from '../src/heavyRun.ts';
import type { MemoryPressure } from '../src/capacity.ts';
import { lockOpenFlags } from '../src/platform/fileLock.ts';
import { SETTINGS } from '../src/settings.ts';
import { hungPids, hungProgram, manualTimers, running, scratch, waitFor } from './helpers.ts';

const NOW = 1_800_000_000_000;
const UID = process.getuid?.() ?? -1;
const MAC = process.platform === 'darwin';

/**
 * The clock and the waits of every run in a test: a run that waits parks here until the test calls tick(),
 * which moves the clock by the wait and lets every parked run try again. No real time passes.
 */
function clock() {
  let at = NOW;
  let parked: Array<{ ms: number; go: () => void }> = [];
  let watchers: Array<() => void> = [];
  const wake = () => {
    for (const w of watchers.splice(0)) w();
  };
  return {
    now: () => at,
    wait: (ms: number) =>
      new Promise<void>((resolve) => {
        parked.push({ ms, go: resolve });
        wake();
      }),
    /** Resolves once at least `n` runs wait. */
    async parked(n: number): Promise<void> {
      while (parked.length < n) await new Promise<void>((resolve) => watchers.push(resolve));
    },
    get waiting() {
      return parked.length;
    },
    /** Every waiting run tries again, the clock moved by the wait. */
    tick() {
      const now = parked;
      parked = [];
      at += Math.max(0, ...now.map((p) => p.ms));
      for (const p of now) p.go();
    },
  };
}

interface World {
  dir: string;
  limits: QueueLimits;
  memory: { freePercent: number | null; pressure: MemoryPressure | null };
  gone: string | null;
  notes: string[];
  clock: ReturnType<typeof clock>;
  deps: QueueDeps;
}

/** A slot folder of its own, 2 slots, 63% of memory free (Keep memory free 20%), a session that lives. */
function world(t: { after(fn: () => void): void }, limits: Partial<QueueLimits> = {}): World {
  const dir = path.join(scratch(t, 'heavy'), 'heavy-run');
  slotFolder(dir, UID);
  const c = clock();
  const w: World = {
    dir,
    limits: { slots: 2, adaptToMac: true, minFreeMemoryPercent: 20, ...limits },
    memory: { freePercent: 63, pressure: 'normal' },
    gone: null,
    notes: [],
    clock: c,
    deps: undefined as unknown as QueueDeps,
  };
  w.deps = {
    dir,
    uid: UID,
    flags: lockOpenFlags('darwin')!,
    limits: async () => ({ ...w.limits }),
    memory: async () => ({ ...w.memory }),
    sessionGone: async () => w.gone,
    now: c.now,
    wait: c.wait,
    note: (line) => w.notes.push(line),
  };
  return w;
}

const held = (taken: Taken): Held => {
  assert.ok(taken.ok, `expected a slot, got: ${taken.ok ? '' : taken.why}`);
  return taken.held;
};

/** Whether the promise settled yet, without waiting for it. */
async function settled(p: Promise<unknown>): Promise<boolean> {
  const mark = Symbol('pending');
  return (await Promise.race([p, new Promise((resolve) => setImmediate(() => resolve(mark)))])) !== mark;
}

/** Lets every run go as far as it can: until each has its slots, gave up, or waits for the clock. */
async function quiet(w: World, runs: Array<Promise<unknown>>): Promise<void> {
  for (;;) {
    let done = 0;
    for (const run of runs) if (await settled(run)) done++;
    if (done + w.clock.waiting >= runs.length) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
}

describe('heavy-run slots (macOS file locks)', { skip: !MAC && 'open(2) takes a lock only on macOS' }, () => {
  it('takes the first free slot from slot 1 up, and a third run waits for one of the two', async (t) => {
    const w = world(t);
    const a = held(await takeSlot(w.deps));
    const b = held(await takeSlot(w.deps));
    assert.deepEqual([a.slots, b.slots], [[1], [2]]);
    const c = takeSlot(w.deps);
    await w.clock.parked(1);
    assert.equal(await settled(c), false);
    assert.deepEqual(w.notes, ['heavy-run: waiting: all 2 slots are in use.']);
    b.release();
    w.clock.tick();
    assert.deepEqual(held(await c).slots, [2]);
    assert.deepEqual(readdirSync(w.dir).sort(), [EXCLUSIVE_FILE, slotFile(1), slotFile(2)].sort());
    for (const name of readdirSync(w.dir)) assert.equal(statSync(path.join(w.dir, name)).mode & 0o777, 0o600, name);
    assert.equal(statSync(w.dir).mode & 0o777, 0o700);
  });

  it('marks the slots it holds with who runs what where, and empties them when it lets go; each live run is named once', async (t) => {
    const w = world(t);
    const a = held(await takeSlot(w.deps));
    const b = held(await takeSlot(w.deps));
    const mark = { pid: 111, cwd: '/code/bulbboard', command: 'npm test' };
    a.mark(mark);
    b.mark(mark);
    assert.deepEqual(heavyRunsNow(w.dir, () => true), [mark], 'one run in two slots (an exclusive run) is named once');
    b.mark({ ...mark, pid: 222 });
    assert.deepEqual(heavyRunsNow(w.dir, (pid) => pid === 111), [mark], 'a run whose process is gone counts for nothing');
    a.release();
    assert.equal(readFileSync(path.join(w.dir, slotFile(1)), 'utf8'), '', 'a slot let go of is empty');
    assert.deepEqual(heavyRunsNow(w.dir, () => true), [{ ...mark, pid: 222 }]);
    b.release();
    assert.deepEqual(heavyRunsNow(w.dir, () => true), []);
    assert.deepEqual(heavyRunsNow(path.join(w.dir, 'missing')), [], 'no folder, no runs');
  });

  it('never runs more than the slot count at once, however many start together', async (t) => {
    const w = world(t, { slots: 3 });
    const runs = Array.from({ length: 10 }, () => takeSlot(w.deps));
    const ended = new Set<Promise<Taken>>();
    let most = 0;
    // One run ends at a time; the waiting ones try again each time.
    for (let round = 0; ended.size < runs.length; round++) {
      assert.ok(round < 30, `still waiting after ${round} rounds`);
      await quiet(w, runs);
      const holding: Array<Promise<Taken>> = [];
      for (const run of runs) if (!ended.has(run) && (await settled(run))) holding.push(run);
      assert.ok(holding.length <= 3, `${holding.length} runs at once`);
      if (round === 0) {
        assert.deepEqual((await Promise.all(holding)).flatMap((h) => held(h).slots).sort(), [1, 2, 3]);
        assert.equal(w.clock.waiting, 7);
      }
      most = Math.max(most, holding.length);
      const one = holding[0]!;
      held(await one).release();
      ended.add(one);
      w.clock.tick();
    }
    assert.equal(most, 3);
  });

  it('reads the slot count at each try: raising it lets a waiting run in at once', async (t) => {
    const w = world(t, { slots: 1 });
    held(await takeSlot(w.deps));
    const b = takeSlot(w.deps);
    await w.clock.parked(1);
    w.limits.slots = 2;
    w.clock.tick();
    assert.deepEqual(held(await b).slots, [2]);
  });

  it('takes slot 2 only while free memory is at or above Keep memory free, read when the slot is taken', async (t) => {
    const w = world(t);
    held(await takeSlot(w.deps));
    w.memory = { freePercent: 19, pressure: 'normal' };
    const b = takeSlot(w.deps);
    await w.clock.parked(1);
    assert.equal(await settled(b), false);
    assert.match(w.notes.at(-1)!, /19% of memory is free and Keep memory free is 20%, so only slot 1 is used/);
    w.memory = { freePercent: 20, pressure: 'normal' };
    w.clock.tick();
    assert.deepEqual(held(await b).slots, [2]);
  });

  it('refuses slot 2 under memory pressure or with no reading, and checks no memory with Adapt to the Mac off', () => {
    const on: QueueLimits = { slots: 4, adaptToMac: true, minFreeMemoryPercent: 20 };
    assert.match(memoryHoldsBack(on, { freePercent: 70, pressure: 'warn' })!, /memory pressure/);
    assert.match(memoryHoldsBack(on, { freePercent: 70, pressure: 'critical' })!, /memory pressure/);
    assert.match(memoryHoldsBack(on, { freePercent: null, pressure: null })!, /could not be read/);
    assert.equal(memoryHoldsBack(on, { freePercent: 20, pressure: null }), null);
    assert.equal(memoryHoldsBack({ ...on, adaptToMac: false }, { freePercent: 3, pressure: 'critical' }), null);
  });

  it('never reads memory for slot 1', async (t) => {
    const w = world(t);
    let reads = 0;
    w.deps.memory = async () => {
      reads++;
      return { freePercent: 1, pressure: 'critical' };
    };
    assert.deepEqual(held(await takeSlot(w.deps)).slots, [1]);
    assert.equal(reads, 0);
  });

  it('a waiter whose session is gone ends by itself and takes nothing', async (t) => {
    const w = world(t, { slots: 1 });
    const a = held(await takeSlot(w.deps));
    const b = takeSlot(w.deps);
    await w.clock.parked(1);
    w.gone = 'the session that started it (dead0001) has ended';
    w.clock.tick();
    assert.deepEqual(await b, { ok: false, why: 'the session that started it (dead0001) has ended' });
    a.release();
    assert.deepEqual(held(await takeSlot(w.deps)).slots, [1], 'the slot is free for the next run');
  });

  it('an exclusive waiter whose session is gone lets go of what it held', async (t) => {
    const w = world(t);
    held(await takeSlot(w.deps)); // slot 1
    const flags = lockOpenFlags('darwin')!;
    // Slot 2 is free, slot 1 busy: the exclusive run holds exclusive.lock while it waits at slot 1.
    const x = takeAll(w.deps);
    await w.clock.parked(1);
    assert.equal(tryLock(path.join(w.dir, EXCLUSIVE_FILE), 'shared', flags, UID), null, 'announced');
    w.gone = 'gone';
    w.clock.tick();
    assert.deepEqual(await x, { ok: false, why: 'gone' });
    const probe = tryLock(path.join(w.dir, EXCLUSIVE_FILE), 'exclusive', flags, UID);
    assert.notEqual(probe, null, 'exclusive.lock is free again');
  });

  it('--exclusive is announced first: new one-slot runs queue behind it, and it gets every slot once the runs ahead end', async (t) => {
    const w = world(t);
    const a = held(await takeSlot(w.deps)); // slot 1
    const x = takeAll(w.deps);
    await w.clock.parked(1);
    assert.ok(w.notes.includes('heavy-run: --exclusive is announced: new heavy runs wait behind it.'));
    // Slot 2 is free, yet a new one-slot run waits: the exclusive run goes first.
    const b = takeSlot(w.deps);
    await w.clock.parked(2);
    assert.equal(await settled(b), false);
    assert.ok(w.notes.includes('heavy-run: waiting: an exclusive run goes first.'));
    a.release();
    w.clock.tick();
    const all = held(await x);
    assert.deepEqual(all.slots, [1, 2]);
    assert.equal(all.exclusive, true);
    await w.clock.parked(1);
    assert.equal(await settled(b), false, 'still behind the exclusive run while it runs');
    all.release();
    w.clock.tick();
    assert.deepEqual(held(await b).slots, [1]);
  });

  it('--exclusive takes every slot file there is, also above a lowered slot count', async (t) => {
    const w = world(t, { slots: 3 });
    const three = [held(await takeSlot(w.deps)), held(await takeSlot(w.deps)), held(await takeSlot(w.deps))];
    w.limits.slots = 1;
    const x = takeAll(w.deps);
    await w.clock.parked(1);
    three[0]!.release();
    three[1]!.release();
    w.clock.tick();
    await w.clock.parked(1);
    assert.equal(await settled(x), false, 'slot 3 still runs a command');
    three[2]!.release();
    w.clock.tick();
    assert.deepEqual(held(await x).slots, [1, 2, 3]);
  });

  it('two exclusive runs and one-slot runs all finish: no deadlock, nobody starves', async (t) => {
    const w = world(t, { slots: 2 });
    const pending = new Map<string, Promise<Taken>>([
      ['a', takeSlot(w.deps)],
      ['x', takeAll(w.deps)],
      ['b', takeSlot(w.deps)],
      ['y', takeAll(w.deps)],
      ['c', takeSlot(w.deps)],
    ]);
    const finished: string[] = [];
    for (let step = 0; pending.size > 0; step++) {
      assert.ok(step < 50, `still waiting after ${step} rounds: ${[...pending.keys()].join(', ')}`);
      await quiet(w, [...pending.values()]);
      const running: Array<[string, Held]> = [];
      for (const [name, p] of pending) {
        if (await settled(p)) {
          running.push([name, held(await p)]);
          pending.delete(name);
        }
      }
      // Never an exclusive run beside another run.
      if (running.some(([, h]) => h.exclusive)) assert.equal(running.length, 1, `${running.map(([n]) => n).join(', ')} at once`);
      for (const [name, h] of running) {
        finished.push(name);
        h.release();
      }
      w.clock.tick();
    }
    assert.deepEqual(finished.sort(), ['a', 'b', 'c', 'x', 'y']);
  });

  it('a killed holder frees its slot: the lock dies with the process', async (t) => {
    const w = world(t, { slots: 1 });
    const holder = spawn(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import { tryLock, slotFile } from ${JSON.stringify(new URL('../src/heavyRun.ts', import.meta.url).href)};
         const fd = tryLock(${JSON.stringify(path.join(w.dir, slotFile(1)))}, 'exclusive', { exclusive: 0x20, shared: 0x10 }, ${UID});
         process.stdout.write(fd === null ? 'busy\\n' : 'held\\n');
         setInterval(() => {}, 1 << 30);`,
      ],
      { stdio: ['ignore', 'pipe', 'inherit'] },
    );
    t.after(() => holder.kill('SIGKILL'));
    const [line] = (await once(holder.stdout!, 'data')) as [Buffer];
    assert.equal(line.toString().trim(), 'held');
    const b = takeSlot(w.deps);
    await w.clock.parked(1);
    assert.equal(await settled(b), false);
    holder.kill('SIGKILL');
    await once(holder, 'exit');
    w.clock.tick();
    assert.deepEqual(held(await b).slots, [1]);
  });

  it('uses the lock flags of the macOS SDK header, and they lock as the header says', (t) => {
    const flags = lockOpenFlags('darwin')!;
    const sdk = spawnSync('xcrun', ['--show-sdk-path'], { encoding: 'utf8' });
    const header = path.join(sdk.status === 0 ? sdk.stdout.trim() : '/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk', 'usr/include/sys/fcntl.h');
    if (existsSync(header)) {
      const text = readFileSync(header, 'utf8');
      const define = (name: string) => Number(new RegExp(`#define\\s+${name}\\s+(0x[0-9a-fA-F]+)`).exec(text)?.[1]);
      assert.deepEqual(flags, { exclusive: define('O_EXLOCK'), shared: define('O_SHLOCK') });
    }
    // Whatever SDK is installed: two shared locks go together, a shared and an exclusive one do not.
    const file = path.join(world(t).dir, 'probe.lock');
    const a = tryLock(file, 'shared', flags, UID);
    const b = tryLock(file, 'shared', flags, UID);
    assert.ok(a !== null && b !== null, 'two shared locks at once');
    assert.equal(tryLock(file, 'exclusive', flags, UID), null);
    closeSync(a!);
    closeSync(b!);
    const c = tryLock(file, 'exclusive', flags, UID);
    assert.notEqual(c, null);
    assert.equal(tryLock(file, 'shared', flags, UID), null);
    closeSync(c!);
  });

  it('ends with 125 and one line, no stack, when it cannot run itself again with its session id', async (t) => {
    const notes: string[] = [];
    const code = await heavyRunCli(['--', 'true'], '/nowhere/bin/bulbboard.mjs', { CLAUDE_CODE_SESSION_ID: 'abcd1234-0000-4000-8000-000000000002', BULBBOARD_HOME: scratch(t, 'heavy-execve') }, {
      note: (line) => notes.push(line),
      execve: () => {
        throw Object.assign(new Error('Argument list too long'), { code: 'E2BIG' });
      },
    });
    assert.equal(code, EXIT.failed);
    assert.deepEqual(notes, ['heavy-run: nothing was run: it could not run itself again with its session id (E2BIG).']);
  });

  it('fails closed on a slot folder that is not its own: a link, or one others can open', (t) => {
    const base = scratch(t, 'heavy-unsafe');
    const open = path.join(base, 'open');
    mkdirSync(open, { mode: 0o700 });
    chmodSync(open, 0o755);
    assert.throws(() => slotFolder(open, UID), (err) => err instanceof UnsafeLock && /group or others \(mode 755\)/.test(err.message));
    const real = path.join(base, 'real');
    mkdirSync(real, { mode: 0o700 });
    symlinkSync(real, path.join(base, 'link'));
    assert.throws(() => slotFolder(path.join(base, 'link'), UID), (err) => err instanceof UnsafeLock && /not a folder/.test(err.message));
    assert.throws(() => slotFolder(real, UID + 1), (err) => err instanceof UnsafeLock && /another user/.test(err.message));
    assert.doesNotThrow(() => slotFolder(real, UID));
  });

  it('fails closed on a lock file that is a link, readable by others, or not a plain file, and never follows the link', async (t) => {
    const w = world(t);
    const flags = lockOpenFlags('darwin')!;
    const target = path.join(scratch(t, 'heavy-target'), 'precious');
    writeFileSync(target, 'keep', { mode: 0o600 });
    symlinkSync(target, path.join(w.dir, slotFile(1)));
    assert.throws(() => tryLock(path.join(w.dir, slotFile(1)), 'exclusive', flags, UID), (err) => err instanceof UnsafeLock && /is a link/.test(err.message));
    await assert.rejects(takeSlot(w.deps), UnsafeLock, 'a run refuses rather than skipping to slot 2');
    writeFileSync(path.join(w.dir, slotFile(2)), '', { mode: 0o644 });
    chmodSync(path.join(w.dir, slotFile(2)), 0o644);
    assert.throws(() => tryLock(path.join(w.dir, slotFile(2)), 'exclusive', flags, UID), (err) => err instanceof UnsafeLock && /group or others/.test(err.message));
    mkdirSync(path.join(w.dir, slotFile(3)));
    assert.throws(() => tryLock(path.join(w.dir, slotFile(3)), 'exclusive', flags, UID), UnsafeLock);
  });
});

describe('heavy-run: its session, its words and its command', () => {
  it('a session is gone when its claude process ended or that pid runs another session; unknown pid: never gone', (t) => {
    const claude = scratch(t, 'heavy-claude');
    mkdirSync(path.join(claude, 'sessions'));
    const id = 'abcd1234-0000-4000-8000-000000000001';
    assert.match(sessionGone(id, 4242, claude, () => false)!, /\(abcd1234\) has ended/);
    assert.equal(sessionGone(id, 4242, claude, () => true), null, 'no session file: the process still runs');
    writeFileSync(path.join(claude, 'sessions', '4242.json'), JSON.stringify({ pid: 4242, sessionId: id }));
    assert.equal(sessionGone(id, 4242, claude, () => true), null);
    writeFileSync(path.join(claude, 'sessions', '4242.json'), JSON.stringify({ pid: 4242, sessionId: 'another-session-id' }));
    assert.match(sessionGone(id, 4242, claude, () => true)!, /process 4242 runs another one/);
    assert.equal(sessionGone(id, null, claude, () => false), null);
  });

  it('reads --exclusive and the command after --, and refuses an unknown option or no command', () => {
    assert.deepEqual(parseHeavyArgs(['--', 'npm', 'test', '--', '-x']), { exclusive: false, session: null, command: 'npm', args: ['test', '--', '-x'] });
    assert.deepEqual(parseHeavyArgs(['--exclusive', '--', 'npx', 'playwright']), { exclusive: true, session: null, command: 'npx', args: ['playwright'] });
    assert.deepEqual(parseHeavyArgs(['--session=abcd1234', '--', 'make']), { exclusive: false, session: 'abcd1234', command: 'make', args: [] });
    assert.deepEqual(parseHeavyArgs(['make', '--exclusive']), { exclusive: false, session: null, command: 'make', args: ['--exclusive'] });
    assert.equal(parseHeavyArgs(['--fast', '--', 'make']), 'heavy-run has no option --fast.');
    assert.equal(parseHeavyArgs(['--']), 'heavy-run needs a command after --.');
  });

  it("gives the command the holder's mark (its pid and slots) and not the waiter's", () => {
    const env = commandEnv({ PATH: '/bin', [SESSION_ENV]: 'abcd1234', KEEP: 'x' }, 4100, [1, 2]);
    assert.deepEqual(env, { PATH: '/bin', KEEP: 'x', [HELD_ENV]: '4100:1,2' });
  });

  it('skips the queue only under the holder the mark names, while it is an ancestor', () => {
    // 4100 heavy-run > 4101 npm test > 4102 node --test > 4103 a script that calls heavy-run again.
    const tree = parseParents('    1     0\n 4100   900\n 4101  4100\n 4102  4101\n 4103  4102\n 5000     1\n');
    assert.deepEqual(heldBy('4100:1', 4103, tree), { pid: 4100, slots: [1] });
    assert.deepEqual(heldBy('4100:1,2', 4101, tree), { pid: 4100, slots: [1, 2] });
    // A child the command left behind once the holder ended: moved under pid 1, its mark proves nothing.
    assert.equal(heldBy('4100:1', 5000, tree), null);
    const holderGone = parseParents('    1     0\n 4101     1\n 4102  4101\n 4103  4102\n');
    assert.equal(heldBy('4100:1', 4103, holderGone), null, 'the holder ended: not in the table');
    assert.equal(heldBy('4100:1', 4100, tree), null, 'the holder itself is not under itself');
    assert.equal(heldBy('4102:1', 4101, tree), null, 'a descendant is no ancestor');
    for (const mark of ['1', '', '4100', '4100:', '4100:0', 'x:1', '4100:1;rm', undefined]) assert.equal(heldBy(mark, 4103, tree), null, String(mark));
    const loop = new Map([
      [7, 8],
      [8, 7],
    ]);
    assert.equal(heldBy('4100:1', 7, loop), null, 'a broken table with a cycle ends');
  });

  it("passes the command's exit code through, as argv with no shell; 127 when it is not found, 128 + n for a signal", async () => {
    const quiet = () => undefined;
    assert.equal(await runCommand(process.execPath, ['-e', 'process.exit(7)'], process.env, quiet), 7);
    assert.equal(await runCommand(process.execPath, ['-e', 'process.exit(Number(process.argv[1] === "$(exit 3)") * 3)', '$(exit 3)'], process.env, quiet), 3, 'the argument reaches it as written');
    assert.equal(await runCommand('/nonexistent/heavy-run-test', [], process.env, quiet), EXIT.notFound);
    assert.equal(await runCommand(process.execPath, ['-e', 'process.kill(process.pid, "SIGTERM")'], process.env, quiet), 128 + 15);
  });

  for (const ignoreTerm of [false, true]) {
    it(`past the time limit ends the command's whole process group (${ignoreTerm ? 'SIGKILL after the grace, for one that ignores SIGTERM' : 'SIGTERM'}), says so, and gives 124`, async (t) => {
      const pidFile = path.join(scratch(t, 'heavy-limit'), 'pids');
      const notes: string[] = [];
      const timers = manualTimers();
      const ran = runCommand(process.execPath, ['-e', hungProgram(pidFile, ignoreTerm)], process.env, (line) => notes.push(line), { limitMs: 90 * 60_000, timer: timers.timer });
      const pids = await hungPids(pidFile);
      t.after(() => {
        for (const pid of [pids.command, pids.child]) if (running(pid)) process.kill(pid, 'SIGKILL');
      });
      await timers.armed(1);
      assert.equal(timers.timers[0]!.ms, 90 * 60_000, 'the limit is the one passed');
      assert.deepEqual(notes, [], 'nothing is said before the limit');
      timers.fire(0);
      if (ignoreTerm) {
        await timers.armed(2);
        assert.ok(running(pids.command), 'it ignored SIGTERM and still runs until the grace ends');
        timers.fire(1);
      }
      assert.equal(await ran, EXIT.timedOut);
      await waitFor(() => !running(pids.command) && !running(pids.child), 'the whole group to end');
      assert.equal(notes.length, 1);
      assert.match(notes[0]!, /heavy-run: .*ran past the time limit of 90 minutes.*ended.*process group.*slot is free/);
    });
  }

  it('does not touch a command that ends before the limit: the timers are cancelled and the exit code is its own', async () => {
    const timers = manualTimers();
    const notes: string[] = [];
    assert.equal(await runCommand(process.execPath, ['-e', 'process.exit(5)'], process.env, (line) => notes.push(line), { limitMs: 60_000, timer: timers.timer }), 5);
    assert.ok(timers.timers.every((entry) => entry.cancelled), 'no timer is left to fire');
    assert.deepEqual(notes, []);
  });

  it('keeps the Mac awake for as long as the command runs (a PreventUserIdleSystemSleep assertion) and lets go when it ends', { skip: !MAC && 'pmset and caffeinate are macOS only' }, async (t) => {
    const pidFile = path.join(scratch(t, 'heavy-awake'), 'pids');
    const ran = runCommand(process.execPath, ['-e', hungProgram(pidFile)], process.env, () => undefined);
    const pids = await hungPids(pidFile);
    t.after(() => {
      for (const pid of [pids.command, pids.child]) if (running(pid)) process.kill(pid, 'SIGKILL');
    });
    const assertions = () => spawnSync('pmset', ['-g', 'assertions'], { encoding: 'utf8' }).stdout;
    // Other sessions run caffeinate too: only the assertion made on behalf of this command counts.
    const taken = new RegExp(`PreventUserIdleSystemSleep named: "caffeinate[^\\n]*\\n\\s*Details: caffeinate asserting on behalf of [^\\n]*?\\b${pids.command}\\b`);
    await waitFor(() => taken.test(assertions()), 'the keep-awake assertion for the command');
    process.kill(pids.command, 'SIGTERM');
    process.kill(pids.child, 'SIGTERM');
    await ran;
    await waitFor(() => !taken.test(assertions()), 'the keep-awake assertion to be released');
  });

  it('the setting is a whole number from 1 to 64, default 2, in Limits, applied now', () => {
    const spec = SETTINGS.heavyRunSlots;
    assert.deepEqual(
      { kind: spec.kind, group: spec.group, default: spec.default, min: spec.min, max: spec.max, step: spec.step, apply: spec.apply, label: spec.label },
      { kind: 'number', group: 'limits', default: 2, min: 1, max: 64, step: 1, apply: 'now', label: 'Heavy-run slots' },
    );
    assert.equal(TRY_EVERY_MS, 2_000);
  });
});
