// Poller schedules every source the page shows (src/sources/poller.ts). Its promise: a new run starts
// only after the previous one finished, a failed run keeps the last good data and polling goes on,
// stop() ends the polling and start() begins it again. With a Demand it stands still while nobody asks
// for the state, and its interval can be a function. The clock here is node:test's mock timers.
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { Demand, Poller } from '../src/sources/poller.ts';

/** Lets the poller's promise chain settle. setImmediate is not mocked, setTimeout is. */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

const INTERVAL = 10_000;

/** A fetch the test settles by hand, counting its calls. */
function source<T>() {
  const runs: Array<{ resolve: (value: T) => void; reject: (err: Error) => void }> = [];
  const fetch = () => new Promise<T>((resolve, reject) => runs.push({ resolve, reject }));
  return { fetch, runs };
}

describe('Poller', () => {
  let now = 0;
  beforeEach(() => {
    now = 1_000;
    mock.timers.enable({ apis: ['setTimeout'] });
  });
  afterEach(() => mock.timers.reset());

  it('starts no second run while one is in flight, and the next one an interval after it finished', async () => {
    const { fetch, runs } = source<number>();
    const poller = new Poller('test', fetch, { intervalMs: INTERVAL, now: () => now });
    poller.start();
    assert.equal(runs.length, 1);

    mock.timers.tick(INTERVAL * 5);
    await settle();
    assert.equal(runs.length, 1, 'the clock starts no run beside the slow one');
    assert.equal(poller.snapshot.running, true);

    runs[0]!.resolve(1);
    await settle();
    mock.timers.tick(INTERVAL - 1);
    await settle();
    assert.equal(runs.length, 1, 'not before the interval');
    mock.timers.tick(1);
    assert.equal(runs.length, 2);
    poller.stop();
  });

  // A refresh comes after a change (a session started, agents.json written). A run that began before it
  // may have read the old state: under load `claude agents` takes seconds, and the change would only be
  // seen an interval later. So the refresh gets a run that starts after it, one for every refresh meanwhile.
  it('answers a refresh during a run with one more run after it, shared by every refresh meanwhile', async () => {
    const { fetch, runs } = source<string>();
    const poller = new Poller('test', fetch, { intervalMs: INTERVAL, now: () => now });
    poller.start();
    let settled = 0;
    const first = poller.refresh().then(() => settled++);
    const second = poller.refresh().then(() => settled++);
    await settle();
    assert.equal(runs.length, 1, 'no run beside the slow one');

    runs[0]!.resolve('before the change');
    await settle();
    assert.equal(runs.length, 2, 'a run that starts after the refresh, without waiting for the interval');
    assert.equal(settled, 0, 'the refresh is not answered by the run that began before it');
    assert.equal(poller.snapshot.data, 'before the change');

    runs[1]!.resolve('after the change');
    await Promise.all([first, second]);
    assert.equal(poller.snapshot.data, 'after the change');
    await settle();
    assert.equal(runs.length, 2, 'one more run for both refreshes, not one each');
    mock.timers.tick(INTERVAL);
    assert.equal(runs.length, 3, 'then the interval as before');
    poller.stop();
  });

  // onData runs once the read is done: a refresh from there (a module's onData may call its poller's
  // refresh) has nothing older to make up for, and one more run after each would poll without a pause.
  it('takes a refresh from onData as answered by the run that just read, so no run follows at once', async () => {
    const { fetch, runs } = source<number>();
    const poller: Poller<number> = new Poller('test', fetch, { intervalMs: INTERVAL, now: () => now, onData: () => void poller.refresh() });
    poller.start();
    runs[0]!.resolve(1);
    await settle();
    assert.equal(runs.length, 1, 'no run right after the one that called refresh from its onData');
    mock.timers.tick(INTERVAL);
    assert.equal(runs.length, 2, 'the next one comes an interval later');
    poller.stop();
  });

  it('keeps the last good data through a failed run, and goes on polling', async () => {
    const { fetch, runs } = source<string>();
    const seen: string[] = [];
    const poller = new Poller('test', fetch, { intervalMs: INTERVAL, now: () => now, onData: (d) => seen.push(d) });
    poller.start();
    runs[0]!.resolve('first');
    await settle();

    now = 2_000;
    mock.timers.tick(INTERVAL);
    runs[1]!.reject(new Error('claude agents timed out'));
    await settle();
    assert.deepEqual(poller.snapshot, { data: 'first', updatedAt: 1_000, attemptedAt: 2_000, error: 'claude agents timed out', running: false });

    assert.equal(poller.dataFrom, 1_000, 'the data is from the run that began at 1000, not the failed one');
    now = 3_000;
    mock.timers.tick(INTERVAL);
    assert.equal(runs.length, 3, 'the failure did not stop the polling');
    // A run that is in flight can be joined (src/sessionProof.ts waits for it instead of asking for one more).
    const joined = poller.inflight;
    assert.ok(joined, 'the run in flight');
    now = 3_400;
    runs[2]!.resolve('third');
    await joined;
    await settle();
    assert.equal(poller.inflight, null);
    assert.deepEqual(poller.snapshot, { data: 'third', updatedAt: 3_400, attemptedAt: 3_000, error: null, running: false });
    assert.equal(poller.dataFrom, 3_000, 'how old the data is counts from when its run began');
    assert.equal(runs.length, 3, 'joining it asked for no other run');
    assert.deepEqual(seen, ['first', 'third'], 'onData only for good data');
    poller.stop();
  });

  it('stop() ends the polling, also when it comes during a run', async () => {
    const { fetch, runs } = source<number>();
    const poller = new Poller('test', fetch, { intervalMs: INTERVAL, now: () => now });
    poller.start();
    runs[0]!.resolve(1);
    await settle();
    poller.stop();
    mock.timers.tick(INTERVAL * 3);
    await settle();
    assert.equal(runs.length, 1, 'the run already scheduled does not happen');

    poller.start();
    assert.equal(runs.length, 2);
    poller.stop();
    runs[1]!.resolve(2);
    await settle();
    mock.timers.tick(INTERVAL * 3);
    await settle();
    assert.equal(runs.length, 2, 'a run that finishes after stop() schedules none');
    assert.equal(poller.snapshot.data, 2, 'but its data is kept');
  });

  it('start() after stop() runs at once and polls again', async () => {
    const { fetch, runs } = source<number>();
    const poller = new Poller('test', fetch, { intervalMs: INTERVAL, now: () => now });
    poller.start();
    runs[0]!.resolve(1);
    await settle();
    poller.stop();

    poller.start();
    assert.equal(runs.length, 2, 'at once, not an interval later');
    runs[1]!.resolve(2);
    await settle();
    mock.timers.tick(INTERVAL);
    assert.equal(runs.length, 3, 'and on the interval after that');
    poller.stop();
  });
});

