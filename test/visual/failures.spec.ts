// The page when it cannot show the board, and the one bar that sits over every view: Bulbboard not
// running, a page opened without its link, a program on the port that cannot prove it is Bulbboard,
// the 503 page the server sends when it cannot read the page's files, and the bar that says the files on
// disk are newer than the server. Each at every width, in both themes: the layout rules, axe, a screenshot.

import { expect, test } from '@playwright/test';
import { NOW, stale } from './fixtures.ts';
import { type Width, WIDTHS, openPage, settle } from './harness.ts';
import { checkRules, checkScreenshot, keptScreenshot } from './check.ts';

const SCHEMES = ['light', 'dark'] as const;

/** Why the server could not read the page's files, as src/icloud.ts says it for an evicted file. */
const UNREADABLE =
  'iCloud Drive moved Bulbboard’s files out of this Mac (public/app.js is only in iCloud). Open the Bulbboard folder in Finder and choose Download Now, or keep it on this Mac: right-click it, Keep Downloaded.';

for (const width of Object.keys(WIDTHS) as Width[]) {
  for (const scheme of SCHEMES) {
    test.describe(`${width} (${WIDTHS[width].width} px), ${scheme}`, () => {
      test.beforeEach(async ({ page }) => {
        await page.setViewportSize(WIDTHS[width]);
        await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'no-preference' });
      });

      test('Bulbboard not running', async ({ page }, info) => {
        await openPage(page, { hello: 'down', ready: false });
        // The page says "not running" after five seconds without an answer: the clock jumps there, and
        // the next try (two seconds later, on the page's own timer) finds nobody again.
        await expect(page.getByRole('dialog')).toBeVisible();
        await page.clock.setFixedTime(NOW + 60_000);
        await expect(page.getByRole('heading', { name: 'Bulbboard isn’t running' })).toBeVisible({ timeout: 15_000 });
        // Not connected: the exchange, dimmed, its lines dashed and nobody calling (no data-from, nothing
        // animating); no board of lamps; the words stay.
        await expect(page.locator('#status-exchange')).toBeVisible();
        await expect(page.locator('#status-lights')).toBeHidden();
        expect((await page.locator('#status-exchange .metro-stops').getAttribute('d'))!.match(/M/g)!.length, 'every station on the map').toBeGreaterThanOrEqual(20);
        // The map names no station, wide or narrow.
        expect(await page.locator('#status-exchange').evaluate((stage) => (stage.textContent ?? '').trim()), 'no name on the map').toBe('');
        await expect(page.locator('#status-exchange [data-from]')).toHaveCount(0);
        await expect(page.locator('#status-detail')).toContainText('npm start');
        expect(
          await page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running' && (a.effect as KeyframeEffect | null)?.target?.closest?.('#status-exchange')).length),
          'nothing in the exchange animates',
        ).toBe(0);
        await checkRules(page, { state: 'offline', view: 'status', width });
        await checkScreenshot(page, info, `offline-${width}-${scheme}`, keptScreenshot(info.project.name, 'offline', width, scheme));
      });

      test('page opened without its link', async ({ page }, info) => {
        await openPage(page, { fixture: stale(), token: false, ready: false });
        await expect(page.getByRole('heading', { name: 'Open Bulbboard again' })).toBeVisible();
        await checkRules(page, { state: 'link', view: 'status', width });
        await checkScreenshot(page, info, `link-${width}-${scheme}`, keptScreenshot(info.project.name, 'link', width, scheme));
      });

      test('another program on the port', async ({ page }, info) => {
        await openPage(page, { fixture: stale(), hello: 'impostor', ready: false });
        await expect(page.getByRole('heading', { name: 'Bulbboard did not prove it is yours' })).toBeVisible();
        await checkRules(page, { state: 'impostor', view: 'status', width });
        await checkScreenshot(page, info, `impostor-${width}-${scheme}`, keptScreenshot(info.project.name, 'impostor', width, scheme));
      });

      test('page files unreadable (503)', async ({ page }, info) => {
        await openPage(page, { unreadable: UNREADABLE, ready: false });
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
        await checkRules(page, { state: '503', view: 'page', width });
        await checkScreenshot(page, info, `unreadable-${width}-${scheme}`, keptScreenshot(info.project.name, 'unreadable', width, scheme));
      });

      test('files on disk newer than the server: the exchange lamp and its open panel', async ({ page }, info) => {
        await openPage(page, { fixture: stale() });
        // No bar: the lamp in the toolbar says it, and the panel it opens has the Restart to update.
        const chip = page.locator('#version-chip');
        await expect(chip).toHaveAttribute('data-kind', 'todo');
        await expect(page.locator('#stale-bar')).toHaveCount(0);
        await chip.evaluate((el: HTMLElement) => el.click());
        const panel = page.locator('#exchange-panel');
        await expect(panel).toBeVisible();
        await expect(panel).toContainText('Bulbboard on disk is newer than the one running');
        await expect(panel.getByRole('button', { name: 'Restart to update' })).toBeVisible();
        await expect(panel.getByRole('heading', { name: 'Bulbboard itself' })).toBeFocused();
        await settle(page);
        await checkRules(page, { state: 'stale', view: 'board', width });
        await checkScreenshot(page, info, `exchange-panel-${width}-${scheme}`, keptScreenshot(info.project.name, 'exchange-panel', width, scheme));
      });
    });
  }
}
