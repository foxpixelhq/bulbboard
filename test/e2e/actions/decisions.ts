// Decisions (public/app.js renderDecisions, decisionCard): the register of standing orders, Open questions, Pinned, In force
// and Retired, each decision with its buttons, Confirm all and Retire all unpinned with their Undo, and the form
// that corrects a text. Actions first, then this page's assertions.
import { type App, expect } from '../fixtures.ts';
import { assertEmptyView, assertNoEmptyView, openPage } from '../global.ts';

/** The groups of the register, by heading: each is a region named by its heading, with a list of the same name. */
export type DecisionGroup = 'Open questions' | 'Pinned' | 'In force' | 'Retired';

export const decisionsActions = (app: App) => {
  const page = app.page;
  const view = page.locator('#view-decisions');
  /** One decision: a list item with no name of its own, found by its id. */
  const card = (id: string) => page.locator(`[data-decision="${id}"]`);
  const group = (name: DecisionGroup) => page.getByRole('region', { name, exact: true });
  const list = (name: DecisionGroup | 'Retired decisions') => page.getByRole('list', { name, exact: true });
  /** Retired is Done's pattern: the newest few, and Show all (N) for the rest (there only past five). */
  const showAll = page.locator('#decisions-retired-group .board-more');
  /** A part's count has its own attribute: data-count belongs to the rail's badges. */
  const groupCount = (id: string) => page.locator(`#decisions [data-group-count="${id}"]`);
  const retiredCount = groupCount('decisions-retired');
  const lede = page.locator('#decisions-lede');
  /** The words of a part's caption, by the part's own id (decisions-todo, decisions-pinned, decisions-in-force, decisions-retired). */
  const caption = (id: string) => page.locator(`#${id}-caption`);
  /** How many sentences some text holds: a full stop, ! or ? that ends a word and is followed by a space or the end. */
  const sentences = (text: string) => (text.trim().match(/[.!?](?=\s|$)/g) ?? []).length;
  const railLink = page.getByRole('navigation', { name: 'Views' }).getByRole('link', { name: /^Decisions(,|$)/ });
  /** Waits for the answer to `action` while `press` runs: its status and the body the page sent. */
  const answered = async (action: string, press: () => Promise<void>) => {
    const [answer] = await Promise.all([page.waitForResponse((r) => new URL(r.url()).pathname === `/api/actions/${action}`, { timeout: 10_000 }), press()]);
    return { status: answer.status(), sent: answer.request().postDataJSON() };
  };
  /**
   * Waits until the retired decision `id` is on the page, pressing Show all (N) when it is among the rest. The page gets
   * its state after the action that retired it answered, so the button may come a moment later: the card is the state waited for.
   */
  const openRetired = (id: string) =>
    expect(async () => {
      if ((await card(id).count()) === 0 && (await showAll.getAttribute('aria-expanded', { timeout: 500 })) === 'false') await showAll.click({ timeout: 500 });
      await expect(card(id)).toHaveCount(1, { timeout: 500 });
    }).toPass({ timeout: 9000 });
  return {
    // -------------------------------------------------------------------------------------------------------
    // Actions
    // -------------------------------------------------------------------------------------------------------

    /** Opens Decisions (or `view`) straight from the address and waits for the page. */
    async open(at: string = 'decisions', query: Record<string, string> = {}) {
      await openPage(app, at, query);
      if (at === 'decisions') await expect(view.locator('#decisions')).not.toBeEmpty();
    },

    /** Presses the button `name` of decision `id` (Confirm, Edit, Pin, Retire, Restore …). */
    press: (id: string, name: string) => card(id).getByRole('button', { name, exact: true }).click(),

    /** The same on a real server: the status the server answered `action` with and the body the page sent. */
    pressAnswered: (id: string, name: string, action: string) => answered(action, () => card(id).getByRole('button', { name, exact: true }).click()),

    /** Presses `name` (Confirm all, Retire all unpinned, Undo, Cancel, the confirmation's own button) in the group `in`. */
    pressInGroup: (inGroup: DecisionGroup, name: string) => group(inGroup).getByRole('button', { name, exact: true }).last().click(),

    /** The same on a real server. */
    pressInGroupAnswered: (inGroup: DecisionGroup, name: string, action: string) => answered(action, () => group(inGroup).getByRole('button', { name, exact: true }).last().click()),

    /**
     * Shows all of Retired and presses `name` of the retired decision `id`, on a real server: the status and the body.
     * Show all stays pressed through every redraw, so the decision is there once it is pressed.
     */
    async pressRetiredAnswered(id: string, name: string, action: string) {
      await openRetired(id);
      return answered(action, () => card(id).getByRole('button', { name, exact: true }).click());
    },

    /** The same on the demo, which answers in the browser. */
    async pressRetired(id: string, name: string) {
      await openRetired(id);
      await card(id).getByRole('button', { name, exact: true }).click();
    },

    /** Waits for the retired decision `id` and shows all of Retired (Show all (N)) when it is among the rest. */
    openRetired,

    /** In the open correction form: the text field, which has the focus when the form opens. */
    editField: () => page.getByRole('textbox', { name: /^Decision / }),

    /** Writes `text` over the decision's text in the open form. */
    async retype(text: string) {
      await page.getByRole('textbox', { name: /^Decision / }).fill(text);
    },

    /** Presses `name` (Save, Cancel) of the open form of decision `id`. */
    pressInForm: (id: string, name: string) => card(id).getByRole('button', { name, exact: true }).click(),

    /** Presses the rail's Decisions link's key (7, as the link says). */
    pressKey: (key: string) => page.keyboard.press(key),

    // -------------------------------------------------------------------------------------------------------
    // Assertions
    // -------------------------------------------------------------------------------------------------------

    /** The headings of the groups shown, in order. */
    assertGroups: (names: string[]) => expect(view.locator('#decisions h3')).toHaveText(names),

    /** The texts of the decisions listed in `in` (each as drawn: a quote in its quotation marks). */
    assertTexts: (inList: DecisionGroup | 'Retired decisions', texts: string[]) => (texts.length === 0 ? expect(list(inList)).toHaveCount(0) : expect(list(inList).locator('.decision-text')).toHaveText(texts)),

    /** How many decisions the group `in` lists. */
    assertCount: (inList: DecisionGroup, n: number) => expect(list(inList).getByRole('listitem')).toHaveCount(n),

    /** The group `in` says `text` in place of a list. */
    assertGroupSays: (inGroup: DecisionGroup, text: RegExp) => expect(group(inGroup)).toContainText(text),

    /** The buttons of decision `id`, in order. */
    assertButtons: (id: string, names: string[]) => expect(card(id).locator('.decision-actions').getByRole('button')).toHaveText(names),

    /** Whether decision `id`'s button `name` can be pressed. */
    assertEnabled: (id: string, name: string, enabled: boolean) => (enabled ? expect(card(id).getByRole('button', { name, exact: true })).toBeEnabled() : expect(card(id).getByRole('button', { name, exact: true })).toBeDisabled()),

    /** The meta line of decision `id` (the id, the date, who wrote it, where, why it left). */
    assertMeta: (id: string, meta: RegExp, yes = true) => (yes ? expect(card(id).locator('.decision-meta')).toHaveText(meta) : expect(card(id).locator('.decision-meta')).not.toHaveText(meta)),

    /** The lines of decision `id` beside its text: its quote (or your reply to the words that are its text), the notes. */
    assertQuote: (id: string, quote: string | null) => (quote === null ? expect(card(id).locator('.decision-quote')).toHaveCount(0) : expect(card(id).locator('.decision-quote')).toHaveText(quote)),
    assertNotes: (inList: DecisionGroup | 'Retired decisions', notes: Array<string | RegExp>) => expect(list(inList).locator('.decision-note')).toHaveText(notes),
    assertConfirmedBy: (id: string, how: 'quote' | 'reply' | 'yes' | 'no') => expect(card(id)).toHaveAttribute('data-confirmed', how),

    /**
     * The Retired group's count (null: no such group), and how many of them it lists: the newest five, or all once Show all
     * is pressed. Show all (N) is there past five only, says the total, and says whether it is expanded.
     */
    async assertRetired(count: number | null, listed?: number, expanded = false) {
      if (count === null) return expect(retiredCount).toHaveCount(0);
      await expect(retiredCount).toHaveText(String(count));
      if (listed !== undefined) await expect(list('Retired decisions').getByRole('listitem')).toHaveCount(listed);
      await expect(showAll).toHaveCount(count > 5 ? 1 : 0);
      if (count > 5) {
        await expect(showAll).toHaveText(expanded ? 'Show the newest 5' : `Show all (${count})`);
        await expect(showAll).toHaveAttribute('aria-expanded', String(expanded));
        await expect(showAll).toHaveAttribute('aria-controls', 'decisions-retired');
      }
      // No caret fold any more: Retired is a part like the others.
      await expect(view.locator('#decisions details')).toHaveCount(0);
    },

    /** Presses Show all (N) or its Show the newest 5 on the Retired group. */
    pressShowAll: () => showAll.click(),

    /** The lede holds at most two sentences, each short, and says these words. */
    async assertLede(words: string) {
      const text = (await lede.textContent()) ?? '';
      expect(sentences(text), 'at most two sentences').toBeLessThanOrEqual(2);
      expect(text.length, 'and short').toBeLessThan(200);
      await expect(lede).toHaveText(words);
    },

    /** The group's caption is one sentence, and says these words. */
    async assertCaption(id: 'decisions-todo' | 'decisions-pinned' | 'decisions-in-force' | 'decisions-retired', words: string) {
      const text = (await caption(id).textContent()) ?? '';
      expect(sentences(text), `${id}: one sentence`).toBe(1);
      await expect(caption(id)).toHaveText(words);
    },

    /** The one line a bulk button carries (null: none, as while its question is asked). `key` is the control's: decisions:clear. */
    assertBulkCaption: (key: string, says: string | null) => (says === null ? expect(page.locator(`[data-caption="${key}"]`)).toHaveCount(0) : expect(page.locator(`[data-caption="${key}"]`)).toHaveText(says)),

    /** The count beside the group's title. */
    assertGroupCount: (id: 'decisions-todo' | 'decisions-pinned' | 'decisions-in-force', n: number) => expect(groupCount(id)).toHaveText(String(n)),

    /** Open questions is the first block, and with nothing waiting it shows a lamp and the line that says so (no list). */
    async assertEmptyOpenQuestions() {
      const first = view.locator('#decisions > *').first();
      await expect(first).toHaveId('decisions-todo-group');
      const empty = first.locator('.decisions-empty');
      await expect(empty).toHaveText('Nothing waits for you.');
      await expect(empty.locator('.lamp')).toHaveCount(1);
      await expect(first.locator('.decision-list')).toHaveCount(0);
      await expect(groupCount('decisions-todo')).toHaveText('0');
    },

    /** The question the group `in` asks (null: none). */
    assertQuestion: (inGroup: DecisionGroup, says: string | RegExp | null) => (says === null ? expect(group(inGroup).locator('.confirm')).toHaveCount(0) : expect(group(inGroup).locator('.confirm p')).toHaveText(says)),

    /** What the group `in` says after its bulk action ran, and whether its Undo is offered. */
    assertFlash: (inGroup: DecisionGroup, says: RegExp, tone: 'ok' | 'bad' = 'ok') => Promise.all([expect(group(inGroup).locator('.flash p')).toHaveText(says), expect(group(inGroup).locator('.flash')).toHaveAttribute('data-tone', tone)]),
    assertUndo: (inGroup: DecisionGroup, offered: boolean) => expect(group(inGroup).getByRole('button', { name: 'Undo', exact: true })).toHaveCount(offered ? 1 : 0),
    /** The group `in` offers `name` (Confirm all, Retire all unpinned) or not. */
    assertOffers: (inGroup: DecisionGroup, name: string, offered: boolean) => expect(group(inGroup).getByRole('button', { name, exact: true })).toHaveCount(offered ? 1 : 0),

    /** The focus is on the group's button `name`. */
    assertFocusIn: (inGroup: DecisionGroup, name: string) => expect(group(inGroup).getByRole('button', { name, exact: true })).toBeFocused(),
    /** The focus is on decision `id`'s button `name`. */
    assertFocusOn: (id: string, name: string) => expect(card(id).getByRole('button', { name, exact: true })).toBeFocused(),

    /** The note that says the pins are full (null: none). */
    assertPinsFull: (says: string | null) => (says === null ? expect(page.locator('#decisions-pins-full')).toHaveCount(0) : expect(page.locator('#decisions-pins-full')).toHaveText(says)),

    /** The rail's link: its name (Decisions, 2 not confirmed) and the number beside it ('' for none). */
    async assertRail(name: string, count: string) {
      await expect(railLink).toHaveAccessibleName(name);
      await expect(page.locator('#views [data-count="decisions"]')).toHaveText(count);
    },

    /** Decisions is the section shown, at its address. */
    async assertShown() {
      await expect(page).toHaveURL(/#\/decisions/);
      await expect(view).toBeVisible();
      await expect(view.getByRole('heading', { level: 2 })).toHaveText('Decisions');
    },

    /** The register is its empty view: nothing written down yet, no part and no list. */
    async assertEmpty() {
      await assertEmptyView(view.locator('#decisions'), 'decisions');
      await expect(view.locator('#decisions .decisions-group')).toHaveCount(0);
      await expect(view.locator('#decisions .decision-list')).toHaveCount(0);
    },

    /** Every decision in force is a card that takes room, at this width. */
    async assertAllDrawn(inForce: number, retired: number) {
      await assertNoEmptyView(view.locator('#decisions'));
      await expect(page.locator('#decisions-todo .decision, #decisions-pinned .decision, #decisions-in-force .decision')).toHaveCount(inForce);
      await expect(retiredCount).toHaveText(String(retired));
      const box = await page.locator('#decisions .decision').first().boundingBox();
      expect(box!.width > 0 && box!.height > 0, 'the first card takes room').toBe(true);
    },
  };
};
