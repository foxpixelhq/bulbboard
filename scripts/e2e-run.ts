// The Playwright page tests (test/e2e) as npm test, test:diff and the mutation check run them: Playwright Test
// with the e2e config (test/e2e/playwright.config.ts), and at the end the same totals and list of failures
// node --test prints (`ℹ tests 12`, `✖ failing tests:`, `test at <file>:<line>`), so the gate, the counts and
// the mutation verdicts read both runners alike (scripts/browser-tests.ts).
//
//   node scripts/e2e-run.ts [--grep <pattern>] [<spec file>...]     every spec when none is named
//
// Each run writes into a results folder of its own under test-results/ (traces of failed tests are kept there
// and named at the end; a passing run leaves nothing), so runs side by side never share one. Without
// Playwright's Chromium it runs no test and says so: in CI, or with --gate, that fails the run.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { userInfo } from 'node:os';
import path from 'node:path';
import { HELD_ENV, heldBy, parseParents } from '../src/heavyRun.ts';
import { ciSet, webkitRuns } from './browser-tests.ts';

const ROOT = path.join(import.meta.dirname, '..');
export const CONFIG = path.join(ROOT, 'test', 'e2e', 'playwright.config.ts');
const E2E = path.dirname(CONFIG);

interface JsonResult {
  status: 'passed' | 'failed' | 'timedOut' | 'skipped' | 'interrupted';
  duration: number;
  errors?: Array<{ message?: string }>;
}
interface JsonTest {
  projectName: string;
  status: 'expected' | 'unexpected' | 'skipped' | 'flaky';
  timeout?: number;
  annotations?: Array<{ type: string; description?: string }>;
  results: JsonResult[];
}
interface JsonSpec {
  title: string;
  file: string;
  line: number;
  column: number;
  tests: JsonTest[];
}
interface JsonSuite {
  title: string;
  file?: string;
  specs?: JsonSpec[];
  suites?: JsonSuite[];
}
export interface JsonReport {
  suites?: JsonSuite[];
  errors?: Array<{ message?: string }>;
  stats?: { duration?: number };
}

/** One test of a report, flat: where it is, its own name, how it ended. */
export interface Outcome {
  file: string;
  line: number;
  column: number;
  name: string;
  project: string;
  ok: boolean;
  skipped: boolean;
  timedOutMs: number | null;
  ms: number;
  message: string;
  reason: string;
}

/** Every test of a Playwright JSON report, once per project, in the report's order. */
export function outcomes(report: JsonReport): Outcome[] {
  const out: Outcome[] = [];
  const walk = (suite: JsonSuite) => {
    for (const spec of suite.specs ?? []) {
      for (const test of spec.tests) {
        const last = test.results.at(-1);
        const skipped = test.status === 'skipped';
        out.push({
          file: spec.file,
          line: spec.line,
          column: spec.column,
          name: spec.title,
          project: test.projectName,
          ok: test.status === 'expected' || skipped,
          skipped,
          timedOutMs: last?.status === 'timedOut' ? (test.timeout ?? 0) : null,
          ms: last?.duration ?? 0,
          message: (last?.errors ?? []).map((e) => e.message ?? '').join('\n').trim(),
          reason: test.annotations?.find((a) => a.type === 'skip' || a.type === 'fixme')?.description ?? '',
        });
      }
    }
    for (const inner of suite.suites ?? []) walk(inner);
  };
  for (const suite of report.suites ?? []) walk(suite);
  return out;
}

