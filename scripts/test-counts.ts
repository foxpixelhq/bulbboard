// The test count the release gate prints: per run (unit, page) the tests that ran and the change since the last
// release. How it works, in three small parts:
//   test/test-counts.json   tracked: { version, unit, page }, the count at that release.
//   .cache/test-counts.json  not tracked: what the last whole `npm test` counted and the tree it ran on (the
//                            tree of HEAD, not the commit: a merge or a clone makes another commit of the same
//                            files). scripts/test.ts writes it after a run of both groups with no extra
//                            arguments, on a clean working tree only.
//   npm run release          copies the last-run counts into test/test-counts.json, in the release commit, when
//                            the run was on the tree being released; else it leaves the file and says so.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.join(import.meta.dirname, '..');
export const BASELINE_FILE = path.join(ROOT, 'test', 'test-counts.json');
export const LAST_RUN_FILE = path.join(ROOT, '.cache', 'test-counts.json');

export type CountGroup = 'unit' | 'page';
export interface Baseline {
  version: string;
  unit: number;
  page: number;
}
export interface LastRun extends Partial<Record<CountGroup, number>> {
  /** The tree of HEAD (git rev-parse HEAD^{tree}) the run was on. */
  tree: string;
}

/** The tree of HEAD in `root`, and whether the working tree differs from it (changed or untracked files); null when git cannot say. */
export function treeOf(root = ROOT): { tree: string; dirty: boolean } | null {
  try {
    const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8', timeout: 10_000, cwd: root }).trim();
    return { tree: git('rev-parse', 'HEAD^{tree}'), dirty: git('status', '--porcelain') !== '' };
  } catch {
    return null;
  }
}

/** The last `ℹ tests N` total of a node --test run's output, or null when it printed none. */
export function totalOf(output: string): number | null {
  const found = [...output.matchAll(/^ℹ tests (\d+)$/gm)].at(-1);
  return found ? Number(found[1]) : null;
}

const readJson = (file: string): unknown => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
};

/** The tracked counts at the last release, or null when the file is missing or not { version, unit, page }. */
export function readBaseline(file = BASELINE_FILE): Baseline | null {
  const b = readJson(file) as Partial<Baseline> | null;
  return b && typeof b.version === 'string' && Number.isInteger(b.unit) && Number.isInteger(b.page) ? (b as Baseline) : null;
}

/** The one line a run prints: `# Test count: unit 3200 (+12 since v0.86.3)`. Without a baseline, just the count. */
export function countLine(group: CountGroup, count: number, baseline: Baseline | null): string {
  if (!baseline) return `# Test count: ${group} ${count}`;
  const change = count - baseline[group];
  return `# Test count: ${group} ${count} (${change > 0 ? '+' : change < 0 ? '−' : '±'}${Math.abs(change)} since v${baseline.version})`;
}

/** Writes what a whole run counted, with the tree it ran on, for the release script. */
export function writeLastRun(run: LastRun, file = LAST_RUN_FILE): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(run)}\n`);
}

/**
 * What `npm test` does after a whole run: records the counts for the release script, on the tree of HEAD in `root`,
 * unless the working tree has changes. Returns a line saying why nothing was recorded, or null when it was.
 */
export function recordRun(counted: Partial<Record<CountGroup, number>>, root = ROOT, file = LAST_RUN_FILE): string | null {
  const at = treeOf(root);
  if (!at) return '# Test count not recorded for the release: git could not say which tree this ran on';
  if (at.dirty) return '# Test count not recorded for the release: the working tree has changes (a release takes the count of a clean tree)';
  writeLastRun({ tree: at.tree, ...counted }, file);
  return null;
}

/**
 * For the release script: writes test/test-counts.json for `version` from the last whole run when that run was on
 * `tree`. Returns whether the file was written, and a line to tell the person when it was not.
 */
export function recordCounts(version: string, tree: string, files: { baseline?: string; lastRun?: string } = {}): { written: boolean; note: string | null } {
  const baselineFile = files.baseline ?? BASELINE_FILE;
  const lastRunFile = files.lastRun ?? LAST_RUN_FILE;
  // A project that keeps no counts file has nothing to update.
  if (!existsSync(baselineFile)) return { written: false, note: null };
  const last = existsSync(lastRunFile) ? (readJson(lastRunFile) as Partial<LastRun> | null) : null;
  if (!last || last.tree !== tree || !Number.isInteger(last.unit) || !Number.isInteger(last.page)) {
    return { written: false, note: `${path.basename(baselineFile)} was not updated: no whole \`npm test\` run on this tree (${tree.slice(0, 7)}) is recorded (a run on a working tree with changes is not). Run it on a clean checkout, then release again, or update the file by hand.` };
  }
  mkdirSync(path.dirname(baselineFile), { recursive: true });
  writeFileSync(baselineFile, `${JSON.stringify({ version, unit: last.unit, page: last.page }, null, 2)}\n`);
  return { written: true, note: null };
}
