// Work pace (src/workPace.ts, SettingsStore.applyPace): the level is read off five knobs, never stored; a level
// sets all of them in one update; and a level's effect shows in every place the knobs are read: the stored file,
// capacity admission, the worker brief, the orchestrator's instructions, the heavy-run slots and the review seats.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type MachineReading, assess } from '../src/capacity.ts';
import { type QueueDeps, slotFolder, takeAll, takeSlot } from '../src/heavyRun.ts';
import { instructions } from '../src/orchestrator.ts';
import { lockOpenFlags } from '../src/platform/fileLock.ts';
import { reviewRequest } from '../src/review.ts';
import { SETTINGS, SettingsStore, type SettingKey, settingProblem } from '../src/settings.ts';
import { MAX_SLOTS } from '../src/heavyRun.ts';
import { MAX_TRUNKS, MEMORY_PER_HEAVY_RUN, type MacSize, PACE_KEYS, type PaceId, type PaceKey, paceLevels, paceMessage, paceView } from '../src/workPace.ts';
import { builtInBrief, readOnlyBrief } from '../src/workerBrief.ts';
import { scratch } from './helpers.ts';

const GIB = 2 ** 30;
/** Macs from a small laptop to a big desktop: the levels are sized to each. */
const MACS: Record<string, MacSize> = {
  'a 4-core laptop with 8 GB': { cores: 4, memoryBytes: 8 * GIB },
  'a 10-core Mac with 24 GB': { cores: 10, memoryBytes: 24 * GIB },
  'a 32-core desktop with 128 GB': { cores: 32, memoryBytes: 128 * GIB },
  'a 128-core machine with 512 GB': { cores: 128, memoryBytes: 512 * GIB },
};
const MAC: MacSize = MACS['a 10-core Mac with 24 GB']!;
const IDS: PaceId[] = ['light', 'balanced', 'full'];

/** A knob value that no level has and the knob allows: one step off the level's own. */
function otherValue(key: PaceKey, from: number): number {
  const spec = SETTINGS[key];
  const up = from + spec.step;
  return up <= spec.max ? up : from - spec.step;
}

function fileOf(content?: unknown): string {
  const file = path.join(scratch(null, 'pace'), 'settings.json');
  if (content !== undefined) writeFileSync(file, JSON.stringify(content));
  return file;
}
const store = (file: string, env: NodeJS.ProcessEnv = {}, mac: MacSize = MAC) => SettingsStore.load(file, env, mac);
const stored = (file: string) => JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
const levelOf = (s: SettingsStore) => s.report().workPace.level;

