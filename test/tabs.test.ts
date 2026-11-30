import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { PackageChecker } from '../src/sources/packages.ts';
import { type StateInputs, buildState } from '../src/state.ts';
import { type SavedTab, type TabRecovery, TabStore, reattachTabs } from '../src/tabs.ts';
import { TerminalManager } from '../src/terminals.ts';
import { fakePtys } from './helpers.ts';

const TABS = new URL('../src/tabs.ts', import.meta.url).href;

/** A scratch Bulbboard folder: tabs.json, its copies, a clock the test moves and the log lines. */
async function scratch() {
  const root = await mkdtemp(path.join(tmpdir(), 'bulbboard-tabs-'));
  const file = path.join(root, 'tabs.json');
  const dir = path.join(root, 'tab-snapshots');
  const clock = { now: Date.parse('2026-11-11T09:00:00.000Z') };
  const lines: string[] = [];
  const store = () => new TabStore({ file, dir, now: () => clock.now, log: (line) => lines.push(line) });
  const copies = async () => (await readdir(dir).catch(() => [] as string[])).filter((name) => name.endsWith('.json')).sort();
  const copyLists = async () => Promise.all((await copies()).map(async (name) => JSON.parse(await readFile(path.join(dir, name), 'utf8')) as SavedTab[]));
  return { root, file, dir, clock, lines, store, copies, copyLists, done: () => rm(root, { recursive: true, force: true }) };
}

const list = (n: number): SavedTab[] => [{ target: `bg${String(n).padStart(6, '0')}`, label: `worker ${n}` }];

describe('TabStore copies', () => {
  it('keeps the ten newest copies and removes the older ones', async () => {
    const s = await scratch();
    try {
      const store = s.store();
      for (let n = 1; n <= 12; n++) {
        await store.save(list(n));
        s.clock.now += 60_000;
      }
      assert.equal((await s.copies()).length, 10);
      assert.deepEqual(
        (await s.copyLists()).map((tabs) => tabs[0]!.label),
        Array.from({ length: 10 }, (_, i) => `worker ${i + 3}`),
        'the two oldest went, oldest first by name',
      );
      assert.deepEqual(JSON.parse(await readFile(s.file, 'utf8')), list(12));
    } finally {
      await s.done();
    }
  });

  it('adds no copy while the list stays the same, also after a restart', async () => {
    const s = await scratch();
    try {
      const store = s.store();
      await store.save(list(1));
      s.clock.now += 60_000;
      await store.save(list(1));
      assert.equal((await s.copies()).length, 1, 'same list, same process');

      s.clock.now += 60_000;
      await s.store().save(list(1));
      assert.equal((await s.copies()).length, 1, 'same list after a restart');

      s.clock.now += 60_000;
      await store.save(list(2));
      assert.equal((await s.copies()).length, 2, 'a changed list gets a copy');
    } finally {
      await s.done();
    }
  });
});

describe('TabStore.load', () => {
  // Cut off half way, not JSON at all, JSON of the wrong shape, and an entry without a label.
  const broken = ['', '[\n  {\n    "target": "bg0000', 'not json', '{"tabs": []}', 'null', '[{"target": "bg000001"}]'];

  for (const text of broken) {
    it(`sets aside a tabs.json that reads ${JSON.stringify(text.slice(0, 20))} and restores the newest readable copy`, async () => {
      const s = await scratch();
      try {
        const store = s.store();
        await store.save(list(1));
        s.clock.now += 60_000;
        await store.save(list(2));
        const savedAt = s.clock.now;
        s.clock.now += 3_600_000;
        await writeFile(s.file, text);

        const loaded = await s.store().load();
        assert.deepEqual(loaded.tabs, list(2));
        assert.equal(loaded.recovered?.savedAt, savedAt, 'from the newest copy');

        const aside = (await readdir(s.root)).filter((name) => /^tabs\.corrupt-.+\.json$/.test(name));
        assert.equal(aside.length, 1, 'set aside, not deleted');
        assert.equal(await readFile(path.join(s.root, aside[0]!), 'utf8'), text, 'unchanged');
        assert.equal(loaded.recovered?.setAside, path.join(s.root, aside[0]!));
        assert.equal(await readFile(s.file, 'utf8').catch(() => null), null, 'no longer read as tabs.json');
        assert.ok(
          s.lines.some((line) => line.includes(aside[0]!) && line.includes(new Date(savedAt).toISOString())),
          `the server log names the file set aside and the copy: ${s.lines.join(' | ')}`,
        );
      } finally {
        await s.done();
      }
    });
  }

  it('passes over a copy that cannot be read either', async () => {
    const s = await scratch();
    try {
      const store = s.store();
      await store.save(list(1));
      const savedAt = s.clock.now;
      s.clock.now += 60_000;
      await store.save(list(2));
      const [, newest] = await s.copies();
      await writeFile(path.join(s.dir, newest!), '[{"tar');
      await writeFile(s.file, '');

      const loaded = await s.store().load();
      assert.deepEqual(loaded.tabs, list(1));
      assert.equal(loaded.recovered?.savedAt, savedAt);
    } finally {
      await s.done();
    }
  });

  it('starts without tabs when tabs.json cannot be read and there is no copy', async () => {
    const s = await scratch();
    try {
      await writeFile(s.file, '[{"target": "bg0');
      const loaded = await s.store().load();
      const aside = (await readdir(s.root)).filter((name) => name.startsWith('tabs.corrupt-'));
      assert.equal(aside.length, 1, 'still set aside');
      assert.deepEqual(loaded, { tabs: [], recovered: { savedAt: null, setAside: path.join(s.root, aside[0]!) } }, 'no copy, and where the file went');
      assert.ok(s.lines.some((line) => /no readable copy/i.test(line)), s.lines.join(' | '));
    } finally {
      await s.done();
    }
  });

  it('starts without tabs and without a word when nothing was ever saved', async () => {
    const s = await scratch();
    try {
      assert.deepEqual(await s.store().load(), { tabs: [], recovered: null });
      assert.deepEqual(s.lines, []);
    } finally {
      await s.done();
    }
  });
});

