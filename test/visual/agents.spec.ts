// The Agents section (public/agents.js): the tiles of agents and skills at the phone and desktop widths,
// in both themes, held to the layout rules and axe in every state a tile has (front, turned over, the
// delete confirmation, deleted), with a screenshot of it as it opens (every agent, one tile turned over),
// of the folded list of names no file defines, unfolded, and of the other tab with every tile. Its own spec, so its screenshots can be updated
// on their own:
//   npx playwright test test/visual/agents.spec.ts --update-snapshots
import { type Page, expect, test } from '@playwright/test';
import { fixture } from './fixtures.ts';
import { WIDTHS, openPage } from './harness.ts';
import { checkRules, checkScreenshot, keptScreenshot } from './check.ts';

const SCHEMES = ['light', 'dark'] as const;
const section = (page: Page) => page.getByRole('region', { name: 'Agents', exact: true });
const tile = (page: Page, name: string) => section(page).locator(`.agent-tile[data-name="${name}"]`);

/** Turns a tile over and waits until the turn is done: the front faces away and is hidden. */
async function turnOver(page: Page, name: string): Promise<void> {
  await tile(page, name).locator('.agent-front').click();
  await expect(tile(page, name).locator('.agent-front')).toHaveCSS('visibility', 'hidden');
  await expect(tile(page, name).locator('.agent-back')).toHaveCSS('visibility', 'visible');
}

