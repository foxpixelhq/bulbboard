import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {
  type AwakeSession,
  KEEP_AWAKE_MODES,
  KeepAwake,
  LINGER_MS,
  decideAwake,
  keepAwakeMode,
  keepsAwake,
} from '../src/keepAwake.ts';
import { CAFFEINATE } from '../src/platform/darwin.ts';
import { platformFor } from '../src/platform/index.ts';
import { noKeepAwake } from '../src/platform/unsupported.ts';
import { type Daemon, type DaemonSpawner, spawnDaemon } from '../src/run.ts';
import { SETTINGS, SettingsStore } from '../src/settings.ts';
import { type SessionView, sessionView } from '../src/state.ts';
import type { LimitHit, TranscriptReading } from '../src/transcripts.ts';
import type { WaitNote } from '../src/waits.ts';
import { background, scratch } from './helpers.ts';

const MIN = 60_000;
/** What decideAwake reads of a session: whether it keeps the Mac awake, as sessionView set it. */
const busy: AwakeSession = { keepsAwake: true };
const idle: AwakeSession = { keepsAwake: false };

const note = (what: string): WaitNote => ({ sessionId: 'aaaaaaaa-0000-4000-8000-000000000000', what, since: 0, until: 1 });
type Reading = Pick<SessionView, 'live' | 'activity' | 'waitingOn' | 'askedTo'> & { asked?: boolean };
const reading = (extra: Partial<Reading>): Reading => ({ live: true, activity: 'idle', waitingOn: null, ...extra });
const LIMIT: LimitHit = { text: "You've hit your 5-hour limit · resets 12:10pm (Europe/Warsaw)", window: 'five_hour', resetsAt: 2e12, at: 1e12 };

describe('keepsAwake', () => {
  it('counts the lamps busy, others and limited, and nothing else', () => {
    assert.equal(keepsAwake(reading({ activity: 'busy' })), true);
    assert.equal(keepsAwake(reading({ activity: 'limited' })), true, 'at the plan limit, waiting for the reset');
    assert.equal(keepsAwake(reading({ waitingOn: note('review of #42') })), true, 'idle, but waiting on others');
    assert.equal(keepsAwake(reading({ activity: 'busy', waitingOn: note('CI') })), true);

    assert.equal(keepsAwake(reading({})), false);
    assert.equal(keepsAwake(reading({ activity: 'waiting' })), false, 'waiting for you: nothing runs until you answer');
    assert.equal(keepsAwake(reading({ activity: 'waiting', waitingOn: note('CI') })), false, 'the page shows it as waiting for you too');
    assert.equal(keepsAwake(reading({ activity: 'waiting', asked: true, askedTo: 'person' })), false, 'a question passed on to you waits on you');
    assert.equal(keepsAwake(reading({ activity: 'waiting', asked: true, askedTo: 'orchestrator' })), true, 'the orchestrator answers it by itself: a sleeping Mac would leave it waiting');
    assert.equal(keepsAwake(reading({ activity: 'unknown' })), false);
    assert.equal(keepsAwake(reading({ live: false, activity: 'busy' })), false, 'a stopped session keeps nothing awake');
    assert.equal(keepsAwake(reading({ live: false, activity: 'stopped', waitingOn: note('CI') })), false);
  });

  it('is decided once, by sessionView, and stored on every session the page and decideAwake read', () => {
    const plain: TranscriptReading = { context: null, limit: null, apiError: null };
    const atLimit: TranscriptReading = { context: null, limit: LIMIT, apiError: null };
    const view = (s: Parameters<typeof background>[0], transcript = plain, waitingOn: WaitNote | null = null) =>
      sessionView(background(s), transcript, waitingOn).keepsAwake;
    assert.equal(view({ status: 'busy', state: 'working', activity: 'busy' }), true);
    assert.equal(view({ status: 'idle', state: 'blocked', activity: 'waiting' }, atLimit), true, 'blocked on the plan limit: limited');
    assert.equal(view({}, plain, note('deploy')), true, 'idle with a note: waiting on others');
    assert.equal(view({ status: 'idle', state: 'blocked', activity: 'waiting' }), false, 'blocked on a question: waiting for you');
    assert.equal(view({ status: 'waiting', state: 'blocked', activity: 'waiting' }, atLimit), false, 'a dialog on the screen waits for you');
    assert.equal(view({}), false, 'idle');
    assert.equal(view({ live: false, pid: null, activity: 'stopped' }, plain, note('deploy')), false, 'stopped');
  });
});

