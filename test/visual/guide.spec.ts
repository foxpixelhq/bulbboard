// The setup guide's two changed steps, opened at #/setup (as a first start shows it): "Choose your agent" and
// "Sign in" (its access kinds, Model and Effort). Each at the phone and desktop widths in both themes is
// held to the layout rules and axe, and a screenshot of each (desktop dark, phone light) is kept in both
// engines. The behaviour, keyboard included, is test/e2e/guide.spec.ts.

import { type Page, expect, test } from '@playwright/test';
import { fixture } from './fixtures.ts';
import { type View, WIDTHS, openPage, settle } from './harness.ts';
import { checkRules, checkScreenshot } from './check.ts';

/** The typical state with the setup still open (Connect to Claude Code is not done): its steps have their fields, which a finished setup's do not. */
function setupOpen() {
  const open = fixture('typical');
  open.state.setup = { ...open.state.setup!, statusLine: 'none' };
  return open;
}

const STEPS = [
  { id: 'agent', heading: 'Choose your agent', label: /^1\. Choose your agent/ },
  { id: 'signin', heading: 'Sign in', label: /^2\. Sign in/ },
] as const;

for (const width of ['phone', 'tablet', 'desktop'] as const) {
  for (const scheme of ['light', 'dark'] as const) {
    test(`${width} (${WIDTHS[width].width} px), ${scheme}: the agent and sign-in steps`, async ({ page }, info) => {
      await page.setViewportSize(WIDTHS[width]);
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
      await openPage(page, { fixture: setupOpen(), view: 'setup' as View });
      await expect(page.getByRole('heading', { name: 'Set up Bulbboard' })).toBeVisible();
      const kept = (width === 'desktop' && scheme === 'dark') || (width === 'phone' && scheme === 'light');
      for (const step of STEPS) {
        await test.step(step.heading, async () => {
          if (step.id !== 'agent') await page.locator('#guide-steps').getByRole('button', { name: step.label }).evaluate((el: HTMLElement) => el.click());
          await expect(page.locator('#guide-body h3')).toHaveText(step.heading);
          await settle(page);
          if (step.id === 'agent') {
            // Claude is the one radio that can be picked; the planned agents are dimmed and say so in words.
            await expect(page.locator('.agent-card')).toHaveCount(3);
            await expect(page.locator('.agent-card input:enabled')).toHaveCount(1);
            await expect(page.locator('.agent-card.is-planned')).toHaveCount(2);
            await expect(page.locator('.agent-card.is-planned').first()).toContainText('Planned, not supported yet.');
          } else {
            await expect(page.locator('.access-kinds li')).toHaveCount(3);
            await expect(page.locator('.session-defaults select')).toHaveCount(2);
          }
          await checkRules(page, { state: 'typical', view: `setup guide, ${step.heading} (${scheme})`, width });
          // Nothing is wider than the screen.
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'no sideways scroll').toBe(true);
          if (kept) await checkScreenshot(page, info, `guide-${step.id}-${width}-${scheme}`, 'page');
        });
      }
    });
  }
}

/** All six steps, each with the heading its body opens with. */
const ALL_STEPS = [
  { label: /^1\. Choose your agent/, heading: 'Choose your agent' },
  { label: /^2\. Sign in/, heading: 'Sign in' },
  { label: /^3\. You and your repos/, heading: 'You and your repos' },
  { label: /^4\. Connect to Claude Code/, heading: 'Connect to Claude Code' },
  { label: /^5\. The orchestrator/, heading: 'The orchestrator' },
  { label: /^6\. How it works/, heading: 'How it works' },
] as const;

/** Boxes of the guide that stick out or overlap: a step off the screen, a check row's label over its value. */
async function guideBoxProblems(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    const screen = document.documentElement.clientWidth;
    for (const b of document.querySelectorAll<HTMLElement>('#guide-steps button')) {
      const r = b.getBoundingClientRect();
      if (r.right > screen + 1 || r.left < -1) out.push(`step "${b.textContent?.trim()}" is at ${Math.round(r.left)}..${Math.round(r.right)} of a ${screen} px screen`);
    }
    for (const li of document.querySelectorAll<HTMLElement>('#guide-body .check-rows li')) {
      // Each child's own text (a label in a 10 px column spills its words out of its box over the next one).
      const ink = (c: Element) => {
        const range = document.createRange();
        range.selectNodeContents(c);
        const text = range.getBoundingClientRect();
        const box = c.getBoundingClientRect();
        return text.width > box.width ? text : box;
      };
      const kids = [...li.children].map((c) => ({ c, r: ink(c) })).filter(({ r }) => r.width > 0 && r.height > 0);
      for (let i = 0; i < kids.length; i++) {
        for (let j = i + 1; j < kids.length; j++) {
          const a = kids[i]!.r;
          const b = kids[j]!.r;
          const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
          const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
          if (w > 1 && h > 1) out.push(`check row "${li.textContent?.trim().slice(0, 40)}": ${kids[i]!.c.tagName.toLowerCase()} overlaps ${kids[j]!.c.tagName.toLowerCase()} by ${Math.round(w)} x ${Math.round(h)} px`);
        }
      }
    }
    return out;
  });
}

// all six steps at 320, 375, 768 and 1440 px, light and dark: the layout rules with nothing known,
// no step off the screen, no check row's label over its value.
for (const size of [{ width: 320, height: 640 }, { width: 375, height: 667 }, { width: 768, height: 1024 }, { width: 1440, height: 900 }]) {
  for (const scheme of ['light', 'dark'] as const) {
    test(`all six steps at ${size.width} px, ${scheme}: nothing sticks out or overlaps`, async ({ page }, info) => {
      await page.setViewportSize(size);
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
      await openPage(page, { fixture: setupOpen(), view: 'setup' as View });
      await expect(page.getByRole('heading', { name: 'Set up Bulbboard' })).toBeVisible();
      const width = size.width <= 375 ? 'phone' : size.width === 768 ? 'tablet' : 'desktop';
      for (const step of ALL_STEPS) {
        await page.locator('#guide-steps').getByRole('button', { name: step.label }).evaluate((el: HTMLElement) => el.click());
        await expect(page.locator('#guide-body h3')).toHaveText(step.heading);
        await settle(page);
        expect.soft(await guideBoxProblems(page), step.heading).toEqual([]);
        await checkRules(page, { state: 'typical', view: `setup guide, ${step.heading} (${scheme})`, width });
      }
      // Kept for the report: the sign-in step (it has the check rows) on a phone.
      if (size.width === 320) {
        await page.locator('#guide-steps').getByRole('button', { name: /^2\. Sign in/ }).evaluate((el: HTMLElement) => el.click());
        await settle(page);
        await page.screenshot({ path: info.outputPath(`guide-phone-signin-${scheme}.png`), fullPage: true });
      }
    });
  }
}

// Settings > Run the setup guide draws the steps and the first one at once, not an empty panel until
// the next poll (the harness's polls are off here, as in the finding).
test('Run the setup guide draws the guide at once', async ({ page }) => {
  await page.setViewportSize(WIDTHS.phone);
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await openPage(page, { fixture: fixture('typical') });
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.locator('#settings-dialog [data-section="help"] > .disclosure-head > button').click(); // Help is folded at the start
  await page.getByRole('button', { name: 'Run the setup guide' }).click();
  await expect(page.locator('#guide-steps li')).toHaveCount(6);
  await expect(page.locator('#guide-body h3')).toHaveText('Choose your agent');
});
