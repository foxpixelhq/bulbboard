// npm run test:diff [--base main] [-- <test files>]: the tests a branch can have changed, run 3 times in a
// row and 3 times in parallel: this repo's way to test per diff, as the worker brief (src/workerBrief.ts) asks
// of every repo in its own words; the whole suite is the release gate's job (`npm run test:diff -- --full` runs it once).
//
//   npm run test:diff                       the files chosen from `git diff <base>...HEAD`, the working tree and the import graph
//   npm run test:diff -- --base origin/main another base (default: main, else origin/main)
//   npm run test:diff -- test/a.test.ts     these files, no choice
//   npm run test:diff -- --full             the whole suite once (npm test)
//   npm run test:diff -- --once --only e2e  CI's pull request gate: the page tests chosen, each once (tiers merged); --only
//                                           takes unit or e2e and skips the mutation dry run; with CI set a skipped test fails it
//
// A test file is affected when it changed, or when it imports (at any depth) a file that changed. Imports are
// read from the quoted relative paths in each file: `from './x.ts'`, `import('../src/y.ts')`, and
// `new URL('../src/main.ts', import.meta.url)`, so a test that starts a module as a child process counts too.
// Two tiers, so a change to a module everything imports does not mean an hour of runs: tier 1 (the changed
// test files, the direct importers of each changed file, and the tests named after a changed file) runs 3 in a
// row and 3 in parallel; tier 2 (the other transitive importers) runs once. Both lists and the time of each
// tier are printed. The whole suite is the release gate's job.
// Whenever any file changed, two repo-wide checks are added, because no import graph reaches them and the
// release gate runs them: the tests that read the whole tree (REPO_WIDE_TESTS, in tier 1) and
// `mutation-check --dry --working-tree` (every mutation still applies to the files as they are now).
// Three things no import reaches are chosen as well, each by a rule of its own (tiersOf): a test that names a changed
// non-.ts file by path ('allowed-skips.json', '../public/styles.css'), in its own text or in a scripts/ file it
// imports, is tier 1 (CHANGELOG.md excepted: every branch edits it); a change under public/ (isPageFile) adds the tests
// that list the public/ folder (tier 1) and every Playwright spec, once (tier 2); and when the
// set of test files changes (one added or deleted), the tests that import testFiles() are tier 1.
// Every run gets a temp folder, a scratch HOME and config folder of its own (scripts/isolated-env.ts), servers
// in the tests take a free port, and the runs are niced. The log of a failed run goes to $BULBBOARD_DIFF_LOGS (default: the temp folder). BULBBOARD_DIFF_RUN names the run (serial-1 ... parallel-3).
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os, { tmpdir } from 'node:os';
import path from 'node:path';
import { GROUPS, byGroup, ciSet } from './browser-tests.ts';
import { makeScratch } from './isolated-env.ts';
import { type AllowedSkip, loadAllowedSkips, skippedTests, testEnv, testFiles, nodeArgs, main as fullSuite, type Group } from './test.ts';

const ROOT = path.join(import.meta.dirname, '..');
const SOURCE = /\.(ts|mjs|js|json)$/;