describe('Poller with a Demand', () => {
  beforeEach(() => mock.timers.enable({ apis: ['setTimeout'] }));
  afterEach(() => mock.timers.reset());

  it('stands still while nobody asked for the state lately, and runs at once when someone asks', async () => {
    let now = 0;
    const demand = new Demand(120_000, () => now);
    let runs = 0;
    const poller = new Poller('findings', async () => ++runs, { intervalMs: 5_000, demand });
    poller.start();
    await settle();
    assert.equal(runs, 1, 'the first run at start');
    mock.timers.tick(5_000);
    await settle();
    assert.equal(runs, 2, 'asked for at start, so it keeps its interval');

    now = 121_000;
    mock.timers.tick(5_000);
    await settle();
    mock.timers.tick(60_000);
    await settle();
    assert.equal(runs, 2, 'nobody asked for two minutes: no run');

    const woken = demand.asked();
    await settle();
    assert.equal(runs, 3, 'runs as soon as someone asks');
    await woken;
    mock.timers.tick(5_000);
    await settle();
    assert.equal(runs, 4, 'and keeps its interval again');

    poller.stop();
    now = 500_000;
    mock.timers.tick(5_000);
    await settle();
    await demand.asked();
    assert.equal(runs, 4, 'a stopped poller is not woken');
    assert.equal(demand.asked(), null, 'nothing stands still: nothing to wait for');
  });

  it('runs on its interval without a Demand, as before', async () => {
    let runs = 0;
    const poller = new Poller('sessions', async () => ++runs, { intervalMs: 5_000 });
    poller.start();
    await settle();
    for (let i = 0; i < 3; i++) {
      mock.timers.tick(5_000);
      await settle();
    }
    assert.equal(runs, 4);
    poller.stop();
  });

  it('takes its interval from a function, read after each run', async () => {
    let runs = 0;
    const poller = new Poller('setup', async () => ++runs, { intervalMs: () => (runs < 2 ? 60_000 : 600_000) });
    poller.start();
    await settle();
    mock.timers.tick(60_000);
    await settle();
    assert.equal(runs, 2);
    mock.timers.tick(599_000);
    await settle();
    assert.equal(runs, 2, 'after the second run the interval is the longer one');
    mock.timers.tick(1_000);
    await settle();
    assert.equal(runs, 3);
    poller.stop();
  });
});