describe('the Work pace table', () => {
  it('has Balanced equal to the app defaults, so a new install and an untouched file read as Balanced', async () => {
    const balanced = paceLevels(MAC).find((l) => l.id === 'balanced')!;
    assert.deepEqual(balanced.values, { maxBackground: 6, busyLoadPercent: 85, minFreeMemoryPercent: 20, heavyRunSlots: 2, workerSubagents: 0 });
    for (const key of PACE_KEYS) assert.equal(balanced.values[key], SETTINGS[key].default, key);
    for (const [name, mac] of Object.entries(MACS)) {
      assert.equal(levelOf(await store(fileOf(), {}, mac)), 'balanced', `no file on ${name}`);
      assert.equal(levelOf(await store(fileOf({}), {}, mac)), 'balanced', `an empty file on ${name}`);
    }
  });

  for (const [name, mac] of Object.entries(MACS)) {
    it(`gives every level values the knobs allow, in order Light, Balanced, Full speed, on ${name}`, () => {
      const levels = paceLevels(mac);
      assert.deepEqual(levels.map((l) => l.id), IDS);
      for (const level of levels) for (const key of PACE_KEYS) assert.equal(settingProblem(key, level.values[key]), null, `${level.id} ${key}`);
      const [light, balanced, full] = levels.map((l) => l.values) as [(typeof levels)[0]['values'], (typeof levels)[0]['values'], (typeof levels)[0]['values']];
      // More sessions and heavy commands, a busier CPU and less memory kept free, level by level.
      assert.ok(light.maxBackground < balanced.maxBackground && balanced.maxBackground <= full.maxBackground);
      assert.ok(light.heavyRunSlots < balanced.heavyRunSlots && balanced.heavyRunSlots <= full.heavyRunSlots);
      assert.ok(light.busyLoadPercent < balanced.busyLoadPercent && balanced.busyLoadPercent < full.busyLoadPercent);
      assert.ok(light.minFreeMemoryPercent > balanced.minFreeMemoryPercent && balanced.minFreeMemoryPercent > full.minFreeMemoryPercent);
    });
  }

  it('sizes Full speed to the Mac and lets a big one reach the knobs ceilings', () => {
    const full = (mac: MacSize) => paceLevels(mac).find((l) => l.id === 'full')!.values;
    assert.equal(full(MACS['a 10-core Mac with 24 GB']!).maxBackground, 10, 'one session per core');
    assert.equal(full(MACS['a 10-core Mac with 24 GB']!).heavyRunSlots, 5, 'one heavy command per two cores');
    const big = full(MACS['a 128-core machine with 512 GB']!);
    assert.equal(big.maxBackground, SETTINGS.maxBackground.max, 'Trunks at its ceiling');
    assert.equal(big.heavyRunSlots, SETTINGS.heavyRunSlots.max, 'Heavy-run slots at their ceiling');
    // One source for each ceiling: the setting reads the constant Full speed is capped by.
    assert.equal(SETTINGS.maxBackground.max, MAX_TRUNKS);
    assert.equal(SETTINGS.heavyRunSlots.max, MAX_SLOTS);
    // The numbers the docs and the CHANGELOG give for them.
    assert.deepEqual([MAX_TRUNKS, MAX_SLOTS], [32, 64]);
    assert.equal(big.minFreeMemoryPercent, SETTINGS.minFreeMemoryPercent.min, 'memory kept free at its floor');
    assert.equal(big.busyLoadPercent, 100, 'every core may be busy');
    // Memory limits it as much as the cores: a 64-core Mac with 16 GB holds fewer heavy commands than it has core pairs.
    const tight = full({ cores: 64, memoryBytes: 16 * GIB });
    assert.equal(tight.heavyRunSlots, Math.floor((16 * GIB * 0.95) / MEMORY_PER_HEAVY_RUN));
    assert.ok(tight.heavyRunSlots < 32);
    // And never below Balanced on a small Mac.
    assert.equal(full(MACS['a 4-core laptop with 8 GB']!).maxBackground, 6);
    assert.equal(full(MACS['a 4-core laptop with 8 GB']!).heavyRunSlots, 2);
  });

  it('says plainly what Full speed does to the Mac, and what each level is, in the table the page shows', async () => {
    const view = (await store(fileOf())).report().workPace;
    assert.deepEqual(view.mac, { cores: 10, memoryGiB: 24 });
    assert.deepEqual(view.levels.map((l) => l.label), ['Light', 'Balanced', 'Full speed']);
    const says = Object.fromEntries(view.levels.map((l) => [l.id, l.says]));
    assert.match(says.full!, /whole Mac/);
    assert.match(says.full!, /other apps will slow down/);
    assert.match(says.light!, /Leaves the Mac to you/);
  });
});

