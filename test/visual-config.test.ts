// npm run test:visual on a Mac in use (playwright.config.ts, test/visual/calm.ts). A full run with WebKit
// once took the WindowServer down and logged the person out, so outside CI WebKit runs only for the one spec
// PW_WEBKIT names, one browser at a time. And a run waits for a calm Mac before any browser starts, since
// under a load of 36-50 the suite failed without a change in the page.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import config, { projects, webkitSpec } from '../playwright.config.ts';
import { isPageFile } from '../scripts/test-diff.ts';
import { CSS_AREAS, FULL_RUN_ONLY, GLOBAL, NO_VISUAL, SPEC_FILES, STYLES, changedRanges, main, representativeGrep, representatives, sectionsOf, selectVisual, specsIn } from '../scripts/visual-select.ts';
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
    // The full run is waited for by a tag: its limits hold on a slow runner (the old 20 minutes cancelled visual shards, and
    // Playwright's 15 minutes the page tests), Playwright's own limit sits under the job's, and the gate's limits stay short.
    const minutes = (text: string, key: RegExp) => Number(key.exec(text)?.[1]);
    const pageJob = minutes(pages, /^    timeout-minutes: (\d+)$/m);
    assert.ok(pageJob >= 40 && minutes(pages, /E2E_TIMEOUT_MINUTES: (\d+)/) < pageJob && minutes(pages, /E2E_TIMEOUT_MINUTES: (\d+)/) >= 30, `page shards: ${pageJob}`);
    assert.ok(minutes(job('visual-shard'), /^    timeout-minutes: (\d+)$/m) >= 45, 'visual shards: 45 minutes or more');
    assert.match(job('unit'), /timeout-minutes: \$\{\{ \(github\.event_name == 'pull_request' \|\| github\.event_name == 'merge_group'\) && 15 \|\| 30 \}\}/, 'unit tests: 15 in the gate, 30 in the full run');
    assert.deepEqual(['pages-diff', 'visual-pr'].map((id) => minutes(job(id), /^    timeout-minutes: (\d+)$/m)), [30, 20], 'the gate keeps its limits');
    // Linux Playwright jobs run in Playwright's official image, tagged with the installed @playwright/test, and install no browser (the apt step for node-pty's build is checked in contributor-docs.test.ts).
    const playwrightVersion = (JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as { devDependencies: Record<string, string> }).devDependencies['@playwright/test'];
    const linuxPlaywrightJobs = [...ci.matchAll(/^  ([\w-]+):\n/gm)].map((m) => m[1]!).filter((id) => /runs-on: ubuntu/.test(job(id)) && /playwright|test:e2e|test-diff\.ts[^\n]*--only e2e/.test(job(id)));
    assert.deepEqual(linuxPlaywrightJobs, ['pages-diff'], 'the Linux jobs that drive a browser');
    for (const id of linuxPlaywrightJobs) {
      assert.match(job(id), new RegExp(`^    container:\\n      image: mcr\\.microsoft\\.com/playwright:v${playwrightVersion!.replaceAll('.', '\\.')}-\\w+$`, 'm'), `${id}: the image has the version of @playwright/test`);
      assert.doesNotMatch(job(id), /^\s+(- )?(run:.*)?npx playwright install/m, `${id}: installs no browser`);
    }
    const wrong = notOnce('test/e2e/playwright.config.ts', runs, shardsOf(pages), tmp);
    assert.deepEqual(wrong.slice(0, 5), [], `every page test runs once: ${wrong.length} wrong`);
  });

  it("runs every Chromium visual test of the whole suite in exactly one of the pull request gate's shards, and the representative set too", (t) => {
    const tmp = scratch(t, 'visual-pr-shards');
    const gate = job('visual-pr');
    const runs = [...gate.matchAll(/^\s+- run: npm run test:visual -- (.*)$/gm)].map((m) => m[1]!);
    assert.equal(runs.length, 1);
    assert.match(runs[0]!, /^--no-deps --project chromium --pass-with-no-tests --shard=\$\{\{ matrix\.shard \}\}\/\$\{\{ strategy\.job-total \}\} \$\{GREP:\+--grep "\$GREP"\} \$SPECS$/);
    const shards = shardsOf(gate);
    // The run of the whole suite, GREP and SPECS empty.
    const wrong = notOnce('playwright.config.ts', [runs[0]!.replace('${GREP:+--grep "$GREP"}', '')], shards, tmp, ['--project', 'chromium']);
    assert.deepEqual(wrong.slice(0, 5), [], `every Chromium test runs once: ${wrong.length} wrong`);
    // The run of the representative set (and a spec in full): the shards share the grep's tests without losing or doubling one.
    const grep = representativeGrep(listed('playwright.config.ts', ['--project', 'chromium'], tmp), ['team.spec.ts']);
    const args = ['--project', 'chromium', '--grep', grep];
    const want = count(listed('playwright.config.ts', args, tmp));
    const got = count(shards.flatMap((n) => listed('playwright.config.ts', [...args, `--shard=${n}/${shards.length}`], tmp)));
    assert.deepEqual([...got], [...want], 'the shards of a representative run hold each of its tests once');
    // One test of each spec but the CPU budget, and every test of the spec named in full.
    const perSpec = new Map<string, number>();
    for (const line of want.keys()) perSpec.set(/› (\S+\.spec\.ts):/.exec(line)![1]!, (perSpec.get(/› (\S+\.spec\.ts):/.exec(line)![1]!) ?? 0) + (want.get(line) ?? 0));
    assert.equal(perSpec.get('team.spec.ts'), 6, 'a spec named in full runs all its tests');
    assert.deepEqual([...perSpec].filter(([spec, n]) => spec !== 'team.spec.ts' && n !== 1), [], 'one test of each other spec');
    assert.deepEqual(specsIn(ROOT).filter((s) => s !== FULL_RUN_ONLY && !perSpec.has(s)), [], 'every spec has its test');
  });
});