/** The files `file` names by a quoted relative path (`'./x.ts'`, `"../src/y.ts"`), resolved, that exist. */
export function importsOf(file: string): string[] {
  const text = readFileSync(file, 'utf8');
  const found = new Set<string>();
  for (const m of text.matchAll(/['"`](\.{1,2}\/[^'"`\s$]+)['"`]/g)) {
    const target = path.resolve(path.dirname(file), m[1]!);
    if (SOURCE.test(target) && existsSync(target)) found.add(target);
  }
  return [...found];
}

/** Every file reachable from `file` through imports, `file` itself not counted. */
export function reachable(file: string, cache = new Map<string, string[]>()): Set<string> {
  const seen = new Set<string>();
  const todo = [file];
  while (todo.length) {
    const next = todo.pop()!;
    let list = cache.get(next);
    if (!list) {
      list = /\.(ts|mjs|js)$/.test(next) ? importsOf(next) : [];
      cache.set(next, list);
    }
    for (const dep of list) if (!seen.has(dep)) (seen.add(dep), todo.push(dep));
  }
  return seen;
}

/** The test files under `root`/test that are in `changed` (paths relative to `root`) or import one of them. */
export function affectedTests(root: string, changed: string[]): string[] {
  const hit = new Set(changed.map((c) => path.resolve(root, c)));
  const cache = new Map<string, string[]>();
  const all = Object.values(testFiles(path.join(root, 'test'))).flat();
  return all.filter((file) => hit.has(file) || [...reachable(file, cache)].some((dep) => hit.has(dep))).sort();
}

const flat = (name: string): string => name.replace(/\.[^.]*$/, '').toLowerCase().replace(/[^a-z0-9]/g, '');

/** Whether a test file is named after a changed file: `control.test.ts` and `control-edges.test.ts` for `src/control.ts`, `e2e/team.spec.ts` for `public/team.js`. */
export const namedAfter = (testFile: string, changedFile: string): boolean => {
  const test = flat(path.basename(testFile).replace(/\.test\.ts$/, ''));
  const module = flat(path.basename(changedFile));
  return module.length >= 4 && test.startsWith(module);
};

/** Tests that read the whole tree (a name or a path left anywhere fails them): no import graph reaches them, so any change adds them. */
export const REPO_WIDE_TESTS = ['test/work-traces.test.ts'];

/**
 * A file the browser loads from the server: nothing imports it, so no import graph reaches it from a test.
 * Every page loads every one of these through public/app.js, so there is no finer map from a page file to the
 * specs that cover it than the spec's name (namedAfter) and the specs that name the file (readsFile).
 */
export const isPageFile = (rel: string): boolean => /^public\/.+\.(js|css|html|svg|woff2)$/.test(rel) && !rel.endsWith('.d.ts');

const escapeRe = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Whether `text` names the file `base` as the last part of a quoted path: `'allowed-skips.json'`, `'../public/styles.css'`, `${dir}/app.js`. */
export const namesFile = (text: string, base: string): boolean => new RegExp(`['"\`/]${escapeRe(base)}['"\`]`).test(text);

/** Whether `text` lists the public/ folder (`readdirSync(new URL('../public/', …))`, `readdir(path.join(ROOT, 'public'))`): it reads every page file there, named or not. */
export const listsPublic = (text: string): boolean => /\breaddir(?:Sync)?\s*\([^)]*['"`/]public['"`/]/.test(text);

/** The changed files whose name is not scanned for: every branch edits CHANGELOG.md, and the release gate runs the whole suite. */
const NOT_SCANNED = ['CHANGELOG.md'];

/** Whether `text` imports the file listing of scripts/test.ts (`testFiles`), so its result moves with the set of test files. */
export const listsTestFiles = (text: string): boolean => /import\s*(?:type\s*)?\{[^}]*\btestFiles\b[^}]*\}\s*from\s*['"][^'"]*(?:\/test|\/browser-tests)\.ts['"]/.test(text);

/**
 * What a test file reads by path: its own text and the scripts/ files it imports directly (test-script.test.ts reads
 * test/allowed-skips.json through ALLOWED_SKIPS_FILE in scripts/test.ts, not through an import of the data file).
 * Deeper imports are left out on purpose: src/ modules name package.json, CHANGELOG.md or index.html everywhere, and
 * following them would pull most of the suite into every change.
 */
function readTextOf(root: string, file: string): string {
  const scripts = path.join(root, 'scripts') + path.sep;
  return [file, ...importsOf(file).filter((dep) => dep.startsWith(scripts) && /\.(ts|mjs|js)$/.test(dep))].map((f) => readFileSync(f, 'utf8')).join('\n');
}

export interface Tiers {
  /** Run 3 in a row and 3 in parallel: changed tests, direct importers, tests named after a changed file, tests that read a changed file by path. */
  tier1: string[];
  /** Run once: the other transitive importers, and the page specs when a page file changed. */
  tier2: string[];
}

/** Whether a change touched the set of test files: a test file deleted from `root`, or one `added` (git knows; the caller passes it). */
const testSetChanged = (root: string, changed: string[], added: string[]): boolean =>
  changed.some((c) => /\.(test|spec)\.ts$/.test(c) && (added.includes(c) || !existsSync(path.resolve(root, c))));

/**
 * The affected test files of `changed` (paths relative to `root`), split in the two tiers. `added` is the part of
 * `changed` that is new (not in the base): git tells that apart from an edit, the files themselves cannot.
 */
export function tiersOf(root: string, changed: string[], added: string[] = []): Tiers {
  const hit = changed.map((c) => path.resolve(root, c));
  const all = Object.values(testFiles(path.join(root, 'test'))).flat();
  const tier1 = new Set<string>();
  // Data and page files are read by path, not imported; the .ts files are the import graph's.
  const readable = changed.filter((c) => !c.endsWith('.ts') && !NOT_SCANNED.includes(path.basename(c)));
  const listing = testSetChanged(root, changed, added);
  const page = changed.some(isPageFile);
  for (const file of all) {
    if (hit.includes(file) || importsOf(file).some((dep) => hit.includes(dep)) || hit.some((h) => namedAfter(file, h))) tier1.add(file);
    else if (readable.length > 0 && readable.some((c) => namesFile(readTextOf(root, file), path.basename(c)))) tier1.add(file);
    else if (page && listsPublic(readFileSync(file, 'utf8'))) tier1.add(file);
    else if (listing && listsTestFiles(readFileSync(file, 'utf8'))) tier1.add(file);
  }
  if (changed.length > 0) for (const name of REPO_WIDE_TESTS) if (all.includes(path.resolve(root, name))) tier1.add(path.resolve(root, name));
  const rest = new Set(affectedTests(root, changed).filter((f) => !tier1.has(f)));
  // A page file reaches every spec through public/app.js: the specs that name it run 3+3 (above), the others once.
  if (page) for (const spec of testFiles(path.join(root, 'test')).e2e) if (!tier1.has(spec)) rest.add(spec);
  return { tier1: [...tier1].sort(), tier2: [...rest].sort() };
}

/** How long `mutation-check --dry` may run: it applies each mutation to a text and takes seconds, so this only ends a hung one. */
const DRY_LIMIT_MS = 5 * 60_000;

/** Sets a timer and gives the function that cancels it; a test passes one it fires by hand. */
export type Timer = (fn: () => void, ms: number) => () => void;
const realTimer: Timer = (fn, ms) => {
  const handle = setTimeout(fn, ms);
  return () => clearTimeout(handle);
};

/** `mutation-check --dry --working-tree` in `root`: whether every mutation still applies, and what it said last. Null when `root` has no mutation-check. */
async function dryCheck(root: string, timer: Timer): Promise<{ ok: boolean; line: string; output: string } | null> {
  const script = path.join(root, 'scripts', 'mutation-check.ts');
  if (!existsSync(script)) return null;
  return new Promise((resolve) => {
    // A process group of its own, so the time limit (and the end of the run) can end all of it.
    const child = spawn(process.execPath, [script, '--dry', '--working-tree'], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    const pid = child.pid;
    const killGroup = () => {
      try {
        if (pid) process.kill(-pid, 'SIGKILL');
      } catch {
        // The group is gone.
      }
    };
    let output = '';
    child.stdout.on('data', (c: Buffer) => (output += c.toString('utf8')));
    child.stderr.on('data', (c: Buffer) => (output += c.toString('utf8')));
    let timedOut = false;
    const cancel = timer(() => {
      timedOut = true;
      killGroup();
    }, DRY_LIMIT_MS);
    child.on('error', (err) => {
      cancel();
      resolve({ ok: false, line: `could not run: ${err.message}`, output });
    });
    child.on('exit', killGroup); // what it left behind goes too, before 'close' waits for the pipes it holds
    child.on('close', (code) => {
      cancel();
      if (timedOut) resolve({ ok: false, line: `stopped at the time limit of ${DRY_LIMIT_MS / 60_000} minutes (a dry run takes seconds)`, output });
      else resolve({ ok: code === 0, line: output.trim().split('\n').at(-1) ?? '', output });
    });
  });
}

const git = (root: string, args: string[]): string => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' });

/** The files changed on this branch since `base`, in the commits, the working tree and untracked ones; paths relative to `root`. */
export function changedFiles(root: string, base: string): string[] {
  const names = new Set<string>();
  for (const args of [['diff', '--name-only', `${base}...HEAD`], ['diff', '--name-only', 'HEAD'], ['ls-files', '-o', '--exclude-standard']]) {
    for (const line of git(root, args).split('\n')) if (line.trim()) names.add(line.trim());
  }
  return [...names].sort();
}

/** The files new on this branch since `base` (added in a commit, or untracked); paths relative to `root`. */
export function addedFiles(root: string, base: string): string[] {
  const names = new Set<string>();
  for (const args of [['diff', '--name-only', '--diff-filter=A', `${base}...HEAD`], ['diff', '--name-only', '--diff-filter=A', 'HEAD'], ['ls-files', '-o', '--exclude-standard']]) {
    for (const line of git(root, args).split('\n')) if (line.trim()) names.add(line.trim());
  }
  return [...names].sort();
}

/** `base` if it is a ref here, else origin/<base>; throws when neither is. */
export function resolveBase(root: string, base: string): string {
  for (const ref of [base, `origin/${base}`]) {
    try {
      git(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
      return ref;
    } catch {
      // try the next
    }
  }
  throw new Error(`No base ${base} (or origin/${base}) here: pass --base <ref>.`);
}

export interface RunResult {
  name: string;
  pass: number;
  fail: number;
  skipped: number;
  /** Tests node:test cancelled (a timeout, a parent that ended first): they neither passed nor failed, so they were not checked. */
  cancelled: number;
  /** Tests left todo: not checked either. */
  todo: number;
  /** The names of the tests the reporter showed (✔, ✖ or ﹣), one entry per showing: what the other runs of the same files are compared with. */
  seen: string[];
  /** The whole output of the run, kept so a run that turns out not ok later (it lost tests) can still be written to a file. */
  output: string;
  ms: number;
  ok: boolean;
  /** The failures of the run, short. */
  detail: string;
  /** Skipped tests that are not on the allowed skips of this OS (test/allowed-skips.json), or that the reporter did not name. */
  refusedSkips: number;
}

const total = (output: string, name: string): number => Number([...output.matchAll(new RegExp(`^ℹ ${name} (\\d+)$`, 'gm'))].at(-1)?.[1] ?? 0);

/** The tests the spec reporter showed in `output`: `✔ name (1.2ms)`, `✖ …` or `﹣ …`. */
export const seenTests = (output: string): string[] => [...output.split('✖ failing tests:')[0]!.matchAll(/^\s*[✔✖﹣] (.+?) \(\d+(?:\.\d+)?ms\)/gm)].map((m) => m[1]!);

/** The names `other` shows more often than `run` does, i.e. the tests `run` lost. */
export function missingTests(run: readonly string[], other: readonly string[]): string[] {
  const left = new Map<string, number>();
  for (const n of run) left.set(n, (left.get(n) ?? 0) + 1);
  const lost: string[] = [];
  for (const n of other) {
    const have = left.get(n) ?? 0;
    if (have > 0) left.set(n, have - 1);
    else lost.push(n);
  }
  return lost;
}

/** One run of `files`: the unit files, the page files one at a time, then the Playwright specs, in a temp folder and HOME of their own, niced. */
async function oneRun(name: string, files: Record<Group, string[]>, logDir: string, allowedHere: readonly string[] = []): Promise<RunResult> {
  const started = Date.now();
  const tmp = mkdtempSync(path.join(tmpdir(), 'bulbboard-diff-run-'));
  const scratch = makeScratch('bulbboard-diff-home-');
  const { NODE_TEST_CONTEXT: _context, ...rest } = process.env;
  const env = { ...testEnv({ ...rest, TMPDIR: `${tmp}/` }, scratch), BULBBOARD_DIFF_RUN: name };
  let pass = 0;
  let fail = 0;
  let skipped = 0;
  let cancelled = 0;
  let todo = 0;
  const seen: string[] = [];
  let detail = '';
  let whole = '';
  let crashed = false;
  for (const group of GROUPS) {
    if (!files[group].length) continue;
    const output = await new Promise<string>((resolve) => {
      const child = spawn(process.execPath, nodeArgs(group, files[group]), { stdio: ['ignore', 'pipe', 'pipe'], env });
      try {
        if (child.pid) os.setPriority(child.pid, 10);
      } catch {
        // niceness is a courtesy
      }
      let out = '';
      child.stdout.on('data', (c: Buffer) => (out += c.toString('utf8')));
      child.stderr.on('data', (c: Buffer) => (out += c.toString('utf8')));
      child.on('close', (code) => {
        if (code !== 0 && !total(out, 'fail')) crashed = true;
        resolve(out);
      });
    });
    whole += output;
    pass += total(output, 'pass');
    fail += total(output, 'fail');
    skipped += total(output, 'skipped');
    cancelled += total(output, 'cancelled');
    todo += total(output, 'todo');
    seen.push(...seenTests(output));
    for (const line of output.split('\n')) if (/^\s*✖ /.test(line) && !/failing tests/.test(line)) detail += `${line.trim()}\n`;
  }
  const ok = !crashed && fail === 0 && cancelled === 0 && todo === 0 && pass > 0;
  if (cancelled || todo) detail += `${cancelled} cancelled and ${todo} todo: those tests did not run to the end, so nothing was checked for them\n`;
  if (!ok) detail = `${detail}${keepOutput(name, whole, logDir)}\n`;
  rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
  rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
  // A skip the reporter named and test/allowed-skips.json allows on this OS is fine in a gate run; one it did not name cannot be on the list.
  const named = skippedTests(whole);
  const refusedSkips = named.filter((s) => !allowedHere.includes(s.name)).length + Math.max(0, skipped - named.length);
  return { name, pass, fail, skipped, cancelled, todo, seen, output: whole, ms: Date.now() - started, ok, detail: detail.trim(), refusedSkips };
}

/** The whole output of a run that is not ok, for what the short list leaves out (a crash, a timeout, a full disk, the cancelled or lost tests); returns the line that names the file. */
function keepOutput(name: string, output: string, logDir: string): string {
  mkdirSync(logDir, { recursive: true });
  const log = path.join(logDir, `bulbboard-diff-${name}-${Date.now()}.log`);
  writeFileSync(log, output);
  return `Full output: ${log}`;
}

export const summaryLine = (r: RunResult): string => `${r.ok ? 'ok  ' : 'FAIL'} ${r.name}: ${r.pass} passed, ${r.fail} failed, ${r.cancelled} cancelled, ${r.skipped} skipped in ${(r.ms / 1000).toFixed(1)}s`;

/**
 * Runs of the same files must show the same tests. One that shows fewer than another lost some (a test file that
 * died before it reported, a test that never started): it fails, with the names it lacks. Returns the runs as they are, or failed.
 */
export function compareRuns(runs: RunResult[], logDir: string): RunResult[] {
  return runs.map((r) => {
    const lost = new Map<string, number>();
    for (const other of runs) {
      const counts = new Map<string, number>();
      for (const n of missingTests(r.seen, other.seen)) counts.set(n, (counts.get(n) ?? 0) + 1);
      for (const [n, c] of counts) lost.set(n, Math.max(lost.get(n) ?? 0, c));
    }
    if (!lost.size) return r;
    const names = [...lost].map(([n, c]) => (c > 1 ? `${n} (x${c})` : n));
    const kept = r.ok ? `\n${keepOutput(r.name, r.output, logDir)}` : '';
    return { ...r, ok: false, detail: `${r.detail}\n${r.name} lost ${names.length} tests that other runs of the same files showed: ${names.join('; ')}${kept}`.trim() };
  });
}

export interface DiffOptions {
  root?: string;
  /** The files changed, instead of asking git. */
  changed?: string[];
  /** The part of `changed` that is new, instead of asking git. */
  added?: string[];
  write?: (text: string) => void;
  serial?: number;
  parallel?: number;
  /** Where the log of a failed run goes: BULBBOARD_DIFF_LOGS, else the temp folder. A test points it at a folder of its own. */
  logDir?: string;
  /** The timer of the time limit of mutation-check --dry; a test fires it by hand. */
  dryTimer?: Timer;
  /** The skips a gate run lets pass (default: test/allowed-skips.json) and the OS they are read for (default: this one). */
  allowedSkips?: AllowedSkip[];
  os?: string;
}

/** The whole `npm run test:diff`: returns the exit code. */
export async function main(argv: string[], options: DiffOptions = {}): Promise<number> {
  const write = options.write ?? ((text: string) => void process.stdout.write(text));
  const root = options.root ?? ROOT;
  const logDir = options.logDir ?? process.env.BULBBOARD_DIFF_LOGS ?? tmpdir();
  if (argv.includes('--full')) return fullSuite(argv.filter((a) => a !== '--full'));
  const baseAt = argv.indexOf('--base');
  const base = baseAt >= 0 ? argv[baseAt + 1] : undefined;
  const named = argv.filter((a, i) => !a.startsWith('--') && (baseAt < 0 || i !== baseAt + 1) && a.endsWith('.ts')).map((a) => path.resolve(root, a));
  // --only <group>: the files of that group alone (CI runs the unit tests whole, and takes the page tests from here).
  // --once: every chosen file in one run, not 3 in a row and 3 in parallel (CI: a run that is not a test of flakiness).
  const onlyAt = argv.indexOf('--only');
  const only = onlyAt >= 0 ? (argv[onlyAt + 1] as Group | undefined) : undefined;
  if (onlyAt >= 0 && !(GROUPS as readonly (string | undefined)[]).includes(only)) {
    write(`# --only takes one of: ${GROUPS.join(', ')}.\n`);
    return 1;
  }
  const once = argv.includes('--once');
  let tiers: Tiers = { tier1: named, tier2: [] };
  let wide = false;
  let changedCount = 0;
  if (!named.length) {
    const from = options.changed ? null : resolveBase(root, base ?? 'main');
    const changed = options.changed ?? changedFiles(root, from!);
    tiers = tiersOf(root, changed, options.added ?? (from ? addedFiles(root, from) : []));
    wide = changed.length > 0 && !only;
    changedCount = changed.length;
  }
  if (only) {
    const inGroup = new Set(testFiles(path.join(root, 'test'))[only]);
    tiers = { tier1: tiers.tier1.filter((f) => inGroup.has(f)), tier2: tiers.tier2.filter((f) => inGroup.has(f)) };
  }
  if (once) tiers = { tier1: [...new Set([...tiers.tier1, ...tiers.tier2])].sort(), tier2: [] };
  const what = `${only ? `${only} ` : ''}test files`;
  if (once) write(`# ${named.length ? `${named.length} ${what} named` : `${changedCount} files changed; ${tiers.tier1.length} ${what} affected`}, each run once.\n`);
  else if (named.length) write(`# ${named.length} ${what} named, all in tier 1.\n`);
  else write(`# ${changedCount} files changed; ${tiers.tier1.length + tiers.tier2.length} ${what} affected: ${tiers.tier1.length} in tier 1 (3 in a row, 3 in parallel), ${tiers.tier2.length} in tier 2 (once).\n`);
  const list = (title: string, files: string[]) => {
    write(`# ${title}:\n`);
    for (const f of files) write(`#   ${path.relative(root, f)}\n`);
  };
  list('Tier 1', tiers.tier1);
  list('Tier 2', tiers.tier2);
  const dry = wide ? await dryCheck(root, options.dryTimer ?? realTimer) : null;
  if (!tiers.tier1.length && !tiers.tier2.length && !dry) {
    write('# No test file is affected: nothing ran. Typecheck still has to pass.\n');
    return 0;
  }
  const all = testFiles(path.join(root, 'test'));
  const split = (chosen: string[]): Record<Group, string[]> => {
    const files = Object.fromEntries(GROUPS.map((g) => [g, all[g].filter((f) => chosen.includes(f))])) as Record<Group, string[]>;
    // A named file outside test/ lands with its group (scripts/browser-tests.ts), else with the unit files.
    const outside = chosen.filter((f) => !GROUPS.some((g) => files[g].includes(f)));
    const found = byGroup(outside, root);
    for (const f of outside) files[GROUPS.find((g) => found[g].includes(f)) ?? 'unit'].push(f);
    return files;
  };
  const nSerial = options.serial ?? (once ? 1 : 3);
  const nParallel = options.parallel ?? (once ? 0 : 3);
  // A gate run (CI set) with --once has no other run to catch what a skip hides: a skipped test fails it, as in npm test.
  const strict = once && ciSet(process.env);
  // The skips test/allowed-skips.json lets a gate run pass on this OS (a macOS-only page test on Linux), as npm test does.
  const allowedHere = (options.allowedSkips ?? (strict ? loadAllowedSkips() : [])).filter((a) => a.os === (options.os ?? process.platform)).map((a) => a.name);
  const run = async (name: string, files: Record<Group, string[]>): Promise<RunResult> => {
    const r = await oneRun(name, files, logDir, allowedHere);
    if (!strict || !r.refusedSkips) return r;
    return { ...r, ok: false, detail: `${r.detail}\n${r.skipped} skipped: a gate run needs every test to run (${r.refusedSkips} not on test/allowed-skips.json for this system)`.trim() };
  };
  const results: RunResult[] = [];
  const seconds = (from: number) => `${((Date.now() - from) / 1000).toFixed(1)}s`;
  if (tiers.tier1.length) {
    const files = split(tiers.tier1);
    const started = Date.now();
    for (let i = 1; i <= nSerial; i++) {
      const r = await run(`serial-${i}`, files);
      results.push(r);
      write(`${summaryLine(r)}\n`);
    }
    const parallel = await Promise.all(Array.from({ length: nParallel }, (_, i) => run(`parallel-${i + 1}`, files)));
    for (const r of parallel) write(`${summaryLine(r)}\n`);
    // The same files must show the same tests in every run: a run with fewer lost some, even when node counted none cancelled.
    results.push(...parallel);
    const before = [...results];
    const compared = compareRuns(results, logDir);
    results.length = 0;
    results.push(...compared);
    for (const r of results) if (!r.ok && before.find((o) => o.name === r.name)?.ok) write(`${summaryLine(r)}\n`);
    write(`# Tier 1 took ${seconds(started)}.\n`);
  }
  if (tiers.tier2.length) {
    const started = Date.now();
    const r = await run('tier2-once', split(tiers.tier2));
    results.push(r);
    write(`${summaryLine(r)}\n`);
    write(`# Tier 2 took ${seconds(started)}.\n`);
  }
  if (dry) {
    write(`${dry.ok ? 'ok  ' : 'FAIL'} mutation-check --dry: ${dry.line}\n`);
    results.push({ name: 'mutation-check --dry', pass: dry.ok ? 1 : 0, fail: dry.ok ? 0 : 1, skipped: 0, cancelled: 0, todo: 0, seen: [], output: '', ms: 0, ok: dry.ok, detail: dry.ok ? '' : dry.output.trim(), refusedSkips: 0 });
  }
  for (const r of results) if (!r.ok && r.detail) write(`# ${r.name} failures:\n${r.detail.split('\n').map((l) => `#   ${l}`).join('\n')}\n`);
  const bad = results.filter((r) => !r.ok).length;
  write(bad ? `# ${bad} of ${results.length} runs failed: a test that fails in some runs is flaky; fix it, do not rerun it.\n` : `# ${results.length} of ${results.length} runs passed.\n`);
  return bad ? 1 : 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) {
  process.exitCode = await main(process.argv.slice(2));
}
