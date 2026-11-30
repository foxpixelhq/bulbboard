// ActivityWatch decides which session changes become notifications. These cases cover what
// scripts/mutation-check.ts found open in test/roadmap.test.ts: the rules around "finished" and the
// readings of sessions that are no longer live.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ActivityWatch, type Watched } from '../src/notify.ts';

const session = (extra: Partial<Watched>): Watched => ({
  sessionId: 's1',
  name: 'worker',
  kind: 'background',
  activity: 'idle',
  live: true,
  fresh: false,
  where: 'api',
  ...extra,
});

describe('ActivityWatch waiting notices', () => {
  it('says Calling with the plain words beside it, as the page does (docs/glossary.md), and nothing about "is waiting for you" alone', () => {
    const watch = new ActivityWatch();
    watch.changes([session({ activity: 'busy' })], 'waiting');
    assert.deepEqual(watch.changes([session({ activity: 'waiting', path: '/?app=inbox' })], 'waiting'), [
      { title: 'worker: Calling (waiting for you)', message: 'api', path: '/?app=inbox', plain: { title: 'Calling: a session is waiting for you', message: 'Bulbboard' } },
    ]);
  });
});

describe('ActivityWatch finished notices', () => {
  it('says "finished" only after a busy reading, then two idle ones in a row', () => {
    const watch = new ActivityWatch();
    assert.deepEqual(watch.changes([session({ activity: 'busy' })], 'all'), [], 'the first reading is only the baseline');
    assert.deepEqual(watch.changes([session({ activity: 'idle' })], 'all'), [], 'one idle reading may sit between two turns');
    assert.deepEqual(watch.changes([session({ activity: 'idle' })], 'all'), [
      { title: 'worker finished', message: 'api', plain: { title: 'A session finished', message: 'Bulbboard' } },
    ]);
  });

  it('does not say "finished" for a session that was idle all along', () => {
    const watch = new ActivityWatch();
    watch.changes([session({ activity: 'idle' })], 'all');
    assert.deepEqual(watch.changes([session({ activity: 'idle' })], 'all'), []);
    assert.deepEqual(watch.changes([session({ activity: 'idle' })], 'all'), []);
  });

  it('says nothing about a session in a terminal of its own finishing', () => {
    const watch = new ActivityWatch();
    const interactive = (activity: Watched['activity']) => session({ kind: 'interactive', activity });
    watch.changes([interactive('busy')], 'all');
    watch.changes([interactive('idle')], 'all');
    assert.deepEqual(watch.changes([interactive('idle')], 'all'), []);
  });

  it('says nothing about "finished" at level "waiting"', () => {
    const watch = new ActivityWatch();
    watch.changes([session({ activity: 'busy' })], 'waiting');
    watch.changes([session({ activity: 'idle' })], 'waiting');
    assert.deepEqual(watch.changes([session({ activity: 'idle' })], 'waiting'), []);
  });
});

describe('ActivityWatch waiting notices', () => {
  it('ignores a session that is not live, even one that reads "waiting"', () => {
    const watch = new ActivityWatch();
    watch.changes([], 'waiting');
    assert.deepEqual(watch.changes([session({ live: false, activity: 'waiting' })], 'waiting'), []);
  });

  it('tells once when a session starts waiting, not on every reading', () => {
    const watch = new ActivityWatch();
    watch.changes([session({ activity: 'busy' })], 'waiting');
    assert.equal(watch.changes([session({ activity: 'waiting' })], 'waiting').length, 1);
    assert.equal(watch.changes([session({ activity: 'waiting' })], 'waiting').length, 0);
  });

  it('is silent at level "off" and keeps the baseline moving', () => {
    const watch = new ActivityWatch();
    watch.changes([session({ activity: 'busy' })], 'waiting');
    assert.deepEqual(watch.changes([session({ activity: 'waiting' })], 'off'), []);
    assert.deepEqual(watch.changes([session({ activity: 'waiting' })], 'waiting'), [], 'it was already waiting when notices came back on');
  });
});
