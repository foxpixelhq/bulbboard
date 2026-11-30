// The ⌘K palette (openPalette in public/app.js) at the phone and desktop widths, in both themes, held
// to the layout rules and axe while it is open: as it opens (the call and the sections), with a query
// that lights lines in Calls for you, Go to and Actions, and with Stop waiting for its second Enter. Its own
// spec, so its screenshots can be updated on their own:
//   npx playwright test test/visual/palette.spec.ts --update-snapshots
import { type Page, expect, test } from '@playwright/test';
import { fixture } from './fixtures.ts';
import { WIDTHS, openPage } from './harness.ts';
import { checkRules, checkScreenshot, keptScreenshot } from './check.ts';

const SCHEMES = ['light', 'dark'] as const;
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Jump, ask or run' });
const field = (page: Page) => dialog(page).getByRole('combobox', { name: 'Jump, ask or run' });

for (const width of ['phone', 'desktop'] as const) {
  for (const scheme of SCHEMES) {
    test(`${width} (${WIDTHS[width].width} px), ${scheme}`, async ({ page }, info) => {
      const data = fixture('typical');
      await page.setViewportSize(WIDTHS[width]);
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'no-preference' });
      await openPage(page, { fixture: data, view: 'board' });
      const kept = keptScreenshot(info.project.name, 'typical', width, scheme);

      await test.step('as it opens: the call and the sections', async () => {
        // On a phone from the toolbar's search button; on a desktop with the keys the page says it takes:
        // ⌘K where it runs on a Mac (WebKit here), Ctrl+K elsewhere (Chromium here says it is Windows).
        if (width === 'phone') await page.getByRole('button', { name: 'Jump, ask or run' }).click();
        else await page.keyboard.press((await page.locator('#jump').getAttribute('aria-keyshortcuts')) === 'Meta+K' ? 'Meta+K' : 'Control+K');
        await expect(dialog(page)).toBeVisible();
        await expect(field(page)).toBeFocused();
        await expect(dialog(page).getByRole('group', { name: 'Calls for you' })).toBeVisible();
        await expect(dialog(page).getByRole('group', { name: 'Go to' }).getByRole('option')).toHaveCount(8);
        await checkRules(page, { state: 'typical', view: 'palette', width });
        await checkScreenshot(page, info, `palette-${width}-${scheme}`, kept);
      });

      await test.step('a query in three groups, the matches lit', async () => {
        await field(page).fill('pay');
        await expect(dialog(page).getByRole('group')).toHaveCount(3);
        await expect(dialog(page).getByRole('option', { name: /^payments-api\b/ }).first()).toBeVisible();
        await checkRules(page, { state: 'typical', view: 'palette', width });
        await checkScreenshot(page, info, `palette-query-${width}-${scheme}`, kept);
      });

      await test.step('Stop waits for its second Enter', async () => {
        await field(page).fill('stop storefront-checkout');
        await field(page).press('Enter');
        await expect(dialog(page).getByRole('status')).toHaveText('Press Enter again to stop storefront-checkout');
        await checkRules(page, { state: 'typical', view: 'palette', width });
        await checkScreenshot(page, info, `palette-stop-${width}-${scheme}`, kept);
        await field(page).press('Escape');
        await expect(dialog(page)).toBeHidden();
      });
    });
  }
}
