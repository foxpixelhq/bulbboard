// Edit on a start waiting in the queue (Health, Background sessions): the button only on a start, the form it opens, and
// the keys that work it, held to the layout rules and axe with the form open and after it is saved. No
// screenshots; the queue's own behaviour is in test/start-queue.test.ts and test/start-queue-server.test.ts.

import { type Page, expect, test } from '@playwright/test';
import { fixture } from './fixtures.ts';
import { WIDTHS, openPage } from './harness.ts';
import { checkRules } from './check.ts';

const NOW = Date.parse('2026-11-14T10:00:00Z');

function waiting() {
  const data = fixture('typical');
  const why = 'The Mac is busy: load 11.0 on 12 cores.';
  const cwd = data.state.repos[0]!.path;
  data.state.fleet = {
    ...data.state.fleet,
    queue: [
      { key: 'q-0000000a', name: 'storefront-fix', cwd, kind: 'start', queuedAt: NOW - 120_000, fromPage: true, editable: true, editing: false, why },
      { key: 'q-0000000b', name: 'docs-pass', cwd, kind: 'wake', queuedAt: NOW - 60_000, fromPage: true, editable: false, editing: false, why },
    ],
  };
  return data;
}

const queue = (page: Page) => page.locator('#start-queue');
const form = (page: Page) => page.getByRole('form', { name: 'Edit storefront-fix' });

for (const width of ['phone', 'desktop'] as const) {
  test(`${width} (${WIDTHS[width].width} px): Edit opens a form, the keys work it, and it stays under axe`, async ({ page }) => {
    const sent: Array<{ action: string; body: Record<string, string> }> = [];
    page.on('request', (r) => {
      const action = /\/api\/actions\/(queue\.[\w]+)$/.exec(r.url())?.[1];
      if (action) sent.push({ action, body: JSON.parse(r.postData() ?? '{}') });
    });
    await page.setViewportSize(WIDTHS[width]);
    // The starts waiting for room are in Repos' Background sessions.
    await openPage(page, { fixture: waiting(), view: 'board' });

    await test.step('Edit is on the start only, not on the wake', async () => {
      await expect(queue(page).getByRole('button', { name: 'Edit' })).toHaveCount(1);
      await expect(queue(page).getByRole('button', { name: 'Edit', exact: true }), 'Edit opens from the name, not from a button of its own').toHaveCount(0);
      await expect(queue(page).getByRole('button', { name: 'Cancel' })).toHaveCount(2);
      await checkRules(page, { state: 'typical', view: 'repos with a queue', width });
    });

    const edit = queue(page).getByRole('button', { name: 'Edit' });
    await test.step('Enter on Edit opens the form with the text, model and effort, the task focused', async () => {
      await edit.focus();
      await page.keyboard.press('Enter');
      await expect(form(page)).toBeVisible();
      const task = form(page).getByRole('textbox', { name: 'Task' });
      await expect(task).toBeFocused();
      await expect(task).toHaveValue(/checkout total is wrong/);
      await expect(form(page).getByRole('textbox', { name: /^Model/ })).toHaveValue('sonnet');
      await expect(form(page).getByRole('combobox', { name: 'Effort' })).toHaveValue('');
      expect(sent.map((s) => s.action)).toEqual(['queue.editBegin']);
      await checkRules(page, { state: 'typical', view: 'queue edit form', width });
    });

    await test.step('Escape leaves it as it was, and focus goes back to Edit', async () => {
      await page.keyboard.press('Escape');
      await expect(form(page)).toHaveCount(0);
      await expect(edit).toBeFocused();
      expect(sent.map((s) => s.action)).toEqual(['queue.editBegin', 'queue.editCancel']);
    });

    await test.step('Tab through the form, Enter on Save sends the new text, model and effort, and says it is saved', async () => {
      await page.keyboard.press('Enter');
      const task = form(page).getByRole('textbox', { name: 'Task' });
      await expect(task).toBeFocused();
      await task.fill('Fix the coupon total.'); // Select-all is another key on each platform.
      await page.keyboard.press('Tab');
      await expect(form(page).getByRole('textbox', { name: /^Model/ })).toBeFocused();
      await form(page).getByRole('textbox', { name: /^Model/ }).fill('');
      await page.keyboard.type('opus');
      await page.keyboard.press('Tab');
      await expect(form(page).getByRole('combobox', { name: 'Effort' })).toBeFocused();
      await page.keyboard.press('h'); // the first option that starts with h: high
      await page.keyboard.press('Tab');
      await expect(form(page).getByRole('button', { name: 'Save' })).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(form(page)).toHaveCount(0);
      await expect(queue(page).getByRole('status')).toContainText('Saved storefront-fix. It waits in the same place.');
      await expect(edit).toBeFocused();
      const save = sent.at(-1)!;
      expect(save.action).toBe('queue.editSave');
      expect(save.body).toEqual({ key: 'q-0000000a', prompt: 'Fix the coupon total.', model: 'opus', effort: 'high' });
      await checkRules(page, { state: 'typical', view: 'queue after a save', width });
    });
  });
}