for (const width of ['phone', 'desktop'] as const) {
  for (const scheme of SCHEMES) {
    test(`${width} (${WIDTHS[width].width} px), ${scheme}`, async ({ page }, info) => {
      // Five states, each held to axe: WebKit takes up to half a minute for one pass on this page.
      test.setTimeout(180_000);
      const data = fixture('typical');
      await page.setViewportSize(WIDTHS[width]);
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'no-preference' });
      await openPage(page, { fixture: data, view: 'agents' });
      await expect(section(page).locator('.agent-grid').first()).toBeVisible();
      await expect(section(page).getByText(/^as of \d/)).toBeVisible();

      await test.step('every agent, every tile on its front', async () => {
        await expect(section(page).getByRole('group', { name: 'Show agents' }).getByRole('button', { name: /^All/, pressed: true })).toBeVisible();
        // The names no file defines are folded: one sentence and a button, no tiles.
        await expect(section(page).getByRole('button', { name: /^Show \d+ names?$/ })).toBeVisible();
        await checkRules(page, { state: 'typical', view: 'agents', width });
      });

      await test.step('one tile turned over', async () => {
        await turnOver(page, 'code-reviewer');
        await expect(tile(page, 'code-reviewer').locator('.agent-front')).toHaveAttribute('aria-expanded', 'true');
        // From the top: turning a tile over scrolled the filter buttons under the sticky toolbar, where the lamp covers one (axe target-size).
        await page.evaluate(() => window.scrollTo(0, 0));
        await checkRules(page, { state: 'typical', view: 'agents', width });
        await checkScreenshot(page, info, `agents-${width}-${scheme}`, keptScreenshot(info.project.name, 'typical', width, scheme), { mask: [page.locator('#dock')] });
      });

      await test.step('the delete confirmation', async () => {
        await tile(page, 'code-reviewer').getByRole('button', { name: 'Delete…' }).click();
        await expect(tile(page, 'code-reviewer').getByRole('group', { name: 'Delete code-reviewer?' })).toBeVisible();
        await checkRules(page, { state: 'typical', view: 'agents', width });
      });

      await test.step('deleted, with Undo', async () => {
        await tile(page, 'code-reviewer').getByRole('button', { name: 'Move to archive' }).click();
        await expect(tile(page, 'code-reviewer').getByRole('button', { name: 'Undo' })).toBeVisible();
        await expect(tile(page, 'code-reviewer')).toHaveAttribute('data-deleted', 'true');
        await checkRules(page, { state: 'typical', view: 'agents', width });
      });

      await test.step('the names no file defines, unfolded, and the switch to what was used', async () => {
        await section(page).getByRole('button', { name: /^Show \d+ names?$/ }).click();
        await expect(section(page).locator('.agent-names > li').first()).toBeVisible();
        await checkRules(page, { state: 'typical', view: 'agents', width });
        await section(page).getByRole('button', { name: /^Used in 30 days/ }).click();
        await expect(section(page).locator('.matrix-note')).toContainText('not shown');
        await checkRules(page, { state: 'typical', view: 'agents', width });
        await section(page).getByRole('group', { name: 'Show agents' }).getByRole('button', { name: /^All/ }).click();
        // The origin filter for Unknown opens the list by itself and leaves a short page to take a picture of.
        await section(page).getByRole('group', { name: 'Show by origin' }).getByRole('button', { name: /^Unknown/ }).click();
        await expect(section(page).locator('.agent-names > li').first()).toBeVisible();
        await checkRules(page, { state: 'typical', view: 'agents', width });
        await checkScreenshot(page, info, `agents-names-${width}-${scheme}`, keptScreenshot(info.project.name, 'typical', width, scheme), { mask: [page.locator('#dock')] });
        await section(page).getByRole('group', { name: 'Show by origin' }).getByRole('button', { name: /^All/ }).click();
      });

      await test.step('skills, every tile, a plugin and a Bulbboard skill turned over', async () => {
        await section(page).getByRole('tab', { name: 'Skills' }).click();
        await expect(tile(page, 'shell-helpers')).toBeVisible();
        await turnOver(page, 'superpowers:test-driven-development');
        await turnOver(page, 'bulbboard-park-finding');
        await checkRules(page, { state: 'typical', view: 'agents', width });
        await checkScreenshot(page, info, `agents-skills-${width}-${scheme}`, keptScreenshot(info.project.name, 'typical', width, scheme), { mask: [page.locator('#dock')] });
      });

      await test.step('a built-in skill: Turn off… and its confirmation, and the one that is already off', async () => {
        // A skill Bulbboard ships is turned off, never deleted: no Delete… on its back.
        await expect(tile(page, 'bulbboard-park-finding').getByRole('button', { name: 'Delete…' })).toHaveCount(0);
        await tile(page, 'bulbboard-park-finding').getByRole('button', { name: 'Turn off…' }).click();
        await expect(tile(page, 'bulbboard-park-finding').getByRole('group', { name: 'Turn off bulbboard-park-finding?' })).toBeVisible();
        await checkRules(page, { state: 'typical', view: 'agents', width });
        await tile(page, 'bulbboard-park-finding').getByRole('button', { name: 'Cancel' }).click();
        await expect(tile(page, 'bulbboard-backlog-cleanup').locator('.agent-off')).toHaveText('Turned off');
        await turnOver(page, 'bulbboard-backlog-cleanup');
        await expect(tile(page, 'bulbboard-backlog-cleanup').getByRole('button', { name: 'Turn on' })).toBeVisible();
        await checkRules(page, { state: 'typical', view: 'agents', width });
      });
    });
  }
}

test('the tiles are one column at the phone width, and neither they nor a turned tile widen the page', async ({ page }) => {
  await page.setViewportSize(WIDTHS.phone);
  await openPage(page, { fixture: fixture('typical'), view: 'agents' });
  await turnOver(page, 'qa:ticket-scout');
  const sizes = await section(page).evaluate((el) => {
    const doc = document.documentElement;
    const wide = [...document.body.querySelectorAll('*')]
      .filter((e) => e.getBoundingClientRect().right > doc.clientWidth + 1 && (!e.parentElement || e.parentElement.getBoundingClientRect().right <= doc.clientWidth + 1))
      .map((e) => `${e.tagName.toLowerCase()}.${e.className}`)
      .slice(0, 4);
    const lefts = new Set([...el.querySelectorAll('.agent-tile')].map((t) => Math.round(t.getBoundingClientRect().left)));
    return { page: doc.scrollWidth - doc.clientWidth, wide, columns: lefts.size };
  });
  expect(sizes.columns, 'one column of tiles').toBe(1);
  expect(sizes.page, `the page itself does not scroll sideways; widest: ${sizes.wide.join(', ')}`).toBeLessThanOrEqual(0);
});
