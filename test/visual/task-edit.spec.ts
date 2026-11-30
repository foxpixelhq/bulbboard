// A task's details over Tasks and Edit in them: the modal a tile's title opens (Edit only for To do and In progress,
// none for a finished task), the form Edit opens there (a title and a short note, nothing of the hidden details), its
// keys, and a refusal in the server's words, held to the layout rules and axe at phone and desktop width. No
// screenshots; the page's behaviour is in test/e2e/tasks.spec.ts.

import { expect, test } from '@playwright/test';
import { fixture } from './fixtures.ts';
import { WIDTHS, openPage } from './harness.ts';
import { checkRules } from './check.ts';

for (const width of ['phone', 'desktop'] as const) {
  test(`${width} (${WIDTHS[width].width} px): a task's details hold Edit, its form works by keys, a refusal stays under it, axe is clean`, async ({ page }) => {
    const data = fixture('typical');
    const todo = data.state.tasks.items.find((t) => t.state === 'next')!;
    const done = data.state.tasks.items.find((t) => t.state === 'done')!;
    const sent: Array<Record<string, unknown>> = [];
    await page.setViewportSize(WIDTHS[width]);
    await openPage(page, { fixture: data, view: 'tasks' });
    // Later routes win: the action is answered here, as the server does (src/actions/tasks.ts).
    await page.route('**/api/actions/tasks.edit', async (route) => {
      const body = JSON.parse(route.request().postData() ?? '{}') as Record<string, string>;
      sent.push(body);
      const reply = body.title!.length > 120 ? { ok: false, code: 'invalid', message: 'A title is at most 120 characters; put the rest in --note.' } : { ok: true, message: `${body.id} is changed: ${body.title}.` };
      await route.fulfill({ status: reply.ok ? 200 : 400, contentType: 'application/json', body: JSON.stringify(reply) });
    });

    const details = page.locator('#task-detail');
    const open = async (id: string) => {
      await page.locator(`#task-board [data-task="${id}"] .task-open`).click();
      await expect(details).toBeVisible();
      await details.evaluate((d) => Promise.all(d.getAnimations().map((a) => a.finished)));
    };
    const more = details.getByRole('button', { name: `More actions for ${todo.title}` });
    const edit = details.getByRole('menuitem', { name: `Edit ${todo.title}` });
    await test.step('the tile holds only its title and grip; Edit is in the details of a To do task, not of a Done one', async () => {
      await checkRules(page, { state: 'typical', view: 'task tiles', width });
      await open(done.id);
      await expect(details.getByRole('menuitem', { name: /^Edit /, includeHidden: true })).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(details).toBeHidden();
      await open(todo.id);
      await expect(more).toBeVisible();
      await checkRules(page, { state: 'typical', view: 'task details', width });
    });

    const form = details.getByRole('form', { name: `Edit ${todo.title}` });
    await test.step('Enter opens the form with the title focused, a title and a note only', async () => {
      await more.focus();
      await page.keyboard.press('Enter'); // opens the ⋯ menu, focus on its first item, Edit
      await expect(edit).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(form).toBeVisible();
      await expect(form.getByRole('textbox', { name: 'Title' })).toBeFocused();
      await expect(form.getByRole('textbox')).toHaveCount(2);
      await checkRules(page, { state: 'typical', view: 'task edit form', width });
    });

    await test.step('a title over the limit is refused with the server’s words, and the form stays', async () => {
      await form.getByRole('textbox', { name: 'Title' }).evaluate((el: HTMLInputElement) => {
        el.value = 'x'.repeat(121);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await form.getByRole('button', { name: 'Save' }).click();
      await expect(form.getByRole('status')).toHaveText('A title is at most 120 characters; put the rest in --note.');
      await expect(form).toBeVisible();
      await checkRules(page, { state: 'typical', view: 'task edit form refused', width });
    });

    await test.step('a good title is saved with Enter on Save, and focus goes back to Edit', async () => {
      await form.getByRole('textbox', { name: 'Title' }).fill('A shorter title');
      await page.keyboard.press('Tab');
      await page.keyboard.press('Tab');
      await expect(form.getByRole('button', { name: 'Save' })).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(form).toHaveCount(0);
      expect(sent.at(-1)).toEqual({ id: todo.id, title: 'A shorter title', note: todo.note });
      await expect(more).toBeFocused(); // the ⋯ that held Edit
    });
  });
}