describe('the keepAwake modes', () => {
  it('come from one list: the setting offers exactly those, and anything else reads as off', () => {
    assert.deepEqual(SETTINGS.keepAwake.options.map((o) => o.value), [...KEEP_AWAKE_MODES]);
    for (const mode of KEEP_AWAKE_MODES) assert.equal(keepAwakeMode(mode), mode);
    for (const other of ['forever', '', null, undefined, 1]) assert.equal(keepAwakeMode(other), 'off');
  });
});

describe('decideAwake', () => {
  const base = { sessions: [idle], readAt: 1_000, lastWorkAt: null, now: 1_000 };

  it('never keeps the Mac awake when off, and always when always', () => {
    assert.equal(decideAwake({ ...base, mode: 'off', sessions: [busy] }).awake, false);
    assert.equal(decideAwake({ ...base, mode: 'always' }).awake, true);
    assert.equal(decideAwake({ ...base, mode: 'always', sessions: null, readAt: null }).awake, true, 'before the first reading too');
  });

  it('while working: awake with a working session, and for the linger after the last reading that had one', () => {
    const working = decideAwake({ ...base, mode: 'while-working', sessions: [idle, busy] });
    assert.deepEqual(working, { awake: true, working: 1, lastWorkAt: 1_000, stopsAt: null });

    const settled = decideAwake({ ...base, mode: 'while-working', lastWorkAt: 1_000, readAt: 1_000 + MIN, now: 1_000 + MIN });
    assert.deepEqual(settled, { awake: true, working: 0, lastWorkAt: 1_000, stopsAt: 1_000 + LINGER_MS });

    const over = decideAwake({ ...base, mode: 'while-working', lastWorkAt: 1_000, readAt: 1_000 + LINGER_MS, now: 1_000 + LINGER_MS });
    assert.equal(over.awake, false, 'off once the linger is over');
    assert.equal(over.stopsAt, null);
  });

  it('while working: asleep before any reading, and with nothing but idle sessions', () => {
    assert.equal(decideAwake({ ...base, mode: 'while-working', sessions: null, readAt: null }).awake, false);
    assert.equal(decideAwake({ ...base, mode: 'while-working' }).awake, false);
    assert.equal(decideAwake({ ...base, mode: 'while-working', sessions: [] }).awake, false);
  });

  it('counts the linger from the reading, so readings that stop coming do not hold the Mac awake', () => {
    // The last good reading had work in it, then claude agents failed for longer than the linger.
    const stale = decideAwake({ mode: 'while-working', sessions: [busy], readAt: 1_000, lastWorkAt: 1_000, now: 1_000 + LINGER_MS + 1 });
    assert.equal(stale.awake, false);
    assert.equal(stale.working, 1, 'the page still shows what that reading said');
  });

  it('remembers work seen in another mode, so switching to while working keeps the linger', () => {
    const always = decideAwake({ mode: 'always', sessions: [busy], readAt: 5_000, lastWorkAt: null, now: 5_000 });
    assert.equal(always.lastWorkAt, 5_000);
    const switched = decideAwake({ mode: 'while-working', sessions: [idle], readAt: 6_000, lastWorkAt: always.lastWorkAt, now: 6_000 });
    assert.equal(switched.awake, true);
    assert.equal(switched.stopsAt, 5_000 + LINGER_MS);
  });

  it('takes the linger from the caller', () => {
    assert.equal(decideAwake({ ...base, mode: 'while-working', lastWorkAt: 0, now: 10, lingerMs: 10 }).awake, false);
    assert.equal(decideAwake({ ...base, mode: 'while-working', lastWorkAt: 0, now: 9, lingerMs: 10 }).awake, true);
  });
});

interface FakeDaemon extends Daemon {
  command: string;
  args: string[];
  stopped: boolean;
  /** Ends it the way the process would: by itself, or after stop(). */
  end(result?: { code: number | null; spawnError: string | null }): void;
}

