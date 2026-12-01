// Which test files drive a browser, and which runner runs each: the one list npm test (scripts/test.ts),
// npm run test:diff (scripts/test-diff.ts) and the mutation check (scripts/mutation-check.ts) all read, so a
// page test cannot drop out of one of them (docs/testing.md).
//
//   unit     test/**/*.test.ts, none of which drives a browser   node --test, in parallel
//   e2e      test/e2e/**/*.spec.ts, the page tests                Playwright (scripts/e2e-run.ts), its own workers
//
// test/visual/*.spec.ts is the screenshot suite (npm run test:visual): none of these.
import { readdirSync } from 'node:fs';
import path from 'node:path';

export const GROUPS = ['unit', 'e2e'] as const;
export type Group = (typeof GROUPS)[number];
export type Runner = 'node' | 'playwright';

const ROOT = path.join(import.meta.dirname, '..');
export const TEST_DIR = path.join(ROOT, 'test');
/** The Playwright page tests, under the test folder. */
export const E2E_DIR = 'e2e';
/** The runner of the e2e group in the checkout at `root`: Playwright with node --test's totals (scripts/e2e-run.ts). */
export const e2eRunIn = (root = ROOT): string => path.join(root, 'scripts', 'e2e-run.ts');
/** What every node --test run gets: a test that hangs ends here, and an open handle does not keep the run alive. */
const COMMON = ['--test-timeout=120000', '--test-force-exit'];

/** Whether CI is set the way npm test reads it (1 or true): gate mode, and WebKit in the Playwright run. */
export const ciSet = (env: NodeJS.ProcessEnv): boolean => /^(1|true)$/i.test(env.CI ?? '');

/** Whether the Playwright run starts WebKit: with CI set, or on a Mac when asked (E2E_WEBKIT=1). */
export const webkitRuns = (env: NodeJS.ProcessEnv): boolean => ciSet(env) || env.E2E_WEBKIT === '1';

/**
 * The group of the file at `file` (a path under `dir`, the test folder), or null when it is no test file of npm test
 * (a helper, a fixture, a visual spec).
 */
export function groupOf(file: string, dir = TEST_DIR): Group | null {
  const rel = path.relative(dir, file).split(path.sep);
  if (file.endsWith('.spec.ts')) return rel[0] === E2E_DIR && rel.length > 1 ? 'e2e' : null;
  if (file.endsWith('.test.ts')) return 'unit';
  return null;
}

/** The runner of a group. */
export const runnerOf = (group: Group): Runner => (group === 'e2e' ? 'playwright' : 'node');
/** Whether a group's tests drive a browser: slow, and run apart from the unit tests. */
export const drivesBrowser = (group: Group | null): boolean => group === 'e2e';

/** The group of a test file (path relative to `root`, or absolute), or null when it is not a test file. */
export function groupOfFile(file: string, root = ROOT): Group | null {
  return groupOf(path.resolve(root, file), path.join(root, 'test'));
}

/** Every test file under `dir` (the test folder), its folders included, by group and sorted. */
export function testFiles(dir = TEST_DIR): Record<Group, string[]> {
  const names = (readdirSync(dir, { recursive: true }) as string[]).filter((name) => /\.(test|spec)\.ts$/.test(name)).sort();
  const groups: Record<Group, string[]> = { unit: [], e2e: [] };
  for (const name of names) {
    const file = path.join(dir, name);
    const group = groupOf(file, dir);
    if (group) groups[group].push(file);
  }
  return groups;
}

/** `files` (any mix of groups, paths relative to `root` or absolute) split by group, in their order; files that are no test are left out. */
export function byGroup(files: string[], root = ROOT): Record<Group, string[]> {
  const groups: Record<Group, string[]> = { unit: [], e2e: [] };
  for (const file of files) {
    const group = groupOfFile(file, root);
    if (group) groups[group].push(file);
  }
  return groups;
}

/**
 * The node arguments that run one group's `files`, `extra` passed on: node --test for unit, scripts/e2e-run.ts for
 * e2e, which takes only --test-name-pattern (as --grep) and --shard=<n>/<of>.
 * `root` is the checkout the run is in (a mutation clone): its own e2e-run, whose config finds its own specs.
 */
export function runArgs(group: Group, files: string[], extra: string[] = [], root = ROOT): string[] {
  if (group === 'e2e') {
    // --shard=<n>/<of> goes to Playwright as it is: CI splits the page tests over runners (.github/workflows/ci.yml).
    const grep = extra.flatMap((a) => (a.startsWith('--test-name-pattern=') ? ['--grep', a.slice('--test-name-pattern='.length)] : /^--shard=\d+\/\d+$/.test(a) ? [a] : []));
    return [e2eRunIn(root), ...grep, ...files];
  }
  return ['--test', ...COMMON, '--test-reporter=spec', ...extra, ...files];
}