describe('the visual specs a pull request runs (scripts/visual-select.ts)', () => {
  const css = readFileSync(path.join(ROOT, STYLES), 'utf8');
  /** The first line of the section of public/styles.css whose title matches `title`. */
  const sectionLine = (title: RegExp) => sectionsOf(css).find((s) => title.test(s.title))!.line;

  it('has a place for every spec, page file and CSS section: a spec in the table, a page file in a spec or global, a section in an area', () => {
    assert.deepEqual(Object.keys(SPEC_FILES).sort(), specsIn(ROOT), 'every spec is in SPEC_FILES, and every entry is a spec');
    const listedFiles = new Set(Object.values(SPEC_FILES).flat());
    const missing = [...listedFiles].filter((f) => !existsSync(path.join(ROOT, f)));
    assert.deepEqual(missing, [], 'a page file the table lists is there');
    const pageFiles = readdirSync(path.join(ROOT, 'public')).map((n) => `public/${n}`).filter(isPageFile);
    const homeless = pageFiles.filter((f) => !listedFiles.has(f) && !NO_VISUAL.includes(f) && !GLOBAL.some((re) => re.test(f)) && f !== STYLES);
    assert.deepEqual(homeless, [], 'every page file runs some spec, the representative set, or none on purpose');
    // Every section of the stylesheet has a rule of its own, and every rule is of a section there is.
    const titles = sectionsOf(css).map((s) => s.title);
    assert.ok(titles.length > 40, `the sections are found: ${titles.length}`);
    assert.deepEqual(titles.filter((title) => !CSS_AREAS.some(([re]) => re.test(title))), [], 'every section of styles.css has an area in CSS_AREAS');
    assert.deepEqual(CSS_AREAS.filter(([re]) => !titles.some((title) => re.test(title))).map(([re]) => String(re)), [], 'every area is of a section that exists');
    const specs = new Set(specsIn(ROOT));
    assert.deepEqual(CSS_AREAS.flatMap(([, area]) => (Array.isArray(area) ? area : [])).filter((s) => !specs.has(s)), [], 'an area names specs that exist');
    // Rules that overlap would let the first one hide the second: a title is matched by exactly one.
    assert.deepEqual(titles.filter((title) => CSS_AREAS.filter(([re]) => re.test(title)).length !== 1), [], 'each section is in one area');
    assert.ok(SPEC_FILES[FULL_RUN_ONLY]);
  });

  it('picks the specs of the area a change touches and no other: by section of the CSS, by page file, by import', () => {
    const exchange = sectionLine(/^the exchange/);
    const agents = sectionLine(/^Agents section/);
    const palette = sectionLine(/^the ⌘K palette/);
    const cases: Array<{ name: string; changed: string[]; lines?: Array<[number, number]>; mode: string; specs?: string[] }> = [
      // The CSS, by the section the changed lines are in.
      { name: 'a line inside one section: the specs of its area', changed: ['public/styles.css'], lines: [[exchange + 5, exchange + 9]], mode: 'some', specs: ['behaviour.spec.ts', 'exchange-lamp.spec.ts', 'status.spec.ts'] },
      { name: 'a line in a section of one spec', changed: ['public/styles.css'], lines: [[agents + 3, agents + 3]], mode: 'some', specs: ['agents.spec.ts'] },
      { name: 'two sections: both areas', changed: ['public/styles.css'], lines: [[agents + 1, agents + 1], [palette + 2, palette + 4]], mode: 'some', specs: ['agents.spec.ts', 'palette.spec.ts'] },
      { name: 'a range across a section header: both sections', changed: ['public/styles.css'], lines: [[agents - 1, palette]], mode: 'some' },
      { name: 'the rules before the first section', changed: ['public/styles.css'], lines: [[10, 12]], mode: 'representative', specs: [] },
      { name: 'a section every area draws (controls)', changed: ['public/styles.css'], lines: [[sectionLine(/^controls$/) + 2, sectionLine(/^controls$/) + 2]], mode: 'representative' },
      { name: 'the demo build section: no spec shows it', changed: ['public/styles.css'], lines: [[sectionLine(/^demo build only/) + 1, sectionLine(/^demo build only/) + 1]], mode: 'none' },
      { name: 'CSS whose lines are not known', changed: ['public/styles.css'], mode: 'representative' },
      { name: 'the palette', changed: ['public/palette.css'], mode: 'representative', specs: [] },
      // Page files.
      { name: 'a page file with a spec of its own: that spec alone', changed: ['public/team.js'], mode: 'some', specs: ['team.spec.ts'] },
      { name: 'a page file shared by areas: each area', changed: ['public/health.js'], mode: 'some', specs: ['queue-edit.spec.ts', 'trust.spec.ts'] },
      { name: "the CPU budget is the full run's, not the gate's", changed: ['public/status.js'], mode: 'some', specs: ['behaviour.spec.ts', 'status.spec.ts'] },
      { name: 'the page shell', changed: ['public/app.js'], mode: 'representative', specs: [] },
      { name: 'the page shell, with a spec beside it: that spec in full, the rest represented', changed: ['public/team.js', 'public/index.html'], mode: 'representative', specs: ['team.spec.ts'] },
      { name: 'a page file no spec lists (a new one)', changed: ['public/brand-new.js'], mode: 'representative' },
      { name: 'the demo build: no spec shows it', changed: ['public/demo.js'], mode: 'none' },
      { name: 'a type file of the page', changed: ['public/review-cost.d.ts'], mode: 'none' },
      { name: 'the Playwright config', changed: ['playwright.config.ts'], mode: 'representative' },
      { name: 'the Playwright version', changed: ['package-lock.json'], mode: 'representative' },
      { name: 'a screenshot', changed: ['test/visual/__screenshots__/darwin/chromium/states-a.png'], mode: 'representative' },
      // The import graph: through the visual tests' files to source files, and no further.
      { name: 'an engine-only source file: no visual spec', changed: ['src/launch.ts'], mode: 'none' },
      { name: 'a source file the fixtures import: every spec reaches it', changed: ['src/state.ts'], mode: 'representative', specs: [] },
      { name: 'a source file one spec imports', changed: ['src/mods.ts'], mode: 'some', specs: ['behaviour.spec.ts'] },
      { name: 'the visual harness', changed: ['test/visual/harness.ts'], mode: 'representative' },
      { name: 'a spec: itself', changed: ['test/visual/team.spec.ts'], mode: 'some', specs: ['team.spec.ts'] },
      { name: 'docs, a unit test, a script, a page test', changed: ['docs/testing.md', 'test/team.test.ts', 'scripts/test.ts', 'test/e2e/team.spec.ts'], mode: 'none' },
      { name: 'nothing', changed: [], mode: 'none' },
    ];
    for (const c of cases) {
      const got = selectVisual(ROOT, c.changed, () => c.lines ?? null);
      assert.equal(got.mode, c.mode, `${c.name}: ${got.why.join('; ')}`);
      if (c.specs) assert.deepEqual(got.specs, c.specs, c.name);
      if (c.mode === 'none') assert.deepEqual(got.specs, [], c.name);
      assert.ok(!got.specs.includes(FULL_RUN_ONLY), `${c.name}: the CPU budget is not among the specs of the gate`);
    }
  });

  it('reads the changed lines of a file from git: an edit, an addition, a deletion, the working tree', () => {
    const repo = mkdtempSync(path.join(tmpdir(), 'bulbboard-visual-lines-'));
    try {
      const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { stdio: 'pipe' });
      const lines = (n: number, edit = new Map<number, string>()) => Array.from({ length: n }, (_, i) => edit.get(i + 1) ?? `line ${i + 1}`).join('\n') + '\n';
      git('init', '-q', '-b', 'main');
      writeFileSync(path.join(repo, 'a.css'), lines(20));
      git('add', '.');
      git('commit', '-q', '-m', 'base');
      git('checkout', '-q', '-b', 'work');
      // Line 3 edited, two lines added after line 9, original line 15 removed (it sat after new line 16).
      const edited = lines(20).split('\n');
      edited[2] = 'three';
      edited.splice(9, 0, 'new a', 'new b');
      edited.splice(16, 1);
      writeFileSync(path.join(repo, 'a.css'), edited.join('\n'));
      git('commit', '-q', '-am', 'edit');
      assert.deepEqual(changedRanges(repo, 'main', 'a.css'), [[3, 3], [10, 11], [16, 17]]);
      // A change in the working tree counts too.
      writeFileSync(path.join(repo, 'a.css'), `top\n${edited.join('\n')}`);
      assert.ok(changedRanges(repo, 'main', 'a.css').some(([from]) => from === 1));
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it('picks one test of each spec, the widest width in the dark theme first, and none of the CPU budget', () => {
    const line = (file: string, ...titles: string[]) => `  [chromium] › ${file}:10:3 › ${titles.join(' › ')}`;
    const listing = [
      line('a.spec.ts', 'phone (320 px), light'),
      line('a.spec.ts', 'desktop (1440 px), light'),
      line('a.spec.ts', 'phone (320 px), dark'),
      line('a.spec.ts', 'desktop (1440 px), dark'),
      line('b.spec.ts', 'phone (320 px), light'),
      line('b.spec.ts', 'phone (320 px), dark'),
      line('c.spec.ts', 'phone (320 px), light'),
      line(FULL_RUN_ONLY, 'desktop (1440 px), dark'),
    ];
    assert.deepEqual(representatives(listing), [
      { file: 'a.spec.ts', titles: ['desktop (1440 px), dark'] },
      { file: 'b.spec.ts', titles: ['phone (320 px), dark'] },
      { file: 'c.spec.ts', titles: ['phone (320 px), light'] },
    ]);
    const grep = new RegExp(representativeGrep(listing, ['c.spec.ts']));
    assert.ok(grep.test('a.spec.ts desktop (1440 px), dark') && !grep.test('a.spec.ts desktop (1440 px), light') && !grep.test('a.spec.ts phone (320 px), dark'));
    assert.ok(grep.test('b.spec.ts phone (320 px), dark') && !grep.test('xb.spec.ts phone (320 px), dark'), 'a file name is not the end of a longer one');
    assert.ok(grep.test('c.spec.ts anything at all'), 'a spec named in full runs every test');
    assert.ok(!grep.test(`${FULL_RUN_ONLY} desktop (1440 px), dark`));
  });

  it('writes the mode and the spec files for the next step of the job, and the grep of the representative set', (t) => {
    const out = path.join(scratch(t, 'visual-select'), 'step-output');
    const printed: string[] = [];
    const run = (argv: string[], changed?: string[], lines?: () => Array<[number, number]> | null) => {
      writeFileSync(out, '');
      const code = main(argv, { GITHUB_OUTPUT: out }, ROOT, (text) => void printed.push(text), changed, lines, () => ['  [chromium] › a.spec.ts:1:1 › desktop (1440 px), dark', '  [chromium] › team.spec.ts:1:1 › desktop (1440 px), dark']);
      return { code, text: readFileSync(out, 'utf8') };
    };
    assert.deepEqual(run(['--base', 'origin/main'], ['public/team.js']), { code: 0, text: 'mode=some\nspecs=test/visual/team.spec.ts\n' });
    assert.deepEqual(run(['--base', 'origin/main'], ['public/palette.css']), { code: 0, text: 'mode=representative\nspecs=\n' });
    assert.deepEqual(run(['--base', 'origin/main'], ['public/palette.css', 'public/team.js']), { code: 0, text: 'mode=representative\nspecs=test/visual/team.spec.ts\n' });
    assert.deepEqual(run(['--base', 'origin/main'], ['docs/testing.md']), { code: 0, text: 'mode=none\nspecs=\n' });
    assert.match(printed.join(''), /# Visual specs for the gate: some \(1 specs in full\)\n#   team\.spec\.ts: public\/team\.js\n/);
    const rep = run(['--grep', '--mode', 'representative', '--specs', 'test/visual/team.spec.ts']);
    assert.equal(rep.code, 0);
    assert.equal(rep.text, `grep=(?:^| )a\\.spec\\.ts.*desktop \\(1440 px\\), dark$|(?:^| )team\\.spec\\.ts\n`);
    assert.deepEqual(run(['--grep', '--mode', 'some', '--specs', 'test/visual/team.spec.ts']), { code: 0, text: 'grep=\n' }, 'a run by file name needs no grep');
    assert.equal(main(['--grep', '--mode', 'all'], {}, ROOT, () => {}), 1, 'a mode is needed');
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
