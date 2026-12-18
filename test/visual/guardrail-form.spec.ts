// Agent notes' "Add a guardrail yourself" form with its Repo field, at the phone and desktop widths in both
// themes: the select shows All repos first, then the known repos; choosing one changes the heading and the note
// under the form. Held to the layout rules and axe; Chromium keeps a picture at 320 and 1440 px.

import { expect, test } from '@playwright/test';
import { fixture } from './fixtures.ts';
import { WIDTHS, type Width, openPage, settle } from './harness.ts';
import { checkRules } from './check.ts';

const kept = (project: string, width: Width) => project === 'chromium' && width !== 'tablet';

for (const width of Object.keys(WIDTHS) as Width[]) {
  for (const scheme of ['light', 'dark'] as const) {
    test(`${width} (${WIDTHS[width].width} px), ${scheme}: the guardrail form with its Repo field`, async ({ page }, info) => {
      await page.setViewportSize(WIDTHS[width]);
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
      await openPage(page, { fixture: fixture('typical'), view: 'notes' });
      await page.getByRole('tab', { name: /^Guardrails/ }).click();
      await page.locator('[data-key="notes:add:guardrail:new"]').click();
      const select = page.locator('.guardrail-form select[data-key="guardrail-repo"]');
      await expect(select).toBeVisible();
      await expect(select.locator('option').first()).toHaveText('All repos');
      const repo = await select.locator('option').nth(1).getAttribute('value');
      await select.selectOption(repo!);
      await expect(page.locator('#notes-detail h3')).toContainText(`workers in ${repo}`);
      await settle(page);
      await checkRules(page, { state: 'typical', view: 'notes, guardrail form with a repo', width });
      if (kept(info.project.name, width)) await expect.soft(page.locator('#notes-detail')).toHaveScreenshot(`guardrail-form-${width}-${scheme}.png`);
    });
  }
}
