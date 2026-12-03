// The status screen while Bulbboard works: starting, and an update part-way through its steps. Each at
// every width, in both themes, with reduced motion, so the exchange is the still picture a person with
// reduced motion sees (the metro map, one call connected, no light running) and the screenshot does not
// depend on when it is taken; the frozen clock seeds it, so the call is the same each time. And every
// station's name reads at every width, on the board and clear of the other names and stations.

import { expect, test } from '@playwright/test';
import { ORIGIN, type Width, WIDTHS, offPage, openPage } from './harness.ts';
import { checkRules, checkScreenshot, checkTightScreenshot, keptScreenshot } from './check.ts';

const SCHEMES = ['light', 'dark'] as const;

for (const width of Object.keys(WIDTHS) as Width[]) {
  for (const scheme of SCHEMES) {
    test.describe(`${width} (${WIDTHS[width].width} px), ${scheme}`, () => {
      test.beforeEach(async ({ page }) => {
        await page.setViewportSize(WIDTHS[width]);
        await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
      });

      test('status screen: starting', async ({ page }, info) => {
        await openPage(page, { hello: 'down', ready: false });
        await expect(page.getByRole('heading', { name: 'One moment, please…' })).toBeVisible();
        await expect(page.locator('#status-exchange[data-still] .metro-still')).toBeVisible();
        await checkRules(page, { state: 'status-starting', view: 'status', width });
        await checkScreenshot(page, info, `status-starting-${width}-${scheme}`, keptScreenshot(info.project.name, 'status-starting', width, scheme));
        // The map alone, with no tolerance to speak of: a line moved on it is far under the page's 0.2 %.
        // The words over it are masked, so no font smoothing is left to allow for. In Chromium, whose
        // status baselines are current; WebKit's wait for a WebKit run of this spec (PW_WEBKIT).
        if (info.project.name === 'chromium' && width === 'desktop' && scheme === 'dark') {
          await checkTightScreenshot(page.locator('#status-exchange'), info, `status-exchange-${width}-${scheme}`, 20, [page.locator('#status-message')]);
        }
      });

      test('status screen: an update, three steps of five done', async ({ page }, info) => {
        await openPage(page, { hello: 'down', ready: false });
        await page.evaluate(() =>
          import(/* @vite-ignore */ String('/status.js')).then((m: { showStatus: (spec: object) => void }) =>
            m.showStatus({ kind: 'update', title: 'Updating to 9.1.0…', detail: 'Installing dependencies.', steps: { at: 3, count: 5 } }),
          ),
        );
        await expect(page.getByRole('heading', { name: 'Updating to 9.1.0…' })).toBeVisible();
        await expect(page.locator('#status-exchange')).toBeVisible();
        await expect(page.locator('#status-steps .lamp')).toHaveCount(5);
        await checkRules(page, { state: 'status-update', view: 'status', width });
        await checkScreenshot(page, info, `status-update-${width}-${scheme}`, keptScreenshot(info.project.name, 'status-update', width, scheme));
      });
    });
  }

  test(`${width} (${WIDTHS[width].width} px): the map writes no city names`, async ({ page }) => {
    await page.setViewportSize(WIDTHS[width]);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openPage(page, { hello: 'down', ready: false });
    await expect(page.locator('#status-exchange .metro-stops')).toBeAttached();
    const found = await page.evaluate(async () => {
      const stage = document.getElementById('status-exchange')!;
      const { CAPITALS } = (await import(/* @vite-ignore */ String('/capitals.js'))) as { CAPITALS: { city: string }[] };
      return {
        text: (stage.textContent ?? '').trim(),
        named: CAPITALS.filter(({ city }) => (stage.textContent ?? '').includes(city) || stage.querySelector(`[data-city="${city}"], [aria-label="${city}"]`)).map(({ city }) => city),
        plates: stage.querySelectorAll('.exchange-plate, .exchange-name, text').length,
        drawn: stage.querySelectorAll('.metro-stops').length,
      };
    });
    expect(found.drawn, 'the stations are drawn').toBe(1);
    expect(found.text, 'no text on the map').toBe('');
    expect(found.named, 'no city named on it').toEqual([]);
    expect(found.plates, 'no plate or text element').toBe(0);
  });
}

// The Mac app's loading screen (public/loading.html, mac/Bulbboard.swift): the status screen of the page with the
// map, alone, drawn from files and asking no server. With reduced motion it is the still map, the map is decoration
// (hidden from screen readers) and the words say what happens; the app's words (the address, then say()) show in the
// screen's looks: the map while Bulbboard starts, the dimmed map while it is not running, the lamps on an error.
test('the Mac app’s loading screen: the page’s status screen with the map, no server asked', async ({ page }) => {
  await page.setViewportSize(WIDTHS.desktop);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const asked: string[] = [];
  page.on('request', (request) => asked.push(new URL(request.url()).pathname));
  await openPage(page, { hello: 'down', ready: false, file: 'loading.html' });
  const screen = page.locator('#status-screen');
  await expect(page.getByRole('heading', { name: 'One moment, please…' })).toBeVisible();
  await expect(page.locator('#status-detail')).toHaveText('Starting Bulbboard…');
  await expect(page.locator('#status-exchange[data-still] .metro-still')).toBeVisible();
  await expect(page.locator('.status-exchange')).toHaveAttribute('aria-hidden', 'true');
  await expect(screen).toHaveAttribute('data-mood', 'live');

  const say = (words: { kind: string; title?: string; detail?: string }) =>
    page.evaluate((w) => (window as unknown as { bulbboardLoading: { say: (w: object) => void } }).bulbboardLoading.say(w), words);
  await say({ kind: 'offline', title: 'Bulbboard isn’t running', detail: 'This app does not know where Bulbboard is installed.' });
  await expect(page.getByRole('heading', { name: 'Bulbboard isn’t running' })).toBeVisible();
  await expect(page.locator('#status-detail')).toHaveText('This app does not know where Bulbboard is installed.');
  await expect(screen).toHaveAttribute('data-mood', 'off');
  await say({ kind: 'error', title: 'Bulbboard did not start', detail: 'Run npm start to see why.' });
  await expect(page.getByRole('heading', { name: 'Bulbboard did not start' })).toBeVisible();
  await expect(screen).toHaveAttribute('data-mood', 'alert');
  await say({ kind: 'starting' });
  await expect(page.getByRole('heading', { name: 'One moment, please…' })).toBeVisible();
  await expect(screen).toHaveAttribute('data-mood', 'live');

  // The words in the address, as the app opens the screen when it is not up yet.
  await page.goto(`${ORIGIN}/loading.html?kind=error&title=${encodeURIComponent('The page stopped')}&detail=${encodeURIComponent('Use View, Reload.')}`);
  await expect(page.getByRole('heading', { name: 'The page stopped' })).toBeVisible();
  await expect(page.locator('#status-detail')).toHaveText('Use View, Reload.');

  expect(asked.filter((pathname) => pathname.startsWith('/api/')), 'it asks no server').toEqual([]);
  expect(offPage(page), 'it loads nothing from another origin').toEqual([]);
});
