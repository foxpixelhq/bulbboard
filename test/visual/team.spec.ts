// The Team section (public/team.js): the blurred preview with its one line and one link, at 320, 768 and
// 1440 px in both themes, held to the layout rules and axe, with a screenshot of each. Its own spec, so its
// screenshots can be updated on their own:
//   lockf ~/.config/bulbboard/cache/visual-suite.lock npm run test:visual -- test/visual/team.spec.ts --update-snapshots
import { expect, test } from '@playwright/test';
import { fixture } from './fixtures.ts';
import { WIDTHS, openPage } from './harness.ts';
import { checkRules, checkScreenshot } from './check.ts';

for (const width of ['phone', 'tablet', 'desktop'] as const) {
  for (const scheme of ['light', 'dark'] as const) {
    test(`${width} (${WIDTHS[width].width} px), ${scheme}`, async ({ page }, info) => {
      await page.setViewportSize(WIDTHS[width]);
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
      await openPage(page, { fixture: fixture('typical'), view: 'team' });
      const section = page.getByRole('region', { name: 'Team', exact: true });
      await expect(section.getByRole('link', { name: 'Learn more at bulbboard.com' })).toBeVisible();
      await expect(section.getByText('Bulbboard Team puts everyone’s sessions and tasks on one board.')).toBeVisible();
      // The preview is decoration: neither its names nor its tasks are in the accessibility tree.
      await expect(section.locator('.team-preview')).toHaveAttribute('aria-hidden', 'true');
      await expect(section.getByRole('link')).toHaveCount(1);
      await checkRules(page, { state: 'typical', view: 'team', width });
      await checkScreenshot(page, info, `team-${width}-${scheme}`, 'page', { mask: [page.locator('#dock')] });
    });
  }
}