// The colour codes Playwright puts in error messages.
const plain = (text: string): string => text.replace(/\u001b\[[0-9;]*m/g, '');

/**
 * What node --test prints at the end of a run, for a Playwright report: a line per skipped test (as the spec
 * reporter does, so the gate's allowed skips find it by name), the failing tests with their file and line, the
 * totals. `dir` is where the report's file names are relative to, from the repo root (test/e2e).
 */
export function nodeStyleSummary(report: JsonReport, dir = 'test/e2e'): string {
  const all = outcomes(report);
  const lines: string[] = [];
  for (const error of report.errors ?? []) lines.push(`# Playwright: ${plain(error.message ?? '').split('\n')[0]}`);
  for (const o of all.filter((t) => t.skipped)) lines.push(`﹣ ${o.name} (${o.ms}ms) # ${o.reason || 'skipped'}`);
  const failed = all.filter((t) => !t.ok);
  if (failed.length) {
    lines.push('', '✖ failing tests:', '');
    for (const o of failed) {
      lines.push(`test at ${dir}/${o.file}:${o.line}:${o.column}`, `✖ ${o.name} [${o.project}] (${o.ms}ms)`);
      if (o.timedOutMs !== null) lines.push(`  test timed out after ${o.timedOutMs}ms`);
      if (o.message) lines.push(...plain(o.message).split('\n').slice(0, 20).map((l) => `  ${l}`));
      lines.push('');
    }
  }
  const pass = all.filter((t) => t.ok && !t.skipped).length;
  const skipped = all.filter((t) => t.skipped).length;
  lines.push(
    `ℹ tests ${all.length}`,
    'ℹ suites 0',
    `ℹ pass ${pass}`,
    `ℹ fail ${failed.length}`,
    'ℹ cancelled 0',
    `ℹ skipped ${skipped}`,
    'ℹ todo 0',
    `ℹ duration_ms ${Math.round(report.stats?.duration ?? 0)}`,
  );
  return `${lines.join('\n')}\n`;
}

/**
 * Where Playwright keeps its browsers for this account. A test run's HOME is a scratch folder
 * (scripts/isolated-env.ts), where Playwright would look and find none: so from the account's own home,
 * unless PLAYWRIGHT_BROWSERS_PATH says.
 */
export function browsersPath(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform, home = userInfo().homedir): string {
  if (env.PLAYWRIGHT_BROWSERS_PATH) return env.PLAYWRIGHT_BROWSERS_PATH;
  if (platform === 'darwin') return path.join(home, 'Library', 'Caches', 'ms-playwright');
  if (platform === 'win32') return path.join(home, 'AppData', 'Local', 'ms-playwright');
  return path.join(home, '.cache', 'ms-playwright');
}

/**
 * The environment of one Playwright run: its own results folder and report file, no colour codes, and
 * Playwright's compile cache under test-results/ (PWTEST_CACHE_DIR, read by playwright/lib/common): left to
 * itself it goes to the temp folder, where a gate run counts it as left behind.
 */
export function runEnv(base: NodeJS.ProcessEnv, where: { results: string; json: string; cache: string }): NodeJS.ProcessEnv {
  return { ...base, E2E_OUTPUT_DIR: where.results, PLAYWRIGHT_JSON_OUTPUT_FILE: where.json, PWTEST_CACHE_DIR: where.cache, FORCE_COLOR: '0' };
}

/**
 * Why this run must not start WebKit here, or null when it may. On a Mac outside GitHub Actions WebKit runs only
 * inside a heavy run (`bulbboard heavy-run --exclusive`): several WebKit browsers at once, beside other heavy
 * work, once took the Mac's WindowServer down and logged the person out. `held` says whether this process runs
 * under a heavy run.
 */
export function webkitRefusal(env: NodeJS.ProcessEnv, platform: NodeJS.Platform, held: () => boolean): string | null {
  if (!webkitRuns(env) || platform !== 'darwin' || env.GITHUB_ACTIONS === 'true' || held()) return null;
  return 'WebKit runs on this Mac only inside a heavy run: bulbboard heavy-run --exclusive -- <command> (CI or E2E_WEBKIT is set here).';
}

/** Whether this process runs under a heavy run: its HELD_ENV names a holder that is one of its ancestors (src/heavyRun.ts). */
function underHeavyRun(): boolean {
  const table = spawnSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8', timeout: 10_000 });
  return heldBy(process.env[HELD_ENV], process.pid, parseParents(table.stdout ?? '')) !== null;
}

/** Whether Playwright's Chromium is installed (npx playwright install chromium). */
async function chromiumInstalled(): Promise<boolean> {
  const { chromium } = await import('playwright-core');
  return existsSync(chromium.executablePath());
}

async function main(argv: string[]): Promise<number> {
  const gate = argv.includes('--gate') || ciSet(process.env);
  const args = argv.filter((a) => a !== '--gate');
  const refused = webkitRefusal(process.env, process.platform, underHeavyRun);
  if (refused) {
    process.stdout.write(`# ${refused}\n${nodeStyleSummary({})}`);
    return 1;
  }
  // Read by playwright-core as it loads, here and in the run below.
  process.env.PLAYWRIGHT_BROWSERS_PATH = browsersPath(process.env);
  if (!(await chromiumInstalled())) {
    process.stdout.write(`# Playwright's Chromium is not installed: npx playwright install chromium\n${nodeStyleSummary({})}`);
    return gate ? 1 : 0;
  }
  const id = `${process.pid}-${Date.now()}`;
  const results = path.join(ROOT, 'test-results', `e2e-${id}`);
  const json = path.join(ROOT, 'test-results', `e2e-${id}.json`);
  mkdirSync(path.dirname(json), { recursive: true });
  // Paths relative to the e2e folder: Playwright matches them as patterns against each spec's path.
  const files = args.map((a, i) => (args[i - 1] === '--grep' || a.startsWith('-') ? a : path.relative(E2E, path.resolve(a)) || '.'));
  const cli = createRequire(import.meta.url).resolve('@playwright/test/cli');
  const code = await new Promise<number>((resolve) => {
    const child = spawn(process.execPath, [cli, 'test', '--config', CONFIG, '--reporter=list,json', ...files], {
      cwd: ROOT,
      stdio: ['ignore', 'inherit', 'inherit'],
      env: runEnv(process.env, { results, json, cache: path.join(ROOT, 'test-results', 'e2e-transform-cache') }),
    });
    child.on('close', (c, signal) => resolve(c ?? (signal ? 1 : 0)));
  });
  let report: JsonReport = { errors: [{ message: `Playwright wrote no report (exit ${code})` }] };
  try {
    report = JSON.parse(readFileSync(json, 'utf8')) as JsonReport;
  } catch {}
  rmSync(json, { force: true });
  process.stdout.write(`\n${nodeStyleSummary(report)}`);
  if (code === 0) rmSync(results, { recursive: true, force: true });
  else if (existsSync(results)) process.stdout.write(`# Traces of the failed tests: ${path.relative(ROOT, results)}\n`);
  return code === 0 && !outcomes(report).some((o) => !o.ok) ? 0 : 1;
}

if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) {
  process.exitCode = await main(process.argv.slice(2));
}
