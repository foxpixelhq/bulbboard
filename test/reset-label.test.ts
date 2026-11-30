import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

const { fullTime, resetTimes } = await import(new URL('../public/dom.js', import.meta.url).href);

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;
// A clock time in any locale's digits-and-separator form: "3:15 PM", "15:15", "15.15".
const CLOCK = /\d[:.]\d\d/;

describe('resetTimes', () => {
  it('gives the 5-hour window a clock time without seconds, and the full moment besides', () => {
    const at = NOW + 2 * HOUR;
    const reset = resetTimes('fiveHour', at, NOW);
    assert.match(reset.short, CLOCK);
    assert.doesNotMatch(reset.short, /\d[:.]\d\d[:.]\d\d/);
    assert.equal(reset.full, fullTime(at));
  });

  it('gives the week a date, not a clock time', () => {
    const at = NOW + 60 * HOUR;
    const reset = resetTimes('sevenDay', at, NOW);
    assert.doesNotMatch(reset.short, /:/);
    assert.ok(reset.short.includes(String(new Date(at).getDate())), `${reset.short} names the day of the month`);
    assert.equal(reset.full, fullTime(at));
  });

  it('gives nothing once the window has reset or when the time is unknown', () => {
    assert.equal(resetTimes('fiveHour', NOW - 1, NOW), null);
    assert.equal(resetTimes('sevenDay', NOW, NOW), null);
    assert.equal(resetTimes('sevenDay', null, NOW), null);
    assert.equal(resetTimes('sevenDay', undefined, NOW), null);
    assert.equal(resetTimes('fiveHour', Number.NaN, NOW), null);
  });
});

describe('fullTime', () => {
  it('names the day and the clock time, without seconds', () => {
    const text = fullTime(NOW);
    assert.match(text, CLOCK);
    assert.doesNotMatch(text, /\d[:.]\d\d[:.]\d\d/);
    assert.ok(text.includes(String(new Date(NOW).getDate())), `${text} names the day of the month`);
    assert.match(text, /\p{L}{2}/u, `${text} names the weekday or month in words`);
  });
});
