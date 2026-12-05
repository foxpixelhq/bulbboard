// Claude Code's folder trust on the page (src/trust.ts): a start refused in an untrusted folder
// as a Calls for you entry with Trust, and Folder trust in Health with each folder's state. Trust asks once,
// saying what trust means, before anything is sent. Each at every width, in both themes: the layout
// rules, axe, a screenshot with the confirmation open.

import { expect, test } from '@playwright/test';
import { trustError, trusted, untrusted } from './fixtures.ts';
import { type Width, WIDTHS, openPage } from './harness.ts';
import { checkRules, checkScreenshot, keptScreenshot } from './check.ts';

const SCHEMES = ['light', 'dark'] as const;
const MOBILE = '/Users/ada/work/mobile-app';

for (const width of Object.keys(WIDTHS) as Width[]) {
  for (const scheme of SCHEMES) {
    test.describe(`${width} (${WIDTHS[width].width} px), ${scheme}`, () => {
      test.beforeEach(async ({ page }) => {
        await page.setViewportSize(WIDTHS[width]);
        await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'no-preference' });
      });

      test('Calls for you: a start refused in an untrusted folder, Trust asking first', async ({ page }, info) => {
        await openPage(page, { fixture: untrusted(), view: 'inbox' });
        const need = page.locator('.need[data-kind="untrusted"]');
        await expect(need).toContainText('Claude Code would not start in ~/work/mobile-app');
        await expect(need).toContainText('mobile-deps could not start');
        await need.getByRole('button', { name: 'Trust', exact: true }).click();
        const confirm = need.locator('.confirm');
        await expect(confirm).toContainText('Trust ~/work/mobile-app for Claude Code?');
        await expect(confirm).toContainText('.claude settings, hooks and MCP servers');
        await checkRules(page, { state: 'untrusted', view: 'inbox', width });
        await checkScreenshot(page, info, `untrusted-inbox-${width}-${scheme}`, keptScreenshot(info.project.name, 'untrusted', width, scheme));
      });

      test('Health: Folder trust with every folder trusted, by its own entry, its repo or a folder above', async ({ page }, info) => {
        await openPage(page, { fixture: trusted(), view: 'health' });
        const panel = page.locator('#trust-panel');
        // The trusted folders are folded into one line, and Show all (the board's button) opens them: a tile each, lit gold, named by its name.
        await expect(panel).toContainText('12 trusted.');
        await expect(panel.locator('.tile')).toHaveCount(0);
        const all = panel.getByRole('button', { name: 'Show all (12)' });
        await expect(all).toHaveAttribute('aria-expanded', 'false');
        await expect(all).toHaveAttribute('aria-controls', 'trust-trusted');
        await all.click();
        await expect(panel.getByRole('button', { name: 'Hide them' })).toHaveAttribute('aria-expanded', 'true');
        await expect(panel.locator('.tile[data-tone="ok"]')).toHaveCount(12);
        await expect(panel.locator('.tile:not([data-tone="ok"])')).toHaveCount(0);
        await expect(panel.getByRole('button', { name: /Trust/ })).toHaveCount(0);
        await expect(panel).toContainText('Trusted with its repo mobile-app-main.');
        await expect(panel).toContainText('Trusted by work.');
        await checkRules(page, { state: 'trusted', view: 'health', width });
        await checkScreenshot(page, info, `trusted-health-${width}-${scheme}`, keptScreenshot(info.project.name, 'trusted', width, scheme));
      });

      test('Health: Folder trust when ~/.claude.json cannot be read, with why', async ({ page }, info) => {
        await openPage(page, { fixture: trustError(), view: 'health' });
        const panel = page.locator('#trust-panel');
        await expect(panel).toContainText('Cannot read .claude.json.');
        await expect(panel.locator('[data-tone="bad"][title]')).toHaveAttribute('title', /is not valid JSON/);
        await expect(panel).toContainText('12 of 12 folders not trusted.');
        // Bulbboard's own two folders are tiles at the top, once; the ten repos are here.
        await expect(panel.locator('.tile[data-tone="warn"]')).toHaveCount(10);
        await expect(panel.getByRole('button', { name: /Show all/ }), 'nothing is known to be trusted').toHaveCount(0);
        await checkRules(page, { state: 'trust-error', view: 'health', width });
        await checkScreenshot(page, info, `trust-error-health-${width}-${scheme}`, keptScreenshot(info.project.name, 'trust-error', width, scheme));
      });

      test('Health: Folder trust, each folder with its state and Trust', async ({ page }, info) => {
        await openPage(page, { fixture: untrusted(), view: 'health' });
        const panel = page.locator('#trust-panel');
        await expect(panel).toContainText('2 of 12 folders not trusted.');
        // At the top, once; this fixture's setup plan cannot trust it (its button is test/e2e/health.spec.ts'), so it links to what to do.
        await expect(page.locator('#health-problems .tile', { hasText: 'Reviews folder' })).toContainText('Reviews cannot start until you trust it.');
        // Only the folders that are not trusted are tiles (the reviews folder is at the top, once); the 10 trusted ones are one line behind Show all.
        await expect(panel.locator('.tile[data-tone="warn"]')).toHaveCount(1);
        await expect(panel.locator('.tile[data-tone="ok"]')).toHaveCount(0);
        await expect(panel).toContainText('10 trusted.');
        await expect(panel.getByRole('button', { name: 'Show all (10)' })).toHaveAttribute('aria-expanded', 'false');
        // Trust asks in the folder's own tile, in one sentence with a docs link, and the page does not move; focus is on its Trust.
        const row = panel.locator('.tile[data-tone="warn"]', { hasText: 'mobile-app' });
        await row.scrollIntoViewIfNeeded();
        const before = await page.evaluate(() => [scrollX, scrollY]);
        const top = (await row.boundingBox())!.y;
        await row.getByRole('button', { name: 'Trust', exact: true }).click();
        await expect(row.locator('.confirm')).toHaveText(/^Trust mobile-app so Claude Code runs its hooks and MCP servers\? What trust means\s*TrustCancel$/);
        await expect(row.locator('.confirm a')).toHaveAttribute('href', /docs\/health\.md#folder-trust$/);
        // The link is in the page's own link colour (--accent-ink), not the browser's blue.
        const colours = await page.evaluate(() => {
          const probe = document.createElement('span');
          probe.style.color = 'var(--accent-ink)';
          document.body.append(probe);
          const own = getComputedStyle(probe).color;
          probe.remove();
          return { link: getComputedStyle(document.querySelector('#trust-panel .confirm a')!).color, own };
        });
        expect(colours.link).toBe(colours.own);
        await expect(panel.locator('.confirm')).toHaveCount(1);
        await expect(row.locator('.confirm').getByRole('button', { name: 'Trust' })).toBeFocused();
        expect(await page.evaluate(() => [scrollX, scrollY]), 'the page did not scroll').toEqual(before);
        expect((await row.boundingBox())!.y, 'the tile stayed where it was').toBe(top);
        // Escape cancels it and gives focus back to the tile's Trust.
        await page.keyboard.press('Escape');
        await expect(panel.locator('.confirm')).toHaveCount(0);
        await expect(row.getByRole('button', { name: 'Trust', exact: true })).toBeFocused();
        await row.getByRole('button', { name: 'Trust', exact: true }).click();
        await checkRules(page, { state: 'untrusted', view: 'health', width });
        await checkScreenshot(page, info, `untrusted-health-${width}-${scheme}`, keptScreenshot(info.project.name, 'untrusted', width, scheme));
      });
    });
  }
}