describe('the level is read from the knobs and never stored', () => {
  for (const id of IDS) {
    for (const [name, mac] of Object.entries(MACS)) {
      it(`${id} reads back as ${id} after it is chosen, from the store and from the file, on ${name}`, async () => {
        const file = fileOf();
        const first = await store(file, {}, mac);
        assert.deepEqual(await first.applyPace(id), { ok: true });
        const row = paceLevels(mac).find((l) => l.id === id)!;
        assert.equal(levelOf(first), id);
        for (const key of PACE_KEYS) assert.equal(first.get(key), row.values[key], key);
        // A fresh start reads the same file: the knobs, not a stored level, make it the same level.
        const again = await store(file, {}, mac);
        assert.equal(levelOf(again), id);
        const onDisk = stored(file);
        assert.ok(!('workPace' in onDisk) && !('level' in onDisk) && !('pace' in onDisk), 'no level in the file');
        // Only the knobs that differ from the defaults are written; the rest stay out, as update() does.
        for (const key of PACE_KEYS) {
          if (row.values[key] === SETTINGS[key].default) assert.ok(!(key in onDisk), `${key} is the default`);
          else assert.equal(onDisk[key], row.values[key], key);
        }
        assert.deepEqual(Object.keys(onDisk).filter((k) => !PACE_KEYS.includes(k as PaceKey)), [], 'nothing else was written');
      });
    }
  }

  for (const id of IDS) {
    for (const key of PACE_KEYS) {
      it(`${id} with ${key} changed alone is Custom`, async () => {
        const file = fileOf();
        const s = await store(file);
        await s.applyPace(id);
        const row = paceLevels(MAC).find((l) => l.id === id)!;
        const changed = otherValue(key, row.values[key]);
        assert.deepEqual(await s.update({ [key]: changed }), { ok: true });
        assert.equal(levelOf(s), 'custom');
        assert.equal(levelOf(await store(file)), 'custom', 'and after a restart');
        for (const other of PACE_KEYS) if (other !== key) assert.equal(s.get(other), row.values[other], `${other} stays`);
        // Put back, it is the level again: nothing was remembered.
        await s.update({ [key]: row.values[key] });
        assert.equal(levelOf(s), id);
      });
    }
  }

  it('lands an existing customised file on Custom and changes nothing it holds', async () => {
    const custom = { maxBackground: 9, busyLoadPercent: 70, minFreeMemoryPercent: 25, heavyRunSlots: 3, port: 5001, operatorName: 'Ada' };
    const file = fileOf(custom);
    const before = readFileSync(file, 'utf8');
    const s = await store(file);
    assert.equal(levelOf(s), 'custom');
    assert.equal(readFileSync(file, 'utf8'), before, 'reading does not write');
    for (const key of ['maxBackground', 'busyLoadPercent', 'minFreeMemoryPercent', 'heavyRunSlots'] as const) assert.equal(s.get(key), custom[key], key);
    assert.equal(s.get('workerSubagents'), 0);
    assert.deepEqual(s.report().problems, []);
    // Choosing Custom keeps the file as it is too.
    assert.deepEqual(await s.applyPace('custom'), { ok: true });
    assert.equal(readFileSync(file, 'utf8'), before);
    // A file with only one customised knob is Custom as well (the one the user raised before).
    assert.equal(levelOf(await store(fileOf({ maxBackground: 12 }))), 'custom');
    assert.equal(levelOf(await store(fileOf({ busyLoadPercent: 100 }))), 'custom');
  });

  it('keeps the detailed values when a level is followed by Custom, and takes the level back from the values alone', async () => {
    const file = fileOf();
    const s = await store(file);
    await s.applyPace('full');
    const fullValues = Object.fromEntries(PACE_KEYS.map((key) => [key, s.get(key)]));
    const text = readFileSync(file, 'utf8');
    assert.deepEqual(await s.applyPace('custom'), { ok: true });
    assert.equal(readFileSync(file, 'utf8'), text, 'nothing written');
    assert.deepEqual(Object.fromEntries(PACE_KEYS.map((key) => [key, s.get(key)])), fullValues);
    // The page then lets the user change one value: Custom, with every other value of Full speed still there.
    await s.update({ busyLoadPercent: 95 });
    assert.equal(levelOf(s), 'custom');
    assert.equal(s.get('maxBackground'), fullValues.maxBackground);
    assert.equal(s.get('heavyRunSlots'), fullValues.heavyRunSlots);
  });

  it('refuses a level that does not exist and writes nothing', async () => {
    const file = fileOf();
    const s = await store(file);
    for (const id of ['', 'turbo', 'Light', '__proto__']) {
      const result = await s.applyPace(id);
      assert.equal(result.ok, false, id);
      assert.equal(!result.ok && result.code, 'invalid');
    }
    assert.ok(!existsSync(file), 'no file was made');
    assert.equal(levelOf(s), 'balanced');
  });

  it('sets all the knobs in one write', async () => {
    const file = fileOf({ operatorName: 'Ada' });
    const s = await store(file);
    // Two levels at once, so the last write wins whole: never a mix of two rows.
    const results = await Promise.all([s.applyPace('light'), s.applyPace('full')]);
    assert.deepEqual(results, [{ ok: true }, { ok: true }]);
    assert.equal(levelOf(s), 'full');
    assert.equal(levelOf(await store(file)), 'full');
    assert.equal(stored(file).operatorName, 'Ada', 'the other settings stay');
  });
});

