// npm test: the test files in two runs (scripts/browser-tests.ts says which file is in which). The unit
// tests run in parallel under node --test; then the page tests (test/e2e), through scripts/e2e-run.ts on
// Playwright's own workers (half the cores, 1 to 4: test/e2e/playwright.config.ts).
//
//   node scripts/test.ts              every run, the unit tests first
//   node scripts/test.ts unit         the unit tests only (npm run test:unit)
//   node scripts/test.ts e2e          the page tests only
//
// Quiet by default: per run the totals (the `ℹ pass` / `ℹ fail` lines the release gate greps) and every
// failure with its message. The whole log, passing tests and stack traces too, goes to a file whose path
// is printed at the end (BULBBOARD_TEST_LOG picks the path; else the temp folder). Why: a long log in
// a worker's conversation is read again on every later reply. For the whole output on the screen:
//
//   node scripts/test.ts --verbose     or     BULBBOARD_TEST_VERBOSE=1 npm test
//
// Any other argument goes to node --test, such as --test-concurrency=2 for the unit tests or
// --test-name-pattern (the Playwright run takes that one as --grep).
//
// Each run gets a temp folder of its own (TMPDIR); what the tests leave in it is named after the totals.
//
// Gate mode, for a release (docs/updates.md) and CI: a run passes only when every test ran and left
// nothing in the temp folder. A skipped or todo test fails it, and so does a run of no tests; so does a Playwright
// run without Playwright's Chromium (scripts/e2e-run.ts: test/chrome-gate.test.ts), and a Playwright spec left
// with test.only (forbidOnly). The one exception is a skip
// on the list in test/allowed-skips.json (test name, OS, reason): it passes on that OS, and the gate prints
// it by name. On with --gate or with CI set:
//
//   node scripts/test.ts --gate     or     CI=1 npm test
import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { GROUPS, type Group, TEST_DIR, ciSet, runArgs, testFiles } from './browser-tests.ts';
import { isolatedEnv, makeScratch } from './isolated-env.ts';
import { type CountGroup, countLine, readBaseline, recordRun, totalOf } from './test-counts.ts';

/** The tests a gate run may skip, by OS (process.platform): see docs/testing.md. */
export const ALLOWED_SKIPS_FILE = path.join(TEST_DIR, 'allowed-skips.json');
export interface AllowedSkip {
  /** The test's own name, as the spec reporter prints it (not the suite's). */
  name: string;
  /** process.platform: darwin, linux or win32. */
  os: string;
  reason: string;
}
export { GROUPS, type Group, testFiles };

/** What the run of each group is called in the output. */
const HEADERS: Record<Group, string> = { unit: 'Unit tests', e2e: 'Page tests in Playwright' };

/**
 * The runs of `npm test`, in order: the groups asked for, else every group; a folder with no Playwright spec
 * (a fixture folder of a test) has no e2e run unless it is asked for.
 */
export const runsOf = (files: Record<Group, string[]>, asked: Group[] = []): Group[] => (asked.length ? asked : GROUPS.filter((g) => g !== 'e2e' || files.e2e.length > 0));

/** The node arguments for one group's run, `extra` passed on (scripts/browser-tests.ts). */
export const nodeArgs = (group: Group, files: string[], extra: string[] = []): string[] => runArgs(group, files, extra);

/**
 * What the quiet run shows of one run's log: the `# ...` lines the runner and the tests print on purpose,
 * the totals, and the "failing tests" section (name and message of each) without the stack frames of
 * node's own files. Passing tests, console noise and stack traces stay in the log file.
 */
