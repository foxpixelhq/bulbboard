// npm run test:visual: the page in every state (test/visual/fixtures.ts) and view, at three widths, in
// both themes, in Chromium and in WebKit (the Mac app draws the page in a WKWebView). Separate from
// npm test (node --test); docs/testing.md says how to run it and how to update the screenshots.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { type Project, defineConfig, devices } from '@playwright/test';

// Dates on the page and the token chart's days come out the same on every machine.
process.env.TZ = 'UTC';

const CI = Boolean(process.env.CI);
const TEST_DIR = 'test/visual';

/**
 * The one spec WebKit runs on this Mac, or null for none. A full visual run with WebKit, three browsers at a
 * time, once took the Mac's WindowServer down (an IOSurface limit in a window capture, then 55 Playwright
 * WebKit crashes) and logged the person out. So outside CI WebKit runs only when PW_WEBKIT names one spec
 * file (status, status.spec.ts or test/visual/status.spec.ts), one browser at a time.
 */
export function webkitSpec(env: NodeJS.ProcessEnv, dir = path.join(import.meta.dirname, TEST_DIR)): string | null {
  const asked = env.PW_WEBKIT?.trim();
  if (!asked) return null;
  const name = path.basename(asked).replace(/(\.spec)?(\.ts)?$/, '') + '.spec.ts';
  if (asked.includes(',') || /[*?]/.test(asked) || !existsSync(path.join(dir, name))) {
    throw new Error(`PW_WEBKIT names one spec file of ${TEST_DIR}, such as status.spec.ts; "${asked}" is not one. WebKit runs one spec at a time on this Mac (playwright.config.ts).`);
  }
  return name;
}

const WEBKIT_SPEC = CI ? null : webkitSpec(process.env);

const chromium = { ...devices['Desktop Chrome'], deviceScaleFactor: 1 };
const webkit = { ...devices['Desktop Safari'], deviceScaleFactor: 1 };
const PERFORMANCE = 'performance.spec.ts';

export default defineConfig({
  testDir: TEST_DIR,
  testMatch: '*.spec.ts',
  outputDir: 'test-results/visual',
  // Waits for a calm Mac before any browser starts (test/visual/calm.ts), and lets Tab in WebKit reach every
  // control whatever the Mac's Keyboard navigation is (test/visual/keyboard.ts).
  globalSetup: ['./test/visual/calm.ts', './test/visual/keyboard.ts'],
  // Three browsers at a time; PW_WORKERS=1 on a Mac that is busy with something else. WebKit on this Mac: one.
  workers: WEBKIT_SPEC ? 1 : Number(process.env.PW_WORKERS) || 3,
  fullyParallel: true,
  forbidOnly: CI,
  retries: 0,
  timeout: 60_000,
  reporter: CI ? [['list'], ['html', { open: 'never', outputFolder: 'test-results/visual-report' }]] : [['list']],
  // Screenshots per engine (projectName) and per OS (platform): the ones in the repo are macOS's.
  snapshotPathTemplate: '{testDir}/__screenshots__/{platform}/{projectName}/{arg}{ext}',
  expect: {
    timeout: 10_000,
    toHaveScreenshot: {
      // Font smoothing differs by a few pixels between runs; a moved or recoloured box is far more.
      maxDiffPixelRatio: 0.002,
      threshold: 0.15,
      animations: 'disabled',
      caret: 'hide',
      scale: 'css',
      stylePath: 'test/visual/screenshot.css',
    },
  },
  use: {
    locale: 'en-US',
    timezoneId: 'UTC',
    deviceScaleFactor: 1,
    trace: 'retain-on-failure',
  },
  projects: projects(CI ? 'all' : WEBKIT_SPEC),
});

/**
 * Chromium always; WebKit for every spec ('all', CI), for the one spec named (PW_WEBKIT), or not at all (null).
 * The CPU budget measures the page alone: after every other test, one engine at a time, one test at a time.
 */
export function projects(webkitSpecs: 'all' | string | null): Project[] {
  const list: Project[] = [{ name: 'chromium', use: chromium, testIgnore: PERFORMANCE }];
  if (webkitSpecs === 'all') list.push({ name: 'webkit', use: webkit, testIgnore: PERFORMANCE });
  else if (webkitSpecs && webkitSpecs !== PERFORMANCE) list.push({ name: 'webkit', use: webkit, testMatch: webkitSpecs });
  const webkitRuns = list.some((p) => p.name === 'webkit');
  return [
    ...list,
    { name: 'chromium-performance', use: chromium, testMatch: PERFORMANCE, fullyParallel: false, dependencies: webkitRuns ? ['chromium', 'webkit'] : ['chromium'] },
    ...(webkitSpecs === 'all' || webkitSpecs === PERFORMANCE ? [{ name: 'webkit-performance', use: webkit, testMatch: PERFORMANCE, fullyParallel: false, dependencies: ['chromium-performance'] }] : []),
  ];
}