describe('what the page is told after a pick', () => {
  it('names the level, and for Custom says what the values read as, since a level cannot be chosen that way', async () => {
    const balanced = (await store(fileOf())).report().workPace;
    assert.equal(paceMessage('light', paceView({ ...paceLevels(MAC)[0]!.values }, MAC)), 'Work pace: Light.');
    assert.equal(paceMessage('balanced', balanced), 'Work pace: Balanced.');
    assert.equal(paceMessage('custom', balanced), 'The values below are Balanced, so that is what it reads as. Change one of them and it reads as Custom.');
    const custom = (await store(fileOf({ maxBackground: 9 }))).report().workPace;
    assert.equal(paceMessage('custom', custom), 'Custom: the values below are your own. Change them there.');
  });
});

describe('no driven knob can be held by the environment', () => {
  it('has no environment variable on any of the five, so applyPace has no lock to check', async () => {
    // If one of them gets an env entry, applyPace must name it and change nothing before this passes again.
    for (const key of PACE_KEYS) assert.equal((SETTINGS[key] as { env?: string }).env, undefined, key);
    const s = await store(fileOf(), { BULBBOARD_MAX_BACKGROUND: '9', BULBBOARD_HEAVY_RUN_SLOTS: '4', BULBBOARD_WORKER_SUBAGENTS: '3' });
    assert.deepEqual(PACE_KEYS.map((key) => s.report().sources[key]), PACE_KEYS.map(() => 'default'), 'such a variable is not read');
    assert.deepEqual(await s.applyPace('light'), { ok: true });
    assert.equal(levelOf(s), 'light');
  });
});

/** A Mac of 10 cores and 24 GB that is 30% busy with half its memory free, read just now. */
const READING: MachineReading = {
  at: 1_800_000_000_000,
  cores: 10,
  load: 3,
  cpuBusyPercent: 30,
  memory: { totalBytes: 24 * GIB, freePercent: 50, pressure: 'normal' },
  heavy: [],
};