export function quietReport(log: string): string {
  const lines = log.split('\n');
  const out: string[] = [];
  let inFailures = false;
  for (const line of lines) {
    if (/^✖ failing tests:/.test(line)) inFailures = true;
    if (inFailures) {
      if (/^\s+at .*(node:|node_modules)/.test(line)) continue;
      out.push(line);
    } else if (/^ℹ (tests|suites|pass|fail|cancelled|skipped|todo|duration_ms) /.test(line) || /^# /.test(line)) out.push(line);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}

/** The environment of a test run: `base` with a scratch config folder under `scratch`, and a scratch HOME (scripts/isolated-env.ts). */
export const testEnv = (base: NodeJS.ProcessEnv, scratch: string): NodeJS.ProcessEnv => isolatedEnv(base, scratch);

/** Runs node with `args`; the output goes to the log, and to `write` as it comes (verbose) or not at all. Resolves with the exit code and the output. */
export function run(args: string[], logFile: string, live: ((chunk: string) => void) | null, gate: boolean, tmp?: string): Promise<{ code: number; signal: NodeJS.Signals | null; output: string }> {
  return new Promise((resolve) => {
    // Not inside another test run's context: started by a test, node --test would take this one for a child of it.
    const { NODE_TEST_CONTEXT: _context, ...rest } = process.env;
    // Its own scratch HOME and config folder (scripts/isolated-env.ts), outside `tmp`, which is checked for leftovers.
    const scratch = makeScratch('bulbboard-test-home-');
    const env = testEnv({ ...rest, ...(gate ? { CI: rest.CI || '1' } : {}), ...(tmp ? { TMPDIR: `${tmp}/` } : {}) }, scratch);
    const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'], env });
    child.on('close', () => rmSync(scratch, { recursive: true, force: true, maxRetries: 3 }));
    let output = '';
    const take = (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      output += text;
      appendFileSync(logFile, text);
      live?.(text);
    };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    // 'close', not 'exit': at 'exit' the pipes may still hold the end of the output, the totals and the failures.
    child.on('close', (code, signal) => resolve({ code: code ?? (signal ? 1 : 0), signal, output }));
  });
}

export interface MainOptions {
  dir?: string;
  logFile?: string;
  verbose?: boolean;
  /** Gate mode (see the top of this file); else --gate or CI decides. */
  gate?: boolean;
  write?: (text: string) => void;
  /** The gate's allowed skips (default: test/allowed-skips.json) and the OS they are read for (default: this one). */
  allowedSkips?: AllowedSkip[];
  os?: string;
  /** The test count line and the record for the release script (scripts/test-counts.ts): on for the real test folder only. */
  counts?: boolean;
}

/**
 * The allowed skips from `file` (a JSON array of { name, os, reason }), checked: every entry names a test, an
 * OS and a reason, and no entry is listed twice. Throws when it is not so, so a typo cannot allow a skip.
 */
export function loadAllowedSkips(file = ALLOWED_SKIPS_FILE): AllowedSkip[] {
  const list: unknown = JSON.parse(readFileSync(file, 'utf8'));
  if (!Array.isArray(list)) throw new Error(`${file}: expected a JSON array of { name, os, reason }`);
  const seen = new Set<string>();
  return list.map((entry: unknown, i) => {
    const e = entry as Partial<AllowedSkip> | null;
    for (const key of ['name', 'os', 'reason'] as const) {
      if (typeof e?.[key] !== 'string' || !e[key]!.trim()) throw new Error(`${file}: entry ${i} has no "${key}"`);
    }
    const key = `${e!.os}\0${e!.name}`;
    if (seen.has(key)) throw new Error(`${file}: "${e!.name}" is listed twice for ${e!.os}`);
    seen.add(key);
    return { name: e!.name!, os: e!.os!, reason: e!.reason! };
  });
}

/** The tests (and suites) the spec reporter shows as skipped in `output`: `﹣ name (1.2ms) # reason`. */
export function skippedTests(output: string): { name: string; reason: string }[] {
  const found: { name: string; reason: string }[] = [];
  for (const line of output.split('\n')) {
    const m = /^\s*﹣ (.+?) \(\d+(?:\.\d+)?ms\)(?: # (.*))?$/.exec(line);
    if (m) found.push({ name: m[1]!, reason: m[2] ?? '' });
  }
  return found;
}

/**
 * Why a run fails the gate although its tests passed: tests that were skipped (and not on `allowed`, the
 * names allowed on this OS) or left todo, or no test at all. Null when every test ran, bar the allowed skips.
 * Reads the totals node --test prints last. `end`, how node --test ended, goes into the reason when there are no
 * totals, with the last line it printed: in CI the full log is gone with the runner, so this is all there is to go on.
 */
export function gateProblem(output: string, allowed: readonly string[] = [], end?: { code: number; signal: NodeJS.Signals | null }): string | null {
  const total = (name: string): number | null => {
    const found = [...output.matchAll(new RegExp(`^ℹ ${name} (\\d+)$`, 'gm'))].at(-1);
    return found ? Number(found[1]) : null;
  };
  const tests = total('tests');
  if (tests === null) {
    if (!end) return 'no totals in the output: the run did not finish';
    const how = end.signal ? `ended by ${end.signal}` : `exited with code ${end.code}`;
    const last = output.split('\n').map((l) => l.trim()).filter(Boolean).at(-1);
    return `no totals in the output: the run did not finish (node --test ${how}; its last line: ${last ? JSON.stringify(last.slice(0, 200)) : 'none'})`;
  }
  if (tests === 0) return 'no tests ran';
  const skipped = total('skipped') ?? 0;
  const todo = total('todo') ?? 0;
  const named = skippedTests(output);
  const refused = named.filter((s) => !allowed.includes(s.name));
  // A skip the reporter did not name cannot be on the list, so it fails too.
  const unnamed = skipped > named.length;
  if (todo || refused.length || unnamed) {
    const which = refused.length ? `; not allowed: ${[...new Set(refused.map((s) => `"${s.name}"`))].join(', ')} (test/allowed-skips.json lists the skips a gate run allows)` : '';
    return `${skipped} skipped and ${todo} todo of ${tests}; a gate run needs every test to run${which}`;
  }
  return null;
}

/** The lines that tell a gate run which skips it let pass, by name; empty when there were none. */
export function allowedSkipLines(output: string, allowed: readonly AllowedSkip[], os: string): string[] {
  const names = new Set(allowed.filter((a) => a.os === os).map((a) => a.name));
  const reasons = new Map(allowed.filter((a) => a.os === os).map((a) => [a.name, a.reason]));
  const used = [...new Set(skippedTests(output).map((s) => s.name))].filter((n) => names.has(n));
  if (!used.length) return [];
  return [`# Gate: skips allowed on ${os} by test/allowed-skips.json: ${used.length}`, ...used.map((n) => `#   ${n}: ${reasons.get(n)}`)];
}

/** What a run left in its own temp folder; a folder gone already counts as nothing left. */
export function leftBehind(dir: string): string[] {
  try {
    return readdirSync(dir).sort();
  } catch {
    return [];
  }
}

/**
 * Ends (SIGKILL) the processes a run left running: any whose command line names its temp folder (a helper a
 * test started with a file in it, and did not end), so it neither writes into the next run nor spins for
 * hours. Returns them as "pid command", and why the list could not be read, if it could not (then nothing is
 * ended). `table` is `ps`'s list, one "pid command" a line.
 */
export function endLeftRunning(dir: string, table = (): string => execFileSync('ps', ['-axww', '-o', 'pid=,command='], { encoding: 'utf8', timeout: 10_000 })): { ended: string[]; unlisted: string | null } {
  let real = dir;
  try {
    real = realpathSync(dir);
  } catch {}
  const names = [...new Set([dir, real])];
  let lines: string[];
  try {
    lines = table().split('\n');
  } catch (err) {
    return { ended: [], unlisted: (err instanceof Error ? err.message : String(err)).split('\n')[0]! };
  }
  const found: string[] = [];
  for (const line of lines) {
    const match = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (!match || Number(match[1]) === process.pid || !names.some((name) => match[2]!.includes(name))) continue;
    try {
      process.kill(Number(match[1]), 'SIGKILL');
    } catch {}
    found.push(`${match[1]} ${match[2]!.slice(0, 80)}`);
  }
  return { ended: found, unlisted: null };
}

/** The whole `npm test`: returns the exit code. */
export async function main(argv: string[], options: MainOptions = {}): Promise<number> {
  const write = options.write ?? ((text: string) => void process.stdout.write(text));
  const verbose = options.verbose ?? (argv.includes('--verbose') || /^(1|true)$/i.test(process.env.BULBBOARD_TEST_VERBOSE ?? ''));
  const gate = options.gate ?? (argv.includes('--gate') || ciSet(process.env));
  const args = argv.filter((a) => a !== '--verbose' && a !== '--gate');
  const logFile = options.logFile ?? process.env.BULBBOARD_TEST_LOG ?? path.join(tmpdir(), `bulbboard-test-${new Date().toISOString().replace(/[:.]/g, '-')}.log`);
  writeFileSync(logFile, '');
  const asked = args.filter((a): a is Group => (GROUPS as readonly string[]).includes(a));
  const extra = args.filter((a) => !(GROUPS as readonly string[]).includes(a));
  const files = testFiles(options.dir);
  const allowedSkips = gate ? (options.allowedSkips ?? loadAllowedSkips()) : [];
  const os = options.os ?? process.platform;
  const allowedHere = allowedSkips.filter((a) => a.os === os).map((a) => a.name);
  // The count is of a whole run: not with a name pattern or other node arguments, not on a fixture folder.
  const counting = options.counts ?? (options.dir === undefined && extra.length === 0);
  const baseline = counting ? readBaseline() : null;
  const counted: Partial<Record<CountGroup, number>> = {};
  let failed = false;
  const groups = runsOf(files, asked);
  // Both page runs count as the page tests (scripts/test-counts.ts): one line for them, after the last.
  const lastPageGroup = groups.filter((g) => g !== 'unit').at(-1);
  for (const group of groups) {
    const header = `\n# ${HEADERS[group]}: ${files[group].length} files\n\n`;
    write(header);
    appendFileSync(logFile, header);
    // Both runs go ahead when the first fails, so one CI run tells about both.
    // A temp folder of the run's own: what a test leaves behind in it shows (and fails a gate run).
    const tmp = mkdtempSync(path.join(tmpdir(), 'bulbboard-test-run-'));
    const { code, signal, output } = await run(nodeArgs(group, files[group], extra), logFile, verbose ? write : null, gate, tmp);
    // Processes first: one still running can write into the folder as it is listed.
    const { ended: running, unlisted } = endLeftRunning(tmp);
    const left = leftBehind(tmp);
    rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
    if (!verbose) write(quietReport(output));
    if (code !== 0) failed = true;
    const count = counting ? totalOf(output) : null;
    const name = group === 'unit' ? 'unit' : 'page';
    if (count !== null) counted[name] = (counted[name] ?? 0) + count;
    const lines = [
      count !== null && (name === 'unit' || group === lastPageGroup) ? countLine(name, counted[name]!, baseline) : null,
      left.length ? `# Left in the temp folder by the ${name} tests: ${left.length} (${left.slice(0, 5).join(', ')}${left.length > 5 ? ', …' : ''})` : null,
      gate && left.length ? `# Gate: the ${name} tests fail it: a test left files in the temp folder` : null,
      running.length ? `# Left running by the ${name} tests, now ended: ${running.length} (${running.slice(0, 3).join('; ')}${running.length > 3 ? '; …' : ''})` : null,
      gate && running.length ? `# Gate: the ${name} tests fail it: a test left a process running` : null,
      unlisted ? `# Could not list the processes the ${name} tests may have left running: ${unlisted}` : null,
      gate ? ((problem) => (problem ? `# Gate: the ${name} tests fail it: ${problem}` : null))(gateProblem(output, allowedHere, { code, signal })) : null,
      ...(gate ? allowedSkipLines(output, allowedSkips, os) : []),
    ].filter((line): line is string => line !== null);
    if (lines.length) {
      write(`${lines.join('\n')}\n`);
      appendFileSync(logFile, `${lines.join('\n')}\n`);
    }
    if (gate && lines.some((l) => l.startsWith('# Gate: ') && !l.startsWith('# Gate: skips allowed'))) failed = true;
  }
  if (counting && !failed && counted.unit !== undefined && counted.page !== undefined) {
    const note = recordRun(counted);
    if (note) write(`${note}\n`);
  }
  write(`\n# Full log${verbose ? '' : ' (passing tests and stack traces too; --verbose prints it all)'}: ${logFile}\n`);
  return failed ? 1 : 0;
}

// Run as a script (npm test). The same test as import.meta.main.
if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) {
  process.exitCode = await main(process.argv.slice(2));
}
