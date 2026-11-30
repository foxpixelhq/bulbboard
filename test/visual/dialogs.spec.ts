// The dialogs (Settings, Keep awake, the orchestrator's board) open over the
// page with data of their own, so the states in states.spec.ts never show them. Each one, open, in the
// empty, typical and stress states at the phone and desktop widths, is held to the layout rules and axe
// (the Update window opens from the exchange lamp's panel when a release is out: update-dialog.spec.ts holds it to
// the same rules; no screenshots here: the functional tests are settings.spec.ts, awake.spec.ts, updates.spec.ts and
// tasks.spec.ts (test/e2e) in npm test; orch-board.spec.ts has the board's pictures).

import { type Page, expect, test } from '@playwright/test';
import { fixture } from './fixtures.ts';
import { WIDTHS, openPage, settle } from './harness.ts';
import { checkRules } from './check.ts';

/** How each dialog opens: its button, clicked even where the views bar keeps it out of sight on a phone. */
const DIALOGS = [
  { name: 'Settings', id: 'settings-dialog', opener: '#open-settings' },
  { name: 'Keep awake', id: 'awake-dialog', opener: '#awake button.awake-button' },
  { name: 'Orchestrator board', id: 'orch-board', opener: '#orchestrator-line .now-orch-state' },
] as const;

async function open(page: Page, dialog: (typeof DIALOGS)[number]): Promise<void> {
  const opener = page.locator(dialog.opener);
  await expect(opener, `the button that opens ${dialog.name}`).toHaveCount(1);
  // A click as the button's own handler gets it: on a phone some openers sit under More.
  await opener.evaluate((el: HTMLElement) => el.click());
  const shown = page.locator(`#${dialog.id}`);
  await expect(shown).toHaveJSProperty('open', true);
  await expect(shown).toBeVisible();
  await settle(page);
}

for (const state of ['empty', 'typical', 'stress'] as const) {
  for (const width of ['phone', 'desktop'] as const) {
    test(`${state} state, ${width} (${WIDTHS[width].width} px): every dialog open`, async ({ page }) => {
      if (state === 'stress') test.setTimeout(180_000);
      await page.setViewportSize(WIDTHS[width]);
      await openPage(page, { fixture: fixture(state) });
      for (const dialog of DIALOGS) {
        await test.step(dialog.name, async () => {
          await open(page, dialog);
          await checkRules(page, { state, view: `${dialog.name} dialog`, width });
          await page.keyboard.press('Escape');
          await expect(page.locator(`#${dialog.id}`)).toHaveJSProperty('open', false);
        });
      }
    });
  }
}
