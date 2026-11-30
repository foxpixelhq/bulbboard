import type { Runner } from './run.ts';

/**
 * The oldest Claude Code Bulbboard is checked against, declared here and nowhere else (test/claude-version.test.ts
 * holds it to package.json, the README and docs/claude-dependencies.md, and to the newest recording in
 * test/fixtures). It is 2.1.330 because 2.1.319 to 2.1.325 fixed how Bash deny and ask rules match a command
 * (`sudo`, `env`, quoted words, compound commands), and the rules that hold a worker's push, merge and pull
 * request are such rules. Recordings from older versions stay as samples. An older claude may still work; it is
 * a warning, never a reason not to start.
 */
export const MIN_CLAUDE_VERSION = '2.1.330';

/**
 * The newest Claude Code whose `claude --help` was read by hand, in a terminal. The checkup does not run
 * `--help` itself: without a terminal Claude Code may take the text as a prompt and run model turns (seen on
 * 2026-11-13). For this version and older, the flags and commands the checkup names (src/checkup.ts: the
 * flags, COMMANDS and the review sandbox flags of src/review.ts) are known to be listed; for a newer one they are left open. After an update run
 * `node scripts/record-fixtures.ts --only help` (it runs --help under a pty), compare the new
 * test/fixtures/claude-help.<version>.recorded.txt with the one before, then raise this to that version;
 * test/claude-version.test.ts holds it to the newest such recording.
 */
export const HELP_RECORDED_VERSION = '2.1.332';

/** The surface name of the version check in the checkup; Calls for you shows it apart from the others. */
export const CLAUDE_VERSION_CHECK = 'Claude Code version';

const parts = (version: string) => version.split('.').map(Number);

/** Negative when `a` is older than `b`, positive when newer, 0 when equal; number by number. */
export function compareVersions(a: string, b: string): number {
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** The version in `claude --version` output ("2.1.322 (Claude Code)"), or null. */
export function versionIn(output: string): string | null {
  return /\d+\.\d+\.\d+/.exec(output)?.[0] ?? null;
}

/** Whether this version is older than the minimum; null when there is no version to judge. */
export function olderThanMinimum(version: string | null): boolean | null {
  return version === null ? null : compareVersions(version, MIN_CLAUDE_VERSION) < 0;
}

/** One sentence when `claude --version`'s output names a version older than the minimum; else null. */
export function claudeVersionProblem(output: string): string | null {
  const version = versionIn(output);
  if (!olderThanMinimum(version)) return null;
  return (
    `Claude Code ${version} is older than ${MIN_CLAUDE_VERSION}, the oldest Bulbboard is checked against. ` +
    'Some of what it reads may be missing or wrong. Update with: claude update'
  );
}

/** The installed Claude Code's version (`claude --version`), or null when claude is missing or says nothing readable. */
export async function installedClaudeVersion(run: Runner): Promise<string | null> {
  const version = await run('claude', ['--version'], { timeoutMs: 10_000 });
  return version.code === 0 ? versionIn(version.stdout) : null;
}

/** At server start: says in the log when the installed claude is older than the minimum. Starts nothing, blocks nothing. */
export async function warnIfClaudeOld(run: Runner, log: (line: string) => void = console.error): Promise<void> {
  const version = await run('claude', ['--version'], { timeoutMs: 10_000 });
  if (version.code !== 0) return;
  const problem = claudeVersionProblem(version.stdout);
  if (problem) log(problem);
}