test('Trust sends the folders it named, only after the confirmation, and Cancel sends nothing', async ({ page }) => {
  await page.setViewportSize(WIDTHS.desktop);
  await openPage(page, { fixture: untrusted(), view: 'inbox' });
  const sent: unknown[] = [];
  page.on('request', (r) => {
    if (r.url().endsWith('/api/actions/trust.grant')) sent.push(r.postDataJSON());
  });
  const need = page.locator('.need[data-kind="untrusted"]');
  await need.getByRole('button', { name: 'Trust', exact: true }).click();
  await need.getByRole('button', { name: 'Cancel' }).click();
  await expect(need.locator('.confirm')).toHaveCount(0);
  expect(sent).toEqual([]);
  await need.getByRole('button', { name: 'Trust', exact: true }).click();
  await need.locator('.confirm').getByRole('button', { name: 'Trust' }).click();
  await expect.poll(() => sent).toEqual([{ folders: [MOBILE] }]);

  // Health: the same, in the folder's tile; Cancel sends nothing, the confirmation's Trust sends that folder.
  sent.length = 0;
  await page.evaluate(() => { location.hash = location.hash.replace('/inbox', '/health'); });
  const row = page.locator('#trust-panel .tile[data-tone="warn"]', { hasText: 'mobile-app' });
  await row.getByRole('button', { name: 'Trust', exact: true }).click();
  await row.getByRole('button', { name: 'Cancel' }).click();
  await expect(row.locator('.confirm')).toHaveCount(0);
  expect(sent).toEqual([]);
  await row.getByRole('button', { name: 'Trust', exact: true }).click();
  await row.locator('.confirm').getByRole('button', { name: 'Trust' }).click();
  await expect.poll(() => sent).toEqual([{ folders: [MOBILE] }]);
});
