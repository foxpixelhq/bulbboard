// Agent notes as a person sees it: findings, guardrails and reviews of the agents, read-only, one line each, with a
// security finding only counted in the view of every repo, at 320 and 1440 px in both themes. Held to the layout
// rules and axe; BULBBOARD_SHOTS=<folder> gets a copy of every state for a person to look at.

import { expect, test } from '@playwright/test';
import { type StateName, fixture } from './fixtures.ts';
import { WIDTHS, type Width, openPage, settle } from './harness.ts';
import { checkCounts, checkRules, checkScreenshot } from './check.ts';

for (const width of ['phone', 'desktop'] as const satisfies Width[]) {
  for (const scheme of ['light', 'dark'] as const) {
    test(`notes ${width} ${scheme}: reads only, says where each guardrail came from and fits`, async ({ page }, info) => {
      await page.setViewportSize(WIDTHS[width]);
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
      const data = fixture('typical');
      await openPage(page, { fixture: data, view: 'notes' });
      await settle(page);
      await checkScreenshot(page, info, `notes-typical-${width}-${scheme}`, null);
      // Nothing to accept, clear or mark: the page only reads, and the one tap is on a guardrail not in force yet.
      for (const name of ['Accept', 'Accept all', 'Clear all', 'Mark all as read', 'Mark done', 'Done']) {
        await expect(page.locator('#view-notes').getByRole('button', { name, exact: true })).toHaveCount(0);
      }
      // The demo's security finding is counted, and its title is nowhere on the page.
      await expect(page.locator('#notes-list .notes-caption', { hasText: 'security finding' })).toHaveText('1 security finding is kept in its repo: choose a repo to read it.');
      await expect(page.locator('body')).not.toContainText('Webhook signature is compared with');
      // A guardrail's line says where it applies and who wrote it.
      await expect(page.locator('#notes-list .queue-item[data-kind="guardrail"]', { hasText: 'Run the tests and read the output' }).locator('small')).toContainText(/Global · Ada · /);
      await checkRules(page, { state: 'typical', view: 'notes', width });
      await checkCounts(page, data.state, 'notes');
    });
  }
}

// The other states (nothing, one of each, hundreds): held to the same rules, and every note is a row.
for (const name of ['empty', 'one', 'stress'] as const satisfies StateName[]) {
  for (const width of ['phone', 'desktop'] as const satisfies Width[]) {
    test(`notes, ${name} state, ${width}: fits and lists every note`, async ({ page }) => {
      if (name === 'stress') test.setTimeout(240_000);
      const data = fixture(name);
      await page.setViewportSize(WIDTHS[width]);
      await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
      await openPage(page, { fixture: data, view: 'notes' });
      await settle(page);
      await checkRules(page, { state: name, view: 'notes', width });
      await checkCounts(page, data.state, 'notes');
    });
  }
}
