// The guided tour (public/tour.js), opened from Settings as a person does: each of its twelve steps, in the
// empty and the typical state, at the phone and desktop widths, in both themes, held to the layout rules
// and axe (no screenshots: the behaviour is test/e2e/tour.spec.ts in npm test). Also: nothing animates under reduced
// motion, and focus never leaves the card.

import { type Page, expect, test } from '@playwright/test';
import { fixture } from './fixtures.ts';
import { WIDTHS, openPage, settle } from './harness.ts';
import { checkRules } from './check.ts';

const STEPS = 12;

/**
 * The card's text against the card, WCAG 1.4.3 (4.5:1). axe reports the card's text as "incomplete" for
 * contrast (it cannot settle a background under a modal dialog that is itself clear), so it never fails
 * it; this measures it: each text's colour against the first opaque background above it.
 */
async function lowContrast(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    const rgba = (css: string): [number, number, number, number] => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = '#000';
      ctx.fillStyle = css;
      ctx.fillRect(0, 0, 1, 1);
      const d = ctx.getImageData(0, 0, 1, 1).data;
      return [d[0]!, d[1]!, d[2]!, d[3]! / 255];
    };
    const over = (top: [number, number, number, number], under: [number, number, number]): [number, number, number] => [0, 1, 2].map((i) => top[i]! * top[3] + under[i]! * (1 - top[3])) as [number, number, number];
    const luminance = ([r, g, b]: [number, number, number]) => {
      const lin = (c: number) => ((c / 255) <= 0.03928 ? c / 255 / 12.92 : (((c / 255) + 0.055) / 1.055) ** 2.4);
      return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
    };
    const backgroundOf = (el: Element): [number, number, number] => {
      const layers: Array<[number, number, number, number]> = [];
      for (let node: Element | null = el; node; node = node.parentElement) {
        const c = rgba(getComputedStyle(node).backgroundColor);
        if (c[3] > 0) layers.push(c);
        if (c[3] === 1) break;
      }
      return layers.reduceRight<[number, number, number]>((under, layer) => over(layer, under), [255, 255, 255]);
    };
    const bad: string[] = [];
    const texts = '.tour-count, .tour-title, .tour-text, .tour-empty, .tour-more a, .tour-keys, .tour-actions button:not(:disabled)';
    for (const el of document.querySelectorAll(`#tour :is(${texts})`)) {
      if (!(el as HTMLElement).checkVisibility()) continue;
      const bg = backgroundOf(el);
      const fg = over(rgba(getComputedStyle(el).color), bg);
      const [a, b] = [luminance(fg), luminance(bg)];
      const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      const size = parseFloat(getComputedStyle(el).fontSize);
      const large = size >= 24 || (size >= 18.66 && Number(getComputedStyle(el).fontWeight) >= 700);
      if (ratio < (large ? 3 : 4.5)) bad.push(`${el.className || el.tagName}: ${ratio.toFixed(2)}:1`);
    }
    return bad;
  });
}

async function startTour(page: Page): Promise<void> {
  await page.locator('#open-settings').evaluate((el: HTMLElement) => el.click());
  await page.locator('#settings-dialog .tour-link').evaluate((el: HTMLElement) => el.click());
  await expect(page.locator('#tour')).toHaveJSProperty('open', true);
}

for (const state of ['empty', 'typical'] as const) {
  for (const width of ['phone', 'desktop'] as const) {
    for (const scheme of ['light', 'dark'] as const) {
      test(`${state} state, ${width} (${WIDTHS[width].width} px), ${scheme}: every step of the tour`, async ({ page }) => {
        // Twelve steps, each held to the layout rules, axe and the contrast check: about 10 s here, but 30 to 56 s
        // in WebKit on CI's three workers (v1.0.4 to v1.0.6), and over 60 s on the typical desktop runs of v1.0.6.
        test.setTimeout(180_000);
        await page.setViewportSize(WIDTHS[width]);
        await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'no-preference' });
        await openPage(page, { fixture: fixture(state) });
        await startTour(page);
        const tour = page.getByRole('dialog', { name: /./ }).filter({ has: page.locator('.tour-card') });
        for (let step = 1; step <= STEPS; step++) {
          await test.step(`step ${step}`, async () => {
            await expect(page.locator('#tour-count')).toHaveText(`Step ${step} of ${STEPS}`);
            await expect(tour).toBeVisible();
            await settle(page);
            // The card is whole on the screen, with Back, Next (or Done) and Skip on every step.
            const buttons = page.locator('#tour .tour-actions button');
            await expect(buttons).toHaveText(['Back', step === STEPS ? 'Done' : 'Next', 'Skip tour']);
            const box = await page.locator('#tour .tour-card').boundingBox();
            expect(box!.x, 'card inside the screen, left').toBeGreaterThanOrEqual(0);
            expect(box!.x + box!.width, 'card inside the screen, right').toBeLessThanOrEqual(WIDTHS[width].width);
            expect(box!.y + box!.height, 'card inside the screen, bottom').toBeLessThanOrEqual(WIDTHS[width].height);
            await checkRules(page, { state, view: `tour step ${step} (${scheme})`, width });
            expect.soft(await lowContrast(page), `text on the card below 4.5:1, step ${step}, ${scheme}`).toEqual([]);
            // Focus stays on the card: the heading first, then the buttons, then round again.
            await page.keyboard.press('Tab');
            expect(await page.evaluate(() => Boolean(document.activeElement?.closest('#tour')))).toBe(true);
            await page.locator('#tour [data-tour=next]').click();
          });
        }
        await expect(page.locator('#tour')).toHaveJSProperty('open', false);
      });
    }
  }
}

test('reduced motion: nothing on the page animates while the tour is open', async ({ page }) => {
  await page.setViewportSize(WIDTHS.desktop);
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await openPage(page, { fixture: fixture('typical') });
  await startTour(page);
  for (let step = 1; step <= STEPS; step++) {
    await expect(page.locator('#tour-count')).toHaveText(`Step ${step} of ${STEPS}`);
    await settle(page);
    const running = await page.evaluate(() => document.getAnimations().map((a) => `${(a.effect as KeyframeEffect | null)?.target?.className ?? '?'}: ${a instanceof CSSTransition ? a.transitionProperty : (a as CSSAnimation).animationName}`));
    expect(running, `animations running at step ${step}`).toEqual([]);
    expect(await page.locator('#tour .tour-spot').evaluate((el) => getComputedStyle(el).transitionDuration), 'the ring moves without a transition').toBe('0s');
    await page.locator('#tour [data-tour=next]').click();
  }
});
