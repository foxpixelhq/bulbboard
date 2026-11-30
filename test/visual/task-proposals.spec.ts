// The Calls for you entry for task proposals, at 320 and 1440 px in both themes: one entry with the count
// and the newest proposal's author and title (worker text, shown as text), held to the layout rules and axe;
// Chromium keeps a picture of the entry. Show leads to Tasks; with nothing proposed there is no entry.

import { expect, test } from '@playwright/test';
import { fixture } from './fixtures.ts';
import { WIDTHS, type Width, openPage, settle } from './harness.ts';
import { checkRules } from './check.ts';

/** A title as a worker may write it: markup in it must show as characters. */
const TITLE = '<img src=x onerror=alert(1)> Stop the poller from re-reading every transcript on each tick';

function proposed() {
  const data = fixture('typical');
  data.state.needsYou.push({ kind: 'task-proposals', count: 3, newest: { id: 't41', title: TITLE, by: 'w5-poller' }, weight: 'blocking' });
  return data;
}

for (const width of ['phone', 'desktop'] as const satisfies Width[]) {
  for (const scheme of ['light', 'dark'] as const) {
    test(`${width} (${WIDTHS[width].width} px), ${scheme}: Calls for you shows the task proposals`, async ({ page }, info) => {
      await page.setViewportSize(WIDTHS[width]);
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'no-preference' });
      await openPage(page, { fixture: proposed(), view: 'inbox' });
      await settle(page);
      const entry = page.locator('#needs-list .need[data-kind="task-proposals"]');
      await expect(entry).toHaveCount(1);
      await expect(entry).toContainText('3 task proposals to accept');
      await expect(entry).toContainText(`Newest: t41, by w5-poller: ${TITLE}`);
      await expect(entry.locator('img')).toHaveCount(0);
      await checkRules(page, { state: 'typical', view: 'needs you, task proposals', width });
      if (info.project.name === 'chromium') await expect.soft(entry).toHaveScreenshot(`needs-task-proposals-${width}-${scheme}.png`);
    });
  }
}

test('Show leads to Tasks; with nothing proposed there is no entry', async ({ page }) => {
  await page.setViewportSize(WIDTHS.desktop);
  await openPage(page, { fixture: proposed(), view: 'inbox' });
  await page.locator('#needs-list .need[data-kind="task-proposals"]').getByRole('button', { name: 'Show' }).click();
  await expect(page).toHaveURL(/#\/tasks/);
  await openPage(page, { fixture: fixture('typical'), view: 'inbox' });
  await expect(page.locator('#needs-list .need[data-kind="task-proposals"]')).toHaveCount(0);
});
