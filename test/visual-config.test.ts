// npm run test:visual on a Mac in use (playwright.config.ts, test/visual/calm.ts). A full run with WebKit
// once took the WindowServer down and logged the person out, so outside CI WebKit runs only for the one spec
// PW_WEBKIT names, one browser at a time. And a run waits for a calm Mac before any browser starts, since
// under a load of 36-50 the suite failed without a change in the page.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import config, { projects, webkitSpec } from '../playwright.config.ts';
import { isPageFile } from '../scripts/test-diff.ts';
import { FULL_RUN_ONLY, NET, NO_VISUAL, SHARED_LOOK, SPEC_FILES, main, selectVisual, specsIn } from '../scripts/visual-select.ts';
import { scratch } from './helpers.ts';
import { LOOK_EVERY_MS, waitForCalm } from './visual/calm.ts';
import { tabToEveryControl } from './visual/keyboard.ts';

const ROOT = path.join(import.meta.dirname, '..');

/** The config as `npx playwright test` reads it on a Mac (no CI) with `env`: its workers and project names. */
function configWith(env: Record<string, string>): { workers: unknown; projects: string[] } {
  const { CI: _ci, PW_WEBKIT: _webkit, PW_WORKERS: _workers, ...rest } = process.env;
  const script = `const { default: c } = await import(${JSON.stringify(new URL('../playwright.config.ts', import.meta.url).href)});
    console.log(JSON.stringify({ workers: c.workers, projects: c.projects.map((p) => p.name) }));`;
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], { env: { ...rest, ...env }, encoding: 'utf8', timeout: 60_000 });
  return JSON.parse(out.trim().split('\n').pop()!) as { workers: unknown; projects: string[] };
}

const names = (list: ReturnType<typeof projects>) => list.map((p) => `${p.name}${p.testMatch ? ` ${String(p.testMatch)}` : ''}`);

describe('WebKit in the visual tests', () => {
  it('runs only for a spec PW_WEBKIT names, given as a name, a file or a path', () => {
    assert.equal(webkitSpec({}), null);
    assert.equal(webkitSpec({ PW_WEBKIT: '' }), null);
    for (const asked of ['status', 'status.spec.ts', 'test/visual/status.spec.ts']) assert.equal(webkitSpec({ PW_WEBKIT: asked }), 'status.spec.ts', asked);
  });

  it('refuses more than one spec, a pattern, or a spec that is not there', () => {
    for (const asked of ['status,failures', 'st*', 'nothing-like-it']) assert.throws(() => webkitSpec({ PW_WEBKIT: asked }), /PW_WEBKIT names one spec file of test\/visual/, asked);
  });

  it('has no WebKit project without one, only that spec with one, and every spec in CI', () => {
    assert.deepEqual(names(projects(null)), ['chromium', 'chromium-performance performance.spec.ts']);
    assert.deepEqual(names(projects('status.spec.ts')), ['chromium', 'webkit status.spec.ts', 'chromium-performance performance.spec.ts']);
    assert.deepEqual(names(projects('performance.spec.ts')), ['chromium', 'chromium-performance performance.spec.ts', 'webkit-performance performance.spec.ts']);
    assert.deepEqual(names(projects('all')), ['chromium', 'webkit', 'chromium-performance performance.spec.ts', 'webkit-performance performance.spec.ts']);
    // The performance projects wait for the engines that run.
    assert.deepEqual(projects(null)[1]!.dependencies, ['chromium']);
    assert.deepEqual(projects('all')[2]!.dependencies, ['chromium', 'webkit']);
  });

  it('runs WebKit with one browser at a time even when PW_WORKERS asks for three, and has no WebKit without PW_WEBKIT', () => {
    const one = configWith({ PW_WEBKIT: 'status', PW_WORKERS: '3' });
    assert.equal(one.workers, 1);
    assert.ok(one.projects.includes('webkit'), one.projects.join(', '));
    const none = configWith({ PW_WORKERS: '3' });
    assert.equal(none.workers, 3);
    assert.deepEqual(none.projects.filter((name) => name.startsWith('webkit')), []);
  });

  it('waits for a calm Mac and lets Tab in WebKit reach every control before a browser starts (globalSetup)', () => {
    assert.deepEqual(config.globalSetup, ['./test/visual/calm.ts', './test/visual/keyboard.ts']);
    // Keyboard navigation on for Playwright's WebKit alone, and what was there before put back after the run.
    const rows: Array<[before: string | null, after: string]> = [
      [null, 'write 2, remove'],
      ['0', 'write 2, write 0'],
      ['2', 'write 2, write 2'],
    ];
    const wrong = rows.flatMap(([before, want]) => {
      const done: string[] = [];
      const restore = tabToEveryControl({ read: () => before, write: (v) => done.push(`write ${v}`), remove: () => done.push('remove') });
      restore();
      return done.join(', ') === want ? [] : [`${before}: ${done.join(', ')}`];
    });
    assert.deepEqual(wrong, []);
  });
});