describe('what a level changes where the knobs are read', () => {
  const admitted = (s: SettingsStore) =>
    assess(READING, { busyLoadPercent: s.get('busyLoadPercent'), minFreeMemoryPercent: s.get('minFreeMemoryPercent') }, s.get('maxBackground'), READING.at).allowed;

  it('admits fewer sessions on Light and more on Full speed, for the same Mac reading (capacity admission)', async () => {
    const got: Record<string, number> = {};
    for (const id of IDS) {
      const s = await store(fileOf());
      await s.applyPace(id);
      got[id] = admitted(s);
    }
    // Light: busy line 60% = 6 cores, 3 busy, 1 session; Balanced: 8.5 cores, 2 sessions; Full speed: 10 cores, 3 sessions.
    assert.deepEqual(got, { light: 1, balanced: 2, full: 3 });
  });

  it('still holds new sessions back under memory pressure at Full speed, and on a busy CPU', async () => {
    const s = await store(fileOf());
    await s.applyPace('full');
    const policy = { busyLoadPercent: s.get('busyLoadPercent'), minFreeMemoryPercent: s.get('minFreeMemoryPercent') };
    for (const pressure of ['warn', 'critical'] as const) {
      const room = assess({ ...READING, memory: { ...READING.memory, pressure } }, policy, s.get('maxBackground'), READING.at);
      assert.equal(room.allowed, 0, `${pressure}: nothing starts`);
      assert.match(room.limitedBy ?? '', /memory pressure/);
    }
    // Memory below even the 5% Full speed keeps free, and every core busy: nothing starts either.
    assert.equal(assess({ ...READING, memory: { ...READING.memory, freePercent: 4 } }, policy, s.get('maxBackground'), READING.at).allowed, 0);
    assert.equal(assess({ ...READING, cpuBusyPercent: 100 }, policy, s.get('maxBackground'), READING.at).allowed, 0);
  });

  it('writes the Subagents per worker number into the worker and the read-only brief, for new sessions', async () => {
    const lines: Record<string, string> = {};
    for (const id of IDS) {
      const s = await store(fileOf());
      await s.applyPace(id);
      const options = { subagents: s.get('workerSubagents') };
      const worker = builtInBrief('Ada', undefined, options);
      const readOnly = readOnlyBrief('Ada', undefined, options);
      if (id === 'light') {
        for (const text of [worker, readOnly]) assert.match(text.replace(/\s+/g, ' '), /- Run at most 1 subagent at a time; subagents use plan usage like any session\./);
      } else {
        for (const text of [worker, readOnly]) assert.doesNotMatch(text, /subagent/, `${id} says nothing`);
      }
      lines[id] = worker;
    }
    // Balanced and Full speed leave the brief as it was before the knob existed.
    assert.equal(lines.balanced, builtInBrief('Ada'));
    assert.equal(lines.full, builtInBrief('Ada'));
    assert.equal(SETTINGS.workerSubagents.apply, 'new-sessions');
    // The number is the setting's own: a custom 4 is worded as 4, and 0 says nothing.
    assert.match(builtInBrief('Ada', undefined, { subagents: 4 }), /Run at most 4 subagents at a time/);
    assert.doesNotMatch(builtInBrief('Ada', undefined, { subagents: 0 }), /subagent/);
    // The report form still asks for the same repeats at every level: the pace does not drive them.
    for (const text of [builtInBrief('Ada', undefined, { subagents: 1 }), builtInBrief('Ada')]) assert.match(text, /3 times in a row and 3 times in parallel/);
  });

  it("writes the Trunks number into the orchestrator's instructions, and keeps the milestone gate at one seat", async () => {
    for (const id of IDS) {
      const s = await store(fileOf());
      await s.applyPace(id);
      const text = instructions({ operator: 'Ada', roots: ['/code'], findingsDir: '/f', maxBackground: s.get('maxBackground'), cli: 'bulbboard', deliveryFlow: 'pull-request' });
      assert.match(text, new RegExp(`At most ${s.get('maxBackground')} workers run at once`), id);
      assert.match(text, /always run `bulbboard review <branch> --repo <repo> --task <id>` \(one seat: the work against its task and\s+acceptance criteria\)/, `${id}: the milestone gate is one seat`);
    }
  });

  it('keeps one seat for a review against a task at every level, whatever the Reviewers setting holds', async () => {
    for (const id of IDS) {
      for (const seats of [1, 6, 10]) {
        const file = fileOf({ reviewSeats: seats });
        const s = await store(file);
        await s.applyPace(id);
        const defaults = {
          seats: s.get('reviewSeats'),
          preset: s.get('reviewPreset'),
          depth: s.get('reviewDepth'),
          model: s.get('reviewModel'),
          mergeModel: s.get('reviewMergeModel'),
          context: s.get('reviewContext'),
          lang: 'en',
        };
        const parsed = reviewRequest({ repo: '/code/app', ref: 'feature', task: 't1' }, defaults);
        assert.ok('request' in parsed, JSON.stringify(parsed));
        assert.equal(parsed.request.roles?.length, 1, `${id}, Reviewers ${seats}: one role`);
        assert.equal(parsed.request.seats, null, 'no seat count to widen it');
        assert.equal(s.get('reviewSeats'), seats, 'a level does not drive the Reviewers');
      }
    }
  });

  it('leaves the review make-up and the model and effort alone', async () => {
    const file = fileOf({ reviewSeats: 4, reviewDepth: 'high', reviewModel: 'opus', defaultModel: 'sonnet', defaultEffort: 'medium' });
    const s = await store(file);
    for (const id of IDS) {
      await s.applyPace(id);
      assert.deepEqual([s.get('reviewSeats'), s.get('reviewDepth'), s.get('reviewModel'), s.get('defaultModel'), s.get('defaultEffort')], [4, 'high', 'opus', 'sonnet', 'medium'], id);
    }
    assert.ok(!PACE_KEYS.some((key) => /review|model|effort/i.test(key)));
  });
});

