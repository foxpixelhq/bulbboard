// The setup guide, opened at #/setup (as a first start shows it): "Choose your agent" and "Sign in" (its access
// kinds, Model and Effort) at the phone and desktop widths in both themes, held to the layout rules and axe, with a
// screenshot of each (desktop dark, phone light) kept in both engines; every step, Findings you have and The app and
// start at login included, at four widths. The behaviour, keyboard included, is test/e2e/guide.spec.ts.

import { type Page, expect, test } from '@playwright/test';
import { fixture } from './fixtures.ts';
import { type View, WIDTHS, openPage, settle } from './harness.ts';
import { checkRules, checkScreenshot } from './check.ts';

/** The typical state with the setup still open (Add Bulbboard to Claude Code is not done): its steps have their fields, which a finished setup's do not. */
function setupOpen() {
  const open = fixture('typical');
  open.state.setup = { ...open.state.setup!, statusLine: 'none' };
  return open;
}

/** The same with the adopt/own question asked: another tool left findings in ~/.claude/findings. */
function findingsAsked() {
  const asked = setupOpen();
  asked.state.guide = { ...asked.state.guide, findings: { dir: '~/.claude/findings', count: 3 } };
  return asked;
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
          // The guide opens on the first step not done (Add Bulbboard to Claude Code here): each step is opened from the list.
          await page.locator('#guide-steps').getByRole('button', { name: step.label }).evaluate((el: HTMLElement) => el.click());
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

/** Every step (Findings you have shows while it is asked), each with the heading its body opens with. */
const ALL_STEPS = [
  { id: 'agent', label: /^1\. Choose your agent/, heading: 'Choose your agent' },
  { id: 'signin', label: /^2\. Sign in/, heading: 'Sign in' },
  { id: 'you', label: /^3\. You and your repos/, heading: 'You and your repos' },
  { id: 'findings', label: /^4\. Findings you have/, heading: 'Findings you have' },
  { id: 'connect', label: /^5\. Add Bulbboard to Claude Code/, heading: 'Add Bulbboard to Claude Code' },
  { id: 'start', label: /^6\. The app and start at login/, heading: 'The app and start at login' },
  { id: 'orchestrator', label: /^7\. The orchestrator/, heading: 'The orchestrator' },
  { id: 'how', label: /^8\. How it works/, heading: 'How it works' },
] as const;
/** The new steps' screenshots for the report (not baselines): narrow light and dark, and desktop dark. */
const REPORTED = new Set(['you', 'findings', 'start']);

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

// every step at 320, 375, 768 and 1440 px, light and dark: the layout rules with nothing known,
// no step off the screen, no check row's label over its value.
for (const size of [{ width: 320, height: 640 }, { width: 375, height: 667 }, { width: 768, height: 1024 }, { width: 1440, height: 900 }]) {
  for (const scheme of ['light', 'dark'] as const) {
    test(`every step at ${size.width} px, ${scheme}: nothing sticks out or overlaps`, async ({ page }, info) => {
      await page.setViewportSize(size);
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
      await openPage(page, { fixture: findingsAsked(), view: 'setup' as View });
      await expect(page.getByRole('heading', { name: 'Set up Bulbboard' })).toBeVisible();
      const width = size.width <= 375 ? 'phone' : size.width === 768 ? 'tablet' : 'desktop';
      for (const step of ALL_STEPS) {
        await page.locator('#guide-steps').getByRole('button', { name: step.label }).evaluate((el: HTMLElement) => el.click());
        await expect(page.locator('#guide-body h3')).toHaveText(step.heading);
        await settle(page);
        expect.soft(await guideBoxProblems(page), step.heading).toEqual([]);
        await checkRules(page, { state: 'typical', view: `setup guide, ${step.heading} (${scheme})`, width });
        if (REPORTED.has(step.id) && (size.width === 320 || (size.width === 1440 && scheme === 'dark'))) {
          const path = info.outputPath(`guide-${step.id}-${size.width}-${scheme}.png`);
          // The step itself on a phone; the whole page at 1440 px.
          if (size.width === 320) {
            // A tall window, so the phone's sticky bars stay off the step while it is shot.
            await page.setViewportSize({ width: 320, height: 3000 });
            await page.locator('#guide-body').screenshot({ path });
            await page.setViewportSize(size);
          } else await page.screenshot({ path, fullPage: true });
        }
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
  await expect(page.locator('#guide-steps li')).toHaveCount(7);
  // The first step not done, never the agent choice that is made already.
  await expect(page.locator('#guide-body h3')).toHaveText(/\S/);
  await expect(page.locator('#guide-body h3')).not.toHaveText('Choose your agent');
});

// The guide in the Mac app's window (1440 x 900, as mac/Bulbboard.swift opens it), dark: the app's script message
// handler is there, so The app and start at login says the app is built and lists only start at login. Kept for the report.
test('in the Mac app’s window, dark: The app and start at login and Add folder', async ({ page }, info) => {
  await page.addInitScript(() => {
    (window as unknown as { webkit: unknown }).webkit = { messageHandlers: { bulbboardApp: { postMessage: () => Promise.resolve(null) } } };
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await openPage(page, { fixture: setupOpen(), view: 'setup' as View });
  for (const step of [{ id: 'start', label: /^5\. The app and start at login/ }, { id: 'you', label: /^3\. You and your repos/ }]) {
    await page.locator('#guide-steps').getByRole('button', { name: step.label }).evaluate((el: HTMLElement) => el.click());
    await settle(page);
    if (step.id === 'start') await expect(page.locator('#guide-body [data-key="guide-app-built"]')).toBeVisible();
    await checkRules(page, { state: 'typical', view: `setup guide in the app, ${step.id} (dark)`, width: 'desktop' });
    await page.screenshot({ path: info.outputPath(`guide-app-window-${step.id}-dark.png`) });
  }
});
