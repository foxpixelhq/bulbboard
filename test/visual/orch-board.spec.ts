// The orchestrator's band after an action from it failed, and the board it opens, at the three
// widths in both themes: the band keeps its short state and a small mark (never the error, never a cut
// word: the never-cut rule in rules.ts), and the board holds the whole message. Each is held to the layout
// rules and axe; Chromium keeps a picture of the band and of the board at 320 and 1440 px in both themes.
// With reduced motion the board opens without moving. The behaviour is tasks.spec.ts (test/e2e) in npm test.

import { type Page, expect, test } from '@playwright/test';
import { fixture } from './fixtures.ts';
import { WIDTHS, type Width, openPage, settle } from './harness.ts';
import { checkRules } from './check.ts';

/** A failure as long as real ones are, with a path and a command's message in it. */
const ERROR =
  'Could not open the orchestrator: Terminal.app did not answer within 20 s (osascript exited with 1: execution error: Not authorized to send Apple events to Terminal. (-1743)) in /Users/ada/.config/bulbboard/orchestrator';

/** The typical state with the orchestrator working, its Open made to fail. */
function failing() {
  const data = fixture('typical');
  const orch = data.state.orchestrator.session!;
  data.state.orchestrator.session = { ...orch, status: 'busy', state: 'running', activity: 'busy' };
  return { fixture: data, fails: { 'orchestrator.open': ERROR } };
}

/** Presses the band's Open and waits for its mark: the action failed. */
async function failOpen(page: Page): Promise<void> {
  await page.locator('#orchestrator-line [data-key="orchestrator-band:open"]').click();
  await expect(page.locator('#orchestrator-line .now-orch-mark')).toBeVisible();
  await settle(page);
}

async function openBoard(page: Page): Promise<void> {
  await page.locator('#orchestrator-line .now-orch-state').click();
  await expect(page.locator('#orch-board')).toHaveJSProperty('open', true);
  await settle(page);
}

/** Chromium keeps pictures at the phone and desktop widths; 768 px is held to the rules only. */
const kept = (project: string, width: Width) => project === 'chromium' && width !== 'tablet';

for (const width of Object.keys(WIDTHS) as Width[]) {
  for (const scheme of ['light', 'dark'] as const) {
    test(`${width} (${WIDTHS[width].width} px), ${scheme}: the band after a failed Open, and its board`, async ({ page }, info) => {
      await page.setViewportSize(WIDTHS[width]);
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'no-preference' });
      await openPage(page, failing());
      await failOpen(page);
      const band = page.getByRole('region', { name: 'Orchestrator', exact: true });
      await expect(band).not.toContainText('Could not');
      await checkRules(page, { state: 'typical', view: 'orchestrator band, Open failed', width });
      if (kept(info.project.name, width)) await expect.soft(band).toHaveScreenshot(`orch-band-failed-${width}-${scheme}.png`);

      await openBoard(page);
      await expect(page.locator('#orch-board .orch-board-error-text')).toHaveText(ERROR);
      await checkRules(page, { state: 'typical', view: 'orchestrator board', width });
      if (kept(info.project.name, width)) await expect.soft(page).toHaveScreenshot(`orch-board-${width}-${scheme}.png`);
      await page.keyboard.press('Escape');
      await expect(page.locator('#orch-board')).toHaveJSProperty('open', false);
      await expect(page.locator('#orchestrator-line .now-orch-state')).toBeFocused();
    });
  }
}

test('reduced motion: the board opens without moving', async ({ page }) => {
  await page.setViewportSize(WIDTHS.phone);
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await openPage(page, failing());
  // Read in the same turn as the click: a 160 ms animation could be over by the next frame or two.
  const running = await page.locator('#orchestrator-line .now-orch-state').evaluate((state: HTMLElement) => {
    state.click();
    return document
      .getAnimations()
      .filter((a) => !(a instanceof CSSTransition))
      .map((a) => (a as CSSAnimation).animationName ?? 'animation');
  });
  await expect(page.locator('#orch-board')).toHaveJSProperty('open', true);
  expect(running.filter((name) => name.startsWith('orch-board'))).toEqual([]);
});
