// scripts/mutation-check.ts is how the tests are checked for strength, so its own parts are tested:
// a mutation must apply exactly once, and the list must be well formed. That the `find` texts still
// match the source is checked by `node scripts/mutation-check.ts --dry`, not here, so a refactor of
// the product code never fails this suite.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { applyMutation, markdownTable, runTests, selectMutations, sourceReader, testArgs, verdictOf, type Result } from '../scripts/mutation-check.ts';
import { groupOfFile } from '../scripts/browser-tests.ts';
import { MUTATIONS } from '../scripts/mutations.ts';
import { hungPids, manualTimers, running, scratch, waitFor } from './helpers.ts';

const root = path.resolve(import.meta.dirname, '..');

describe('applyMutation', () => {
  it('replaces the one place and reports its line', () => {
    const { text, line } = applyMutation('a\nif (x) {\n}\n', { find: 'if (x)', replace: 'if (!x)' });
    assert.equal(text, 'a\nif (!x) {\n}\n');
    assert.equal(line, 2);
  });

  it('refuses text that is missing, that occurs twice, or that is replaced by itself', () => {
    assert.throws(() => applyMutation('abc', { find: 'x', replace: 'y' }), /not in the file/);
    assert.throws(() => applyMutation('xx', { find: 'x', replace: 'y' }), /more than once/);
    assert.throws(() => applyMutation('abc', { find: 'b', replace: 'b' }), /equals the original/);
  });
});

describe('verdictOf', () => {
  const totals = (tests: number, fail: number) => `ℹ tests ${tests}\nℹ pass ${tests - fail}\nℹ fail ${fail}\n`;

  it('says killed only when a test failed on an assertion', () => {
    assert.deepEqual(verdictOf({ code: 1, output: `✖ x\n  AssertionError\n${totals(5, 2)}`, timedOut: false }), { verdict: 'killed', detail: '2 failed of 5' });
    assert.equal(verdictOf({ code: 0, output: totals(5, 0), timedOut: false }).verdict, 'survived');
  });

  it('keeps a timeout apart: the run cut off, or a test that only timed out', () => {
    assert.equal(verdictOf({ code: null, output: 'ℹ tests 3\n', timedOut: true }).verdict, 'timeout');
    const slow = verdictOf({ code: 1, output: `✖ x\n  'test timed out after 60000ms'\n${totals(5, 1)}`, timedOut: false });
    assert.equal(slow.verdict, 'timeout', slow.detail);
    const both = verdictOf({ code: 1, output: `'test timed out after 60000ms'\n${totals(5, 2)}`, timedOut: false });
    assert.equal(both.verdict, 'killed', 'one timed out, one failed on an assertion');
  });

  // As node 24 printed it for run.detached: the two timeouts counted as cancelled, not as failed, so the
  // totals minus the timeouts made the one assertion that failed disappear.
  it('counts the failing tests node lists at the end, whatever its totals call them', () => {
    const failing = (...blocks: string[]) => `\n✖ failing tests:\n${blocks.map((b) => `\ntest at test/x.test.ts:1:1\n✖ ${b}\n`).join('')}`;
    const timedOut = `stops it (60001ms)\n  'test timed out after 60000ms'`;
    const totalsCancelled = 'ℹ tests 452\nℹ pass 448\nℹ fail 1\nℹ cancelled 2\n';
    const run = { code: 1, timedOut: false, output: `${totalsCancelled}${failing(timedOut, timedOut, 'holds it (8045ms)\n  AssertionError [ERR_ASSERTION]: still holds')}` };
    assert.deepEqual(verdictOf(run), { verdict: 'killed', detail: '1 failed of 452' });
    const onlySlow = { code: 1, timedOut: false, output: `ℹ tests 452\nℹ pass 450\nℹ fail 0\nℹ cancelled 2\n${failing(timedOut, timedOut)}` };
    assert.deepEqual(verdictOf(onlySlow), { verdict: 'timeout', detail: '2 tests timed out, none failed on an assertion' });
  });

  it('calls an error exit with no failed test a crash, and a file that does not load invalid', () => {
    assert.deepEqual(verdictOf({ code: 1, output: totals(5, 0), timedOut: false }), { verdict: 'crash', detail: 'exit 1 with no failed test' });
    assert.equal(verdictOf({ code: 1, output: `SyntaxError: Unexpected token\n${totals(1, 1)}`.replace('ℹ pass 0', 'ℹ pass 0'), timedOut: false }).verdict, 'invalid');
    // A run of no test (Playwright found no browser, a spec matched nothing) is no proof that the mutation survived.
    assert.deepEqual(verdictOf({ code: 0, output: totals(0, 0), timedOut: false }), { verdict: 'invalid', detail: 'no test ran' });
  });
});

