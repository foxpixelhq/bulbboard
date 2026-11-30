// The Decisions view at its fullest (fixtures.ts crowded): MAX_PINNED pinned, RECENT_KEPT unpinned in force
// of which 25 wait for a Confirm, and a Retired list with an age-out batch. At phone and desktop width in both
// themes: the parts hold what the fixture says, every Pin waits (the pins are full), Confirm all is there, the
// layout rules and axe pass, and a screenshot is compared (Chromium, and WebKit at desktop width, light). Its own
// spec, so its screenshots can be updated on their own:
//   bulbboard heavy-run --exclusive -- npm run test:visual -- decisions.spec.ts --update-snapshots
import { expect, test } from '@playwright/test';
import { crowded, crowdedDecisions } from './fixtures.ts';
import { WIDTHS, openPage } from './harness.ts';
import { checkRules, checkScreenshot } from './check.ts';

for (const width of ['phone', 'desktop'] as const) {
  for (const scheme of ['light', 'dark'] as const) {
    test(`a full register, ${width} (${WIDTHS[width].width} px), ${scheme}`, async ({ page }, info) => {
      await page.setViewportSize(WIDTHS[width]);
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'no-preference' });
      await openPage(page, { fixture: crowded(), view: 'decisions' });

      // Each part against the fixture: waiting under Open questions, pinned under Pinned, the rest under In force.
      const items = crowdedDecisions().items;
      const active = items.filter((d) => d.retiredAt === null);
      await expect(page.locator('#decisions-todo > .decision')).toHaveCount(active.filter((d) => d.confirmedAt === null).length);
      await expect(page.locator('#decisions-pinned > .decision')).toHaveCount(active.filter((d) => d.pinned).length);
      await expect(page.locator('#decisions-in-force > .decision')).toHaveCount(active.filter((d) => d.confirmedAt !== null && !d.pinned).length);
      // Retired shows the newest five (Done's pattern); the rest wait behind Show all (N).
      const gone = items.length - active.length;
      await expect(page.locator('#decisions-retired .decision')).toHaveCount(Math.min(gone, 5));
      // Show all (N) is there past five only, as on Done.
      const more = page.locator('#decisions-retired-group .board-more');
      if (gone > 5) await expect(more).toHaveText(`Show all (${gone})`);
      else await expect(more).toHaveCount(0);

      // The pins are full: the page says so and no Pin is offered; Unpin is.
      await expect(page.locator('#decisions-pins-full')).toBeVisible();
      const pins = page.locator('#decisions').getByRole('button', { name: 'Pin', exact: true });
      expect(await pins.count()).toBeGreaterThan(0);
      for (const pin of await pins.all()) await expect(pin).toBeDisabled();
      await expect(page.locator('#decisions-pinned').getByRole('button', { name: 'Unpin', exact: true })).toHaveCount(active.filter((d) => d.pinned).length);
      await expect(page.locator('#decisions-todo-group').getByRole('button', { name: 'Confirm all', exact: true })).toBeVisible();

      await checkRules(page, { state: 'crowded', view: 'decisions', width });
      const kept = info.project.name === 'chromium' || (width === 'desktop' && scheme === 'light') ? 'page' : null;
      await checkScreenshot(page, info, `crowded-decisions-${width}-${scheme}`, kept);
    });
  }
}
