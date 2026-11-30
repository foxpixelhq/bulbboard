// The Roadmap (public/app.js renderRoadmap, ideaCard, renderIdeaDetail, the idea form): the columns Ideas, Later and Next up
// and the Plan, each idea's tile, its details, drag by mouse and keyboard, the repo filter, New idea and its form. Actions
// first, then this page's assertions. The tile, the details and the drag are Tasks' (public/board.js), so these are the
// helpers of actions/tasks.ts for the ideas.
import type { Locator } from '@playwright/test';
import { type App, expect } from '../fixtures.ts';
import { openPage } from '../global.ts';

export const roadmapActions = (app: App) => {
  const page = app.page;
  const board = page.locator('#idea-board');
  /** A column's list, or the Plan's (a list in the accessibility tree whose name is the column's). */
  const list = (name: string) => board.getByRole('list', { name, exact: true, includeHidden: true });
  /** One idea's tile: a list item with no name of its own, found by the idea's id. */
  const tile = (id: string) => board.locator(`[data-idea="${id}"]`);
  const grip = (id: string) => tile(id).locator('.board-grip');
  /** An idea's details: the dialog Tasks' details use, named by the idea's id and title. */
  const detail = page.locator('#task-detail');
  const status = page.locator('#idea-status');
  const filter = page.getByRole('group', { name: 'Show the ideas of' });
  /** A button of the board or of the open details, by its name. */
  const button = (name: string) => page.locator('#idea-board, #task-detail[open]').getByRole('button', { name, exact: true });
  /** The New idea form, a part of the section with no role of its own. */
  const form = page.locator('#idea-form');
  const newIdea = page.getByRole('button', { name: 'New idea', exact: true });
  const moveToGroup = detail.getByRole('group', { name: /^Move .* to$/ });
  const answered = async (action: string, press: () => Promise<unknown>) => {
    const [answer] = await Promise.all([page.waitForResponse((r) => new URL(r.url()).pathname === `/api/actions/${action}`, { timeout: 10_000 }), press()]);
    return { status: answer.status(), sent: answer.request().postDataJSON() };
  };
  /** The centre of an element on the screen. */
  const centre = async (el: Locator) => {
    const box = (await el.boundingBox())!;
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  /** Two frames: what a pointer move drew is on the screen. */
  const frames = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  return {
    // -------------------------------------------------------------------------------------------------------
    // Actions
    // -------------------------------------------------------------------------------------------------------

    /** Opens the Roadmap (or `at`) from the address and waits for its board. */
    async open(at = 'roadmap', query: Record<string, string> = {}) {
      await openPage(app, at, query);
      if (at === 'roadmap') await expect(board.locator('> *').first()).toBeVisible();
    },

    /** Presses a button of the board or of the open details by its name. */
    press: (name: string) => button(name).click(),
    /** Presses `key` where the focus is. */
    pressKey: (key: string) => page.keyboard.press(key),
    pressKeyAnswered: (key: string, action: string) => answered(action, () => page.keyboard.press(key)),
    /** Empties the live region, so the next words in it are the next action's. */
    clearStatus: () => status.evaluate((s) => void (s.textContent = '')),

    /** Presses a repo chip (All, storefront, No repo). */
    chooseRepo: (name: string) => filter.getByRole('button', { name, exact: true }).click(),

    /** Opens idea `id`'s details with a click on its title, or with Enter on it, and waits for them. */
    async openDetail(id: string, how: 'click' | 'Enter' = 'click') {
      const opener = tile(id).locator('.task-open');
      if (how === 'click') await opener.click();
      else {
        await opener.focus();
        await page.keyboard.press('Enter');
      }
      await expect(detail).toBeVisible();
    },
    /** Closes the open details with Escape, or Close, and waits until the page has handled the close (the details emptied). */
    async closeDetail(how: 'Escape' | 'Close' = 'Escape') {
      if (how === 'Escape') await page.keyboard.press('Escape');
      else await detail.getByRole('button', { name: 'Close', exact: true }).click();
      await expect(detail).toBeHidden();
      await expect(detail).toBeEmpty();
    },
    /** Presses Move to `zone` (Later, Next up, Plan …) in the open details. */
    moveTo: (zone: string) => moveToGroup.getByRole('button', { name: zone, exact: true }).click(),
    moveToAnswered: (zone: string, action: string) => answered(action, () => moveToGroup.getByRole('button', { name: zone, exact: true }).click()),

    /** Picks idea `id` up by its grip from the keyboard and presses `keys` one after another (ArrowRight, Space …). */
    async keyboardDrag(id: string, keys: string[]) {
      await grip(id).focus();
      for (const key of keys) await page.keyboard.press(key);
    },
    keyboardDragAnswered: (id: string, keys: string[], action: string) =>
      answered(action, async () => {
        await grip(id).focus();
        for (const key of keys) await page.keyboard.press(key);
      }),
    /**
     * Drags idea `id` with the mouse from its title onto `target` (a zone or a tile: the upper half of a tile lands above
     * it), in small steps as a hand moves; `release: false` keeps it held.
     */
    async mouseDrag(id: string, target: Locator, { release = true, above = true } = {}) {
      const from = await centre(tile(id).locator('.task-open'));
      const box = (await target.boundingBox())!;
      const to = { x: box.x + box.width / 2, y: above ? box.y + Math.min(8, box.height / 4) : box.y + box.height - Math.min(8, box.height / 4) };
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(from.x + 10, from.y + 10, { steps: 2 });
      await page.mouse.move(to.x, to.y, { steps: 8 });
      await frames();
      if (release) await page.mouse.up();
    },
    mouseDragAnswered(id: string, target: Locator, action: string, how: { above?: boolean } = {}) {
      return answered(action, () => this.mouseDrag(id, target, how));
    },
    /** Drags idea `id` by its grip with a finger (touch events, as a phone sends them) to a point on the screen. */
    async touchDrag(id: string, to: { x: number; y: number }) {
      const cdp = await page.context().newCDPSession(page);
      const from = await centre(grip(id));
      const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', p: { x: number; y: number } | null) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: p ? [{ x: p.x, y: p.y }] : [] });
      await touch('touchStart', from);
      for (let i = 1; i <= 8; i++) await touch('touchMove', { x: from.x + ((to.x - from.x) * i) / 8, y: from.y + ((to.y - from.y) * i) / 8 });
      await frames();
      await touch('touchEnd', null);
      await cdp.detach();
    },
    /** A list or a tile of the board, to drop on. */
    zone: (name: string) => board.locator(`[data-drop-name="${name}"]`),
    tile,
    mouseUp: () => page.mouse.up(),

    /** Opens New idea (from its button). */
    async openNewIdea() {
      await newIdea.click();
      await expect(form).toBeVisible();
    },
    /** Fills the open form with what is given. */
    async fillIdea(fields: { title?: string; kind?: string; repo?: string; note?: string }) {
      if (fields.title !== undefined) await form.getByRole('textbox', { name: 'Title' }).fill(fields.title);
      if (fields.kind !== undefined) await form.getByRole('combobox', { name: /^Kind/ }).selectOption({ label: fields.kind });
      if (fields.repo !== undefined) await form.getByRole('combobox', { name: /^Repo/ }).selectOption({ label: fields.repo });
      if (fields.note !== undefined) await form.getByRole('textbox', { name: /^Note/ }).fill(fields.note);
    },
    /** Sets the title past the field's own limit, as a script can: only the server's limit stands. */
    forceTitle: (text: string) =>
      form.getByRole('textbox', { name: 'Title' }).evaluate((i, v) => {
        (i as HTMLInputElement).value = v;
        i.dispatchEvent(new Event('input', { bubbles: true }));
      }, text),
    /** Presses `name` (Add idea, Cancel) in the form. */
    pressInForm: (name: string) => form.getByRole('button', { name, exact: true }).click(),
    pressInFormAnswered: (name: string, action: string) => answered(action, () => form.getByRole('button', { name, exact: true }).click()),

    // -------------------------------------------------------------------------------------------------------
    // Assertions
    // -------------------------------------------------------------------------------------------------------

    /** The titles of a list, without their ids, in order. */
    assertTitles: (name: string, titles: string[]) => expect.poll(() => list(name).locator('.task-open').allTextContents().then((all) => all.map((t) => t.replace(/^i\d+ /, '')))).toEqual(titles),
    /** The columns' headings and their order. */
    async assertColumns(names: string[], ids: string[]) {
      await expect(board.locator('.task-column > h3')).toHaveText(names);
      await expect.poll(() => board.locator('.task-column').evaluateAll((cs) => cs.map((c) => (c as HTMLElement).dataset.column))).toEqual(ids);
    },
    /** The counts under the heading (null: none shown). */
    assertCounts: (says: string | RegExp | null) => (says === null ? expect(page.locator('#idea-counts')).toBeHidden() : expect(page.locator('#idea-counts')).toHaveText(says)),
    /** The names of the buttons of a list (the board's own, each named for its idea). */
    assertButtonNames: (name: string, names: string[]) => expect.poll(() => list(name).getByRole('button').evaluateAll((bs) => bs.map((b) => b.getAttribute('aria-label') ?? b.textContent))).toEqual(names),
    /** A part of idea `id`'s tile (kind or what it became, repo, note, title), as text (null: none). */
    assertTilePart: (id: string, part: 'kind' | 'repo' | 'note' | 'by' | 'title', says: string | RegExp | null) => {
      const at = { kind: '.board-tile-state', repo: '.task-repo', note: '.task-note', by: '.board-tile-state', title: '.task-open' }[part];
      return says === null ? expect(tile(id).locator(at)).toHaveCount(0) : expect(tile(id).locator(at)).toHaveText(says);
    },
    /** Whether idea `id`'s tile has a grip (a planned one has none). */
    assertGrip: (id: string, yes: boolean) => expect(grip(id)).toHaveCount(yes ? 1 : 0),
    /** The Plan's Show all button says this (null: there is none). */
    assertShowAll: (says: string | null) => (says === null ? expect(page.locator('[data-key="idea-show-all"]')).toHaveCount(0) : expect(page.locator('[data-key="idea-show-all"]')).toHaveText(says)),
    /** The refusal under the form, in the server's words. */
    assertFormRefusal: (says: string) => expect(form.locator('.flash')).toHaveText(says),
    /** The form is open, or put away (false), and what its title holds. */
    assertFormOpen: (open: boolean) => (open ? expect(form).toBeVisible() : expect(form).toBeHidden()),
    assertFormTitle: (value: string) => expect(form.getByRole('textbox', { name: 'Title' })).toHaveValue(value),
    assertTitleFocused: () => expect(form.getByRole('textbox', { name: 'Title' })).toBeFocused(),
    assertFocusOnNewIdea: () => expect(newIdea).toBeFocused(),
    /** The focus is on idea `id`'s title (the button that opens its details), or on its grip. */
    assertOpenerFocused: (id: string) => expect(tile(id).locator('.task-open')).toBeFocused(),
    assertGripFocused: (id: string) => expect(grip(id)).toBeFocused(),
    /** The focus is on the button `name` of the board or the details. */
    assertFocus: (name: string) => expect(button(name)).toBeFocused(),
    /**
     * What was said last: in the details' own status line while they are open (the page under the modal is inert), else in
     * the Roadmap's #idea-status.
     */
    async assertStatus(says: RegExp | string) {
      if (await detail.evaluate((d) => (d as HTMLDialogElement).open)) await expect(detail.locator('#task-detail-status')).toHaveText(says);
      else await expect(status).toHaveText(says);
    },
    /** The exact words of #idea-status now, to check later that it said nothing more. */
    boardSaid: () => status.evaluate((el) => el.textContent ?? ''),
    assertBoardSaidNothing: (before: string) => expect.poll(() => status.evaluate((el) => el.textContent ?? '')).toBe(before),
    /** The labels of the form's fields and the kinds it offers. */
    async assertFormFields(labels: string[], kinds: string[]) {
      await expect(form.locator('label > span:first-child')).toHaveText(labels);
      await expect(form.getByRole('combobox', { name: /^Kind/ }).locator('option')).toHaveText(kinds);
      await expect(form.getByRole('textbox', { name: 'Title' })).toHaveAttribute('maxlength', '120');
      await expect(form.getByRole('textbox', { name: /^Note/ })).toHaveAttribute('maxlength', '240');
    },
    /** The form refuses an empty title: the browser's own check. */
    assertTitleMissing: async () => expect(await form.getByRole('textbox', { name: 'Title' }).evaluate((i) => (i as HTMLInputElement).validity.valueMissing)).toBe(true),
    /** New idea's button says whether its form is open. */
    assertNewIdeaExpanded: (expanded: boolean) => expect(newIdea).toHaveAttribute('aria-expanded', String(expanded)),
    /** The details are open, as a modal named by the idea's id and title, or closed (null). */
    async assertDetail(name: string | null) {
      if (name === null) return expect(detail).toBeHidden();
      await expect(page.getByRole('dialog', { name, exact: true })).toBeVisible();
      expect(await detail.evaluate((d) => d.matches(':modal')), 'a modal: the page under it is inert').toBe(true);
    },
    /** The buttons in the footer of the open details, by name, in order. */
    assertDetailActions: (names: string[]) => expect.poll(() => detail.locator('footer button').evaluateAll((bs) => bs.map((b) => b.getAttribute('aria-label') ?? b.textContent))).toEqual(names),
    /** What a part of the open details says (note, by), or that it is missing. */
    assertDetailPart: (part: 'note' | 'by', says: string | RegExp | null) =>
      says === null ? expect(detail.locator(`.task-${part}`)).toHaveCount(0) : expect(detail.locator(`.task-${part}`).first()).toHaveText(says),
    /** The refusal in the open details' one status line, in the server's words, said as a refusal. */
    async assertDetailRefusal(says: string | RegExp) {
      const line = detail.getByRole('status');
      await expect(line).toHaveCount(1);
      await expect(line).toHaveText(says);
      await expect(line).toHaveAttribute('data-tone', 'bad');
    },
    /** The zone a held tile is over says it may land (valid), may not (refused), or no zone says anything (null). */
    async assertDropState(name: string | null, state?: 'valid' | 'refused') {
      if (name === null) return expect(board.locator('[data-drop]')).toHaveCount(0);
      await expect(board.locator(`[data-drop-name="${name}"]`)).toHaveAttribute('data-drop', state!);
    },
    /** Where the marker stands in a list: the titles of the tiles around it, the marker as `|`. */
    assertMarker: (name: string, order: string[]) =>
      expect
        .poll(() =>
          list(name)
            .locator(':scope > li')
            .evaluateAll((lis) => lis.filter((li) => li.matches('.board-marker') || !li.matches('[data-drag]')).map((li) => (li.matches('.board-marker') ? '|' : (li.querySelector('.task-title-text')?.textContent ?? '')))),
        )
        .toEqual(order),
    /** The repo filter's chips, in order, and which are pressed; hidden when there is none. */
    async assertFilter(chips: string[] | null, pressed?: string) {
      if (chips === null) return expect(filter).toBeHidden();
      await expect(filter.getByRole('button')).toHaveText(chips);
      await expect.poll(() => filter.getByRole('button').evaluateAll((bs) => bs.filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.textContent))).toEqual([pressed]);
    },
    /** The filter says in words that it is on ("Only storefront"), or says nothing while it shows all. */
    assertFilterOn: (says: string | null) => (says === null ? expect(filter.locator('.board-filter-on')).toHaveCount(0) : expect(filter.locator('.board-filter-on')).toHaveText(says)),
  };
};