describe('testArgs', () => {
  it('runs the unit tests as node --test picks, the Playwright specs through e2e-run', () => {
    assert.ok(!testArgs(['test/store.test.ts'], 'unit', root).some((a) => a.startsWith('--test-concurrency')));
    assert.deepEqual(testArgs(['test/a.test.ts'], 'unit', root).slice(-1), ['test/a.test.ts']);
    // The clone's own runner: one of this checkout would look for the specs in this checkout's test/e2e.
    const e2e = testArgs(['test/e2e/team.spec.ts'], 'e2e', '/tmp/mutation-x');
    assert.equal(e2e[0], '/tmp/mutation-x/scripts/e2e-run.ts');
    assert.ok(!e2e.includes('--test'), 'not node --test');
    assert.deepEqual(e2e.slice(-1), ['test/e2e/team.spec.ts']);
  });

  it('never builds node --test with no files: it would run every test of the clone', () => {
    for (const group of ['unit', 'e2e'] as const) assert.throws(() => testArgs([], group, root), /no test file/, group);
  });
});

describe('an --only that selects nothing', () => {
  const list = [
    { id: 'demo.decisions-undo', file: 'src/demo.ts' },
    { id: 'demo.decisions-redo', file: 'src/demo.ts' },
    { id: 'state.sort-order', file: 'src/state.ts' },
  ];

  it('selects by id or file text, refuses what matches nothing, and names the nearest ids', () => {
    assert.deepEqual(selectMutations(list, undefined), { selected: list });
    assert.deepEqual(selectMutations(list, 'src/state'), { selected: [list[2]] });
    assert.deepEqual(selectMutations(list, 'decisions').selected, [list[0], list[1]]);
    const typo = selectMutations(list, 'decisons-undo');
    assert.deepEqual(typo.selected, []);
    assert.match(typo.error!, /--only decisons-undo selects no mutation/);
    assert.match(typo.error!, /Nearest ids:\n\s+demo\.decisions-undo\n/, 'the nearest first');
    for (const bad of ['', '--jobs']) assert.match(selectMutations(list, bad).error!, /--only needs some text of an id or a file/, `"${bad}" is no selection`);
  });

  it('exits 1 with the nearest ids, before it makes a clone or runs a test, also for --list and an --only with no value', () => {
    const real = MUTATIONS[0]!.id;
    for (const args of [['--only', `${real}x-nope`, '--list'], ['--only', `${real}x-nope`], ['--only', '--jobs', '2'], ['--only', '']]) {
      const out = spawnSync(process.execPath, ['scripts/mutation-check.ts', ...args], { cwd: root, encoding: 'utf8', timeout: 60_000 });
      assert.equal(out.status, 1, args.join(' '));
      assert.match(out.stderr, /selects no mutation|--only needs some text/, args.join(' '));
      assert.doesNotMatch(out.stderr + out.stdout, /mutations, \d+ in parallel|ℹ tests/, `${args.join(' ')} ran nothing`);
    }
    const near = spawnSync(process.execPath, ['scripts/mutation-check.ts', '--only', `${real}x-nope`], { cwd: root, encoding: 'utf8', timeout: 60_000 });
    assert.ok(near.stderr.includes(real), 'names the nearest id');
  });
});