function fakeSpawner(): { spawn: DaemonSpawner; spawned: FakeDaemon[]; running: () => FakeDaemon[] } {
  const spawned: FakeDaemon[] = [];
  const spawn: DaemonSpawner = (command, args) => {
    let end!: FakeDaemon['end'];
    const exited = new Promise<{ code: number | null; spawnError: string | null }>((resolve) => {
      end = (result = { code: 0, spawnError: null }) => resolve(result);
    });
    const daemon: FakeDaemon = {
      pid: 5000 + spawned.length,
      command,
      args,
      stopped: false,
      exited,
      end: (result) => end(result),
      stop: () => {
        daemon.stopped = true;
        end({ code: null, spawnError: null });
      },
    };
    spawned.push(daemon);
    return daemon;
  };
  return { spawn, spawned, running: () => spawned.filter((d) => !d.stopped) };
}

describe('KeepAwake', () => {
  const setup = () => {
    let now = 1_000_000;
    const fake = fakeSpawner();
    const logged: string[] = [];
    const keeper = new KeepAwake({ spawn: fake.spawn, pid: 4242, now: () => now, hold: platformFor('darwin').keepAwake, log: (line) => logged.push(line) });
    return { ...fake, keeper, logged, tick: (ms: number) => (now += ms), now: () => now };
  };
  // Lets the exited promise's callback run.
  const settle = () => new Promise((resolve) => setImmediate(resolve));

  it('runs /usr/bin/caffeinate by full path with -i -s -w <server pid>, and no -d', () => {
    const { keeper, spawned } = setup();
    keeper.update('always', null, null);
    assert.equal(spawned.length, 1);
    assert.equal(spawned[0]!.command, CAFFEINATE);
    assert.equal(CAFFEINATE, '/usr/bin/caffeinate');
    assert.deepEqual(spawned[0]!.args, ['-i', '-s', '-w', '4242']);
    assert.ok(!spawned[0]!.args.includes('-d'), 'the display may sleep');
  });

  it('starts one caffeinate while sessions work, keeps that one, and stops it after the linger', () => {
    const { keeper, spawned, running, tick, now } = setup();
    assert.equal(keeper.update('while-working', [idle], now()).running, false, 'nothing works yet');
    assert.equal(spawned.length, 0);

    const on = keeper.update('while-working', [busy], now());
    assert.equal(on.running, true);
    assert.equal(on.since, now());
    assert.equal(on.working, 1);

    for (let i = 0; i < 5; i++) {
      tick(5_000);
      keeper.update('while-working', [busy, busy], now());
    }
    assert.equal(spawned.length, 1, 'one process at a time, kept across readings');

    tick(5_000);
    const settledAt = now();
    const lingering = keeper.update('while-working', [idle], now());
    assert.equal(lingering.running, true, 'still on for the linger');
    assert.equal(lingering.stopsAt, settledAt - 5_000 + LINGER_MS);

    tick(LINGER_MS);
    const off = keeper.update('while-working', [idle], now());
    assert.equal(off.running, false);
    assert.equal(spawned[0]!.stopped, true);
    assert.deepEqual(running(), []);
  });

  it('follows a setting change at once: off stops it, always starts it, and a new one replaces none', () => {
    const { keeper, spawned, running, now } = setup();
    keeper.update('always', [idle], now());
    assert.equal(running().length, 1);
    assert.equal(keeper.update('off', [busy], now()).running, false, 'off wins over working sessions');
    assert.deepEqual(running(), []);
    keeper.update('while-working', [busy], now());
    keeper.update('always', [busy], now());
    assert.equal(running().length, 1, 'switching between modes that keep it on keeps the same process');
    assert.equal(spawned.length, 2);
  });

  it('stops for good when the server shuts down', () => {
    const { keeper, running, now } = setup();
    keeper.update('always', null, now());
    keeper.stop();
    assert.deepEqual(running(), []);
    assert.equal(keeper.update('always', [busy], now()).running, false, 'a reading after shutdown starts nothing');
    assert.deepEqual(running(), []);
  });

  it('says so when caffeinate ends by itself, and starts it again only after a pause', async () => {
    const { keeper, spawned, tick, now } = setup();
    keeper.update('always', null, now());
    spawned[0]!.end({ code: 1, spawnError: null });
    await settle();

    const after = keeper.update('always', null, now());
    assert.equal(after.running, false);
    assert.match(after.problem ?? '', /^caffeinate exited with code 1\. Bulbboard tries again in 60 s\.$/);
    assert.equal(spawned.length, 1, 'not straight away');

    tick(60_000);
    assert.equal(keeper.update('always', null, now()).running, true);
    assert.equal(spawned.length, 2);
    assert.equal(keeper.status().problem, null);
  });

  it('reports a caffeinate that could not start, and no problem once it is no longer wanted', async () => {
    const { keeper, spawned, now } = setup();
    keeper.update('always', null, now());
    spawned[0]!.end({ code: null, spawnError: 'spawn /usr/bin/caffeinate ENOENT' });
    await settle();
    assert.match(keeper.update('always', null, now()).problem ?? '', /could not start \(spawn \/usr\/bin\/caffeinate ENOENT\)/);
    assert.equal(keeper.update('off', null, now()).problem, null);
  });

  it('ignores the exit of a process it stopped itself', async () => {
    const { keeper, spawned, now } = setup();
    keeper.update('always', null, now());
    keeper.update('off', null, now());
    keeper.update('always', null, now());
    await settle();
    assert.equal(keeper.status().running, true, 'the old exit does not clear the new process');
    assert.equal(keeper.status().problem, null);
    assert.equal(spawned.length, 2);
  });

  it('writes a failure to the server log once, not at every retry', async () => {
    const { keeper, spawned, logged, tick, now } = setup();
    assert.deepEqual(logged, []);
    for (let i = 0; i < 3; i++) {
      keeper.update('always', null, now());
      spawned.at(-1)!.end({ code: 1, spawnError: null });
      await settle();
      tick(60_000);
    }
    assert.equal(spawned.length, 3, 'tried three times');
    assert.deepEqual(logged, ['Keep awake: caffeinate exited with code 1. Bulbboard tries again in 60 s.']);

    keeper.update('always', null, now());
    spawned.at(-1)!.end({ code: null, spawnError: 'spawn /usr/bin/caffeinate EACCES' });
    await settle();
    assert.equal(logged.length, 2, 'a different failure is logged');
    assert.match(logged[1]!, /^Keep awake: caffeinate could not start \(spawn \/usr\/bin\/caffeinate EACCES\)/);
  });

  it('starts nothing where caffeinate does not exist, says why, and logs it once', () => {
    const fake = fakeSpawner();
    const logged: string[] = [];
    const keeper = new KeepAwake({ spawn: fake.spawn, hold: noKeepAwake('caffeinate', 'caffeinate is a macOS tool, and this is not a Mac.'), log: (line) => logged.push(line) });
    const status = keeper.update('always', null, null);
    keeper.update('always', null, null);
    assert.equal(status.running, false);
    assert.match(status.problem ?? '', /not a Mac/);
    assert.equal(fake.spawned.length, 0);
    assert.deepEqual(logged, ['Keep awake: caffeinate is a macOS tool, and this is not a Mac.']);
  });
});