describe('the heavy-run slots a level sets', { skip: lockOpenFlags() === null && 'heavy-run locks files on macOS only' }, () => {
  /** Slot-taking as heavy-run does it, with the settings read at each try from the store and nothing waiting for real. */
  function deps(dir: string, s: SettingsStore, waited: string[]): QueueDeps {
    // The session lives for the first look, so a run that finds no slot says it waits; at the second it is gone.
    let looks = 0;
    return {
      dir,
      uid: process.getuid?.() ?? -1,
      flags: lockOpenFlags()!,
      limits: async () => ({ slots: s.get('heavyRunSlots'), adaptToMac: false, minFreeMemoryPercent: s.get('minFreeMemoryPercent') }),
      memory: async () => ({ freePercent: 80, pressure: 'normal' }),
      sessionGone: async () => (looks++ === 0 ? null : 'the test ends the wait'),
      now: () => 1_800_000_000_000,
      wait: async () => {},
      note: (line) => void waited.push(line),
    };
  }

  for (const id of IDS) {
    it(`${id}: as many commands run at once as the level has slots, and the release gate takes every one`, async (t) => {
      const s = await store(fileOf());
      await s.applyPace(id);
      const slots = paceLevels(MAC).find((l) => l.id === id)!.values.heavyRunSlots;
      assert.equal(s.get('heavyRunSlots'), slots);
      const dir = path.join(scratch(t, 'pace-heavy'), 'heavy-run');
      slotFolder(dir, process.getuid?.() ?? -1);
      const waited: string[] = [];
      const d = deps(dir, s, waited);

      const taken = [];
      for (let n = 1; n <= slots; n++) {
        const one = await takeSlot(d);
        assert.ok(one.ok, `slot ${n} of ${slots}`);
        taken.push(one.held);
      }
      assert.deepEqual(taken.flatMap((h) => h.slots).sort((a, b) => a - b), Array.from({ length: slots }, (_, i) => i + 1));
      const extra = await takeSlot(d);
      assert.deepEqual(extra, { ok: false, why: 'the test ends the wait' }, 'one more waits, and here gives up');
      assert.match(waited.join('\n'), slots === 1 ? /the one slot is in use/ : new RegExp(`all ${slots} slots are in use`));
      for (const h of taken) h.release();

      // The release gate: --exclusive holds exclusive.lock and every slot the level has.
      const gate = await takeAll(d);
      assert.ok(gate.ok);
      assert.equal(gate.held.exclusive, true);
      assert.deepEqual(gate.held.slots, Array.from({ length: slots }, (_, i) => i + 1), 'every slot');
      gate.held.release();
    });
  }

  it('takes every slot at the lowest values a Custom setting allows too', async (t) => {
    const s = await store(fileOf({ heavyRunSlots: 1, maxBackground: 1, busyLoadPercent: 25, minFreeMemoryPercent: 60 }));
    assert.equal(levelOf(s), 'custom');
    const dir = path.join(scratch(t, 'pace-heavy'), 'heavy-run');
    slotFolder(dir, process.getuid?.() ?? -1);
    const gate = await takeAll(deps(dir, s, []));
    assert.ok(gate.ok);
    assert.deepEqual(gate.held.slots, [1]);
    gate.held.release();
  });
});

describe('every driven knob is a setting of the Limits group', () => {
  it('lists the five knobs, in the group the page puts Work pace at the top of', () => {
    for (const key of PACE_KEYS as readonly SettingKey[]) assert.equal(SETTINGS[key].group, 'limits', key);
    assert.deepEqual([...PACE_KEYS].sort(), ['busyLoadPercent', 'heavyRunSlots', 'maxBackground', 'minFreeMemoryPercent', 'workerSubagents']);
  });
});
