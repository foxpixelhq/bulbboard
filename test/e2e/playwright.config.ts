// The Playwright page tests (test/e2e): what the page does, against the demo build or the real server
// (test/e2e/fixtures.ts). npm test runs them through scripts/e2e-run.ts. Apart from the screenshot suite
// (playwright.config.ts at the root): no calm-Mac wait, no screenshots, its own results folder.
//
// Chromium runs every spec. WebKit (the engine of the Mac app's WKWebView) runs the tests tagged @webkit: with
// CI set (GitHub Actions, and the release gate's CI=1 npm test on a Mac) and on a Mac with E2E_WEBKIT=1. Outside
// GitHub Actions it runs one browser at a time, whatever the other workers do: a WebKit run with several browsers
// once took the Mac's WindowServer down and logged the person out.
import { availableParallelism } from 'node:os';
import path from 'node:path';
import { type Project, defineConfig, devices } from '@playwright/test';
import { ciSet, webkitRuns } from '../../scripts/browser-tests.ts';

process.env.TZ = 'UTC';

const CI = ciSet(process.env);

/** The tag of the tests WebKit runs too: the ones whose page the Mac app shows in a way Chromium could get wrong. */
export const WEBKIT_TAG = '@webkit';

/**
 * Workers: PW_WORKERS, else half the cores, at least 1 and at most 4. Each worker holds a browser, a demo
 * server and a real Bulbboard, and the Mac may be busy with other work.
 */
export function workers(env: NodeJS.ProcessEnv, cores = availableParallelism()): number {
  return Number(env.PW_WORKERS) || Math.max(1, Math.min(4, Math.floor(cores / 2)));
}

/** Chromium for every spec; WebKit for the tests tagged @webkit when it runs here, one browser at a time outside GitHub Actions. */
export function projects(env: NodeJS.ProcessEnv): Project[] {
  const list: Project[] = [{ name: 'chromium', use: { ...devices['Desktop Chrome'], deviceScaleFactor: 1 } }];
  if (webkitRuns(env)) {
    const oneAtATime = env.GITHUB_ACTIONS === 'true' ? {} : { workers: 1 };
    list.push({ name: 'webkit', use: { ...devices['Desktop Safari'], deviceScaleFactor: 1 }, grep: new RegExp(WEBKIT_TAG), ...oneAtATime });
  }
  return list;
}

export default defineConfig({
  testDir: '.',
  testMatch: '**/*.spec.ts',
  // scripts/e2e-run.ts gives each run a folder of its own; Playwright empties it when it starts.
  outputDir: process.env.E2E_OUTPUT_DIR ?? path.join(import.meta.dirname, '..', '..', 'test-results', 'e2e'),
  workers: workers(process.env),
  fullyParallel: true,
  forbidOnly: CI,
  // A test that fails only sometimes is a bug: never retried.
  retries: 0,
  timeout: 30_000,
  // A run that never settles ends here instead of holding a heavy-run slot for hours.
  // 15 minutes; E2E_TIMEOUT_MINUTES sets another, for a CI runner that may be several times slower than this.
  globalTimeout: (Number(process.env.E2E_TIMEOUT_MINUTES) || 15) * 60_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  use: {
    locale: 'en-US',
    timezoneId: 'UTC',
    trace: 'retain-on-failure',
  },
  projects: projects(process.env),
});
