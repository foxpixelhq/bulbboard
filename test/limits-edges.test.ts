// Boundaries of the plan-usage readings and the pause. Each case closes a gap that
// scripts/mutation-check.ts found in test/limits.test.ts.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { type PlanLimits, pauseState, readLimits } from '../src/limits.ts';
import { scratch } from './helpers.ts';

const NOW = 1_800_000_000_000;
const sec = (ms: number) => ms / 1000;

function limitsDir(readings: Record<string, unknown>): string {
  const dir = scratch(null, 'limits');
  for (const [name, reading] of Object.entries(readings)) writeFileSync(path.join(dir, name), JSON.stringify(reading));
  return dir;
}

describe('readLimits boundaries', () => {
  it('keeps a reading exactly as old as the age limit and drops one a millisecond older', async () => {
    const week = { used_percentage: 5, resets_at: sec(NOW + 86_400_000) };
    const dir = limitsDir({ 'edge.json': { writtenAt: NOW - 1000, sevenDay: week }, 'past.json': { writtenAt: NOW - 1001, fiveHour: week } });
    const limits = await readLimits(dir, NOW, 1000);
    assert.deepEqual(limits.sevenDay, { usedPercent: 5, resetsAt: NOW + 86_400_000 });
    assert.equal(limits.fiveHour, null);
    assert.equal(limits.readAt, NOW - 1000);
  });

  it('drops a window that resets this very millisecond', async () => {
    const dir = limitsDir({ 'a.json': { writtenAt: NOW, sevenDay: { used_percentage: 50, resets_at: sec(NOW) }, fiveHour: { used_percentage: 5, resets_at: sec(NOW + 1000) } } });
    const limits = await readLimits(dir, NOW);
    assert.equal(limits.sevenDay, null);
    assert.deepEqual(limits.fiveHour, { usedPercent: 5, resetsAt: NOW + 1000 });
  });
});

describe('pauseState boundaries', () => {
  const window = (usedPercent: number, resetsAt: number) => ({ usedPercent, resetsAt });
  const limits = (fiveHour: PlanLimits['fiveHour']): PlanLimits => ({ fiveHour, sevenDay: null, readAt: NOW });

  it('pauses at exactly the threshold and not below it', () => {
    assert.equal(pauseState(limits(window(80, NOW + 1000)), 80, null, NOW).paused, true);
    assert.equal(pauseState(limits(window(79, NOW + 1000)), 80, null, NOW).paused, false);
  });

  it('does not pause on a window that has already reset, however full it reads', () => {
    assert.equal(pauseState(limits(window(95, NOW - 10)), 80, null, NOW).paused, false);
    assert.equal(pauseState(limits(window(95, NOW)), 80, null, NOW).paused, false, 'a window that resets this very millisecond is over');
  });

  it('counts a resume that lasts past now and covers the window', () => {
    const state = pauseState(limits(window(95, NOW + 1000)), 80, NOW + 2000, NOW);
    assert.equal(state.paused, false);
    assert.equal(state.resumed, true);
  });
});
