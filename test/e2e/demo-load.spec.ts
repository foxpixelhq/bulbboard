// How fast and how steady the demo page loads (bulbboard.com/demo/, scripts/build-demo.ts), was demo-load.test.ts's
// Chrome half (4 tests): the script starts after the loading screen has painted and each file is asked for once; the
// page and its dialogs show under a later status screen such as an update; and nothing moves while the state is on
// its way, on a phone and on a desktop. What the head tells the browser (the description, the modulepreload list, the
// preload hints) moved down to test/build-demo-shots.test.ts: it reads the built index.html, no browser needed.
// Chromium only (not tagged @webkit): the first-contentful-paint and the layout-shift entries are Chromium's, and
// the Mac app's WebKit never loads the demo page.
import { demoTest as test, expect } from './fixtures.ts';
import { assertLoadingScreen, assertLoadsOnce, assertPageShown, layoutShift, loadTimings, openWhileLoading, showUpdateScreen, startCountingShifts, waitForFirstState } from './global.ts';

// A state that takes two seconds to arrive, as a slow network would take it.
test.use({ demoDelays: { '/api/state': 2000 } });

test.describe('on a desktop', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('starts the script only after the loading screen has painted, asks for each file once, leaves the page and its dialogs showing under a later status screen, and does not shift', async ({ app }) => {
    await openWhileLoading(app);
    await startCountingShifts(app);
    await assertLoadingScreen(app);
    await waitForFirstState(app);
    await assertPageShown(app);
    assertLoadsOnce(await loadTimings(app), ['/demo-state.json', '/archivo-latin.woff2', '/status.js', '/exchange.js', '/vendor/xterm.mjs', '/app.js']);
    const shifted = await layoutShift(app);
    expect(shifted, `layout shift ${shifted.toFixed(3)} (it was about 0.2 before the page under the loading screen was kept from painting)`).toBeLessThan(0.01);
    // What status.js does for an update: the screen up again, with its kind; the page's dialogs go on above it.
    expect(await showUpdateScreen(app)).toBe('visible visible');
  });
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 412, height: 823 }, hasTouch: true });

  test('does not shift when the state arrives and the board is drawn, and nothing under the loading screen is painted before', async ({ app }) => {
    await openWhileLoading(app);
    await startCountingShifts(app);
    await assertLoadingScreen(app);
    await waitForFirstState(app);
    await assertPageShown(app);
    const shifted = await layoutShift(app);
    expect(shifted, `layout shift ${shifted.toFixed(3)}`).toBeLessThan(0.01);
  });
});