describe('the shards of CI (.github/workflows/ci.yml)', () => {
  /** The listing (`playwright test --list`) of a run with `args` in gate mode, as one line per test: "[project] › file:line:col › title". */
  const listed = (config: string, args: string[], tmp: string): string[] => {
    const cli = fileURLToPath(import.meta.resolve('@playwright/test/cli'));
    // Its own temp folder: Playwright leaves a transform cache in it, and a gate run fails on a file left in its own.
    // The list reporter: with CI set the config's HTML reporter would write test-results/visual-report, which runs side by side share.
    const out = execFileSync(process.execPath, [cli, 'test', '--config', config, '--list', '--reporter=list', ...args], { cwd: ROOT, env: { ...process.env, CI: '1', TMPDIR: tmp }, encoding: 'utf8', timeout: 60_000 });
    return out.split('\n').filter((line) => line.startsWith('  ['));
  };
  const count = (lines: string[]) => lines.reduce((m, line) => m.set(line, (m.get(line) ?? 0) + 1), new Map<string, number>());
  const ci = readFileSync(path.join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
  /** The text of one job of ci.yml: from its key to the next job's (or the next section comment). */
  const job = (id: string): string => new RegExp(`^  ${id}:\\n[^]*?(?=^  [\\w-]+:\\n|^  # ----|(?![^]))`, 'm').exec(ci)?.[0] ?? '';
  /** The shard numbers of a job's matrix, 1..N. */
  const shardsOf = (text: string): number[] => {
    const shards = (/^\s+shard: \[([\d, ]+)\]\s*$/m.exec(text)?.[1] ?? '').split(',').map(Number);
    assert.ok(shards.length >= 2 && shards.every((n, i) => n === i + 1), `the shard matrix is 1..N: ${shards}`);
    return shards;
  };
  /** The tests that the shards of `runs` do not list exactly as often as the whole listing does (once). */
  const notOnce = (config: string, runs: string[], shards: number[], tmp: string, whole: string[] = []): string[] => {
    const everything = listed(config, whole, tmp);
    assert.ok(everything.length > 100, 'the whole listing has the tests');
    const inShards = shards.flatMap((n) => runs.flatMap((run) => listed(config, run.replaceAll('${{ matrix.shard }}', String(n)).replaceAll('${{ strategy.job-total }}', String(shards.length)).replaceAll('$SPECS', '').split(' ').filter(Boolean), tmp)));
    const want = count(everything);
    const got = count(inShards);
    return [...new Set([...want.keys(), ...got.keys()])].filter((line) => want.get(line) !== got.get(line)).map((line) => `${line.trim()}: ${got.get(line) ?? 0} times`);
  };

  it('runs every visual project and test in exactly one shard, the performance projects as a run after the rest', (t) => {
    const tmp = scratch(t, 'visual-shards');
    const visual = job('visual-shard');
    const shards = shardsOf(visual);
    const runs = [...visual.matchAll(/^\s+- run: npm run test:visual -- (.*)$/gm)].map((m) => m[1]!);
    assert.equal(runs.length, 2, 'two runs in a shard: the tests, then the performance projects');
    const [tests, performance] = runs as [string, string];
    const projectsOf = (run: string) => [...run.matchAll(/--project (\S+)/g)].map((m) => m[1]!);
    // Dependencies named by the order of the runs, not by Playwright: it cannot split a project and its dependencies.
    for (const run of runs) assert.match(run, /--no-deps /, run);
    assert.deepEqual([...projectsOf(tests), ...projectsOf(performance)].sort(), projects('all').map((p) => p.name).sort(), 'every project of the config is in one of the two runs');
    assert.deepEqual(projectsOf(performance), ['chromium-performance', 'webkit-performance'], 'the performance projects are the second run');
    assert.match(visual, /- run: npm run test:visual -- --no-deps --project chromium-performance[^]*--workers=1[^]*\n\s+if: \$\{\{ !cancelled\(\) \}\}/, 'the second run is alone on the runner, and runs after a failure of the first');
    const wrong = notOnce('playwright.config.ts', runs, shards, tmp);
    assert.deepEqual(wrong.slice(0, 5), [], `every test runs once: ${wrong.length} wrong`);
  });

  it('runs every page test in exactly one shard of the full run', (t) => {
    const tmp = scratch(t, 'page-shards');
    const pages = job('pages');
    const runs = [...pages.matchAll(/^\s+- run: npm run test:e2e -- (.*)$/gm)].map((m) => m[1]!);
    assert.equal(runs.length, 1, 'one run of the page tests in a shard');
    assert.match(runs[0]!, /^--shard=\$\{\{ matrix\.shard \}\}\/\$\{\{ strategy\.job-total \}\}$/);
    const wrong = notOnce('test/e2e/playwright.config.ts', runs, shardsOf(pages), tmp);
    assert.deepEqual(wrong.slice(0, 5), [], `every page test runs once: ${wrong.length} wrong`);
  });

  it("runs every Chromium visual test of the whole suite in exactly one of the pull request gate's shards", (t) => {
    const tmp = scratch(t, 'visual-pr-shards');
    const gate = job('visual-pr');
    const runs = [...gate.matchAll(/^\s+- run: npm run test:visual -- (.*)$/gm)].map((m) => m[1]!);
    assert.equal(runs.length, 1);
    assert.match(runs[0]!, /^--no-deps --project chromium --pass-with-no-tests --shard=\$\{\{ matrix\.shard \}\}\/\$\{\{ strategy\.job-total \}\} \$SPECS$/);
    const wrong = notOnce('playwright.config.ts', runs, shardsOf(gate), tmp, ['--project', 'chromium']);
    assert.deepEqual(wrong.slice(0, 5), [], `every Chromium test runs once: ${wrong.length} wrong`);
  });
});

describe('the visual specs a pull request runs (scripts/visual-select.ts)', () => {
  it('has a place for every spec and every page file: a spec in the table, a page file in a spec, the shared look or the demo', () => {
    assert.deepEqual(Object.keys(SPEC_FILES).sort(), specsIn(ROOT), 'every spec is in SPEC_FILES, and every entry is a spec');
    const listedFiles = new Set(Object.values(SPEC_FILES).flat());
    const missing = [...listedFiles].filter((f) => !existsSync(path.join(ROOT, f)));
    assert.deepEqual(missing, [], 'a page file the table lists is there');
    const pageFiles = readdirSync(path.join(ROOT, 'public')).map((n) => `public/${n}`).filter(isPageFile);
    const homeless = pageFiles.filter((f) => !listedFiles.has(f) && !NO_VISUAL.includes(f) && !SHARED_LOOK.some((re) => re.test(f)));
    assert.deepEqual(homeless, [], 'every page file runs some spec, all of them, or none on purpose');
    assert.ok(SPEC_FILES[NET] && SPEC_FILES[FULL_RUN_ONLY]);
  });

  it('picks the specs of the area a change touches, all of them for the shared look, none for no page or visual file', () => {
    const all = specsIn(ROOT).filter((s) => s !== FULL_RUN_ONLY);
    const cases: Array<{ name: string; changed: string[]; mode: string; specs?: string[] }> = [
      { name: 'a page file with a spec of its own: that spec, and the net of every state', changed: ['public/team.js'], mode: 'some', specs: ['states.spec.ts', 'team.spec.ts'] },
      { name: 'a page file shared by areas: each area', changed: ['public/health.js'], mode: 'some', specs: ['queue-edit.spec.ts', 'states.spec.ts', 'trust.spec.ts'] },
      { name: "the CPU budget is the full run's, not the gate's", changed: ['public/status.js'], mode: 'some', specs: ['behaviour.spec.ts', 'states.spec.ts', 'status.spec.ts'] },
      { name: 'shared CSS', changed: ['public/styles.css'], mode: 'full', specs: all },
      { name: 'the page shell', changed: ['public/app.js'], mode: 'full' },
      { name: 'the page shell, with a spec beside it', changed: ['public/team.js', 'public/index.html'], mode: 'full' },
      { name: 'the Playwright config', changed: ['playwright.config.ts'], mode: 'full' },
      { name: 'the Playwright version', changed: ['package-lock.json'], mode: 'full' },
      { name: 'a screenshot', changed: ['test/visual/__screenshots__/darwin/chromium/states-a.png'], mode: 'full' },
      { name: 'a page file no spec lists (a new one)', changed: ['public/brand-new.js'], mode: 'full' },
      { name: 'the visual harness', changed: ['test/visual/harness.ts'], mode: 'full' },
      { name: 'a source file the fixtures import', changed: ['src/state.ts'], mode: 'full' },
      { name: 'a spec: itself', changed: ['test/visual/team.spec.ts'], mode: 'some', specs: ['team.spec.ts'] },
      { name: 'the demo build: no spec shows it', changed: ['public/demo.js'], mode: 'none' },
      { name: 'a type file of the page', changed: ['public/review-cost.d.ts'], mode: 'none' },
      { name: 'docs, a unit test, a script, a page test', changed: ['docs/testing.md', 'test/team.test.ts', 'scripts/test.ts', 'test/e2e/team.spec.ts'], mode: 'none' },
      { name: 'a source file no visual file imports', changed: ['src/ci-nothing.ts'], mode: 'none' },
      { name: 'nothing', changed: [], mode: 'none' },
    ];
    for (const c of cases) {
      const got = selectVisual(ROOT, c.changed);
      assert.equal(got.mode, c.mode, `${c.name}: ${got.why[0]}`);
      if (c.specs) assert.deepEqual(got.specs, c.specs, c.name);
      if (c.mode === 'none') assert.deepEqual(got.specs, [], c.name);
      assert.ok(!got.specs.includes(FULL_RUN_ONLY), `${c.name}: the CPU budget is not among the specs of the gate`);
    }
  });

  it('writes the mode and the spec files for the next step of the job, none listed for the whole suite', (t) => {
    const out = path.join(scratch(t, 'visual-select'), 'step-output');
    const printed: string[] = [];
    for (const [changed, want] of [
      [['public/team.js'], 'mode=some\nspecs=test/visual/states.spec.ts test/visual/team.spec.ts\n'],
      [['public/styles.css'], 'mode=full\nspecs=\n'],
      [['docs/testing.md'], 'mode=none\nspecs=\n'],
    ] as const) {
      writeFileSync(out, '');
      assert.equal(main(['--base', 'origin/main'], { GITHUB_OUTPUT: out }, ROOT, (text) => void printed.push(text), [...changed]), 0);
      assert.equal(readFileSync(out, 'utf8'), want);
    }
    assert.match(printed.join(''), /# Visual specs for the gate: some \(2\)\n#   states\.spec\.ts: public\/team\.js\n#   team\.spec\.ts: public\/team\.js\n/);
    assert.equal(main([], {}, ROOT, () => {}), 1, 'a base is needed');
  });
});

describe('a visual run on a busy Mac', () => {
  /** A Mac whose load reads `loads` one after the other (the last one stays), on a clock that sleeping moves on. */
  const mac = (loads: number[], waitMs = 60_000) => {
    let t = 0;
    const slept: number[] = [];
    const lines: string[] = [];
    let reads = 0;
    const calm = waitForCalm({
      load: () => loads[Math.min(reads++, loads.length - 1)]!,
      maxLoad: 12,
      waitMs,
      sleep: async (ms) => {
        slept.push(ms);
        t += ms;
      },
      now: () => t,
      log: (line) => void lines.push(line),
    });
    return { calm, slept, lines };
  };

  it('starts at once on a calm Mac', async () => {
    const { calm, slept, lines } = mac([3]);
    await calm;
    assert.deepEqual(slept, []);
    assert.deepEqual(lines, []);
  });

  it('waits, saying so, until the load comes down', async () => {
    const { calm, slept, lines } = mac([40, 40, 40, 30, 8]);
    await calm;
    assert.ok(slept.length >= 1 && slept.every((ms) => ms <= LOOK_EVERY_MS), String(slept));
    assert.match(lines.join('\n'), /load average 40\.0 is above 12; waiting up to 60 s/);
  });

  it('does not start when the load stays high, and says why', async () => {
    const { calm, slept } = mac([45]);
    await assert.rejects(calm, /test:visual did not start: the load average stayed at 45\.0, above 12, for 60 s/);
    assert.equal(slept.reduce((a, b) => a + b, 0), 60_000, 'it waited the whole time first');
  });
});
