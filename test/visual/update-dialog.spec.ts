// The version's Update dialog for a Homebrew, an npm and an npx install: an offer with the
// brew command and no way back, npm whose prefix is not writable (the button off, sudo as text), and npx (a
// link, no button). dialogs.spec.ts holds the clone's dialog to the rules; this holds these three to them
// and keeps a picture of each in Chromium, at the phone and desktop widths, in both themes. The behaviour is
// test/e2e/updates.spec.ts.

import { expect, test } from '@playwright/test';
import { type PackageUpdate, packageUpdate, updatedNotice } from './fixtures.ts';
import { WIDTHS, openPage, settle } from './harness.ts';
import { checkRules } from './check.ts';

const VARIANTS: PackageUpdate[] = ['brew-offer', 'npm-not-writable', 'npx-blocked'];

for (const variant of VARIANTS) {
  for (const width of ['phone', 'desktop'] as const) {
    for (const scheme of ['light', 'dark'] as const) {
      test(`${variant}, ${width} (${WIDTHS[width].width} px), ${scheme}: the Update dialog`, async ({ page }, info) => {
        await page.setViewportSize(WIDTHS[width]);
        await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
        await openPage(page, { fixture: packageUpdate(variant) });
        // The lamp opens its panel; the panel's Update… opens the window.
        await page.locator('#version-chip').evaluate((el: HTMLElement) => el.click());
        await page.locator('#exchange-panel').getByRole('button', { name: 'Update…' }).evaluate((el: HTMLElement) => el.click());
        const dialog = page.locator('#update-dialog');
        await expect(dialog).toHaveJSProperty('open', true);
        await expect(dialog).toBeVisible();
        await settle(page);
        await expect(dialog).toContainText(variant === 'brew-offer' ? 'Installed by Homebrew' : variant === 'npm-not-writable' ? 'not writable for you' : 'does not update itself');
        await checkRules(page, { state: 'typical', view: `Update dialog, ${variant}`, width });
        if (info.project.name === 'chromium') await expect.soft(dialog).toHaveScreenshot(`update-dialog-${variant}-${width}-${scheme}.png`);
      });
    }
  }
}

// The "Updated to" news after a Homebrew or npm update is a toast, once; its What changed button opens the window.
for (const width of ['phone', 'desktop'] as const) {
  for (const scheme of ['light', 'dark'] as const) {
    test(`updated, ${width} (${WIDTHS[width].width} px), ${scheme}: the "Updated to" toast and its window`, async ({ page }, info) => {
      await page.setViewportSize(WIDTHS[width]);
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
      await openPage(page, { fixture: updatedNotice() });
      const toast = page.locator('#palette-toast');
      await expect(toast).toBeVisible();
      await expect(toast).toContainText('Updated to 1.0.0');
      await toast.getByRole('button', { name: 'What changed' }).evaluate((el: HTMLElement) => el.click());
      const dialog = page.locator('#updated-dialog');
      await expect(dialog).toHaveJSProperty('open', true);
      await expect(dialog).toBeVisible();
      await settle(page);
      await expect(dialog).toContainText('Updated to 1.0.0');
      await expect(dialog.locator('[data-key="updated:close"]')).toBeFocused();
      await checkRules(page, { state: 'typical', view: 'Updated to window', width });
      if (info.project.name === 'chromium') await expect.soft(dialog).toHaveScreenshot(`updated-dialog-${width}-${scheme}.png`);
    });
  }
}