describe('--dry reads the files at HEAD, or with --working-tree as they are now', () => {
  it('gives the committed text or the edited one', (t) => {
    const repo = scratch(t, 'mutation-dry');
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { stdio: 'pipe' });
    git('init', '-q', '-b', 'main');
    writeFileSync(path.join(repo, 'a.ts'), 'committed\n');
    git('add', '.');
    git('commit', '-q', '-m', 'base');
    writeFileSync(path.join(repo, 'a.ts'), 'edited\n');
    assert.equal(sourceReader(repo, false)('a.ts'), 'committed\n');
    assert.equal(sourceReader(repo, true)('a.ts'), 'edited\n');
  });
});

describe('a test run in its own process group', () => {
  const FIXTURE = (pidFile: string, passes: boolean) =>
    `import { it } from 'node:test';
     import { spawn } from 'node:child_process';
     import { renameSync, writeFileSync } from 'node:fs';
     const g = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1 << 30)'], { stdio: 'ignore' });
     g.unref(); // the test file must be able to end while the child still runs: that is the leftover under test
     writeFileSync(${JSON.stringify(pidFile)} + '.tmp', process.pid + ' ' + g.pid);
     renameSync(${JSON.stringify(pidFile)} + '.tmp', ${JSON.stringify(pidFile)});
     it('${passes ? 'passes' : 'hangs'}', ${passes ? '() => {}' : '() => new Promise(() => {})'});`;
  const project = (t: { after(fn: () => void): void }, passes: boolean) => {
    const dir = scratch(t, 'mutation-group');
    const pidFile = path.join(dir, 'pids');
    mkdirSync(path.join(dir, 'test'));
    writeFileSync(path.join(dir, 'test', 'a.test.ts'), FIXTURE(pidFile, passes));
    // The temp folder of the run: a mutation-home-* left in it is a scratch HOME nobody cleaned up.
    const tmp = scratch(t, 'mutation-tmp');
    return { dir, pidFile, tmp };
  };
  const homes = (tmp: string) => readdirSync(tmp).filter((name) => name.startsWith('mutation-home-'));
  const reap = (t: { after(fn: () => void): void }, pids: { command: number; child: number }) =>
    t.after(() => {
      for (const pid of [pids.command, pids.child]) if (running(pid)) process.kill(pid, 'SIGKILL');
    });

  it('kills the whole group on the time limit: the test process and what it started', async (t) => {
    const { dir, pidFile, tmp } = project(t, false);
    const timers = manualTimers();
    const ran = runTests(dir, ['test/a.test.ts'], 123_000, timers.timer, tmp);
    const pids = await hungPids(pidFile);
    reap(t, pids);
    assert.equal(homes(tmp).length, 1, 'the run has a scratch HOME while it runs');
    await timers.armed(1);
    assert.equal(timers.timers[0]!.ms, 123_000);
    timers.fire(0);
    assert.equal((await ran).timedOut, true);
    await waitFor(() => !running(pids.command) && !running(pids.child), 'the whole group to end');
    assert.deepEqual(homes(tmp), [], 'its scratch HOME is gone after the kill');
  });

  it('runs one runner\'s files: a list that mixes node tests and Playwright specs is refused, and nothing starts', async (t) => {
    const { dir, tmp } = project(t, true);
    mkdirSync(path.join(dir, 'test', 'e2e'));
    writeFileSync(path.join(dir, 'test', 'e2e', 'b.spec.ts'), '');
    await assert.rejects(runTests(dir, ['test/a.test.ts', 'test/e2e/b.spec.ts'], 600_000, manualTimers().timer, tmp), /one runner per run, and these files need unit and e2e/);
    assert.deepEqual(homes(tmp), [], 'no run was started');
  });

  it('kills what a finished run left behind (an orphaned server)', async (t) => {
    const { dir, pidFile, tmp } = project(t, true);
    const timers = manualTimers();
    const run = await runTests(dir, ['test/a.test.ts'], 600_000, timers.timer, tmp);
    assert.deepEqual(homes(tmp), [], 'its scratch HOME is gone');
    const pids = await hungPids(pidFile);
    reap(t, pids);
    assert.equal(run.code, 0);
    assert.equal(run.timedOut, false);
    await waitFor(() => !running(pids.child), 'the leftover child to be killed');
    assert.ok(timers.timers.every((entry) => entry.cancelled), 'the limit timer is cancelled');
  });

  for (const how of ['exits', 'is sent SIGTERM'] as const) {
    it(`kills the group of a run in progress when mutation-check itself ${how}`, async (t) => {
      const { dir, pidFile, tmp } = project(t, false);
      const url = new URL('../scripts/mutation-check.ts', import.meta.url).href;
      const script = `import { existsSync } from 'node:fs';
        import { runTests } from ${JSON.stringify(url)};
        void runTests(${JSON.stringify(dir)}, ['test/a.test.ts'], 600000, undefined, ${JSON.stringify(tmp)});
        setInterval(() => { if (existsSync(${JSON.stringify(pidFile)})) ${how === 'exits' ? 'process.exit(1)' : "process.kill(process.pid, 'SIGTERM')"}; }, 20);`;
      const parent = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: 'ignore' });
      t.after(() => parent.kill('SIGKILL'));
      const ended = once(parent, 'exit'); // before anything is awaited: the parent ends as soon as the run has started
      const pids = await hungPids(pidFile);
      reap(t, pids);
      await ended;
      await waitFor(() => !running(pids.command) && !running(pids.child), 'the group of the run to end with its parent');
      assert.deepEqual(homes(tmp), [], 'the parent removed the scratch HOME of the run it ended: the killed child cannot');
    });
  }
});

