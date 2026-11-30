// The terminal dock dragged wide, at the desktop width, in both themes: the middle panel it leaves narrow
// takes the phone layout of its view (here Tasks: one list at a time, no word cut across lines, Now as a
// compact card), and the dock dragged to the left rail hides the middle panel altogether. Held to the
// layout rules and axe, with a screenshot of each. Its own spec, so its screenshots can be updated on
// their own:
//   npx playwright test test/visual/dock.spec.ts --update-snapshots --grep "wide dock"
import { expect, test } from '@playwright/test';
import { fixture } from './fixtures.ts';
import { WIDTHS, openPage } from './harness.ts';
import { checkRules, checkScreenshot } from './check.ts';

const SCHEMES = ['light', 'dark'] as const;

/** The dock as the page keeps it (app.js, DOCK_KEY): set before the page reads it. */
async function keepDock(page: import('@playwright/test').Page, dock: { width: number; folded: boolean; full: boolean }): Promise<void> {
  await page.addInitScript((value) => {
    try {
      localStorage.setItem('bulbboard-dock', JSON.stringify(value));
    } catch {}
  }, dock);
}

for (const scheme of SCHEMES) {
  test(`wide dock, middle panel in its phone layout (1440 px), ${scheme}`, async ({ page }, info) => {
    await page.setViewportSize(WIDTHS.desktop);
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'no-preference' });
    // 800 px of the 1224 right of the rail: the middle panel keeps about 410.
    await keepDock(page, { width: 800, folded: false, full: false });
    await openPage(page, { fixture: fixture('typical'), view: 'tasks' });
    const board = page.locator('#task-board .task-columns');
    await expect(board).toBeVisible();
    expect((await board.evaluate((el) => getComputedStyle(el).gridTemplateColumns)).split(' ')).toHaveLength(1);
    expect((await page.locator('.views-area').boundingBox())!.width).toBeLessThan(600);
    await checkRules(page, { state: 'typical', view: 'tasks', width: 'desktop' });
    await checkScreenshot(page, info, `dock-wide-desktop-${scheme}`, 'first-screen');
  });

  test(`wide dock, middle panel hidden (1440 px), ${scheme}`, async ({ page }, info) => {
    await page.setViewportSize(WIDTHS.desktop);
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'no-preference' });
    await keepDock(page, { width: 800, folded: false, full: true });
    await openPage(page, { fixture: fixture('typical'), view: 'tasks' });
    await expect(page.locator('#shell')).toHaveAttribute('data-middle', 'hidden');
    await expect(page.locator('.views-area')).toBeHidden();
    // The dock from the rail to the window's edge.
    const dock = (await page.locator('#dock').boundingBox())!;
    expect(dock.x).toBeCloseTo(216, 0);
    expect(dock.width).toBeGreaterThanOrEqual(WIDTHS.desktop.width - 216 - 16);
    await checkRules(page, { state: 'typical', view: 'tasks', width: 'desktop' });
    await checkScreenshot(page, info, `dock-hidden-desktop-${scheme}`, 'first-screen');
  });
}
