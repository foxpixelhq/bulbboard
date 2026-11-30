// The Inbox's model as a person sees it: Needs you with the blockers only, the quieter notices under it (no warn
// lamp), To decide with only the questions that wait, and the Decisions page's Open questions, at 320 and 1440 px in both
// themes. Held to the layout rules and axe; BULBBOARD_SHOTS=<folder> gets a copy of every state for a person to look at.

import { expect, test } from '@playwright/test';
import { type Fixture, busy, fixture } from './fixtures.ts';
import { WIDTHS, type Width, type View, openPage, settle } from './harness.ts';
import { checkRules, checkScreenshot } from './check.ts';

/** Each state with what only the page shows of it: the headings and who sits under which. */
const STATES: Array<{ name: string; view: View; make: () => Fixture; looks: (page: import('@playwright/test').Page) => Promise<void> }> = [
  {
    name: 'typical',
    view: 'inbox',
    make: () => fixture('typical'),
    looks: async (page) => {
      // A review that rejects something is a notice under Needs you: quieter, an idle lamp and no warn lamp.
      await expect(page.getByRole('heading', { name: 'Needs you', exact: true })).toBeVisible();
      const notices = page.getByRole('region', { name: 'For your information', exact: true });
      await expect(notices.locator('.need[data-kind="review-rejected"]')).toHaveAttribute('data-tone', 'info');
      await expect(notices.locator('.lamp[data-activity="warn"]')).toHaveCount(0);
      // To decide has no "Now" group, finding, guardrail or review, and not again the one call the call slot holds: a quiet line says so.
      await expect(page.locator('#inbox-list h4')).toHaveCount(0);
      await expect(page.locator('#inbox-list .queue-item')).toHaveCount(0);
      await expect(page.locator('#inbox-list p.quiet')).toHaveText('The one call that waits is shown above, in Calls for you.');
      // No details panel beside the line: it would say that nothing needs you while a session waits.
      await expect(page.locator('#inbox-detail')).toBeHidden();
    },
  },
  {
    name: 'busy',
    view: 'inbox',
    make: busy,
    looks: async (page) => {
      // Blockers under Needs you; what the cleanup kept is one line with a count under For your information, its reasons behind it.
      await expect(page.locator('#needs-list .need[data-kind="cleanup"]')).toHaveCount(1);
      await expect(page.locator('#needs-list .need[data-kind="cleanup-kept"]')).toHaveCount(0);
      const kept = page.locator('#notices-list .need[data-kind="cleanup-kept"]');
      await expect(kept.locator('strong')).toHaveText('1 stopped session kept by the cleanup');
      await expect(kept.getByRole('listitem')).toHaveCount(0);
    },
  },
  {
    name: 'typical',
    view: 'decisions',
    make: () => fixture('typical'),
    looks: async (page) => {
      // The Decisions page names its group Open questions: To decide is the Inbox's.
      await expect(page.getByRole('heading', { name: 'Open questions', exact: true })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'To decide', exact: true })).toHaveCount(0);
    },
  },
];

for (const state of STATES) {
  for (const width of ['phone', 'desktop'] as const satisfies Width[]) {
    for (const scheme of ['light', 'dark'] as const) {
      test(`${state.name} ${state.view} ${width} ${scheme}: says what it says and fits`, async ({ page }, info) => {
        await page.setViewportSize(WIDTHS[width]);
        await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
        await openPage(page, { fixture: state.make(), view: state.view });
        await settle(page);
        await checkScreenshot(page, info, `inbox-needs-${state.name}-${state.view}-${width}-${scheme}`, null);
        await state.looks(page);
        await checkRules(page, { state: state.name, view: `${state.view}, Needs you and notices`, width });
      });
    }
  }
}
