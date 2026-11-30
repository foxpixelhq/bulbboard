// The Repos view names its columns (Repo, Branch, Changes, Sessions, Packages): each has a visible, non-empty
// header, read by a screen reader as a heading, in the position of its column, and it sticks under the
// toolbar while the list scrolls. Where the columns stack (the list narrower than 720 px) the header row is
// gone and every cell names itself instead. Its own spec:
//   npx playwright test test/visual/repos-columns.spec.ts
import { expect, test } from '@playwright/test';
import { fixture } from './fixtures.ts';
import { openPage } from './harness.ts';

const NAMES = ['Repo', 'Branch', 'Changes', 'Sessions', 'Packages'];

for (const scheme of ['light', 'dark'] as const) {
  test(`wide: every column has a visible header over its cells, ${scheme}`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await openPage(page, { fixture: fixture('typical'), view: 'board' });
    const heads = page.locator('#repo-head h3');
    await expect(heads).toHaveText(NAMES);
    for (const name of NAMES) {
      await expect(page.getByRole('heading', { name, exact: true, level: 3 }).and(page.locator('#repo-head h3'))).toBeVisible();
    }
    const first = page.locator('.repo summary').first();
    const columns: Array<[string, string]> = [['Branch', '.cell-branch'], ['Changes', '.cell-changes'], ['Sessions', '.cell-sessions'], ['Packages', '.cell-packages']];
    for (const [name, cell] of columns) {
      const head = await page.locator('#repo-head h3', { hasText: name }).boundingBox();
      const body = await first.locator(cell).boundingBox();
      expect(Math.abs(head!.x - body!.x), `${name}: header over its cells`).toBeLessThan(1);
    }
    expect(await page.locator('.repo summary .cell-label').first().isVisible(), 'cells name themselves only when stacked').toBe(false);
    expect(await page.locator('#repo-head').evaluate((el) => getComputedStyle(el).position)).toBe('sticky');
  });

  test(`stacked: no header row, each cell names itself, ${scheme}`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await openPage(page, { fixture: fixture('typical'), view: 'board' });
    await expect(page.locator('#repo-head')).toBeHidden();
    const labels = page.locator('.repo summary').first().locator('.cell-label');
    await expect(labels).toHaveText(['Branch', 'Changes', 'Sessions', 'Packages']);
    for (const label of await labels.all()) await expect(label).toBeVisible();
  });
}
