// npm run test:diff (scripts/test-diff.ts): picks the test files a change can reach through the import graph,
// and runs them 3 times in a row and 3 times in parallel. Everything runs in a fixture project in a temp folder.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { addedFiles, affectedTests, changedFiles, main, namedAfter, tiersOf } from '../scripts/test-diff.ts';
import { hungPids, manualTimers, running, waitFor } from './helpers.ts';

const write = (root: string, file: string, text: string) => {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), text);
};
const PASSING = `import { it } from 'node:test';\nit('passes', () => {});\n`;

describe('test:diff chooses test files', () => {
  let root = '';
  before(() => {
    root = mkdtempSync(path.join(tmpdir(), 'bulbboard-diff-fixture-'));
    write(root, 'src/leaf.ts', 'export const leaf = 1;\n');
    write(root, 'src/bridge.ts', `import { leaf } from './leaf.ts';\nexport const bridge = leaf;\n`);
    write(root, 'src/server.ts', 'export const server = 1;\n');
    write(root, 'src/other.ts', 'export const other = 1;\n');
    write(root, 'test/deep.test.ts', `import { bridge } from '../src/bridge.ts';\n${PASSING}`);
    write(root, 'test/bridge-extra.test.ts', PASSING);
    write(root, 'test/child.test.ts', `const main = new URL('../src/server.ts', import.meta.url);\n${PASSING}`);
    write(root, 'test/unrelated.test.ts', `import { other } from '../src/other.ts';\n${PASSING}`);
    // Playwright: a spec of test/e2e counts, through its actions file and its name; a screenshot spec does not.
    write(root, 'test/e2e/actions/team.ts', 'export const team = 1;\n');
    write(root, 'test/e2e/team.spec.ts', `import { team } from './actions/team.ts';\n`);
    write(root, 'test/visual/team.spec.ts', `import { team } from '../e2e/actions/team.ts';\n`);
    // What no import reaches: page files the browser loads, a data file read by path, the list of test files.
    write(root, 'test/e2e/opens.spec.ts', `import { it } from 'node:test';\nit('opens the page', () => {});\n`);
    write(root, 'public/board.js', 'export const board = 1;\n');
    write(root, 'public/app.js', 'export const app = 1;\n');
    write(root, 'public/styles.css', 'body {}\n');
    write(root, 'public/types.d.ts', 'export type T = 1;\n');
    write(root, 'test/css-reader.test.ts', `const css = new URL('../public/styles.css', import.meta.url);\n${PASSING}`);
    write(root, 'test/data/allowed-skips.json', '[]\n');
    write(root, 'scripts/test.ts', `import path from 'node:path';\nexport const ALLOWED = path.join('test', 'data', 'allowed-skips.json');\n`);
    write(root, 'test/skips-reader.test.ts', `import { ALLOWED } from '../scripts/test.ts';\n${PASSING}`);
    write(root, 'scripts/browser-tests.ts', 'export const testFiles = () => [];\n');
    write(root, 'test/lists-public.test.ts', `import { readdirSync } from 'node:fs';\nconst pages = readdirSync(new URL('../public/', import.meta.url));\n${PASSING}`);
    write(root, 'test/notes-reader.test.ts', `import { readFileSync } from 'node:fs';\nconst log = readFileSync('CHANGELOG.md');\n${PASSING}`);
    write(root, 'test/lister.test.ts',`import { testFiles } from '../scripts/browser-tests.ts';\n${PASSING}`);
  });
  after(() => rmSync(root, { recursive: true, force: true }));
  const names = (files: string[]) => files.map((f) => path.relative(root, f));

  it('takes a test that imports a changed module, at any depth', () => {
    assert.deepEqual(names(affectedTests(root, ['src/leaf.ts'])), ['test/deep.test.ts']);
  });

  it('takes a test that starts a changed module as a child process, and a changed test itself', () => {
    assert.deepEqual(names(affectedTests(root, ['src/server.ts'])), ['test/child.test.ts']);
    assert.deepEqual(names(affectedTests(root, ['test/unrelated.test.ts'])), ['test/unrelated.test.ts']);
  });

  it('splits them in two tiers: direct importers and tests named after the file run 3+3, the other importers once', () => {
    assert.deepEqual({ tier1: names(tiersOf(root, ['src/leaf.ts']).tier1), tier2: names(tiersOf(root, ['src/leaf.ts']).tier2) }, { tier1: [], tier2: ['test/deep.test.ts'] });
    const bridge = tiersOf(root, ['src/bridge.ts']);
    assert.deepEqual({ tier1: names(bridge.tier1), tier2: names(bridge.tier2) }, { tier1: ['test/bridge-extra.test.ts', 'test/deep.test.ts'], tier2: [] });
    const both = tiersOf(root, ['src/leaf.ts', 'src/server.ts']);
    assert.deepEqual({ tier1: names(both.tier1), tier2: names(both.tier2) }, { tier1: ['test/child.test.ts'], tier2: ['test/deep.test.ts'] });
    assert.ok(namedAfter('test/control-edges.test.ts', 'src/control.ts') && !namedAfter('test/a.test.ts', 'src/main.ts') && !namedAfter('test/main-x.test.ts', 'src/ab.ts'));
    assert.deepEqual(names(tiersOf(root, ['public/team.js']).tier1), ['test/e2e/team.spec.ts', 'test/lists-public.test.ts'], 'the spec named after the page module, and the test that lists public/');
    assert.deepEqual(names(tiersOf(root, ['test/e2e/actions/team.ts']).tier1), ['test/e2e/team.spec.ts'], 'the spec that imports the actions file, not the screenshot spec');
  });

  it('takes what no import reaches: the specs of a page file, a reader of a data file, the tests of the file list', () => {
    const both = ['test/e2e/opens.spec.ts', 'test/e2e/team.spec.ts'];
    const cases: Array<{ name: string; changed: string[]; added?: string[]; tier1: string[]; tier2: string[] }> = [
      // Page files (nothing imports them): every spec once, in tier 2; those that name the file in tier 1.
      // A test that lists public/ is read-all: it is taken for a public file it does not name (lists-public.test.ts names none).
      { name: 'a page module no test or spec names', changed: ['public/board.js'], tier1: ['test/lists-public.test.ts'], tier2: both },
      { name: 'the page script every page loads', changed: ['public/app.js'], tier1: ['test/lists-public.test.ts'], tier2: both },
      { name: 'the stylesheet, read by path by a unit test', changed: ['public/styles.css'], tier1: ['test/css-reader.test.ts', 'test/lists-public.test.ts'], tier2: both },
      { name: 'a page module with a spec of its name', changed: ['public/team.js'], tier1: ['test/e2e/team.spec.ts', 'test/lists-public.test.ts'], tier2: ['test/e2e/opens.spec.ts'] },
      { name: 'a type file the browser never loads', changed: ['public/types.d.ts'], tier1: [], tier2: [] },
      // A data file read by path, in a scripts/ file the test imports.
      { name: 'a data file a test reads through a scripts/ constant', changed: ['test/data/allowed-skips.json'], tier1: ['test/skips-reader.test.ts'], tier2: [] },
      { name: 'CHANGELOG.md, which every branch edits, is not scanned for', changed: ['CHANGELOG.md'], tier1: [], tier2: [] },
      // The set of test files: a deleted or an added test file, not an edited one.
      { name: 'a deleted test file', changed: ['test/gone.test.ts'], tier1: ['test/lister.test.ts'], tier2: [] },
      { name: 'an added test file', changed: ['test/unrelated.test.ts'], added: ['test/unrelated.test.ts'], tier1: ['test/lister.test.ts', 'test/unrelated.test.ts'], tier2: [] },
      { name: 'an edited test file', changed: ['test/unrelated.test.ts'], tier1: ['test/unrelated.test.ts'], tier2: [] },
      // A lone source module pulls neither the page suite nor the readers.
      { name: 'a lone src module', changed: ['src/other.ts'], tier1: ['test/unrelated.test.ts'], tier2: [] },
    ];
    for (const c of cases) {
      const got = tiersOf(root, c.changed, c.added);
      assert.deepEqual({ tier1: names(got.tier1), tier2: names(got.tier2) }, { tier1: c.tier1, tier2: c.tier2 }, c.name);
    }
  });

  it('takes nothing for a file no test reaches, and says so without running', async () => {
    assert.deepEqual(affectedTests(root, ['docs/readme.md']), []);
    let out = '';
    assert.equal(await main([], { root, changed: ['docs/readme.md'], write: (t) => (out += t) }), 0);
    assert.match(out, /No test file is affected: nothing ran/);
  });

  it('reads the changed files from git: commits since the base, the working tree and new files', () => {
    const repo = mkdtempSync(path.join(tmpdir(), 'bulbboard-diff-git-'));
    try {
      const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { stdio: 'pipe' });
      git('init', '-q', '-b', 'main');
      for (const f of ['a.ts', 'b.ts', 'c.ts']) write(repo, f, '1\n');
      git('add', '.');
      git('commit', '-q', '-m', 'base');
      git('checkout', '-q', '-b', 'work');
      write(repo, 'a.ts', '2\n');
      write(repo, 'added.ts', '1\n');
      git('add', '.');
      git('commit', '-q', '-m', 'a');
      write(repo, 'b.ts', '2\n');
      write(repo, 'new.ts', '1\n');
      assert.deepEqual(changedFiles(repo, 'main'), ['a.ts', 'added.ts', 'b.ts', 'new.ts']);
      assert.deepEqual(addedFiles(repo, 'main'), ['added.ts', 'new.ts'], 'new files only: a commit that added one, an untracked one; not an edit');
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});

describe('test:diff runs what it chose 3 times in a row and 3 times in parallel', () => {
  let root = '';
  let logDir = '';
  before(() => {
    root = mkdtempSync(path.join(tmpdir(), 'bulbboard-diff-runs-'));
    logDir = path.join(root, 'logs');
  });
  after(() => rmSync(root, { recursive: true, force: true }));

  it('prints the files it chose and one line per run, and passes when all 6 pass', async () => {
    write(root, 'src/x.ts', 'export const x = 1;\n');
    write(root, 'test/stable.test.ts', `import '../src/x.ts';\n${PASSING}`);
    let out = '';
    assert.equal(await main([], { root, changed: ['src/x.ts'], write: (t) => (out += t) }), 0, out);
    assert.match(out, /1 test files affected: 1 in tier 1[^]*# Tier 1:\n#   test\/stable\.test\.ts/);
    assert.match(out, /# Tier 1 took [\d.]+s/);
    for (const name of ['serial-1', 'serial-2', 'serial-3', 'parallel-1', 'parallel-2', 'parallel-3']) assert.match(out, new RegExp(`^ok   ${name}: 1 passed, 0 failed`, 'm'));
    assert.match(out, /6 of 6 runs passed/);
  });

  it('runs tier 2 once, not 3 and 3, and prints its time', async () => {
    write(root, 'src/y.ts', 'export const y = 1;\n');
    write(root, 'src/z.ts', `import { y } from './y.ts';\nexport const z = y;\n`);
    // Each run of this file leaves a mark: tier 2 must leave exactly one.
    const marks = path.join(root, 'marks.txt');
    write(root, 'test/viaz.test.ts', `import '../src/z.ts';\nimport { appendFileSync } from 'node:fs';\n${PASSING}appendFileSync(${JSON.stringify(marks)}, 'x');\n`);
    let out = '';
    assert.equal(await main([], { root, changed: ['src/y.ts'], write: (t) => (out += t) }), 0, out);
    assert.match(out, /0 in tier 1 \(3 in a row, 3 in parallel\), 1 in tier 2 \(once\)/);
    assert.match(out, /^ok   tier2-once: 1 passed/m);
    assert.doesNotMatch(out, /serial-1|parallel-1/);
    assert.match(out, /# Tier 2 took [\d.]+s/);
    assert.match(out, /1 of 1 runs passed/);
    assert.equal(readFileSync(marks, 'utf8'), 'x', 'tier 2 ran once');
  });

  it('fails when a test fails in one run only (a flaky test), and names that run', async () => {
    // Red in the second run in a row only, green in the others: the shape of a flaky test.
    write(root, 'test/flaky.test.ts', `import { it } from 'node:test';\nimport assert from 'node:assert/strict';\nit('flakes', () => assert.notEqual(process.env.BULBBOARD_DIFF_RUN, 'serial-2'));\n`);
    let out = '';
    assert.equal(await main(['test/flaky.test.ts'], { root, logDir, write: (t) => (out += t) }), 1, out);
    assert.match(out, /^FAIL serial-2: 0 passed, 1 failed/m);
    assert.match(out, /^ok   serial-1: 1 passed/m);
    assert.match(out, /^ok   parallel-3: 1 passed/m);
    assert.match(out, /1 of 6 runs failed/);
    // The log of the failed run is in the folder the test gave, not in the shared temp folder (a gate run fails for what a test leaves there).
    const log = /Full output: (.+\.log)/.exec(out)?.[1] ?? '';
    assert.equal(path.dirname(log), logDir);
    assert.match(readFileSync(log, 'utf8'), /flakes/);
  });

  it('--once runs each chosen file once (tiers merged), --only keeps one group, and a gate run fails a skipped test', async () => {
    // CI's page-test step: node scripts/test-diff.ts --base <ref> --once --only e2e (.github/workflows/ci.yml).
    const marks = path.join(root, 'once-marks.txt');
    write(root, 'src/o.ts', 'export const o = 1;\n');
    write(root, 'test/once.test.ts', `import '../src/o.ts';\nimport { appendFileSync } from 'node:fs';\n${PASSING}appendFileSync(${JSON.stringify(marks)}, 'x');\n`);
    write(root, 'test/e2e/never.spec.ts', `import '../../src/o.ts';\nthrow new Error('a page spec must not run under --only unit');\n`);
    let out = '';
    // The spec imports the changed file too, so it is chosen; --only unit leaves it out.
    assert.equal(await main(['--once', '--only', 'unit'], { root, changed: ['src/o.ts'], logDir, write: (t) => (out += t) }), 0, out);
    assert.match(out, /1 files changed; 1 unit test files affected, each run once\./);
    assert.match(out, /^ok   serial-1: 1 passed/m);
    assert.doesNotMatch(out, /parallel|tier2|never\.spec/);
    assert.equal(readFileSync(marks, 'utf8'), 'x', 'ran once');
    let bad = '';
    assert.equal(await main(['--only', 'nope'], { root, write: (t) => (bad += t) }), 1);
    assert.match(bad, /--only takes one of: unit, e2e/);
    // A skipped test: passes outside a gate run, fails inside one (CI set), as npm test does.
    write(root, 'test/skippy.test.ts', `import { it } from 'node:test';\nit('runs', () => {});\nit.skip('later', () => {});\n`);
    const before = process.env.CI;
    try {
      delete process.env.CI;
      assert.equal(await main(['--once', 'test/skippy.test.ts'], { root, logDir, write: () => {} }), 0);
      process.env.CI = '1';
      let gate = '';
      assert.equal(await main(['--once', 'test/skippy.test.ts'], { root, logDir, write: (t) => (gate += t) }), 1, gate);
      assert.match(gate, /1 skipped: a gate run needs every test to run/);
      // A skip that test/allowed-skips.json allows on this OS passes (a macOS-only page test on Linux), as in npm test; on another OS, or by another name, it does not.
      const listed = [{ name: 'later', os: 'linux', reason: 'later is macOS only' }];
      for (const [os, allowedSkips, passes] of [['linux', listed, true], ['darwin', listed, false], ['linux', [{ ...listed[0]!, name: 'other' }], false]] as const) {
        let out = '';
        assert.equal(await main(['--once', 'test/skippy.test.ts'], { root, logDir, allowedSkips: [...allowedSkips], os, write: (t) => (out += t) }), passes ? 0 : 1, `${os} ${allowedSkips[0]!.name}: ${out}`);
        assert.equal(/needs every test to run/.test(out), !passes, `${os} ${allowedSkips[0]!.name}`);
      }
    } finally {
      if (before === undefined) delete process.env.CI;
      else process.env.CI = before;
    }
  });

  it('fails a run that lost, cancelled or left todo tests, and names them', async () => {
    const head = `import { it } from 'node:test';\n`;
    const rows: Array<[string, string, number, RegExp[]]> = [
      // Exits 0 in one run only and reports nothing for the tests after it: node counts no failure and no cancelled test, only fewer tests than the other runs.
      ['lost', `${head}it('first', () => {});\nit('exits quietly', () => { if (process.env.BULBBOARD_DIFF_RUN === 'serial-2') { setTimeout(() => process.exit(0), 20); return new Promise(() => {}); } });\nit('last one', () => {});\n`, 1, [/^FAIL serial-2: 1 passed/m, /serial-2 lost 2 tests[^\n]*exits quietly; last one/, /Full output: .+serial-2-\d+\.log/]],
      ['cancelled', `${head}it('fine', () => {});\nit('never settles', { timeout: 200 }, () => new Promise(() => {}));\n`, 6, [/^FAIL serial-1: 1 passed, 0 failed, 1 cancelled/m, /1 cancelled and 0 todo/, /✖ never settles/]],
      ['todo', `${head}it('fine', () => {});\nit.todo('later');\n`, 6, [/^FAIL serial-1: 1 passed, 0 failed, 0 cancelled/m, /0 cancelled and 1 todo/]],
    ];
    for (const [name, source, failed, expected] of rows) {
      write(root, `test/${name}.test.ts`, source);
      let out = '';
      assert.equal(await main([`test/${name}.test.ts`], { root, logDir, write: (t) => (out += t) }), 1, `${name}: ${out}`);
      for (const re of expected) assert.match(out, re, name);
      assert.match(out, new RegExp(`${failed} of 6 runs failed`), name);
    }
    // The logs of such runs are kept in the folder the test gave.
    assert.ok(readdirSync(logDir).some((f) => /serial-2-\d+\.log$/.test(f)));
  });

  it('fails a run in which no test ran', async () => {
    write(root, 'test/empty.test.ts', `import { it } from 'node:test';\nit.skip('later', () => {});\n`);
    let out = '';
    assert.equal(await main(['test/empty.test.ts'], { root, logDir, serial: 1, parallel: 1, write: (t) => (out += t) }), 1, out);
    assert.match(out, /^FAIL serial-1: 0 passed/m);
  });
});

describe('test:diff always adds the checks that read the whole tree', () => {
  let root = '';
  let args = '';
  before(() => {
    root = mkdtempSync(path.join(tmpdir(), 'bulbboard-diff-wide-'));
    args = path.join(root, 'dry-args.txt');
    write(root, 'test/work-traces.test.ts', PASSING);
    write(root, 'test/unrelated.test.ts', `import '../src/other.ts';\n${PASSING}`);
    write(root, 'src/other.ts', 'export const other = 1;\n');
    // Stands in for mutation-check: it only records how it was called, and says what --dry says.
    // With DRY_HANGS=<file> it hangs instead, with a child of its own, and writes both pids to <file>.
    write(
      root,
      'scripts/mutation-check.ts',
      `import { spawn } from 'node:child_process';
import { renameSync, writeFileSync } from 'node:fs';
if (process.env.DRY_HANGS) {
  const g = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1 << 30)'], { stdio: 'ignore' });
  writeFileSync(process.env.DRY_HANGS + '.tmp', process.pid + ' ' + g.pid);
  renameSync(process.env.DRY_HANGS + '.tmp', process.env.DRY_HANGS);
  setInterval(() => {}, 1 << 30);
} else {
  writeFileSync(${JSON.stringify(args)}, process.argv.slice(2).join(' '));
  console.log('7 of 7 mutations apply');
  process.exitCode = process.env.DRY_FAILS ? 1 : 0;
}
`,
    );
  });
  after(() => rmSync(root, { recursive: true, force: true }));

  it('ends a mutation-check --dry that hangs, with its whole process group, past its time limit, and fails the run', async (t) => {
    const pidFile = path.join(root, 'hung-pids');
    const timers = manualTimers();
    process.env.DRY_HANGS = pidFile;
    let out = '';
    try {
      const ran = main([], { root, changed: ['docs/readme.md'], serial: 1, parallel: 1, dryTimer: timers.timer, write: (text) => (out += text) });
      const pids = await hungPids(pidFile);
      t.after(() => {
        for (const pid of [pids.command, pids.child]) if (running(pid)) process.kill(pid, 'SIGKILL');
      });
      await timers.armed(1);
      assert.ok(timers.timers[0]!.ms >= 60_000, 'a limit of minutes, not seconds: a dry run takes a few seconds');
      timers.fire(0);
      // Bounded: a limit that did not end the group would leave test:diff waiting for it for good.
      let code: number | undefined;
      void ran.then((c) => (code = c));
      await waitFor(() => code !== undefined, 'test:diff to end once the dry run is stopped', 20_000);
      assert.equal(code, 1, out);
      await waitFor(() => !running(pids.command) && !running(pids.child), 'the whole group to end');
      assert.match(out, /^FAIL mutation-check --dry: .*time limit/m);
      assert.match(out, /^ok   serial-1: 1 passed/m, 'the tests still ran');
    } finally {
      delete process.env.DRY_HANGS;
    }
  });

  it('runs work-traces (3 in a row, 3 in parallel) and mutation-check --dry for a diff that touches only an unrelated file', async () => {
    assert.deepEqual(tiersOf(root, ['docs/readme.md']), { tier1: [path.join(root, 'test/work-traces.test.ts')], tier2: [] });
    let out = '';
    assert.equal(await main([], { root, changed: ['docs/readme.md'], serial: 1, parallel: 1, write: (t) => (out += t) }), 0, out);
    assert.match(out, /# Tier 1:\n#   test\/work-traces\.test\.ts/);
    assert.match(out, /^ok   serial-1: 1 passed/m);
    assert.match(out, /^ok   mutation-check --dry: 7 of 7 mutations apply/m);
    assert.equal(readFileSync(args, 'utf8'), '--dry --working-tree', 'the mutations are checked against the files as they are now, not the last commit');
    assert.doesNotMatch(out, /No test file is affected/);
  });

  it('fails the run when mutation-check --dry finds a stale mutation, and shows what it said', async () => {
    let out = '';
    process.env.DRY_FAILS = '1';
    try {
      assert.equal(await main([], { root, changed: ['src/other.ts'], serial: 1, parallel: 1, write: (t) => (out += t) }), 1, out);
    } finally {
      delete process.env.DRY_FAILS;
    }
    assert.match(out, /^FAIL mutation-check --dry: 7 of 7 mutations apply/m);
    assert.match(out, /1 of \d+ runs failed/);
  });

  it('adds nothing when nothing changed, or when the files are named by hand', async () => {
    let none = '';
    assert.equal(await main([], { root, changed: [], write: (t) => (none += t) }), 0);
    assert.match(none, /No test file is affected/);
    assert.doesNotMatch(none, /mutation-check --dry|work-traces/);
    let named = '';
    assert.equal(await main(['test/unrelated.test.ts'], { root, serial: 1, parallel: 1, write: (t) => (named += t) }), 0, named);
    assert.doesNotMatch(named, /mutation-check --dry|work-traces/);
  });
});