describe('the keepAwake setting', () => {
  it('is off by default, takes off, while-working and always, and nothing else', async () => {
    const file = path.join(scratch(null, 'awake'), 'settings.json');
    const store = await SettingsStore.load(file, {});
    assert.equal(store.get('keepAwake'), 'off');
    for (const mode of ['while-working', 'always', 'off']) {
      assert.deepEqual(await store.update({ keepAwake: mode }), { ok: true });
      assert.equal(store.get('keepAwake'), mode);
    }
    const bad = await store.update({ keepAwake: 'forever' });
    assert.equal(!bad.ok && bad.code, 'invalid');
    const spec = store.report().specs.find((s) => s.key === 'keepAwake');
    assert.equal(spec?.env, undefined, 'no environment variable: it changes only from the page');
    assert.equal(spec?.apply, 'now');
  });
});

describe('spawnDaemon', () => {
  it('keeps a process running until stop(), then settles exited', async () => {
    const daemon = spawnDaemon('/bin/sleep', ['30']);
    let timer: NodeJS.Timeout | undefined;
    try {
      assert.ok(daemon.pid, 'it started');
      const early = await Promise.race([daemon.exited.then(() => 'exited'), new Promise((r) => (timer = setTimeout(() => r('running'), 200)))]);
      assert.equal(early, 'running', 'no timeout ends it');
      daemon.stop();
      assert.deepEqual(await daemon.exited, { code: null, spawnError: null });
      daemon.stop();
    } finally {
      clearTimeout(timer);
      // A failed check above leaves the sleep running, and the file waiting on it for 30 s.
      daemon.stop();
    }
  });

  it('settles exited with the reason when the command cannot start', async () => {
    const daemon = spawnDaemon('/nonexistent/caffeinate', []);
    assert.equal(daemon.pid, null);
    const result = await daemon.exited;
    assert.equal(result.code, null);
    assert.match(result.spawnError ?? '', /ENOENT/);
  });
});
