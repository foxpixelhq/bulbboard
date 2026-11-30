// Hand-rolled mutation check: does the test suite notice when the product code is broken?
//
// Each mutation (scripts/mutations.ts) is one small change to one file: an inverted condition, a removed
// call, a constant returned, a flipped comparison. The script applies them one at a time in a throwaway
// `git clone --shared` of HEAD (never in your checkout), runs only the tests tied to that module, and
// records whether any test failed. A mutation that no test notices "survived": the tests that should
// guard that line are missing or too weak.
//
//   node scripts/mutation-check.ts                    run every mutation
//   node scripts/mutation-check.ts --only src/state   only mutations whose id or file contains the text
//   node scripts/mutation-check.ts --test test/e2e/team.spec.ts   only the mutations listed for that test file
//   node scripts/mutation-check.ts --jobs 4           clones (and test runs) in parallel, 1 by default
//   node scripts/mutation-check.ts --head-tests       use the tests committed at HEAD, not the working tree's
//   node scripts/mutation-check.ts --markdown out.md  also write the result table as Markdown
//   node scripts/mutation-check.ts --json out.json    also write the raw results, after every mutation
//   node scripts/mutation-check.ts --resume           with --json: skip what that file already holds
//   node scripts/mutation-check.ts --escalate         run each survivor against the whole suite too, to tell
//                                                     "no test anywhere" from "only tests of another module"
//   node scripts/mutation-check.ts --list             print the mutations and exit
//   node scripts/mutation-check.ts --dry              only check that every mutation still applies (the release gate)
//   node scripts/mutation-check.ts --dry --working-tree   the same against the files as they are now, not the last commit (test:diff)
//
// A mutation is "killed" only when a test fails on an assertion of its own. A run that hits the time limit,
// or exits with an error while no test failed (a crash, a test file that does not load), is no proof
// either way: it is reported as "timeout" or "crash" and tried once more, as a busy machine can cause it.
// A test that only fails by timing out counts as a timeout, not a kill.
//
// Exit code 1 when a mutation survived, could not be applied, or stayed a timeout or crash, so it can gate a change.
// An --only that selects no mutation is refused (exit 1, with the nearest ids): it would run nothing, or node --test on every file.
// Every test run is a process group of its own, ended as a whole on the time limit, when the run ends and when this script does.
import { spawn, spawnSync } from 'node:child_process';
import { cp, mkdtemp, readFile, readdir, rm, symlink, writeFile as writeFileAsync } from 'node:fs/promises';
import { existsSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { type Group, GROUPS, byGroup, drivesBrowser, groupOf, runArgs } from './browser-tests.ts';
import { isolatedEnv, makeScratch } from './isolated-env.ts';
import { checkoutModulesDir } from '../src/modulesDir.ts';
import { MUTATIONS, type Mutation } from './mutations.ts';

export type Verdict = 'killed' | 'survived' | 'timeout' | 'crash' | 'invalid';

export interface Result {
  id: string;
  file: string;
  line: number;
  description: string;
  tests: string[];
  verdict: Verdict;
  /** For a survivor, run again against the whole suite (--escalate): did anything fail there? */
  fullSuite?: 'killed' | 'survived';
  /** What happened, for a human: the failing test count, or why the mutation is invalid. */
  detail: string;
}

const TEST_TIMEOUT_MS = 180_000;
/** The unmutated run of every test the selection reaches, the page tests included: far longer than one module's. */
const BASELINE_TIMEOUT_MS = 1_800_000;
/** The machine is shared: runs go at low priority, and wait while the load average is above this. */
const MAX_LOAD = 10;
const waitForLoad = async (): Promise<void> => {
  let said = false;
  while (os.loadavg()[0]! > MAX_LOAD) {
    if (!said) console.error('load average above ' + MAX_LOAD + ', waiting');
    said = true;
    await new Promise((resolve) => setTimeout(resolve, 15_000));
  }
};

/** Applies a mutation to source text. Throws when `find` does not occur exactly once. */
export function applyMutation(source: string, mutation: Pick<Mutation, 'find' | 'replace'>): { text: string; line: number } {
  const first = source.indexOf(mutation.find);
  if (first < 0) throw new Error('the text to replace is not in the file (the code moved on, update the mutation)');
  if (source.indexOf(mutation.find, first + 1) >= 0) throw new Error('the text to replace occurs more than once (make `find` longer)');
  if (mutation.find === mutation.replace) throw new Error('the replacement equals the original');
  const line = source.slice(0, first).split('\n').length;
  return { text: source.slice(0, first) + mutation.replace + source.slice(first + mutation.find.length), line };
}

const git = (cwd: string, ...args: string[]): string => {
  const out = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (out.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${out.stderr}`);
  return out.stdout.trim();
};

/** Whether the test file `test` (relative to `clone`) drives a browser, by the registry npm test reads (scripts/browser-tests.ts). */
export const drivesBrowserIn = (clone: string, test: string): boolean => {
  const file = path.join(clone, test);
  return drivesBrowser(groupOf(file, path.join(clone, 'test')));
};

/**
 * The node arguments for one group of `tests`: node --test for the unit tests; the Playwright specs through
 * scripts/e2e-run.ts, which prints node --test's totals and failure list for verdictOf.
 */
export function testArgs(tests: string[], group: Group, clone: string): string[] {
  // node --test with no file runs every test file of the folder: never what a mutation's run means.
  if (tests.length === 0) throw new Error('no test file to run');
  if (group === 'e2e') return runArgs('e2e', tests, [], clone);
  return ['--test', '--test-timeout=60000', ...tests];
}

export interface TestRun {
  code: number | null;
  output: string;
  timedOut: boolean;
}

/** The environment of a test run in a clone: a scratch config folder and a scratch HOME (scripts/isolated-env.ts), also when it drives a browser, so a mutation that breaks the config folder code cannot write the real ~/.config/bulbboard. */
export const cloneEnv = (base: NodeJS.ProcessEnv, scratch: string): NodeJS.ProcessEnv => {
  // Run from inside a test (the tests of this script do), the mark of the runner that runs it would turn the clone's node --test into a mere test process.
  const { NODE_TEST_CONTEXT: _context, ...rest } = base;
  return isolatedEnv({ ...rest, NO_COLOR: '1' }, scratch);
};

/** Runs `tests` in `cwd`, a run per runner (node --test, then Playwright), each within `limitMs`. */
async function runAll(cwd: string, tests: string[], limitMs = TEST_TIMEOUT_MS): Promise<TestRun[]> {
  const groups = byGroup(tests, cwd);
  const runs: TestRun[] = [];
  for (const group of GROUPS) if (groups[group].length) runs.push(await runTests(cwd, groups[group], limitMs));
  return runs;
}

/** Sets a timer and gives the function that cancels it; the tests pass one they fire by hand. */
export type Timer = (fn: () => void, ms: number) => () => void;
const realTimer: Timer = (fn, ms) => {
  const handle = setTimeout(fn, ms);
  return () => clearTimeout(handle);
};

/**
 * The test runs in progress, by the pid of their process group, with the scratch HOME of each: ended with this
 * script, however it ends. The script removes the folder itself: the run's own 'close' never comes once the
 * script is gone, and the killed child cannot clean up after itself.
 */
const liveGroups = new Map<number, string>();
const endAll = (): void => {
  for (const [pid, scratch] of liveGroups) {
    killGroup(pid);
    rmSync(scratch, { recursive: true, force: true });
  }
  liveGroups.clear();
};
const killGroup = (pid: number): void => {
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    // The group is gone.
  }
};
let guarded = false;
function guardGroups(): void {
  if (guarded) return;
  guarded = true;
  process.on('exit', endAll);
  // A signal's default ends the process without an 'exit' event: end the groups, then exit as the signal would.
  for (const [signal, number] of [['SIGINT', 2], ['SIGTERM', 15], ['SIGHUP', 1]] as const) {
    process.on(signal, () => {
      endAll();
      process.exit(128 + number);
    });
  }
}

/**
 * Runs node --test on `tests` in `cwd`, in a process group of its own: on the time limit, when the run ends
 * (a server a test left running is no longer wanted) and when this script ends, the whole group gets SIGKILL,
 * so no mutant server outlives its run.
 */
export function runTests(cwd: string, tests: string[], limitMs = TEST_TIMEOUT_MS, timer: Timer = realTimer, tmp = os.tmpdir()): Promise<TestRun> {
  return new Promise((resolve, reject) => {
    // One runner's files (runAll splits a selection): node --test, or Playwright through the clone's e2e-run.
    const groups = byGroup(tests, cwd);
    const used = GROUPS.filter((g) => groups[g].length > 0);
    // One runner takes every file it is given: a Playwright spec under node --test, or the other way round, proves nothing.
    if (used.length > 1) throw new Error(`one runner per run, and these files need ${used.join(' and ')}: runAll splits them`);
    const args = testArgs(tests, used[0] ?? 'unit', cwd);
    guardGroups();
    const scratch = makeScratch('mutation-home-', tmp);
    const child = spawn('nice', ['-n', '10', process.execPath, ...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'], env: cloneEnv(process.env, scratch), detached: true });
    const pid = child.pid;
    if (pid) liveGroups.set(pid, scratch);
    let output = '';
    child.stdout.on('data', (d) => (output += d));
    child.stderr.on('data', (d) => (output += d));
    let timedOut = false;
    const cancel = timer(() => {
      timedOut = true;
      if (pid) killGroup(pid);
    }, limitMs);
    const finish = () => {
      cancel();
      if (pid) liveGroups.delete(pid);
      rmSync(scratch, { recursive: true, force: true });
    };
    child.on('error', (err) => {
      finish();
      reject(err);
    });
    // The runner ended: whatever it left in the group goes too, before 'close' waits for the pipes it holds.
    child.on('exit', () => {
      if (pid) killGroup(pid);
    });
    child.on('close', (code) => {
      finish();
      resolve({ code, output, timedOut });
    });
  });
}

/** The mutations whose id or file contains `only` (all of them when `only` is undefined), or why none were selected. */
export function selectMutations<T extends Pick<Mutation, 'id' | 'file'>>(all: T[], only: string | undefined): { selected: T[]; error?: string } {
  if (only === undefined) return { selected: all };
  if (only === '' || only.startsWith('--')) return { selected: [], error: `--only needs some text of an id or a file (got "${only}"); --list shows the ids.` };
  const selected = all.filter((m) => m.id.includes(only) || m.file.includes(only));
  if (selected.length > 0) return { selected };
  // Edit distance from `only` to the closest stretch of each id (approximate substring match).
  const distance = (id: string): number => {
    let row = Array.from({ length: only.length + 1 }, (_, i) => i);
    let best = row[only.length]!;
    for (const ch of id) {
      const next = [0];
      for (let i = 1; i <= only.length; i++) next[i] = Math.min(row[i]! + 1, next[i - 1]! + 1, row[i - 1]! + (only[i - 1] === ch ? 0 : 1));
      row = next;
      best = Math.min(best, row[only.length]!);
    }
    return best;
  };
  const nearest = all
    .map((m) => ({ id: m.id, d: distance(m.id) }))
    .sort((a, b) => a.d - b.d || a.id.localeCompare(b.id))
    .slice(0, 5)
    .map((m) => `  ${m.id}`);
  return { selected: [], error: `--only ${only} selects no mutation.\nNearest ids:\n${nearest.join('\n')}` };
}

/** Reads a file of the repo at `root`: as it is at HEAD, or with `workingTree` as it is on disk now. */
export function sourceReader(root: string, workingTree: boolean): (file: string) => string {
  return (file) => {
    if (workingTree) return readFileSync(path.join(root, file), 'utf8');
    const out = spawnSync('git', ['show', `HEAD:${file}`], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (out.status !== 0) throw new Error(`git show HEAD:${file} failed: ${out.stderr}`);
    return out.stdout;
  };
}

/** Test files that import `file` and drive no browser (those are slow, and listed by hand where they matter). */
export function importersOf(clone: string, file: string): string[] {
  const dir = path.join(clone, 'test');
  return readdirSync(dir)
    .filter((name) => name.endsWith('.test.ts'))
    .map((name) => `test/${name}`)
    .filter((test) => {
      const text = readFileSync(path.join(clone, test), 'utf8');
      return text.includes(`'../${file}'`) && groupOf(path.join(clone, test), dir) === 'unit';
    });
}

const count = (output: string, label: string): number => Number(new RegExp(`^ℹ ${label} (\\d+)`, 'm').exec(output)?.[1] ?? 0);

/**
 * What one run of the tests with a mutation applied says. Killed only when a test failed on its own
 * assertion; a run cut off, a test that only timed out, or an error exit with no failed test is no proof.
 */
/**
 * The failures node --test lists once more at the end of a run, one block per test ("test at file:line"),
 * and how many of them only ran past --test-timeout. Null when the run printed no such list.
 */
function failingTests(output: string): { all: number; timeouts: number } | null {
  const at = output.lastIndexOf('✖ failing tests:');
  if (at < 0) return null;
  const blocks = output.slice(at).split(/\n(?=test at )/).slice(1);
  return { all: blocks.length, timeouts: blocks.filter((b) => /test timed out after \d+ms/.test(b)).length };
}

export function verdictOf(run: TestRun): { verdict: Verdict; detail: string } {
  const passed = count(run.output, 'pass');
  if (/SyntaxError|ERR_MODULE_NOT_FOUND|does not provide an export/.test(run.output) && passed === 0) {
    return { verdict: 'invalid', detail: 'the mutated file does not load' };
  }
  // A test over --test-timeout fails with this message, which is not an assertion. Node counts it under
  // "cancelled" or "fail" depending on where it ran, so the totals cannot tell the two apart; the list of
  // failing tests at the end can. Without that list, the totals and the message are all there is.
  const listed = failingTests(run.output);
  const timeouts = listed ? listed.timeouts : (run.output.match(/test timed out after \d+ms/g) ?? []).length;
  const asserted = listed ? listed.all - listed.timeouts : count(run.output, 'fail') - timeouts;
  if (asserted > 0) return { verdict: 'killed', detail: `${asserted} failed of ${count(run.output, 'tests')}` };
  if (run.timedOut) return { verdict: 'timeout', detail: 'the run was stopped at the time limit, no test failed before' };
  if (timeouts > 0) return { verdict: 'timeout', detail: `${timeouts} test${timeouts === 1 ? '' : 's'} timed out, none failed on an assertion` };
  // A run in which no test ran (a browser not found, a spec that matched nothing) proves nothing either way.
  if (run.code === 0 && passed === 0) return { verdict: 'invalid', detail: 'no test ran' };
  if (run.code === 0) return { verdict: 'survived', detail: `${passed} tests passed` };
  return { verdict: 'crash', detail: `exit ${run.code} with no failed test` };
}

/** The verdict of a mutation over its runs, one per runner: killed when any run killed it, else the first that proves nothing, else survived. */
export function verdictOfRuns(runs: TestRun[]): { verdict: Verdict; detail: string } {
  const each = runs.map(verdictOf);
  for (const verdict of ['killed', 'invalid', 'timeout', 'crash'] as const) {
    const found = each.filter((v) => v.verdict === verdict);
    if (found.length) return { verdict, detail: found.map((v) => v.detail).join('; ') };
  }
  return each.length ? { verdict: 'survived', detail: each.map((v) => v.detail).join('; ') } : { verdict: 'invalid', detail: 'no test is left to run' };
}

/** Runs one mutation in `clone` and puts the file back afterwards. */
export async function check(clone: string, mutation: Mutation, tests = mutation.tests): Promise<Result> {
  const base = { id: mutation.id, file: mutation.file, description: mutation.description, tests: mutation.tests, line: 0 };
  if (tests.length === 0) return { ...base, verdict: 'invalid', detail: 'no test is left to run' };
  const target = path.join(clone, mutation.file);
  const original = await readFile(target, 'utf8');
  let mutated: { text: string; line: number };
  try {
    mutated = applyMutation(original, mutation);
  } catch (err) {
    return { ...base, verdict: 'invalid', detail: (err as Error).message };
  }
  await writeFileAsync(target, mutated.text);
  try {
    // First the unmutated tree would pass (checked once by main), so a failure here is the mutation's doing.
    const result = { ...base, line: mutated.line };
    let outcome = verdictOfRuns(await runAll(clone, tests));
    // A timeout or a crash can be the machine's doing: once more before it is reported.
    if (outcome.verdict === 'timeout' || outcome.verdict === 'crash') {
      const again = verdictOfRuns(await runAll(clone, tests));
      outcome = again.verdict === outcome.verdict ? { ...again, detail: `${again.detail} (twice)` } : again;
    }
    return { ...result, ...outcome };
  } finally {
    await writeFileAsync(target, original);
  }
}

async function makeClone(root: string, head: string, tmp: string, headTests: boolean): Promise<string> {
  const dir = await mkdtemp(path.join(tmp, 'mutation-'));
  git(root, 'clone', '--quiet', '--shared', '--no-checkout', root, dir);
  git(dir, 'checkout', '--quiet', '--detach', head);
  // The node_modules this checkout uses: a worktree has none of its own.
  await symlink(realpathSync(checkoutModulesDir(root)), path.join(dir, 'node_modules'));
  if (!headTests) {
    // The tests under audit are the ones in the working tree, including ones not committed yet.
    await rm(path.join(dir, 'test'), { recursive: true, force: true });
    // iCloud can leave conflict copies ("name 2.ts") of files under ~/Documents; they are not tests and may not be readable.
    await cp(path.join(root, 'test'), path.join(dir, 'test'), { recursive: true, filter: (source) => !/ \d+(\.\w+)?$/.test(path.basename(source)) });
  }
  return dir;
}

export function markdownTable(results: Result[]): string {
  const rows = results.map((r) => {
    const where = r.line ? `${r.file}:${r.line}` : r.file;
    const mark =
      r.verdict === 'killed'
        ? 'yes'
        : r.verdict === 'invalid'
          ? '**invalid**'
          : r.verdict === 'timeout' || r.verdict === 'crash'
            ? `**no proof (${r.verdict})**`
            : r.fullSuite === 'killed'
              ? 'only by another module\'s tests'
              : '**NO, survived**';
    return `| \`${where}\` | ${r.description.replaceAll('|', '\\|')} | ${mark} | ${r.detail} |`;
  });
  return ['| Location | Mutation | Test failed? | Detail |', '| --- | --- | --- | --- |', ...rows].join('\n');
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const option = (name: string): string | undefined => {
    const at = args.indexOf(name);
    return at >= 0 ? args[at + 1] : undefined;
  };
  const only = option('--only');
  const jobs = Number(option('--jobs') ?? 1);
  const picked = selectMutations(MUTATIONS, args.includes('--only') ? (only ?? '') : undefined);
  // --test: the mutations a test file is listed for, such as a Playwright spec that replaced a page test.
  const forTest = option('--test');
  const selected = forTest ? picked.selected.filter((m) => m.tests.includes(forTest)) : picked.selected;
  if (picked.error || selected.length === 0) {
    console.error(picked.error ?? `--test ${forTest} is named by no mutation; --list shows each mutation's tests.`);
    process.exitCode = 1;
    return;
  }
  if (args.includes('--list')) {
    for (const m of selected) console.log(`${m.id}  ${m.file}  ${m.description}  [${m.tests.join(' ')}]`);
    return;
  }
  const ids = new Set<string>();
  for (const m of MUTATIONS) {
    if (ids.has(m.id)) throw new Error(`two mutations share the id ${m.id}`);
    ids.add(m.id);
  }

  const root = git(process.cwd(), 'rev-parse', '--show-toplevel');
  if (args.includes('--dry')) {
    // Only checks that every mutation still applies to the files at HEAD (or, with --working-tree, as they
    // are now: what test:diff checks before anything is committed); runs no test.
    const read = sourceReader(root, args.includes('--working-tree'));
    let bad = 0;
    for (const m of selected) {
      try {
        applyMutation(read(m.file), m);
      } catch (err) {
        bad++;
        console.log(`${m.id}: ${(err as Error).message}`);
      }
    }
    console.log(`${selected.length - bad} of ${selected.length} mutations apply`);
    process.exitCode = bad > 0 ? 1 : 0;
    return;
  }
  const head = git(root, 'rev-parse', 'HEAD');
  const tmp = process.env.CLAUDE_JOB_DIR ? path.join(process.env.CLAUDE_JOB_DIR, 'tmp') : os.tmpdir();
  const headTests = args.includes('--head-tests');
  console.error(`${selected.length} mutations, ${jobs} in parallel, tests from ${headTests ? 'HEAD' : 'the working tree'}`);

  const clones = await Promise.all(Array.from({ length: jobs }, () => makeClone(root, head, tmp, headTests)));
  try {
    // A module's tests are the ones the list names plus every test file (no page test) that imports it.
    // Page tests (a browser) only for the page's own files; for src/ they are too slow.
    const needsBrowser = (test: string) => drivesBrowserIn(clones[0]!, test);
    for (const m of selected) {
      // The tests the list names always run; of the ones found by their imports, only the quick ones do for src/.
      const found = importersOf(clones[0]!, m.file);
      m.tests = [...new Set([...m.tests, ...(m.file.startsWith('public/') ? found : found.filter((t) => !needsBrowser(t)))])];
    }
    // Sanity check: the unmutated tests must pass, or every "killed" below would mean nothing.
    const tests = [...new Set(selected.flatMap((m) => m.tests))];
    if (tests.length === 0) throw new Error('the selected mutations name no test file; nothing to run');
    const brokenTests = new Set<string>();
    const passes = (runs: TestRun[]) => runs.every((r) => r.code === 0);
    let clean = await runAll(clones[0]!, tests, BASELINE_TIMEOUT_MS);
    // The page tests drive a browser and can miss a timeout on a busy machine: one more try before giving up.
    if (!passes(clean)) clean = await runAll(clones[0]!, tests, BASELINE_TIMEOUT_MS);
    if (!passes(clean)) {
      const output = clean.map((r) => r.output).join('\n');
      // A test file that fails twice without any mutation proves nothing: leave it out and say so.
      const broken = [...new Set([...output.matchAll(/^test at (test\/[\w./-]+\.(?:test|spec)\.ts):\d+/gm)].map((m) => m[1]!))];
      if (broken.length === 0) {
        // The runner's own notes too (`# Playwright: …`, an error outside any test): a run can fail with no failed test.
        console.error(output.split('\n').filter((l) => /^\s*✖|not ok|fail|^\s*Error|^# /.test(l)).slice(0, 30).join('\n'));
        throw new Error('the tests fail without any mutation; fix them first');
      }
      console.error(`left out, failing without any mutation: ${broken.join(', ')}`);
      for (const b of broken) brokenTests.add(b);
      for (const m of selected) m.tests = m.tests.filter((t) => !broken.includes(t));
      const rest = [...new Set(selected.flatMap((m) => m.tests))];
      if (rest.length === 0) throw new Error('every test file of the selection fails without any mutation; fix them first');
      if (!passes(await runAll(clones[0]!, rest))) throw new Error('the tests fail without any mutation; fix them first');
    }

    const results: Result[] = new Array(selected.length);
    // The raw results are rewritten after every mutation, so an interrupted run keeps what it has.
    const flush = () => {
      const file = option('--json');
      if (file) writeFileSync(file, `${JSON.stringify(results, null, 2)}\n`);
    };
    // --resume: take over what an interrupted run (same --json file) already settled.
    const done = new Map<string, Result>();
    if (args.includes('--resume') && option('--json') && existsSync(option('--json')!)) {
      for (const r of JSON.parse(readFileSync(option('--json')!, 'utf8')) as Array<Result | null>) if (r) done.set(r.id, r);
    }
    let next = 0;
    await Promise.all(
      clones.map(async (clone) => {
        for (;;) {
          const at = next++;
          if (at >= selected.length) return;
          const earlier = done.get(selected[at]!.id);
          if (earlier) {
            results[at] = earlier;
            continue;
          }
          await waitForLoad();
          const result = await check(clone, selected[at]!);
          results[at] = result;
          flush();
          console.error(`${result.verdict.padEnd(8)} ${result.id}  ${result.detail}`);
        }
      }),
    );

    if (args.includes('--escalate')) {
      // Every test file that drives no browser: the page tests are slow, and the ones that
      // matter for a module of src/ are already in its own list.
      const wide = (await readdir(path.join(clones[0]!, 'test')))
        .filter((name) => name.endsWith('.test.ts'))
        .map((name) => `test/${name}`)
        .filter((file) => !brokenTests.has(file) && !drivesBrowserIn(clones[0]!, file));
      const todo = results.filter((r) => r.verdict === 'survived' && r.fullSuite === undefined);
      let at = 0;
      await Promise.all(
        clones.map(async (clone) => {
          for (;;) {
            const mine = todo[at++];
            if (!mine) return;
            await waitForLoad();
            const again = await check(clone, selected.find((m) => m.id === mine.id)!, wide);
            mine.fullSuite = again.verdict === 'killed' ? 'killed' : 'survived';
            flush();
            console.error(`${mine.fullSuite.padEnd(8)} ${mine.id}  (whole suite) ${again.detail}`);
          }
        }),
      );
    }
    const survived = results.filter((r) => r.verdict === 'survived' && r.fullSuite !== 'killed');
    const invalid = results.filter((r) => r.verdict === 'invalid');
    const unproven = results.filter((r) => r.verdict === 'timeout' || r.verdict === 'crash');
    const killed = results.filter((r) => r.verdict === 'killed').length;
    const lateKills = results.filter((r) => r.fullSuite === 'killed').length;
    console.log(
      `\n${results.length} mutations: ${killed + lateKills} killed (${lateKills} only by another module's tests), ${survived.length} survived, ${unproven.length} timeout or crash, ${invalid.length} invalid`,
    );
    for (const r of survived) console.log(`  survived: ${r.id}  ${r.file}:${r.line}  ${r.description}`);
    for (const r of unproven) console.log(`  ${r.verdict.padEnd(8)}: ${r.id}  ${r.detail}`);
    for (const r of invalid) console.log(`  invalid:  ${r.id}  ${r.detail}`);
    const markdown = option('--markdown');
    if (markdown) await writeFileAsync(markdown, `${markdownTable(results)}\n`);
    const json = option('--json');
    if (json) await writeFileAsync(json, `${JSON.stringify(results, null, 2)}\n`);
    process.exitCode = survived.length + invalid.length + unproven.length > 0 ? 1 : 0;
  } finally {
    await Promise.all(clones.map((c) => rm(c, { recursive: true, force: true })));
  }
}

// Run as a script (not imported by a test). import.meta.main needs Node 24.2; engines allows 23.6.
if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) await main();
