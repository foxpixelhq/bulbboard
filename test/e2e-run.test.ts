// scripts/e2e-run.ts turns Playwright's report into node --test's totals and failure list, so the gate of
// npm test (scripts/test.ts) and the mutation check (scripts/mutation-check.ts) judge a Playwright run as they
// judge a node one: a failure fails it, a skip is named, a run of no tests or one that only timed out proves nothing.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { type JsonReport, browsersPath, nodeStyleSummary, webkitRefusal } from '../scripts/e2e-run.ts';
import { verdictOf } from '../scripts/mutation-check.ts';
import { gateProblem, skippedTests } from '../scripts/test.ts';

interface Result {
  status: string;
  duration: number;
  errors?: Array<{ message: string }>;
}
const spec = (title: string, status: 'expected' | 'unexpected' | 'skipped', result: Result, annotations: Array<{ type: string; description?: string }> = []) => ({
  title,
  file: 'team.spec.ts',
  line: 12,
  column: 3,
  tests: [{ projectName: 'chromium', status, timeout: 30000, annotations, results: [result] }],
});
const report = (...specs: ReturnType<typeof spec>[]): JsonReport => ({ suites: [{ title: 'team.spec.ts', specs: [], suites: [{ title: 'Team', specs }] }], stats: { duration: 1234.5 } }) as JsonReport;
const passed = spec('shows the link', 'expected', { status: 'passed', duration: 40 });
const failed = spec('hides the entry', 'unexpected', { status: 'failed', duration: 50, errors: [{ message: '\u001b[31mError: expect(locator).toBeHidden() failed\u001b[39m' }] });
const timedOut = spec('waits for ever', 'unexpected', { status: 'timedOut', duration: 30000, errors: [{ message: 'Test timeout of 30000ms exceeded.' }] });
const skipped = spec('runs on a Mac', 'skipped', { status: 'skipped', duration: 0 }, [{ type: 'skip', description: 'macOS only' }]);

describe('the Playwright run in node --test terms', () => {
  const cases: Array<{ name: string; report: JsonReport; totals: string[]; verdict: string; gate: RegExp | null; skips: string[] }> = [
    { name: 'all passed', report: report(passed), totals: ['tests 1', 'pass 1', 'fail 0', 'skipped 0'], verdict: 'survived', gate: null, skips: [] },
    { name: 'an assertion failed', report: report(passed, failed), totals: ['tests 2', 'pass 1', 'fail 1'], verdict: 'killed', gate: null, skips: [] },
    { name: 'a test only timed out', report: report(passed, timedOut), totals: ['tests 2', 'fail 1'], verdict: 'timeout', gate: null, skips: [] },
    { name: 'a test was skipped', report: report(passed, skipped), totals: ['tests 2', 'pass 1', 'skipped 1'], verdict: 'survived', gate: /1 skipped .* not allowed: "runs on a Mac"/, skips: ['runs on a Mac'] },
    { name: 'no test ran (no Chromium, or no spec matched)', report: {}, totals: ['tests 0', 'pass 0'], verdict: 'invalid', gate: /no tests ran/, skips: [] },
  ];
  for (const c of cases) {
    it(c.name, () => {
      const out = nodeStyleSummary(c.report);
      for (const total of c.totals) assert.match(out, new RegExp(`^ℹ ${total}$`, 'm'), `${total} in:\n${out}`);
      const code = c.verdict === 'survived' || c.verdict === 'invalid' ? 0 : 1;
      assert.equal(verdictOf({ code, output: out, timedOut: false }).verdict, c.verdict, out);
      const problem = gateProblem(out);
      if (c.gate) assert.match(problem ?? '', c.gate);
      else assert.equal(problem, null);
      assert.deepEqual(skippedTests(out).map((s) => s.name), c.skips);
    });
  }

  // Where the run is: what it may start, and where it finds its browsers. A test run's HOME is a scratch folder.
  const where: Array<{ name: string; env: NodeJS.ProcessEnv; platform: NodeJS.Platform; held: boolean; refused: boolean; browsers: 'account' | 'named' }> = [
    { name: 'Chromium only on a Mac, outside a heavy run', env: { HOME: '/tmp/scratch/home' }, platform: 'darwin', held: false, refused: false, browsers: 'account' },
    { name: 'CI=1 on a Mac outside a heavy run: no WebKit', env: { CI: '1', HOME: '/tmp/scratch/home' }, platform: 'darwin', held: false, refused: true, browsers: 'account' },
    { name: 'CI=true on a Mac outside a heavy run: no WebKit', env: { CI: 'true' }, platform: 'darwin', held: false, refused: true, browsers: 'account' },
    { name: 'E2E_WEBKIT=1 on a Mac outside a heavy run: no WebKit', env: { E2E_WEBKIT: '1' }, platform: 'darwin', held: false, refused: true, browsers: 'account' },
    { name: 'CI=true on a Mac inside a heavy run (the release gate)', env: { CI: 'true' }, platform: 'darwin', held: true, refused: false, browsers: 'account' },
    { name: 'GitHub Actions on a Mac runner', env: { CI: 'true', GITHUB_ACTIONS: 'true' }, platform: 'darwin', held: false, refused: false, browsers: 'account' },
    { name: 'CI=1 on Linux, browsers where PLAYWRIGHT_BROWSERS_PATH says', env: { CI: '1', PLAYWRIGHT_BROWSERS_PATH: '/opt/pw' }, platform: 'linux', held: false, refused: false, browsers: 'named' },
  ];
  for (const w of where) {
    it(w.name, () => {
      assert.equal(webkitRefusal(w.env, w.platform, () => w.held) !== null, w.refused, 'WebKit refused');
      const found = browsersPath(w.env, w.platform, '/Users/ada');
      if (w.browsers === 'named') assert.equal(found, w.env.PLAYWRIGHT_BROWSERS_PATH);
      else assert.ok(found.startsWith('/Users/ada/') && !found.startsWith(w.env.HOME ?? '/nowhere/'), `the account's own cache, not the scratch HOME: ${found}`);
    });
  }

  it('names the file and line of each failure, without colour codes', () => {
    const out = nodeStyleSummary(report(failed));
    assert.match(out, /^test at test\/e2e\/team\.spec\.ts:12:3$/m);
    assert.match(out, /^✖ hides the entry \[chromium\] \(50ms\)$/m);
    assert.ok(out.includes('Error: expect(locator).toBeHidden() failed') && !out.includes('\u001b['));
  });
});
