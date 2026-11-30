import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { appPaths } from '../src/paths.ts';
import { loadResume, saveResume } from '../src/resume.ts';
import { pauseState } from '../src/limits.ts';
import type { DashboardState } from '../src/state.ts';
import { scratch, startBulbboard } from './helpers.ts';

const NOW = 1_800_000_000_000;
const file = () => path.join(scratch(null, 'resume'), 'resume.json');

describe('resume across restarts', () => {
  it('has a file in the app folder', () => {
    assert.equal(appPaths({ BULBBOARD_HOME: '/x' }).resume, path.join('/x', 'resume.json'));
  });

  it('saves the time and a new instance reads it back', async () => {
    const f = file();
    await saveResume(f, NOW + 3600_000);
    assert.deepEqual(JSON.parse(readFileSync(f, 'utf8')), { resumedUntil: NOW + 3600_000 });
    assert.equal(await loadResume(f, NOW), NOW + 3600_000);
  });

  it('ignores a time that has already passed', async () => {
    const f = file();
    await saveResume(f, NOW - 1);
    assert.equal(await loadResume(f, NOW), null);
    await saveResume(f, NOW);
    assert.equal(await loadResume(f, NOW), null);
  });

  it('ignores a missing, damaged or wrongly shaped file', async () => {
    const f = file();
    assert.equal(await loadResume(f, NOW), null);
    for (const text of ['{not json', '', 'null', '[]', '{"resumedUntil":"soon"}', '{"resumedUntil":null}', '{"resumedUntil":1e999}']) {
      writeFileSync(f, text);
      assert.equal(await loadResume(f, NOW), null, text);
    }
  });

  it('ignores a time more than 7 days ahead', async () => {
    const f = file();
    await saveResume(f, 1e15);
    assert.equal(await loadResume(f, NOW), null);
    await saveResume(f, NOW + 7 * 24 * 3600_000 + 1);
    assert.equal(await loadResume(f, NOW), null);
    await saveResume(f, NOW + 7 * 24 * 3600_000);
    assert.equal(await loadResume(f, NOW), NOW + 7 * 24 * 3600_000);
  });

  it('keeps the meaning: the resume covers the paused window, a later one pauses again', async () => {
    const f = file();
    const resetsAt = NOW + 3600_000;
    await saveResume(f, resetsAt);
    const restored = await loadResume(f, NOW);
    const limits = (reset: number) => ({ fiveHour: { usedPercent: 90, resetsAt: reset }, sevenDay: null, readAt: NOW });
    assert.equal(pauseState(limits(resetsAt), 80, restored, NOW).paused, false);
    assert.equal(pauseState(limits(resetsAt + 5 * 3600_000), 80, restored, NOW).paused, true);
  });
});

// The 5-hour and the weekly window each have a pause line (pauseAtFiveHour, pauseAtWeek). On a real server with a reading of
// each window: the window over its own line pauses, the other does not move it, 0 turns off one line only, and the one
// pauseAtPercent of an earlier version, still in the file, is the line of both.
describe('the pause on a real server, window by window', () => {
  const TOKEN = 'pause-lines-token-0123456789abcdefghij';
  // [what, the settings file, the 5-hour usage, the weekly usage, the window that pauses (null: none), the lines the state shows]
  const rows: Array<[string, Record<string, unknown>, number, number, string | null, [number, number]]> = [
    ['an earlier version\'s single line is the line of both: the 5-hour window is over it', { pauseAtPercent: 90 }, 92, 50, 'fiveHour', [90, 90]],
    ['an earlier version\'s single line is the line of both: the weekly window is over it', { pauseAtPercent: 90 }, 50, 92, 'sevenDay', [90, 90]],
    ['the 5-hour line is off: only the weekly line pauses', { pauseAtFiveHour: 0, pauseAtWeek: 90 }, 99, 92, 'sevenDay', [0, 90]],
    ['the weekly line is off: a full week does not pause, the 5-hour line is under', { pauseAtFiveHour: 90, pauseAtWeek: 0 }, 50, 99, null, [90, 0]],
    ['each window under its own line does not pause, though over the other\'s', { pauseAtFiveHour: 95, pauseAtWeek: 85 }, 90, 80, null, [95, 85]],
    ['the weekly window over its own, lower line pauses', { pauseAtFiveHour: 95, pauseAtWeek: 85 }, 90, 86, 'sevenDay', [95, 85]],
  ];
  for (const [what, saved, five, week, paused, lines] of rows) {
    it(what, async (t) => {
      const dir = scratch(t, 'pause-lines');
      mkdirSync(path.join(dir, 'limits'), { recursive: true });
      writeFileSync(path.join(dir, 'token'), `${TOKEN}\n`, { mode: 0o600 });
      writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ adaptToMac: 'off', ...saved }));
      const resets = (ms: number) => (Date.now() + ms) / 1000;
      writeFileSync(
        path.join(dir, 'limits', 'reading.json'),
        JSON.stringify({ id: 'reading', fiveHour: { used_percentage: five, resets_at: resets(3_600_000) }, sevenDay: { used_percentage: week, resets_at: resets(86_400_000) }, observedAt: Date.now(), writtenAt: Date.now() }),
      );
      const server = await startBulbboard({ HOME: dir, BULBBOARD_HOME: dir, PATH: '/usr/bin:/bin' });
      try {
        const get = async () => (await (await fetch(`http://127.0.0.1:${server.port}/api/state`, { headers: { Authorization: `Bearer ${TOKEN}` } })).json()) as DashboardState;
        // The limits are read by a poller a moment after the start: ask again until the reading is in.
        let state = await get();
        for (let tries = 0; state.limits.readAt === null && tries < 100; tries++) {
          await new Promise((r) => setTimeout(r, 100));
          state = await get();
        }
        assert.notEqual(state.limits.readAt, null, 'the reading is in the state');
        assert.deepEqual(state.limits.pauseAt, { fiveHour: lines[0], sevenDay: lines[1] }, 'the state shows each window\'s line');
        assert.equal(state.limits.pause.paused, paused !== null, `${what}: paused`);
        assert.equal(state.limits.pause.window, paused, `${what}: the window that pauses`);
        // The earlier version's key is gone from the file once it is carried over, and both lines are in it.
        const file = JSON.parse(readFileSync(path.join(dir, 'settings.json'), 'utf8')) as Record<string, unknown>;
        assert.equal('pauseAtPercent' in file, false, 'the retired key is not in the file any more');
      } finally {
        await server.stop();
      }
    });
  }
});
