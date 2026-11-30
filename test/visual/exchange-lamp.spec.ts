// The exchange lamp (the version chip) and what hangs on it, in the states a person meets: the panel with several rows
// and a long page error, the chip lit for a security release, blinking Reconnecting…, and rose with Page error
// plus the toast that stays. Each is held to the layout rules and axe, at the phone and desktop widths, in both
// themes, and kept as a picture where check.ts keeps one. The behaviour is test/e2e/exchange.spec.ts in npm test.
// Run it on its own: npx playwright test test/visual/exchange-lamp.spec.ts --project chromium

import { type Page, expect, test } from '@playwright/test';
import { exchange } from './fixtures.ts';
import { WIDTHS, openPage, settle } from './harness.ts';
import { checkRules, checkScreenshot, keptScreenshot } from './check.ts';

/** A long message, as a stack-like error is: words that wrap and one path that has to break. */
const LONG_ERROR = "TypeError: Cannot read properties of undefined (reading 'sessions') at renderRepos (/modules/repos-view-with-a-long-name.js:1042:27) while drawing the board";

async function pageError(page: Page): Promise<void> {
  await page.evaluate((message) => import(/* @vite-ignore */ String('/updates.js')).then((m: { updatesPageError: (m: string) => void }) => m.updatesPageError(message)), LONG_ERROR);
}

for (const width of ['phone', 'desktop'] as const) {
  for (const scheme of ['light', 'dark'] as const) {
    test.describe(`${width} (${WIDTHS[width].width} px), ${scheme}`, () => {
      test.beforeEach(async ({ page }) => {
        await page.setViewportSize(WIDTHS[width]);
        await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
      });

      test('the panel with five rows, the last a long page error', async ({ page }, info) => {
        await openPage(page, { fixture: exchange({ security: false }) });
        await pageError(page);
        await page.locator('#version-chip').evaluate((el: HTMLElement) => el.click());
        const panel = page.locator('#exchange-panel');
        await expect(panel).toBeVisible();
        await expect(panel.locator('[data-row]')).toHaveCount(5);
        await expect(panel.getByRole('heading', { name: 'Bulbboard itself' })).toBeFocused();
        await settle(page);
        await checkRules(page, { state: 'stale', view: 'board', width });
        await checkScreenshot(page, info, `exchange-rows-${width}-${scheme}`, keptScreenshot(info.project.name, 'exchange-rows', width, scheme));
      });

      test('the chip lit rose for a security release', async ({ page }, info) => {
        await openPage(page, { fixture: exchange({ security: true }) });
        const chip = page.locator('#version-chip');
        await expect(chip).toHaveAttribute('data-kind', 'security');
        await expect(chip).toHaveAttribute('data-state', 'bad');
        await expect(chip.locator('.lamp')).toHaveAttribute('data-state', 'waiting');
        await expect(chip).toContainText('Security');
        await settle(page);
        await checkRules(page, { state: 'stale', view: 'board', width });
        await checkScreenshot(page, info, `exchange-security-${width}-${scheme}`, keptScreenshot(info.project.name, 'exchange-security', width, scheme));
      });

      test('the chip saying Reconnecting… after a missed poll', async ({ page }, info) => {
        await openPage(page, { fixture: exchange({ security: false }) });
        await page.evaluate(() => import(/* @vite-ignore */ String('/status.js')).then((m: { statusFailed: (e: Error) => void }) => m.statusFailed(new Error('Failed to fetch'))));
        const chip = page.locator('#version-chip');
        await expect(chip).toHaveAttribute('data-kind', 'reconnecting');
        await expect(chip).toContainText('Reconnecting…');
        await expect(chip.locator('.lamp')).toHaveAttribute('data-state', 'busy');
        await expect(page.getByRole('dialog')).toHaveCount(0);
        await settle(page);
        await checkRules(page, { state: 'stale', view: 'board', width });
        await checkScreenshot(page, info, `exchange-reconnecting-${width}-${scheme}`, keptScreenshot(info.project.name, 'exchange-reconnecting', width, scheme));
      });

      test('the chip rose with Page error and the toast that stays', async ({ page }, info) => {
        await openPage(page, { fixture: exchange({ security: false }) });
        await pageError(page);
        const chip = page.locator('#version-chip');
        await expect(chip).toHaveAttribute('data-kind', 'failed');
        const toast = page.locator('#palette-toast');
        await expect(toast).toContainText('The page could not draw what Bulbboard sent');
        await expect(toast).toHaveAttribute('role', 'alert');
        await expect(toast.getByRole('button', { name: 'Reload' })).toBeVisible();
        await settle(page);
        await checkRules(page, { state: 'stale', view: 'board', width });
        await checkScreenshot(page, info, `exchange-failed-${width}-${scheme}`, keptScreenshot(info.project.name, 'exchange-failed', width, scheme));
      });
    });
  }
}