describe('the mutation list', () => {
  it('has unique ids, existing files, real tests and a change in every entry', () => {
    const ids = new Set<string>();
    for (const m of MUTATIONS) {
      assert.ok(!ids.has(m.id), `duplicate id ${m.id}`);
      ids.add(m.id);
      assert.ok(existsSync(path.join(root, m.file)), `${m.id}: ${m.file} does not exist`);
      assert.ok(m.tests.length > 0, `${m.id} names no test`);
      for (const test of m.tests) {
        assert.ok(existsSync(path.join(root, test)), `${m.id}: ${test} does not exist`);
        // A file npm test runs (scripts/browser-tests.ts): not a helper, not a screenshot spec, which the check could not run.
        assert.notEqual(groupOfFile(test, root), null, `${m.id}: ${test} is no test file npm test runs`);
      }
      assert.notEqual(m.find, m.replace, `${m.id} changes nothing`);
      assert.ok(m.description.length > 10, `${m.id} has no description`);
    }
  });

  it('covers more than a handful of mutations per module it names', () => {
    const perFile = new Map<string, number>();
    for (const m of MUTATIONS) perFile.set(m.file, (perFile.get(m.file) ?? 0) + 1);
    for (const [file, n] of perFile) assert.ok(n >= 3, `${file} has only ${n} mutations`);
  });
});

describe('markdownTable', () => {
  const base: Omit<Result, 'verdict' | 'detail'> = { id: 'a.b', file: 'src/a.ts', line: 7, description: 'a | b', tests: ['test/a.test.ts'] };

  it('marks killed, survived and only-by-another-module rows', () => {
    const table = markdownTable([
      { ...base, verdict: 'killed', detail: '1 failed of 3' },
      { ...base, id: 'a.c', verdict: 'survived', detail: '3 tests passed' },
      { ...base, id: 'a.d', verdict: 'survived', fullSuite: 'killed', detail: '3 tests passed' },
      { ...base, id: 'a.e', verdict: 'timeout', detail: '1 test timed out, none failed on an assertion (twice)' },
    ]);
    const rows = table.split('\n').slice(2);
    assert.match(rows[0]!, /`src\/a\.ts:7` \| a \\\| b \| yes \|/);
    assert.match(rows[1]!, /\*\*NO, survived\*\*/);
    assert.match(rows[2]!, /only by another module's tests/);
    assert.match(rows[3]!, /\*\*no proof \(timeout\)\*\*/);
  });
});
