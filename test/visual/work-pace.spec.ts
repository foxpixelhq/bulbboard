// Work pace in the Settings dialog, with the Limits group in view: the four levels with what each sets, at
// Balanced (the defaults) and at Custom, at the phone and desktop widths, in both themes. Held to the layout
// rules and axe, and a picture of each in Chromium. dialogs.spec.ts opens the dialog at the top; the behaviour
// (the level the server reads from the values, picking one, the keyboard) is settings.spec.ts (test/e2e) in npm test.

import { expect, test } from '@playwright/test';
import { workPace } from './fixtures.ts';
import { WIDTHS, openPage, settle } from './harness.ts';
import { checkRules } from './check.ts';

for (const level of ['balanced', 'custom'] as const) {
  for (const width of ['phone', 'desktop'] as const) {
    for (const scheme of ['light', 'dark'] as const) {
      test(`${level}, ${width} (${WIDTHS[width].width} px), ${scheme}: Work pace in Settings, Limits`, async ({ page }, info) => {
        // A phone as tall as the control: the whole of Work pace, the current level's word included, is in the picture.
        await page.setViewportSize(width === 'phone' ? { width: WIDTHS.phone.width, height: 1500 } : WIDTHS[width]);
        await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
        await openPage(page, { fixture: workPace(level) });
        await page.locator('#open-settings').evaluate((el: HTMLElement) => el.click());
        const dialog = page.locator('#settings-dialog');
        await expect(dialog).toHaveJSProperty('open', true);
        await expect(dialog).toBeVisible();
        // The Limits group at the top of the dialog's own scroll, with nothing focused: the picture shows the control, not a focus ring.
        await dialog.evaluate((d: HTMLDialogElement) => {
          (document.activeElement as HTMLElement | null)?.blur();
          const group = d.querySelector<HTMLElement>('[data-section="limits"]')!;
          d.scrollTop = group.offsetTop - 8;
        });
        await settle(page);
        const pace = dialog.locator('.pace');
        await expect(pace).toBeVisible();
        await expect(pace.locator('.pace-option')).toHaveCount(4);
        await expect(pace.locator('.pace-option[aria-pressed="true"]')).toHaveCount(1);
        await expect(pace.locator('.pace-option[aria-pressed="true"] .pace-mark')).toBeVisible();
        await expect(pace.locator(`.pace-option[data-level="${level}"]`)).toHaveAttribute('aria-pressed', 'true');
        await checkRules(page, { state: 'typical', view: `Settings, Work pace at ${level}`, width });
        if (info.project.name === 'chromium') await expect.soft(dialog).toHaveScreenshot(`work-pace-${level}-${width}-${scheme}.png`);
      });
    }
  }
}
