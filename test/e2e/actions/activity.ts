// Activity (public/app.js drawActivitySection): the line that counts the live sessions, the plan usage meters, and the
// two token charts; and the Background sessions of Health, where the queue of starts and the buttons for all sessions
// moved from Activity's Running now. Actions first, then this page's assertions.
import { type App, expect } from '../fixtures.ts';
import { openPage } from '../global.ts';

export const activityActions = (app: App) => {
  const page = app.page;
  return {
    // -------------------------------------------------------------------------------------------------------
    // Actions
    // -------------------------------------------------------------------------------------------------------

    /** Opens Activity straight from the address and waits for its line. */
    async open() {
      await openPage(app, 'activity');
      await expect(page.locator('#activity-lede')).not.toBeEmpty();
    },

    /** Reloads from the state the test set since. */
    async reopen() {
      await page.reload();
      await expect(page.locator('#status-screen')).toBeHidden();
      await expect(page.locator('#activity-lede')).not.toBeEmpty();
    },

    // -------------------------------------------------------------------------------------------------------
    // Assertions
    // -------------------------------------------------------------------------------------------------------

    /** The line above the table. */
    assertLede: (text: RegExp) => expect(page.locator('#activity-lede')).toHaveText(text),

    /** Activity has no Running now: no panel, no table; the sessions are in Repos. */
    async assertNoRunningNow() {
      await expect(page.locator('#view-activity').getByRole('heading', { name: 'Running now' })).toHaveCount(0);
      await expect(page.locator('#view-activity table, #running')).toHaveCount(0);
      await expect(page.locator('#view-activity').getByRole('heading', { name: /Plan usage|Tokens per day|Tokens per repo/ })).toHaveCount(3);
    },

    /** The plan usage meters, in order: their tone, the whole percent they say, how wide the fill is, and whether the pause line is drawn. */
    assertMeters: (expected: Array<{ tone: string; value: string; width: string; line: boolean }>) =>
      expect
        .poll(
          () =>
            page.locator('#usage .meter').evaluateAll((meters) =>
              meters.map((m) => ({
                tone: (m as HTMLElement).dataset.tone!,
                value: m.querySelector('.meter-value')!.textContent!,
                width: (m.querySelector('.meter-fill') as HTMLElement).style.width,
                line: Boolean(m.querySelector('.meter-line')),
              })),
            ),
          'the plan usage meters',
        )
        .toEqual(expected),

    /** The windows listed under the meters, in order, each with the tone its own pause line gives it. */
    assertDetailTones: (tones: string[]) =>
      expect.poll(() => page.locator('#usage-detail .usage-row').evaluateAll((rows) => rows.map((r) => (r as HTMLElement).dataset.tone)), 'the tone of each listed window').toEqual(tones),

    // -------------------------------------------------------------------------------------------------------
    // The usage card, the tokens charts, the start queue (Health) and the session words (Repos) (was page.test.ts)
    // -------------------------------------------------------------------------------------------------------

    /** The usage card keeps to the two meters: none of what moved elsewhere is drawn, and the card holds `meters` of them. */
    async assertUsageCard(meters: number) {
      for (const id of ['limit-continued', 'handoffs', 'redactions']) await expect(page.locator(`#${id}`), `#${id} is not on the page`).toHaveCount(0);
      await expect(page.locator('#usage-detail')).not.toContainText(/New work pauses at|Nothing pauses|plan limit|taken out of what sessions wrote|handed off/);
      await expect(page.locator('#usage-detail').getByText(/5-hour window|This week/)).toHaveCount(meters);
    },
    assertPausedLine: (paused: boolean) => (paused
      ? Promise.all([expect(page.locator('#usage-detail')).toContainText('New work is paused: sessions cannot start or message sessions.'), expect(page.locator('#usage-detail').getByRole('button', { name: 'Resume anyway' })).toBeVisible()]).then(() => undefined)
      : Promise.all([expect(page.locator('#usage-detail')).not.toContainText('New work is paused'), expect(page.locator('#usage-detail').getByRole('button', { name: 'Resume anyway' })).toHaveCount(0)]).then(() => undefined)),

    /** The toolbar's meters stay two between usage windows, the 5h one as a quiet dash that says when a new window starts. */
    async assertFiveHourDash() {
      const meters = page.locator('#usage .meter');
      await expect(meters).toHaveCount(2);
      await expect(meters.first()).toHaveText(/^5h\s*—\s*no window open/, { useInnerText: true });
      await expect(meters.first()).toHaveAttribute('data-tone', 'none');
      await expect(meters.first()).toHaveAttribute('title', '5-hour limit: no window open. A new one starts when a session next replies.');
      await expect(meters.nth(1)).toHaveText(/^Week\s*31%/, { useInnerText: true });
    },

    /**
     * A plan with no 5-hour limit (Ultra): one meter in the toolbar, the weekly one, and no 5-hour row or empty 5h dash
     * in the card, which says that only the weekly limit applies.
     */
    async assertWeeklyOnly() {
      const meters = page.locator('#usage .meter');
      await expect(meters).toHaveCount(1);
      await expect(meters.first()).toHaveText(/^Week\s*31%/, { useInnerText: true });
      await expect(page.locator('#usage')).not.toContainText(/5h|no window open/);
      await expect(page.locator('#usage-detail').getByText('This week')).toHaveCount(1);
      await expect(page.locator('#usage-detail').getByText('5-hour window')).toHaveCount(0);
      await expect(page.locator('#usage-detail')).toContainText('This plan has no 5-hour limit: only the weekly limit applies.');
    },

    /** The tokens chart: Fable is its own family in the legend and the bar, every bar is labelled with all its numbers, no table sits under it. */
    async assertTokensChart(days: number) {
      const chart = page.locator('#tokens');
      await expect(chart.locator('.swatch[data-family="fable"]'), 'Fable is in the legend').toHaveCount(1);
      await expect(chart.locator('span[data-family="fable"]').last(), 'its tokens are a segment of the bar, not "other"').toHaveCSS('flex-grow', '300');
      await expect(chart.locator('[data-family="other"]'), 'nothing falls into other').toHaveCount(0);
      const labels = await chart.locator('.tokens-day').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') ?? ''));
      expect(labels.length, 'one bar per day').toBe(days);
      for (const label of labels) expect(label).toMatch(/new tokens.*read from cache.*repl/);
      expect(labels.at(-1), 'the bar\'s label names Fable too').toMatch(/opus 400, fable 300/);
      await expect(chart.locator('details, table'), 'no table under the chart').toHaveCount(0);
      // Nothing is written under the chart: the day's numbers are in the bars' tooltips only.
      const written = await page.locator('#view-activity').evaluate((view) => {
        const copy = view.cloneNode(true) as HTMLElement;
        for (const tip of copy.querySelectorAll('.tokens-tooltip')) tip.remove();
        return copy.textContent ?? '';
      });
      expect(written).not.toMatch(/Most expensive tasks|since midnight|Each day runs from midnight|Counted from the transcripts/);
      await expect(chart.locator('.tokens-tip, .costly')).toHaveCount(0);
    },

    /** A day's numbers show in a tooltip on hover and on keyboard focus of its bar, and only then. */
    async assertTokensTooltip() {
      const days = page.locator('#tokens .tokens-day');
      const tooltip = (n: number) => days.nth(n).locator('.tokens-tooltip');
      await expect(page.locator('#tokens .tokens-tooltip:visible'), 'none shows at rest').toHaveCount(0);
      const last = (await days.count()) - 1;
      // Hover.
      await days.nth(last).hover();
      await expect(tooltip(last)).toBeVisible();
      await expect(tooltip(last), 'its words are the bar\'s label, so a screen reader is not told twice').toHaveAttribute('aria-hidden', 'true');
      await expect(tooltip(last)).toHaveText(/Today.*since midnight.*700 new tokens \(opus 400, fable 300\).*read from cache.*repl/s, { useInnerText: true });
      await expect(page.locator('#tokens .tokens-tooltip:visible')).toHaveCount(1);
      await page.mouse.move(0, 0);
      await expect(page.locator('#tokens .tokens-tooltip:visible'), 'it goes with the pointer').toHaveCount(0);
      // The keyboard: Tab into the chart, and the arrow of Tab on to the next day moves the tooltip with the focus.
      await days.first().focus();
      await expect(tooltip(0)).toBeVisible();
      await expect(tooltip(0)).toHaveText(/new tokens.*read from cache/s, { useInnerText: true });
      await page.keyboard.press('Tab');
      await expect(days.nth(1)).toBeFocused();
      await expect(tooltip(1)).toBeVisible();
      await expect(tooltip(0), 'the first one goes').toBeHidden();
      // The tooltip stays inside the chart's edges, at the first day and at the last.
      for (const n of [0, last]) {
        await days.nth(n).focus();
        const box = await tooltip(n).boundingBox();
        const chart = await page.locator('#tokens .tokens-chart').boundingBox();
        expect(box!.x, `day ${n}: the tooltip starts inside the chart`).toBeGreaterThanOrEqual(chart!.x - 1);
        expect(box!.x + box!.width, `day ${n}: the tooltip ends inside the chart`).toBeLessThanOrEqual(chart!.x + chart!.width + 1);
      }
    },

    /** Tokens per repo: the bars are the server's repos, then Orchestrator, Reviews and Finished sessions, the biggest repo first, their sum the day chart's total over the same days. */
    async assertTokensByRepo(expected: { rows: Array<[string, string]>; widths: number[]; days: number }) {
      const rows = page.locator('#tokens-repo .repo-bars > li');
      await expect(rows).toHaveCount(expected.rows.length);
      const read = await rows.evaluateAll((lis) => lis.map((li) => [li.querySelector('.repo-bars-name')!.textContent, li.querySelector('.repo-bars-n')!.textContent]));
      expect(read, 'the repos, each with its tokens').toEqual(expected.rows);
      // Each row says in one short tooltip what it holds: a repo its folder, the rest their words; no text under the chart.
      const tips = await rows.evaluateAll((lis) => lis.map((li) => li.querySelector('.repo-bars-name')!.getAttribute('title') ?? ''));
      for (const tip of tips) expect(tip.length, 'one short tooltip per row').toBeGreaterThan(5);
      for (const tip of tips.slice(-3)) expect(tip.length, 'short').toBeLessThan(90);
      await expect(page.locator('#tokens-repo .panel-lede')).toHaveText(new RegExp(`in the same ${expected.days} days as above`));
      // The widest bar is the biggest repo's, whole; each other is its share of it.
      const widths = await rows.evaluateAll((lis) => lis.map((li) => Number.parseFloat((li.querySelector('.meter-fill') as HTMLElement).style.width)));
      expect(widths, 'each bar is its repo\'s share of the biggest').toEqual(expected.widths);
    },

    /** Opens Repos, where the Background sessions section is, and waits for its buttons. */
    async openFleet() {
      await openPage(app, 'repos');
      await expect(page.locator('#fleet').getByRole('button', { name: 'Stop all' })).toBeVisible();
    },

    /** Starts waiting for room: the queue (Repos' Background sessions) lists each with why, Edit (not for a wake) and Cancel, and what started from it; Calls for you names them. */
    async assertStartQueue(says: { queue: RegExp[]; started: RegExp; needs: RegExp }) {
      // The text nodes, a space between: what the page says, as the old tests read it (an element's lines are not run together).
      const squash = (e: Element) => { const out: string[] = []; const w = document.createTreeWalker(e, NodeFilter.SHOW_TEXT); for (let n = w.nextNode(); n; n = w.nextNode()) out.push(n.textContent ?? ''); return out.join(' ').replace(/\s+/g, ' ').trim(); };
      for (const queue of says.queue) await expect.poll(() => page.locator('#start-queue').evaluate(squash)).toMatch(queue);
      await expect.poll(() => page.locator('#fleet').evaluate(squash)).toMatch(says.started);
      // Under Needs you, or quieter under For your information: a queued start is a notice.
      await expect.poll(async () => (await Promise.all(['#needs-list', '#notices-list'].map((list) => page.locator(list).evaluate(squash)))).join(' ')).toMatch(says.needs);
    },

    /** Repos has the context column Running now had: size with its bar, model and effort written as words, not raw ids; and the kind of a session started in another terminal. */
    async assertContextColumn(rows: Array<{ name: string; has: RegExp[]; hasNot?: RegExp[] }>) {
      for (const { name, has, hasNot } of rows) {
        const row = page.locator('li.session-row', { has: page.locator('.session-name', { hasText: new RegExp(`^${name}$`) }) });
        await expect(row.locator('.session-context .context-track'), `${name} has a context bar`).toHaveCount(1);
        const text = await row.innerText();
        for (const re of has) expect(text.replace(/\s+/g, ' ')).toMatch(re);
        for (const re of hasNot ?? []) expect(text.replace(/\s+/g, ' ')).not.toMatch(re);
      }
    },
  };
};
