// Tasks (public/app.js renderTasks) with the tokens a session and a task spent, and the orchestrator's band and
// board that top every section (renderOrchestrator, renderOrchBoard). Actions first, then this page's assertions.
import type { Locator } from '@playwright/test';
import { type App, expect } from '../fixtures.ts';
import { goTo, openPage } from '../global.ts';

export const tasksActions = (app: App) => {
  const page = app.page;
  /** The orchestrator's line: a region with no name of its own, so it is found by its id. */
  const band = page.locator('#orchestrator-line');
  const bandState = band.getByRole('button', { name: /^Orchestrator: / });
  const board = page.getByRole('dialog', { name: 'Orchestrator' });
  const boardButton = (name: string) => board.getByRole('button', { name, exact: true });
  /** What the board has to press, in the order of the page: its enabled buttons and its links. */
  const boardControls = board.getByRole('button', { disabled: false }).or(board.getByRole('link')).filter({ visible: true });
  const card = (id: string) => page.locator(`#task-board .task[data-task="${id}"]`);
  const list = (name: string) => board.getByRole('list', { name }).getByRole('listitem');
  return {
    // -------------------------------------------------------------------------------------------------------
    // Actions: Tasks and tokens
    // -------------------------------------------------------------------------------------------------------

    /** Opens Tasks straight from the address and waits for the board. */
    async open() {
      await openPage(app, 'tasks');
      await expect(page.locator('#task-board .task').first()).toBeVisible();
    },

    /** Opens Tasks from the rail. */
    async fromRail() {
      await goTo(app, 'Tasks');
      await expect(page.locator('#task-board .task').first()).toBeVisible();
    },

    /** Opens Activity straight from the address and waits for its tokens chart. */
    async openActivity() {
      await openPage(app, 'activity');
      await expect(page.locator('#tokens .tokens-chart')).toBeVisible();
    },

    // -------------------------------------------------------------------------------------------------------
    // Actions: the orchestrator's band and board
    // -------------------------------------------------------------------------------------------------------

    /** Opens the page (any section: the strip is on all of them) and waits for the band to say its state. */
    async openBand(state?: string) {
      await openPage(app, 'repos');
      await expect(page.locator('#repo-list > li').first()).toBeVisible();
      if (state) await expect(bandState).toContainText(state);
    },

    /** Reloads from the state the test set since. */
    async reopen() {
      await page.reload();
      await expect(page.locator('#status-screen')).toBeHidden();
      await expect(bandState).toBeVisible();
    },

    /** Presses Open on the band, made to fail with `message`, and waits for the band's mark. */
    async failOpen(message: string) {
      await app.demo.failNext('orchestrator.open', message);
      await band.getByRole('button', { name: 'Open orchestrator', exact: true }).click();
      await expect(band.locator('.now-orch-mark')).toBeVisible();
    },

    /** Presses the band's state, which opens the board. */
    openBoard: () => bandState.click(),

    /** Presses the band's lamp, which opens the board too. */
    openBoardFromLamp: () => band.locator('.jack-socket').click(),

    /** Presses the band's link to Tasks. */
    pressTasksLink: () => band.getByRole('link', { name: /^Tasks:/ }).click(),

    /** Focus goes to the board's first control (Close), outside any question it asks. */
    focusBoardClose: () => boardControls.first().focus(),

    /** Closes the board with Escape. */
    closeBoard: () => page.keyboard.press('Escape'),

    /** The window is `width` wide (the board and the band answer to it). */
    resize: (width: number, height = 900) => page.setViewportSize({ width, height }),

    /** Copy in the board's error box, the clipboard replaced by one the test can read (it has no permission in a headless browser). */
    async copyError() {
      await page.evaluate(() => {
        navigator.clipboard.writeText = async (text: string) => void ((window as any).copied = text);
      });
      await boardButton('Copy').click();
    },

    /** Try again in the board's error box. */
    tryAgain: () => boardButton('Try again').click(),

    /** Presses `name` (Open, Stop, Restart …) in the board's actions. */
    pressInBoard: (name: string) => boardButton(name).click(),

    /** Presses `name` of the question the board asks (Stop orchestrator, Restart orchestrator). */
    answerInBoard: (name: string) => boardButton(name).click(),

    /** The same on a real server: resolves with the status the server answered `action` with. */
    async answerInBoardAnswered(name: string, action: string): Promise<number> {
      const answered = page.waitForResponse((r) => new URL(r.url()).pathname === `/api/actions/${action}`, { timeout: 10_000 });
      const [answer] = await Promise.all([answered, boardButton(name).click()]);
      return answer.status();
    },

    /** Tab from the last control of the board, then Shift+Tab from its first: where focus goes. */
    async tabAround() {
      await boardControls.last().focus();
      await page.keyboard.press('Tab');
      await expect(boardControls.first(), 'Tab from the last control goes to the first').toBeFocused();
      await page.keyboard.press('Shift+Tab');
      await expect(boardControls.last(), 'Shift+Tab from the first goes to the last').toBeFocused();
    },

    // -------------------------------------------------------------------------------------------------------
    // Assertions: tokens
    // -------------------------------------------------------------------------------------------------------

    /** The tokens line on a task's card: its text, or none at all (null). */
    /** The tokens line in task `id`'s details (null: none), read with them open and closed again after. */
    async assertCardTokens(id: string, line: string | null) {
      const detail = page.locator('#task-detail');
      await card(id).locator('.task-open').click();
      await expect(detail).toBeVisible();
      if (line === null) await expect(detail.locator('.tokens-line')).toHaveCount(0);
      else await expect(detail.locator('.tokens-line')).toHaveText(line);
      await page.keyboard.press('Escape');
      await expect(detail).toBeHidden();
    },

    /** Activity draws no list of expensive tasks and no text under the day chart, once its tokens panel is drawn. */
    async assertNoCostliest() {
      await expect(page.locator('#tokens .tokens-chart')).toBeVisible();
      await expect(page.locator('#tokens .costly-tasks, #tokens .tokens-tip, #tokens .costly')).toHaveCount(0);
      await expect(page.locator('#view-activity')).not.toContainText(/Most expensive tasks/);
    },

    // -------------------------------------------------------------------------------------------------------
    // Assertions: the band and the board
    // -------------------------------------------------------------------------------------------------------

    /** The band says `word` as the orchestrator's state, and carries the failure only as a mark: never the error in the band. */
    async assertBandFailed(word: string, error: RegExp) {
      await expect(bandState.locator('.now-orch-word')).toHaveText(word);
      await expect(band).not.toContainText(error);
      await expect(band.getByRole('button', { name: `Orchestrator: ${word}. The last action failed. Show the orchestrator’s board`, exact: true })).toBeVisible();
      await expect(band.getByRole('status')).toHaveText('Open orchestrator did not work. Its board has the whole message.');
    },

    /** The band says `word` (Working, Needs a restart). */
    assertBandWord: (word: string) => expect(bandState.locator('.now-orch-word')).toHaveText(word),

    /** The band's state is a button that opens a dialog. */
    async assertBandOpensDialog() {
      await expect(bandState).toBeVisible(); // found as a button by its role
      await expect(bandState).toHaveAttribute('aria-haspopup', 'dialog');
    },

    /** No box in the band has text that does not fit it, cut or running out, at the current width. */
    async assertNothingCutInBand(at: string) {
      const cut = await page.locator('#orchestrator *').evaluateAll((els) =>
        els
          .filter((el) => el.checkVisibility() && el.textContent!.trim() && !el.closest('.visually-hidden, .confirm'))
          .filter((el) => el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).display !== 'inline')
          .map((el) => `${el.className}: ${el.textContent!.trim()}`),
      );
      expect(cut, `nothing cut in the band at ${at}`).toEqual([]);
    },

    /** The mark on the band is there, or gone. */
    assertBandMark: (shown: boolean) => expect(band.locator('.now-orch-mark')).toHaveCount(shown ? 1 : 0),

    /** The board is a modal dialog with focus inside it, titled Orchestrator. */
    async assertBoardOpen() {
      await expect(board).toBeVisible();
      await expect.poll(() => board.evaluate((d) => (d as HTMLDialogElement).open && d.matches(':modal')), 'a modal dialog').toBe(true);
      await expect.poll(() => board.evaluate((d) => d.contains(document.activeElement)), 'focus moved into it').toBe(true);
      await expect(board.getByRole('heading', { name: 'Orchestrator', level: 2 })).toBeVisible();
    },

    /** The board is shut. */
    assertBoardShut: () => expect(board).toBeHidden(),

    /** Focus is on the band's state button (the board gave it back). */
    assertFocusOnBand: () => expect(bandState).toBeFocused(),

    /** The first control of the board is Close, so Enter on opening closes it and starts nothing. */
    assertCloseFirst: () => expect(boardControls.first()).toHaveAccessibleName('Close'),

    /** The board's state line, and the facts under it. */
    async assertBoardState(state: string, facts: RegExp) {
      await expect(board.locator('.orch-board-state')).toHaveText(state);
      await expect(board.locator('.orch-board-facts')).toHaveText(facts);
    },

    /** The board's state line alone (there are no facts under it when no orchestrator runs). */
    assertBoardStateWord: (state: string) => expect(board.locator('.orch-board-state')).toHaveText(state),

    /** The lamp beside the board's own state: its look. */
    assertBoardLamp: (look: string) => expect(board.locator('.orch-board-state .lamp')).toHaveAttribute('data-state', look),

    /** The rows of the board's list `name` (In progress, To do, Waits on you), as a person reads them. */
    assertBoardList: (name: string, rows: string[]) =>
      expect
        .poll(
          () => list(name).evaluateAll((items) => items.map((li) => [...li.childNodes].map((n) => n.textContent!.replace(/\s+/g, ' ').trim()).filter(Boolean).join(' '))),
          `the board's ${name}, each part set apart as the page sets it apart`,
        )
        .toEqual(rows),

    /** The lamps of the tasks in progress: look and the state behind it, one pair each. */
    assertBoardTaskLamps: (expected: string[][]) =>
      expect.poll(() => board.locator('[aria-label="In progress"] .lamp').evaluateAll((lamps) => lamps.map((l) => [(l as HTMLElement).dataset.state!, (l as HTMLElement).dataset.activity!])), 'the lamps of the tasks in progress').toEqual(expected),

    /** The board's group headings, with their counts. */
    assertBoardGroups: (headings: string[]) => expect(board.getByRole('heading', { level: 3 })).toHaveText(headings),

    /** What the board says of what is left (+1 more in Tasks) and of the Inbox. */
    async assertBoardLinks(more: string, inbox: RegExp) {
      await expect(board.getByRole('link', { name: more, exact: true })).toBeVisible();
      await expect(board.getByRole('link', { name: inbox })).toBeVisible();
    },

    /** The board has no error box. */
    assertBoardNoError: () => expect(board.locator('.orch-board-error')).toHaveCount(0),

    /** The error box holds the whole message, what failed, and Copy put the message on the clipboard. */
    async assertBoardError(message: string, what: RegExp) {
      await expect(board.locator('.orch-board-error-text')).toHaveText(message);
      await expect(board.locator('.orch-board-error-what')).toHaveText(what);
    },

    /** What Copy wrote to the clipboard, and the board's "Copied." */
    async assertCopied(message: string) {
      await expect.poll(() => page.evaluate(() => (window as any).copied)).toBe(message);
      await expect(board.locator('.orch-board-copied')).toHaveText('Copied.');
    },

    /** The error box is gone from the board once Try again worked. */
    assertBoardErrorGone: () => expect(board.locator('.orch-board-error')).toHaveCount(0),

    /** The board fits the window: no sideways scroll, nothing past its right edge. */
    async assertBoardFits() {
      expect(await board.evaluate((d) => d.scrollWidth <= d.clientWidth), 'no sideways scroll in the board').toBe(true);
      expect(await board.evaluate((d) => d.getBoundingClientRect().right <= innerWidth), 'inside the window').toBe(true);
    },

    /** The buttons of the board's footer, in order. */
    assertBoardActions: (names: string[]) => expect(board.locator('.orch-board-actions button')).toHaveText(names),

    /** The board asks a question (`text`), and focus is on its Cancel (`cancelKey`), or no question at all (null). */
    async assertBoardQuestion(text: RegExp | null, cancelKey?: string) {
      if (text === null) return expect(board.locator('.confirm')).toHaveCount(0);
      await expect(board.locator('.confirm')).toHaveText(text);
      if (cancelKey) await expect(boardButton('Cancel')).toBeFocused();
    },
  };
};

