// Health (public/app.js renderHealth, the tiles of src/healthTile.ts) and the legal research a review of Agent notes
// lists and hands over. Actions first, then this page's assertions.
import { type App, expect } from '../fixtures.ts';
import { openPage } from '../global.ts';

export const healthActions = (app: App) => {
  const page = app.page;
  const tiles = page.locator('#health-problems .tile');
  const tile = (title: string) => tiles.filter({ hasText: title });
  const detail = page.locator('#notes-detail');
  const row = (title: string) => page.getByRole('button', { name: new RegExp(`^${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`) });
  return {
    // -------------------------------------------------------------------------------------------------------
    // Actions
    // -------------------------------------------------------------------------------------------------------

    /** Opens Health, with the state the test set, and waits for its problems. */
    async open() {
      await openPage(app, 'health');
      await expect(page.locator('#health-problems')).toBeAttached();
    },

    /**
     * Every text Health draws is one short sentence: the rendered text, not the builders. Each [data-health-text] is at
     * most `max` characters and one sentence; and no sentence of prose is drawn outside one, so a text added in app.js
     * without the mark fails here. Names (a folder's path is [data-health-name]), headings, buttons, links and the lamp's word are labels, not sentences. The
     * Background sessions bar (Reload plugins, Stop all, what they answer and the question before Stop them) is exempt on
     * purpose, marked [data-health-exempt]: the product owner asked for those two buttons there. The answer to an action (.flash)
     * is the server's wording, not an item of Health, and is exempt too. `root` is Health, or Repos' Background sessions
     * (`#fleet-panel`), which keep Health's rule since they moved there.
     */
    async assertEveryTextShort(max: number, root = '#view-health') {
      const found = await page.locator(root).evaluate((view, limit) => {
        const LABEL = 'button, a, strong, h1, h2, h3, h4, label, option, select, textarea, input, .lamp, .mark-word, [data-health-name], [data-health-exempt], .flash, [hidden], [aria-hidden="true"]';
        const marked = [...view.querySelectorAll<HTMLElement>('[data-health-text]')].filter((e) => !e.closest('[hidden]'));
        const tooLong = marked.map((e) => (e.textContent ?? '').replace(/\s+/g, ' ').trim()).filter((t) => t.length > limit || /[.!?]\s+\S/.test(t)).map((t) => `(${t.length}) ${t}`);
        const loose: string[] = [];
        for (const walker = document.createTreeWalker(view, NodeFilter.SHOW_TEXT); walker.nextNode(); ) {
          const text = (walker.currentNode.textContent ?? '').replace(/\s+/g, ' ').trim();
          const at = walker.currentNode.parentElement;
          if (text && at && !at.closest(LABEL) && !at.closest('[data-health-text]')) loose.push(`${at.tagName.toLowerCase()}${at.className ? `.${at.className}` : ''}: ${text}`);
        }
        return { tooLong, loose, marked: marked.length };
      }, max);
      expect(found.marked, 'Health draws sentences').toBeGreaterThan(root === '#view-health' ? 5 : 0);
      expect(found.tooLong, 'texts over the limit or of more than one sentence').toEqual([]);
      expect(found.loose, 'prose drawn without [data-health-text]').toEqual([]);
    },

    /** Reloads from the state the test has set since. */
    async reopen() {
      await page.reload();
      await expect(page.locator('#status-screen')).toBeHidden();
      await expect(page.locator('#health-problems')).toBeAttached();
    },

    /** Presses `name` on the tile that starts with `title`. */
    async pressOnTile(title: string, name: string) {
      const button = tile(title).getByRole('button', { name, exact: true });
      await expect(button, `the tile has a ${name} button`).toBeVisible();
      await button.click();
    },

    /** Opens Agent notes, where finished reviews are, and waits for the legal research's row. */
    async openReviews(title: string) {
      await openPage(app, 'notes');
      // A legal research is an analysis: it is in Analyses.
      await app.page.getByRole('tab', { name: /^Analyses/ }).click();
      await expect(row(title)).toBeVisible();
    },

    /** Opens a review from its row: a button named by its title and the line under it. */
    async openReview(title: string) {
      await row(title).click();
      await expect(detail.getByRole('heading', { level: 3 })).toHaveText(title);
    },

    /** Hand to orchestrator: with no orchestrator terminal on the page it copies the words, which the test catches. */
    async handToOrchestrator() {
      await page.evaluate(() => {
        Object.defineProperty(navigator.clipboard, 'writeText', { configurable: true, value: async (text: string) => void ((window as any).handed = text) });
      });
      const hand = detail.getByRole('button', { name: 'Hand to orchestrator', exact: true });
      await expect(hand, 'the research can be handed to the orchestrator').toBeVisible();
      await hand.click();
    },

    // -------------------------------------------------------------------------------------------------------
    // Assertions
    // -------------------------------------------------------------------------------------------------------

    /** The tile that starts with `title` says all of `says`, in the tone `tone`. */
    async assertTile(title: string, says: RegExp[], tone: string) {
      const t = tile(title);
      await expect(t).toHaveCount(1);
      await expect(t).toHaveAttribute('data-tone', tone);
      for (const words of says) await expect(t).toContainText(words, { useInnerText: true });
    },

    /** Health has no tile that starts with `title`. */
    assertNoTile: (title: string | RegExp) => expect(tiles.filter({ hasText: title })).toHaveCount(0),

    /** The tile of Health has no button: nothing to press while its check runs. */
    assertNoTileButton: () => expect(tiles.getByRole('button')).toHaveCount(0),

    /** The review's row (a button named by its title and the line under it) says it is a legal research by its question, with how many things it requires and recommends. */
    async assertReviewRow(title: string, says: RegExp[]) {
      for (const words of says) await expect(row(title)).toHaveAccessibleName(words);
    },

    /** The words handed over, whole. */
    async assertHanded(says: RegExp[]) {
      await expect.poll(() => page.evaluate(() => typeof (window as any).handed)).toBe('string');
      const handed = await page.evaluate(() => (window as any).handed as string);
      for (const words of says) expect(handed).toMatch(words);
    },
    // -------------------------------------------------------------------------------------------------------
    // The session cleanup and the leftover processes (was page.test.ts)
    // -------------------------------------------------------------------------------------------------------

    /** Health has no section (a heading) named like `name`. */
    assertNoSection: (name: RegExp) => expect(page.locator('#view-health h3').filter({ hasText: name })).toHaveCount(0),

    /** The tile that starts with `title` keeps `tip` as the tooltip of its sentence: the long words are not on the page. */
    assertTileTip: (title: string, tip: string) => expect(tile(title).locator('[data-health-text]')).toHaveAttribute('title', tip),

    /** The tile's one action is a link to the heading `anchor` of docs/health.md, and the only one. */
    async assertTileLink(title: string, anchor: string) {
      const t = tile(title);
      await expect(t.getByRole('link')).toHaveAttribute('href', new RegExp(`docs/health\\.md#${anchor}$`));
      await expect(t.getByRole('link').or(t.getByRole('button'))).toHaveCount(1);
    },
  };
};
