// The page tests need Playwright's Chromium (test/e2e, run by scripts/e2e-run.ts). Without it they cannot run, and
// in a gate run (CI set, or --gate: the release gate, GitHub Actions) that has to fail the run: skipped, the page
// tests and the token tests among them would pass by not running. Elsewhere the run says so and passes, so a
// checkout without browsers can still run the unit tests.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { scratch } from './helpers.ts';

const E2E_RUN = fileURLToPath(new URL('../scripts/e2e-run.ts', import.meta.url));

/** Runs scripts/e2e-run.ts with `args` and Playwright's browsers looked for in `browsers`, in an environment without CI or E2E_WEBKIT. */
function run(args: string[], browsers: string): Promise<{ code: number; output: string }> {
  const { NODE_TEST_CONTEXT: _ownRunner, CI: _ci, E2E_WEBKIT: _webkit, GITHUB_ACTIONS: _actions, ...rest } = process.env;
  return new Promise((resolve) => {
    execFile(process.execPath, [E2E_RUN, ...args], { env: { ...rest, PLAYWRIGHT_BROWSERS_PATH: browsers }, timeout: 60_000 }, (err, stdout, stderr) =>
      resolve({ code: err ? Number(err.code ?? 1) : 0, output: stdout + stderr }),
    );
  });
}

describe('page tests without Playwright’s Chromium', () => {
  const cases = [
    { name: 'fail a gate run, saying how to install it', args: ['--gate'], code: 1 },
    { name: 'pass elsewhere, saying how to install it', args: [], code: 0 },
  ];
  for (const c of cases) {
    it(c.name, async (t) => {
      const { code, output } = await run(c.args, scratch(t, 'no-browsers'));
      assert.equal(code, c.code, output);
      assert.match(output, /^# Playwright's Chromium is not installed: npx playwright install chromium$/m);
      assert.match(output, /^ℹ tests 0$/m, 'no test ran');
    });
  }
});