/**
 * The task board of the Tasks section (public/app.js renderTasks, taskCard, the task form; was tasks-page): its
 * three lists, each card's buttons, New task and Add to plan, the edit form, Clear finished, a worker's report and a
 * spec on a card. Actions first, then this page's assertions.
 */
export const boardActions = (app: App) => {
  const page = app.page;
  const view = page.locator('#view-tasks');
  /** A list of the board by its name (To do, Proposed, In progress, Done). */
  const list = (name: string) => page.locator('#task-board').getByRole('list', { name, exact: true, includeHidden: true });
  /** One task's tile: a list item with no name of its own, found by the task's id. */
  const card = (id: string) => page.locator(`#task-board [data-task="${id}"]`);
  /** A task's details: the modal over the board, named by its title. */
  const detail = page.locator('#task-detail');
  /** A button of the board or of the open details, by its name. */
  const button = (name: string) => page.locator('#task-board, #task-detail[open]').getByRole('button', { name, exact: true });
  /**
   * What a person does to reach an item of a task's ⋯ menu (Edit, Move up, Move down): press the menu's button and wait for the
   * item. A name that is not an item of that menu is a button of the board or the details, as `button` finds it.
   */
  const reach = async (name: string) => {
    const item = detail.getByRole('menuitem', { name, exact: true, includeHidden: true });
    if ((await item.count()) === 0) return button(name);
    const open = await item.evaluate((el) => !!el.closest('[popover]')?.matches(':popover-open'));
    if (!open) await detail.getByRole('button', { name: /^More actions for /, includeHidden: false }).click();
    await expect(item).toBeVisible();
    return item;
  };
  /** The New task form, a region of the section with no role of its own. */
  const form = page.locator('#task-form');
  const editForm = (title: string) => page.getByRole('form', { name: `Edit ${title}`, exact: true });
  const status = page.locator('#task-status');
  const grip = (id: string) => card(id).locator('.board-grip');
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

    /** Opens Tasks (or `at`) from the address and waits for the board. */
    async open(at = 'tasks', query: Record<string, string> = {}) {
      await openPage(app, at, query);
      if (at === 'tasks') await expect(page.locator('#task-board > *').first()).toBeVisible();
    },

    /** Presses a button of the board or of the open details by its name (Move First planned up, Accept Retry the upload into To do …). */
    async press(name: string) {
      await (await reach(name)).click();
    },
    /** The same on a real server: the status and the body the page sent. */
    pressAnswered: (name: string, action: string) => answered(action, async () => (await reach(name)).click()),
    /** Focuses a button of the board or the details (an item of the ⋯ menu after opening it), as Tab does, and presses `key` on it. */
    async pressKeyOn(name: string, key: string) {
      await (await reach(name)).focus();
      await page.keyboard.press(key);
    },
    pressKeyOnAnswered: (name: string, key: string, action: string) =>
      answered(action, async () => {
        await (await reach(name)).focus();
        await page.keyboard.press(key);
      }),
    /** Presses `key` where the focus is. */
    pressKey: (key: string) => page.keyboard.press(key),
    pressKeyAnswered: (key: string, action: string) => answered(action, () => page.keyboard.press(key)),
    /** Empties the live region, so the next words in it are the next action's. */
    clearStatus: () => status.evaluate((s) => void (s.textContent = '')),

    /** Presses a repo chip (All, storefront …). */
    chooseRepo: (name: string) => page.getByRole('group', { name: 'Show the tasks of' }).getByRole('button', { name, exact: true }).click(),

    /** Opens task `id`'s details with a click on its title, or with Enter on it, and waits for them. */
    async openDetail(id: string, how: 'click' | 'Enter' = 'click') {
      const opener = card(id).locator('.task-open');
      if (how === 'click') await opener.click();
      else {
        await opener.focus();
        await page.keyboard.press('Enter');
      }
      await expect(detail).toBeVisible();
    },
    /**
     * Closes the open details with Escape, or Close, and waits until the page has handled the close (the details
     * emptied): the browser gives the focus back at once, the page's close handler a moment later.
     */
    async closeDetail(how: 'Escape' | 'Close' = 'Escape') {
      if (how === 'Escape') await page.keyboard.press('Escape');
      else await detail.getByRole('button', { name: 'Close', exact: true }).click();
      await expect(detail).toBeHidden();
      await expect(detail).toBeEmpty();
    },
    /** Presses Move to `column` in the open details. */
    moveTo: (column: string) => detail.getByRole('group', { name: /^Move .* to$/ }).getByRole('button', { name: column, exact: true }).click(),
    moveToAnswered: (column: string, action: string) => answered(action, () => detail.getByRole('group', { name: /^Move .* to$/ }).getByRole('button', { name: column, exact: true }).click()),
    /** Presses `name` in the question the open details ask (Mark done, Drop task, Start, Cancel). */
    answerInDetail: (name: string) => detail.locator('.confirm').getByRole('button', { name, exact: true }).click(),
    answerInDetailAnswered: (name: string, action: string) => answered(action, () => detail.locator('.confirm').getByRole('button', { name, exact: true }).click()),
    /** Types the release the details ask for before Done. */
    fillRelease: (release: string) => detail.getByRole('textbox', { name: 'Released in (optional)' }).fill(release),

    /** Picks task `id` up by its grip from the keyboard and presses `keys` one after another (ArrowUp, Space …). */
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
     * Drags task `id` with the mouse from its title onto `target` (a zone or a tile: the upper half of a tile lands
     * above it), in small steps as a hand moves; `release: false` keeps it held.
     */
    async mouseDrag(id: string, target: Locator, { release = true, above = true } = {}) {
      const from = await centre(card(id).locator('.task-open'));
      const box = (await target.boundingBox())!;
      const to = { x: box.x + box.width / 2, y: above ? box.y + Math.min(8, box.height / 4) : box.y + box.height - Math.min(8, box.height / 4) };
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(from.x + 10, from.y + 10, { steps: 2 });
      await page.mouse.move(to.x, to.y, { steps: 8 });
      await frames();
      if (release) await page.mouse.up();
    },
    mouseDragAnswered(id: string, target: Locator, action: string) {
      return answered(action, () => this.mouseDrag(id, target));
    },
    /** Lets go of a tile held by the mouse. */
    mouseUp: () => page.mouse.up(),
    /**
     * Drags task `id` by its grip with a finger (touch events, as a phone sends them) to `y` on the screen, holding it at
     * the bottom edge for `holdMs` first when asked (where the page scrolls itself).
     */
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
    /** A zone the tiles land on (To do, Proposed, In progress, Done). */
    zone: (name: string) => page.locator(`#task-board [data-drop-name="${name}"]`),
    /** Task `id`'s tile, to drop another on. */
    card,

    /** Opens New task. */
    async openNewTask() {
      await page.getByRole('button', { name: 'New task', exact: true }).click();
      await expect(form).toBeVisible();
    },
    /** Fills the open task form: what is given. */
    async fillTaskForm(fields: { title?: string; note?: string; repo?: string; first?: boolean }) {
      if (fields.title !== undefined) await form.getByRole('textbox', { name: 'Title' }).fill(fields.title);
      if (fields.note !== undefined) await form.getByRole('textbox', { name: /^Note/ }).fill(fields.note);
      if (fields.repo !== undefined) await form.getByRole('combobox', { name: /^Repo/ }).selectOption({ label: fields.repo });
      if (fields.first) await form.getByRole('checkbox', { name: 'First in To do' }).check();
    },
    /** Presses `name` (Add task, Add to plan, Cancel) in the task form. */
    pressInForm: (name: string) => form.getByRole('button', { name, exact: true }).click(),
    pressInFormAnswered: (name: string, action: string) => answered(action, () => form.getByRole('button', { name, exact: true }).click()),

    /** The edit form of the task titled `title`: its fields, and its buttons. */
    editForm: (title: string) => editForm(title),
    async fillEdit(title: string, fields: { title?: string; note?: string }) {
      if (fields.title !== undefined) await editForm(title).getByRole('textbox', { name: 'Title' }).fill(fields.title);
      if (fields.note !== undefined) await editForm(title).getByRole('textbox', { name: 'Note' }).fill(fields.note);
    },
    pressInEdit: (title: string, name: string) => editForm(title).getByRole('button', { name, exact: true }).click(),
    pressInEditAnswered: (title: string, name: string, action: string) => answered(action, () => editForm(title).getByRole('button', { name, exact: true }).click()),

    /** Presses `name` in the question the board asks (Remove them, Cancel). */
    answerQuestion: (name: string) => page.locator('#task-board .confirm').getByRole('button', { name, exact: true }).click(),
    answerQuestionAnswered: (name: string, action: string) => answered(action, () => page.locator('#task-board .confirm').getByRole('button', { name, exact: true }).click()),

    /** Presses the button of the open details' report or spec (Acknowledge, Accept the spec of …). */
    pressOnCardAnswered: (_id: string, name: string, action: string) => answered(action, () => detail.getByRole('button', { name, exact: true }).click()),

    // -------------------------------------------------------------------------------------------------------
    // Assertions
    // -------------------------------------------------------------------------------------------------------

    /** The titles of a list's tiles, with their ids (t8 Second planned), in order. */
    assertCards: (name: string, titles: string[]) => expect(list(name).locator(':scope > li.task .task-open')).toHaveText(titles),
    /** The titles of a list's tiles without their ids, in order. */
    assertTitles: (name: string, titles: string[]) => expect.poll(() => list(name).locator('.task-open').allTextContents().then((all) => all.map((t) => t.replace(/^t\d+ /, '')))).toEqual(titles),
    /** The column headings, in order (To do, In progress, Done). */
    assertColumns: (names: string[]) => expect(page.locator('#task-board .task-column > h3')).toHaveText(names),
    /** The counts under the section's heading. */
    assertCounts: (says: string | RegExp) => expect(view.locator('.view-head .task-counts')).toHaveText(says),
    /**
     * What was said last: in the details' own status line while they are open (the page under the modal is inert),
     * else in the board's #task-status.
     */
    async assertStatus(says: RegExp | string) {
      if (await detail.evaluate((d) => (d as HTMLDialogElement).open)) await expect(detail.locator('#task-detail-status')).toHaveText(says);
      else await expect(status).toHaveText(says);
    },
    /** The exact words of #task-status now (a repeat ends in a no-break space), to check later that it said nothing. */
    boardSaid: () => status.evaluate((el) => el.textContent ?? ''),
    /** #task-status still holds `before`, word for word: nothing more was said on the board. */
    assertBoardSaidNothing: (before: string) => expect.poll(() => status.evaluate((el) => el.textContent ?? '')).toBe(before),
    /** The names of the buttons of a list (the board's own, each named for its task). */
    assertButtonNames: (name: string, names: string[]) => expect.poll(() => list(name).getByRole('button').evaluateAll((bs) => bs.map((b) => b.getAttribute('aria-label') ?? b.textContent))).toEqual(names),
    /** The focus is on the button `name` of the board or the details. */
    assertFocus: (name: string) => expect(button(name)).toBeFocused(),
    /** The focus is on task `id`'s title, the button that opens its details. */
    assertOpenerFocused: (id: string) => expect(card(id).locator('.task-open')).toBeFocused(),
    /** The focus is on New task. */
    assertFocusOnNewTask: () => expect(page.getByRole('button', { name: 'New task', exact: true })).toBeFocused(),
    /** The board or the details have a button `name`, or none. */
    assertHasButton: (name: string, yes: boolean) => expect(button(name)).toHaveCount(yes ? 1 : 0),
    /** The question the board asks (null: none). */
    assertQuestion: (says: string | null) => (says === null ? expect(page.locator('#task-board .confirm')).toHaveCount(0) : expect(page.locator('#task-board .confirm p')).toHaveText(says)),
    /** The question the open details ask (null: none). */
    assertDetailQuestion: (says: string | RegExp | null) => (says === null ? expect(detail.locator('.confirm')).toHaveCount(0) : expect(detail.locator('.confirm p')).toHaveText(says)),
    /** The details are open, as a modal named by the task's id and title, or closed (null). */
    async assertDetail(name: string | null) {
      if (name === null) return expect(detail).toBeHidden();
      await expect(page.getByRole('dialog', { name, exact: true })).toBeVisible();
      expect(await detail.evaluate((d) => d.matches(':modal')), 'a modal: the page under it is inert').toBe(true);
    },
    /** The buttons in the footer of the open details, by name, in order. */
    assertDetailActions: (names: string[]) => expect.poll(() => detail.locator('footer button').evaluateAll((bs) => bs.map((b) => b.getAttribute('aria-label') ?? b.textContent))).toEqual(names),
    /** What a part of the open details says (by: who did what, worker, steps, problem). */
    assertDetailPart: (part: 'by' | 'worker' | 'steps' | 'note', says: string | RegExp | null) =>
      says === null ? expect(detail.locator(`.task-${part}`)).toHaveCount(0) : expect(detail.locator(`.task-${part}`).first()).toHaveText(says),
    /** The refusal in the open details' one status line, in the server's or the CLI's words, said as a refusal. */
    async assertDetailRefusal(says: string | RegExp) {
      const line = detail.getByRole('status');
      await expect(line).toHaveCount(1);
      await expect(line).toHaveText(says);
      await expect(line).toHaveAttribute('data-tone', 'bad');
    },
    /** The task form is open with this heading, or closed (null). */
    assertForm: (heading: string | null) => (heading === null ? expect(form).toBeHidden() : expect(form.locator('#task-form-title')).toHaveText(heading)),
    /** The labels of the form's Repo choice, in order. */
    assertRepoChoices: (labels: string[]) => expect(form.getByRole('combobox', { name: /^Repo/ }).locator('option')).toHaveText(labels),
    /** A field of the open task form: its value. */
    assertFormTitle: (value: string) => expect(form.getByRole('textbox', { name: 'Title' })).toHaveValue(value),
    assertFormTitleFocused: () => expect(form.getByRole('textbox', { name: 'Title' })).toBeFocused(),
    assertFormRepo: (value: string) => expect(form.getByRole('combobox', { name: /^Repo/ })).toHaveValue(value),
    assertFormHasFirst: (yes: boolean) => expect(form.getByRole('checkbox', { name: 'First in To do' })).toHaveCount(yes ? 1 : 0),
    /** The form refuses an empty title: the browser's own check, and nothing is sent. */
    assertTitleMissing: async () => expect(await form.getByRole('textbox', { name: 'Title' }).evaluate((i) => (i as HTMLInputElement).validity.valueMissing)).toBe(true),

    /** What the tile of task `id` says in its parts: its note, repo and state (null: no such part). */
    assertCardPart: (id: string, part: 'note' | 'repo' | 'state', says: string | RegExp | null) => {
      const el = card(id).locator(part === 'state' ? '.board-tile-state' : `.task-${part}`);
      return says === null ? expect(el).toHaveCount(0) : expect(el).toHaveText(says);
    },
    /** The refusal under the edit form in the open details, in the server's words (said there only, not twice). */
    async assertCardRefusal(_id: string, says: string) {
      await expect(detail.locator('form .flash')).toHaveText(says);
      await expect(detail.locator('#task-detail-status')).not.toHaveText(says);
    },

    /** The open details' report or spec: open or folded, its summary, and whether it still offers its button. */
    async assertFold(_id: string, which: 'outcome' | 'spec', expected: { open: boolean; summary: RegExp; button: boolean }) {
      const fold = detail.locator(`.task-${which}`);
      await expect(fold).toHaveJSProperty('open', expected.open);
      await expect(fold.locator('summary')).toHaveText(expected.summary);
      await expect(fold.getByRole('button')).toHaveCount(expected.button ? 1 : 0);
    },
    /** The zone a held tile is over says it may land (valid), may not (refused), or no zone says anything (null). */
    async assertDropState(name: string | null, state?: 'valid' | 'refused') {
      if (name === null) return expect(page.locator('#task-board [data-drop]')).toHaveCount(0);
      await expect(page.locator(`#task-board [data-drop-name="${name}"]`)).toHaveAttribute('data-drop', state!);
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
  };
};
