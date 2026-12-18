// Agent notes (public/app.js renderNotes): what the agents keep for themselves, read-only: guardrails by tier with who wrote
// each, the reviews archive and the findings. Actions first, then this page's assertions.
import { type App, expect } from '../fixtures.ts';
import { openPage, reloadPage } from '../global.ts';

export const notesActions = (app: App) => {
  const page = app.page;
  /** The list of notes and the panel beside it. */
  const list = page.locator('#notes-list');
  /** A form field by the words of its label (the first element of its <label>): a label may carry a hint after them. */
  const formField = (label: string) => page.locator('#notes-detail').locator(`xpath=.//label[*[1][normalize-space(.)="${label}"]]//*[self::select or self::input or self::textarea]`);
  /** The detail of the selected note: a live region with the note's heading and its buttons. */
  const detail = page.locator('#notes-detail');
  const detailButton = (name: string | RegExp) => detail.getByRole('button', { name, exact: typeof name === 'string' });
  /** A list line is a button named by its title and the line under it. */
  /** The tab's name, as its button reads without the count. */
  type Tab = 'Waiting for you' | 'Findings' | 'Guardrails' | 'Reviews' | 'Analyses';
  const tabButton = (name: Tab) => page.getByRole('tab', { name: new RegExp(`^${name}`) });
  /** Opens a tab and waits until it is the one shown. */
  const openTab = async (name: Tab) => {
    if ((await tabButton(name).getAttribute('aria-selected')) !== 'true') await tabButton(name).click();
    await expect(tabButton(name)).toHaveAttribute('aria-selected', 'true');
  };
  /** A group of the tab shown, by its title (the count after it left out). */
  const group = (title: string) => page.locator('#notes-list .notes-group').filter({ has: page.locator('.group-button', { hasText: new RegExp(`^${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`) }) });
  /** Opens the closed groups of the tab shown, so a row in one of them can be clicked. */
  const openGroups = async () => {
    const closed = page.locator('#notes-list .group-button[aria-expanded="false"]');
    for (let n = await closed.count(); n > 0; n--) await closed.first().click();
  };
  /** Brings a note's row into view: in the tab that holds it (the tabs after the one shown are tried in turn), in an opened group. */
  const reveal = async (title: string) => {
    // By its text, not by role: a row in a closed group is hidden, and a hidden button has no role.
    const row = page.locator('#notes-list .queue-item').filter({ hasText: title });
    for (const name of ['Findings', 'Guardrails', 'Reviews', 'Analyses'] as const) {
      if (await row.count()) break;
      await openTab(name);
    }
    if (!(await row.first().isVisible())) await openGroups();
  };
  const line = (rule: string, says?: string) => page.getByRole('button', { name: says === undefined ? new RegExp(`^${rule.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`) : `${rule} ${says}`, exact: says !== undefined });
  return {
    // -------------------------------------------------------------------------------------------------------
    // Actions
    // -------------------------------------------------------------------------------------------------------

    /** Opens Agent notes and waits until it is drawn (`query`: the demo's own address parts, such as the theme). */
    async open(query: Record<string, string> = {}) {
      await openPage(app, 'notes', query);
      await expect(page.locator('#notes-tabs-bar:not([hidden]), #notes-empty .empty-view').first()).toBeVisible();
    },

    /** Opens a tab of the view (it opens on Waiting for you). */
    openTab,
    tabButton,
    /** A group of the tab shown, by its title. */
    group,

    /** The page loads again, from the state the test has set since. */
    async reopen() {
      await reloadPage(app);
      await expect(page.locator('#notes-tabs-bar:not([hidden]), #notes-empty .empty-view').first()).toBeVisible();
    },

    /** Opens the form that starts a review, from its row at the end of the reviews. */
    async openReviewForm() {
      // With no note yet there are no tabs: the form's row stands in the list.
      if ((await tabButton('Reviews').count()) > 0) {
        await openTab('Reviews');
        await page.getByRole('button', { name: 'Start a review…' }).click();
      } else await line('Start a review').click();
      await expect(detail.getByLabel('Model')).toBeVisible();
    },

    /** Opens the note whose list line starts with `title` in the panel (a finding, a guardrail's rule, a review). */
    async openNote(title: string) {
      await reveal(title);
      await line(title).click();
      await expect(detail.getByRole('heading', { level: 3 })).toContainText(title);
    },

    /** Opens the guardrail with this rule in the detail, and waits for its rule to be the heading. */
    async openGuardrail(rule: string) {
      await openTab('Guardrails');
      await reveal(rule);
      await line(rule).click();
      await expect(detail.getByRole('heading', { level: 3 })).toHaveText(rule);
    },

    /** Presses a button of the open guardrail's detail. */
    press: (name: string | RegExp) => detailButton(name).click(),

    /** Presses a button of the open guardrail's detail on a real server: resolves with the status the server answered `action` with. */
    async pressAnswered(name: string | RegExp, action: string): Promise<number> {
      const answered = page.waitForResponse((r) => new URL(r.url()).pathname === `/api/actions/${action}`, { timeout: 10_000 });
      const [answer] = await Promise.all([answered, detailButton(name).click()]);
      return answer.status();
    },

    /** Presses Approve in the open guardrail's detail. */
    approve: () => detailButton('Approve').click(),

    /** The groups of guardrails, by heading, each with the rules of its guardrails (the add-one row and the groups of findings and reviews left out). */
    async assertGuardrailGroups(expected: Array<[string, string[]]>) {
      await openTab('Guardrails');
      await expect
        .poll(
          () =>
            page.locator('#notes-list .notes-group').evaluateAll((groups) =>
              groups
                .filter((g) => g.querySelector('.queue-item[data-kind="guardrail"]'))
                .map((g) => [g.querySelector('.group-button')?.firstChild?.textContent?.trim() ?? '', [...g.querySelectorAll('.queue-item[data-kind="guardrail"] strong')].map((i) => i.firstChild?.textContent ?? '')] as [string, string[]])
                .filter(([label]) => label !== ''),
            ),
          'the groups of guardrails',
        )
        .toEqual(expected);
    },

    /** `n` guardrails ask for the person's tap: they are the rows of Guardrails, To approve, and the tiles of Waiting for you. */
    async assertGuardrailsWaiting(n: number) {
      await openTab('Guardrails');
      await expect(page.locator('#notes-list [data-group="guardrails:approve"] .queue-item[data-kind="guardrail"]')).toHaveCount(n);
    },

    /** The line of the guardrail with this rule (where it applies, who wrote it, when) matches `says`. */
    assertGuardrailRow: (rule: string, says: RegExp) => expect(page.locator('#notes-list .queue-item[data-kind="guardrail"]', { hasText: rule }).locator('small')).toHaveText(says),

    /** The open guardrail's detail says `text` (a RegExp is looked for in its whole text). */
    assertDetailSays: (text: string | RegExp) => expect(detail).toContainText(text),

    /** The detail's heading line (what kind of guardrail it is now). */
    assertDetailKicker: (text: RegExp) => expect(detail.locator('.detail-kicker')).toHaveText(text),

    /** The buttons of the open guardrail's detail, in order. */
    assertDetailButtons: (names: string[]) => expect(detail.getByRole('button')).toHaveText(names),

    /** How many guardrails the list holds (a person's retire is the only thing that takes one out of the active groups). */
    async assertGuardrailCount(n: number) {
      await openTab('Guardrails');
      // A group of more than twelve shows its newest eight and Show all N: open them, to count every one.
      const more = page.locator('#notes-list .board-more[aria-expanded="false"]');
      for (let left = await more.count(); left > 0; left--) await more.first().click();
      await expect(page.locator('#notes-list .queue-item[data-kind="guardrail"]')).toHaveCount(n);
    },

    /** How many guardrails sit in the folded Retired group. */
    async assertRetiredCount(n: number) {
      await openTab('Guardrails');
      await expect(page.locator('#notes-list [data-group="guardrails:retired"] .queue-item[data-kind="guardrail"]')).toHaveCount(n);
    },
    /** The Reviews form: a field by its label. */
    field: (label: string) => formField(label),
    chooseField: (label: string, value: string) => formField(label).selectOption(value),
    /** Types into a field and stays in it. */
    fillField: (label: string, text: string) => formField(label).fill(text),
    /** Types into a field and leaves it, as a person does: some fields keep what was typed when they lose the focus. */
    async typeField(label: string, text: string) {
      await formField(label).fill(text);
      await formField(label).blur();
    },
    pressForm: (name: string) => detailButton(name).click(),
    /** A review's or an analysis's row; the tab it is in is the caller's (`openTab`). */
    reviewItem: (text: string) => page.locator('#notes-list .queue-item[data-kind="review"]', { hasText: text }),
    assertFormSays: (says: RegExp, yes = true) => (yes ? expect(detail.locator('form')).toContainText(says) : expect(detail.locator('form')).not.toContainText(says)),
    assertDetailText: (says: RegExp) => expect(detail).toContainText(says),

    /** A select is drawn like a text field (not the browser's own), in the theme, and the form fits the window: nothing sideways, every control in its card, the wide fields on a whole row, one option to a row on a phone. */
    async assertFormLooksAndFits(theme: 'light' | 'dark', width: number) {
      const at = `${theme} at ${width} px`;
      const looks = await detail.evaluate((d) => {
        const field = (label: string) => [...d.querySelectorAll('label')].find((l) => l.firstElementChild?.textContent === label)!.querySelector('select, input, textarea') as HTMLElement;
        const look = (el: HTMLElement) => { const s = getComputedStyle(el); return { background: s.backgroundColor, border: s.borderTopColor, radius: s.borderTopLeftRadius, size: s.fontSize, family: s.fontFamily, padding: s.paddingLeft, color: s.color }; };
        return { select: look(field('Model')), input: look(field('Branch, commit or range')) };
      });
      expect(looks.select, `${at}: a select looks like a text field, not like the browser's own`).toEqual(looks.input);
      const shade = (looks.select.background.match(/\d+/g) ?? []).slice(0, 3).map(Number).reduce((a, b) => a + b, 0) / 3;
      expect(theme === 'dark' ? shade < 80 : shade > 200, `${at}: the fields follow the theme (${looks.select.background})`).toBe(true);
      // Just after a load the dock's terminal can be wider than the window until xterm fits it.
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${at}: the page to settle within the window`).toBe(true);
      const fit = await detail.evaluate((d) => {
        const form = d.querySelector('form')!;
        const field = (label: string) => [...form.querySelectorAll('label')].find((l) => l.firstElementChild?.textContent === label)!.querySelector('select, input, textarea') as HTMLElement;
        const card = form.closest('article')!.getBoundingClientRect();
        const box = form.getBoundingClientRect();
        const controls = [...form.querySelectorAll('select, input, button')].map((el) => el.getBoundingClientRect());
        const width = (label: string) => field(label).getBoundingClientRect().width;
        return {
          inside: card.right <= innerWidth && controls.every((b) => b.left >= card.left && b.right <= card.right),
          wide: Math.abs(width('What to review') - box.width) < 1 && Math.abs(width('Branch, commit or range') - box.width) < 1,
          single: ['Preset', 'Reviewers', 'Depth', 'Model', 'Context'].every((label) => Math.abs(width(label) - box.width) < 1),
        };
      });
      expect(fit.inside, `${at}: every control inside its card`).toBe(true);
      expect(fit.wide, `${at}: what to review takes the whole row`).toBe(true);
      if (width === 375) expect(fit.single, `${at}: one option to a row on a phone`).toBe(true);
    },
    /** The Findings tab: a finding's whole evidence, and the folded group of done and dropped ones. */
    findingItem: (text: string) => page.locator('#notes-list .queue-item', { hasText: text }),
    assertEvidence: (text: string) => expect(detail.locator('pre.evidence')).toHaveText(text),
    doneGroup: () => page.locator('#notes-list .group-button', { hasText: /^Done and dropped/ }),
    assertKicker: (says: RegExp) => expect(detail.locator('.detail-kicker')).toHaveText(says),
    /** The rules or titles of the items of the group headed `heading`. */
    async assertGroupItems(heading: string, titles: string[]) {
      await openTab('Guardrails');
      await expect.poll(() => group(heading).locator('.queue-item strong').evaluateAll((els) => els.map((e) => e.firstChild?.textContent ?? ''))).toEqual(titles);
    },
    /** The list holds an item whose line says `text` (or none, with `yes` false). */
    async assertListItem(tab: Tab, text: string, yes = true) {
      await openTab(tab);
      await expect(page.locator('#notes-list .queue-item', { hasText: text })).toHaveCount(yes ? 1 : 0);
    },
    // -------------------------------------------------------------------------------------------------------
    // The form to add a guardrail yourself (was guardrails-form-page)
    // -------------------------------------------------------------------------------------------------------

    /** Opens the form to add a guardrail from its row in the Guardrails tab. */
    async openGuardrailForm() {
      await openTab('Guardrails');
      await page.getByRole('button', { name: 'Add a guardrail…' }).click();
      await expect(detail.getByLabel('The rule')).toBeVisible();
    },
    /** The labels of the form's Repo choice, in order (its name is its label's words, then its options' words). */
    repoChoices: () => detail.getByRole('combobox', { name: /^Repo/ }).locator('option').allTextContents(),
    /** Writes the rule and what went wrong, picks the repo and presses Add guardrail: resolves with the status the server answered and the body the page sent. */
    async addGuardrail(rule: string, mistake: string, repo: string): Promise<{ status: number; sent: any }> {
      await detail.getByLabel('The rule').fill(rule);
      await detail.getByLabel('After what went wrong').fill(mistake);
      await detail.getByRole('combobox', { name: /^Repo/ }).selectOption({ label: repo });
      const answered = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/actions/guardrails.add', { timeout: 10_000 });
      const [answer] = await Promise.all([answered, detailButton('Add guardrail').click()]);
      return { status: answer.status(), sent: answer.request().postDataJSON() };
    },

    // -------------------------------------------------------------------------------------------------------
    // What the page is: read-only, one line a note, counts in place of what stays in its repo
    // -------------------------------------------------------------------------------------------------------

    /** The line under the heading. */
    assertLede: (text: string | RegExp) => expect(page.locator('#notes-lede')).toHaveText(text),

    /** The headings of the list's groups, in order (a folded group has a summary, not a heading). */
    assertHeadings: (names: string[]) => expect(page.locator('#notes-list .group-head .group-button').evaluateAll((els) => els.map((e) => e.firstChild?.textContent?.trim() ?? ''))).resolves.toEqual(names),

    /** The line under the Findings heading says `text`: what a global view keeps back, as a count. */
    async assertCaption(text: string | RegExp) {
      await openTab('Findings');
      await expect(group('Security').locator('.group-summary')).toHaveText(text);
    },

    /** No note of the list has any of these buttons anywhere on the page's notes: it only reads. */
    async assertNoDecisionButtons() {
      for (const name of ['Accept', 'Accept all', 'Clear all', 'Mark all as read', 'Mark done', 'Done', 'Drop']) {
        await expect(page.locator('#view-notes').getByRole('button', { name, exact: true }), `no ${name} in Agent notes`).toHaveCount(0);
      }
    },

    /** The rows of the list that hold a note (a title and its line), by kind: their titles, in order. */
    async assertRows(kind: 'finding' | 'guardrail' | 'review', titles: string[]) {
      await openTab({ finding: 'Findings', guardrail: 'Guardrails', review: 'Reviews' }[kind] as Tab);
      // A row that calls says its word after the title ("needs you"): the title is the text before it.
      await expect.poll(() => list.locator(`.queue-item[data-kind="${kind}"] strong`).evaluateAll((els) => els.map((e) => e.firstChild?.textContent ?? ''))).toEqual(titles);
    },

    /** The list holds `n` reviews (running or in the archive). */
    /** The reviews and the analyses together: each has its own tab. */
    async assertReviewCount(n: number) {
      const counted = async () => {
        let total = 0;
        for (const tab of ['Reviews', 'Analyses'] as const) {
          await openTab(tab);
          total += await list.locator('.queue-item[data-kind="review"]').count();
        }
        return total;
      };
      await expect.poll(counted).toBe(n);
    },

    /** Presses the chip of the repo filter named `name` (All, a repo, No repo). */
    pickRepo: (name: string) => page.locator('#notes-repos').getByRole('button', { name, exact: true }).click(),

    /** The repo filter has these chips, in order, and `pressed` is the one that is on (its words say so beside the chips). */
    async assertRepoFilter(chips: string[], pressed: string) {
      const group = page.locator('#notes-repos');
      await expect(group.getByRole('button')).toHaveText(chips);
      await expect(group.getByRole('button', { pressed: true })).toHaveText(pressed);
      if (pressed === 'All') await expect(group.locator('.board-filter-on')).toHaveCount(0);
      else await expect(group.locator('.board-filter-on')).toHaveText(`Only ${pressed}`);
    },

    /** The whole text of Agent notes (list and panel) has `text`, or has not. */
    assertPageText: async (text: string, yes = true) => (yes ? expect(page.locator('#view-notes')).toContainText(text) : expect(page.locator('#view-notes')).not.toContainText(text)),

    /** A row is one line: the title and its rest side by side, on a window wide enough for the list. */
    async assertRowIsOneLine(title: string) {
      const text = list.locator('.queue-item', { hasText: title }).locator('.queue-text');
      const [strong, small] = await Promise.all([text.locator('strong').boundingBox(), text.locator('small').boundingBox()]);
      expect(strong && small && Math.abs(strong.y - small.y) < strong.height, 'the title and the line beside it share one line').toBe(true);
    },
  };
};
