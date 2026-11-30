// The Roadmap (#/roadmap) in the typical state: Ideas, Later, Next up and the Plan as columns of Tasks' tiles at
// the desktop width and as one column on a phone, in both themes, each held to the layout rules and axe with a
// screenshot, its tiles counted against the fixture (a planned idea is in the Plan, not in a column). Then
// the one idea of the "one" state and the 120 of "stress" (titles at their longest, words that do not break) at
// every width in both themes, New idea open and the empty Roadmap, held to the rules and axe. Its own spec, so its screenshots can be
// updated on their own:
//   npx playwright test test/visual/roadmap.spec.ts --update-snapshots --grep "typical Roadmap"
import { expect, test } from '@playwright/test';
import { fixture, someIdeas } from './fixtures.ts';
import type { Idea } from '../../src/ideas.ts';
import { WIDTHS, type Width, openPage } from './harness.ts';
import { checkRules, checkScreenshot } from './check.ts';

const SCHEMES = ['light', 'dark'] as const;
const COLUMNS = ['Ideas', 'Later', 'Next up', 'Plan'];
/** How many finished tiles the Plan shows before Show all (public/board.js NEWEST). */
const NEWEST = 5;

/** The tiles in each column and in the Planned fold, as the fixture's ideas say. */
async function checkTiles(page: import('@playwright/test').Page, ideas: Idea[]): Promise<void> {
  for (const [id, name] of [['ideas', 'Ideas'], ['later', 'Later'], ['next-up', 'Next up']] as const) {
    const open = ideas.filter((i) => i.column === id && i.plannedAt === null).length;
    await expect(page.getByRole('list', { name, exact: true }).locator(':scope > li.idea'), `${name} tiles`).toHaveCount(open);
    if (open === 0) await expect(page.getByRole('list', { name, exact: true }).locator(':scope > li.task-none'), `${name} says it is empty`).toHaveCount(1);
  }
  // The Plan shows the newest five of what moved there; the rest is behind Show all.
  const planned = Math.min(NEWEST, ideas.filter((i) => i.plannedAt !== null).length);
  await expect(page.getByRole('list', { name: 'Plan', exact: true }).locator(':scope > li.idea'), 'Plan tiles').toHaveCount(planned);
}

for (const width of ['desktop', 'phone'] as const satisfies Width[]) {
  for (const scheme of SCHEMES) {
    test(`typical Roadmap, ${width} (${WIDTHS[width].width} px), ${scheme}`, async ({ page }, info) => {
      const data = fixture('typical');
      await page.setViewportSize(WIDTHS[width]);
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'no-preference' });
      await openPage(page, { fixture: data, view: 'roadmap' });
      const board = page.locator('#idea-board');
      await expect(board).toBeVisible();

      // The columns in order: three side by side and the Plan below on a wide screen, stacked on a phone.
      const headings = board.locator('.task-column > h3');
      await expect(headings).toHaveText(COLUMNS);
      const boxes = await Promise.all(COLUMNS.map((name) => board.locator('.task-column', { has: page.getByRole('heading', { name, exact: true }) }).boundingBox()));
      for (let n = 1; n < boxes.length; n++) {
        if (width === 'phone') expect(boxes[n]!.y, `${COLUMNS[n]} under ${COLUMNS[n - 1]}`).toBeGreaterThan(boxes[n - 1]!.y);
        // Three in a row, left to right, as Tasks has three; the Plan a row below them.
        else if (n < 3) expect(boxes[n]!.x, `${COLUMNS[n]} right of ${COLUMNS[n - 1]}`).toBeGreaterThan(boxes[n - 1]!.x);
        else expect(boxes[n]!.y, `${COLUMNS[n]} below the three`).toBeGreaterThan(boxes[2]!.y);
      }

      // The tiles against the fixture: each column's open ideas, and the planned ones folded.
      const ideas = someIdeas();
      for (const [id, name] of [['ideas', 'Ideas'], ['later', 'Later'], ['next-up', 'Next up']] as const) {
        await expect(page.getByRole('list', { name, exact: true }).locator(':scope > li.idea'), `${name} tiles`).toHaveCount(ideas.filter((i) => i.column === id && i.plannedAt === null).length);
      }
      await expect(page.getByRole('list', { name: 'Plan', exact: true }).locator(':scope > li.idea'), 'Plan tiles').toHaveCount(ideas.filter((i) => i.plannedAt !== null).length);
      await expect(page.locator('#idea-counts')).toHaveText('2 ideas · 2 later · 2 next up · 1 planned');
      await expect(page.getByRole('button', { name: 'New idea', exact: true })).toBeVisible();
      // Every open tile has its grip, named for its idea; a planned one has none.
      await expect(board.getByRole('button', { name: /^Move i\d+ / })).toHaveCount(ideas.filter((i) => i.plannedAt === null).length);

      await checkRules(page, { state: 'typical', view: 'roadmap', width });
      await checkScreenshot(page, info, `typical-roadmap-${width}-${scheme}`, width === 'phone' ? 'page' : 'first-screen');
    });
  }
}

for (const width of ['desktop', 'phone'] as const satisfies Width[]) {
  test(`New idea open, ${width}: the form fits, its fields are named, axe is clean`, async ({ page }) => {
    await page.setViewportSize(WIDTHS[width]);
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'no-preference' });
    await openPage(page, { fixture: fixture('typical'), view: 'roadmap' });
    await page.getByRole('button', { name: 'New idea', exact: true }).click();
    const form = page.getByRole('form', { name: 'New idea' });
    await expect(form).toBeVisible();
    await expect(form.getByRole('textbox', { name: 'Title' })).toBeFocused();
    await expect(form.getByRole('combobox', { name: 'Kind' })).toBeVisible();
    await expect(form.getByRole('combobox', { name: 'Repo' })).toBeVisible();
    await expect(form.getByRole('textbox', { name: 'Note' })).toBeVisible();
    await checkRules(page, { state: 'typical', view: 'roadmap with the New idea form', width });
  });
}

test('the empty Roadmap says what it holds, held to the rules and axe at phone and desktop width', async ({ page }) => {
  for (const width of ['phone', 'desktop'] as const) {
    await page.setViewportSize(WIDTHS[width]);
    await openPage(page, { fixture: fixture('empty'), view: 'roadmap' });
    await expect(page.locator('#idea-board')).toContainText('Bugs, tech debt, missing tests and what a session notices are not ideas');
    await expect(page.locator('#idea-board ul')).toHaveCount(0);
    await checkRules(page, { state: 'empty', view: 'roadmap', width });
  }
});

for (const state of ['one', 'stress'] as const) {
  for (const width of Object.keys(WIDTHS) as Width[]) {
    for (const scheme of SCHEMES) {
      test(`the ${state} Roadmap, ${width} (${WIDTHS[width].width} px), ${scheme}: tiles as the fixture has them, layout rules and axe`, async ({ page }) => {
        if (state === 'stress') test.setTimeout(240_000);
        const data = fixture(state);
        await page.setViewportSize(WIDTHS[width]);
        await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'no-preference' });
        await openPage(page, { fixture: data, view: 'roadmap' });
        await expect(page.locator('#idea-board')).toBeVisible();
        await checkTiles(page, data.state.ideas.items);
        await checkRules(page, { state, view: 'roadmap', width });
      });
    }
  }
}