describe('TabStore.save cut off half way', () => {
  it('leaves tabs.json as it was', async () => {
    const s = await scratch();
    try {
      await s.store().save(list(1));
      const before = await readFile(s.file, 'utf8');
      // A second process saves a list far longer than the file size it may write (ulimit -f 8: 8 KB), so
      // the kernel stops the write part way with EFBIG, as a full disk would.
      const script = path.join(s.root, 'save.mjs');
      await writeFile(
        script,
        `import { TabStore } from ${JSON.stringify(TABS)};\n` +
          `const tabs = Array.from({ length: 400 }, (_, i) => ({ target: 'bg' + i, label: 'x'.repeat(80) }));\n` +
          `await new TabStore({ file: process.argv[2], dir: process.argv[3] }).save(tabs);\n`,
      );
      const failure = await new Promise<string>((resolve) =>
        execFile('/bin/sh', ['-c', 'ulimit -f 8 && exec "$0" "$@"', process.execPath, script, s.file, s.dir], (err, _out, stderr) =>
          resolve(err ? stderr : 'the save went through'),
        ),
      );
      assert.match(failure, /EFBIG/, 'the write was cut off');
      assert.equal(await readFile(s.file, 'utf8'), before);
    } finally {
      await s.done();
    }
  });
});

describe('Calls for you after tabs came from a copy', () => {
  const needs = (tabRecovery: TabRecovery | null) => {
    const snap = <T>(data: T) => ({ data, updatedAt: 1, attemptedAt: 1, error: null, running: false });
    return buildState({
      roots: [],
      repos: snap([]),
      hiddenRepos: [],
      sessions: snap({ sessions: [], skipped: 0 }),
      mcp: snap({ servers: [], unparsed: [] }),
      findings: snap(null),
      tokensSource: snap(null),
      packages: { status: () => null, queue: { running: 0, queued: 0 } } as unknown as PackageChecker,
      orchestratorDir: '/home/dev/.config/bulbboard/orchestrator',
      terminals: [],
      fleet: { maxBackground: 4, busy: false },
      limits: { fiveHour: null, sevenDay: null, readAt: null },
      pause: { paused: false, window: null, usedPercent: null, resetsAt: null, resumed: false },
      settings: { values: { pauseAtFiveHour: 90, pauseAtWeek: 90 }, restartNeeded: [], specs: [] } as unknown as StateInputs['settings'],
      setup: null,
      checkup: null,
      tokens: null,
      guardrails: { file: '', max: 40, items: [] },
      operator: 'Ada',
      tabRecovery,
    } as StateInputs).needsYou;
  };

  const setAside = '/home/dev/.config/bulbboard/tabs.corrupt-2026-11-11T10-01-00-000Z.json';

  it('lists one entry with the time of the copy and the file set aside', () => {
    const recovered = { savedAt: Date.parse('2026-11-11T09:01:00.000Z'), setAside };
    assert.deepEqual(needs(recovered), [{ kind: 'tabs-unreadable', ...recovered, weight: 'blocking' }]);
  });

  it('lists one entry with the file set aside when no copy could stand in', () => {
    assert.deepEqual(needs({ savedAt: null, setAside }), [{ kind: 'tabs-unreadable', savedAt: null, setAside, weight: 'blocking' }]);
  });

  it('lists nothing when tabs.json was read as it is', () => {
    assert.deepEqual(needs(null), []);
  });
});

describe('reattachTabs after a restart', () => {
  const saved: SavedTab[] = [
    { target: 'bg000001', label: 'worker 1' },
    { target: 'bg000002', label: 'worker 2' },
    { target: 'bg000003', label: 'worker 3' },
  ];

  it('logs a tab whose terminal cannot start and still opens the others', () => {
    const ptys = fakePtys();
    const spawn: typeof ptys.spawn = (file, args, options) => {
      if (args.includes('bg000001')) throw new Error('posix_spawnp failed.');
      return ptys.spawn(file, args, options);
    };
    const terminals = new TerminalManager({ spawn, max: () => 5, home: '/h' });
    const lines: string[] = [];
    reattachTabs(saved, () => true, (tab) => terminals.open({ kind: 'attach', ...tab }), (line) => lines.push(line));
    assert.deepEqual(
      terminals.list().map((t) => t.target),
      ['bg000002', 'bg000003'],
    );
    assert.equal(lines.length, 1);
    assert.match(lines[0]!, /worker 1/);
    assert.match(lines[0]!, /posix_spawnp failed/);
  });

  it('logs a tab whose open throws and still opens the others', () => {
    const opened: string[] = [];
    const lines: string[] = [];
    reattachTabs(
      saved,
      (target) => target !== 'bg000003',
      (tab) => {
        if (tab.target === 'bg000001') throw new Error('out of file descriptors');
        opened.push(tab.target);
        return {};
      },
      (line) => lines.push(line),
    );
    assert.deepEqual(opened, ['bg000002'], 'bg000003 no longer runs');
    assert.equal(lines.length, 1);
    assert.match(lines[0]!, /worker 1.*out of file descriptors/);
  });
});
