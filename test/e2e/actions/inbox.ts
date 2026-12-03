// The Inbox (public/app.js renderInbox): what waits for a decision, its count and lede, Calls for you and what a
// person does with one. What the agents keep (findings, guardrails, reviews) is in actions/notes.ts. Actions first,
// then this page's assertions.
import { type App, expect } from '../fixtures.ts';
import { goTo, openPage, reloadPage } from '../global.ts';

export const inboxActions = (app: App) => {
  const page = app.page;
  /** Needs you, the blockers: what the buttons and steps below are looked for in. */
  const needs = page.locator('#needs-list');
  /** Needs you and, under it, For your information: what the Inbox says at its top. */
  const topText = () => page.locator('#needs-list, #notices-list').evaluateAll((lists) => lists.map((l) => (l as HTMLElement).innerText).join(' ').replace(/\s+/g, ' ').trim());
  /** The detail of the selected item: a live region with the item's heading and its buttons. */
  const detail = page.locator('#inbox-detail');
  const detailButton = (name: string | RegExp) => detail.getByRole('button', { name, exact: typeof name === 'string' });
  return {
    // -------------------------------------------------------------------------------------------------------
    // Actions
    // -------------------------------------------------------------------------------------------------------

    /** Opens the Inbox and waits until it is drawn. */
    async open() {
      await openPage(app, 'inbox');
      await expect(page.locator('#inbox-lede')).not.toBeEmpty();
    },

    /** The page loads again, from the state the test has set since. */
    async reopen() {
      await reloadPage(app);
      await expect(page.locator('#inbox-lede')).not.toBeEmpty();
    },
    /** Goes to the Inbox by its link in the rail. */
    toInbox: () => goTo(app, 'Inbox'),

    // -------------------------------------------------------------------------------------------------------
    // Assertions
    // -------------------------------------------------------------------------------------------------------

    /** The rail's link says `label` (name and count, as a person reads it), the lede `lede`; the Inbox has no tabs. */
    async assertCounts(label: string, lede: string | RegExp) {
      await expect(page.getByRole('tablist', { name: 'What to show' })).toHaveCount(0);
      await expect(page.getByRole('link', { name: label, exact: true })).toBeVisible();
      await expect(page.locator('#inbox-lede')).toHaveText(lede);
    },

    /**
     * On a real server, whose Inbox holds what that machine holds besides the test's guardrails (a check of Claude
     * Code's surfaces, say): the Inbox count in the rail's link, as a number.
     */
    async inboxCount(): Promise<number> {
      const name = (await page.getByRole('link', { name: /^Inbox(,|$)/ }).getAttribute('aria-label')) ?? 'Inbox';
      return Number(/^Inbox, (\d+) needs? you$/.exec(name)?.[1] ?? 0);
    },

    /** Needs you is not shown. */
    assertNoCalls: () => expect(page.getByRole('region', { name: 'Needs you', exact: true })).toBeHidden(),

    // -------------------------------------------------------------------------------------------------------
    // Calls for you, the reply and Continue (was page.test.ts)
    // -------------------------------------------------------------------------------------------------------

    /** Calls for you says every one of these (a person reads the list, its lines run together), and none of `never`. */
    async assertNeedsSay(says: Array<string | RegExp>, never: Array<string | RegExp> = []) {
      const text = topText;
      for (const s of says) await (typeof s === 'string' ? expect.poll(text, { message: s }).toContain(s) : expect.poll(text, { message: String(s) }).toMatch(s));
      for (const s of never) await (typeof s === 'string' ? expect.poll(text).not.toContain(s) : expect.poll(text).not.toMatch(s));
    },
    /** The call's own buttons: the Show that takes a call to its place is on every call, and left out. */
    assertNeedsButtons: (names: string[]) => expect(needs.getByRole('button').filter({ hasNotText: /^Show$/ })).toHaveText(names),
    /** The numbered steps of a call, as text. */
    assertNeedSteps: (steps: Array<string | RegExp>) => expect(needs.locator('ol.need-list > li')).toHaveText(steps),
    assertNoKey: (part: string) => expect(page.locator(`[data-key*="${part}"]`)).toHaveCount(0),
    pressNeed: (name: string) => needs.getByRole('button', { name, exact: true }).click(),

    /** The detail of the call the Inbox opens on: the first in its queue. */
    assertQueueDetail: async (says: RegExp, expected: { reply: boolean; terminal: boolean }) => {
      await expect(detail).toContainText(says);
      await expect(detail.getByRole('textbox', { name: /^Your answer to / })).toHaveCount(expected.reply ? 1 : 0);
      await expect(detail.getByRole('button', { name: 'Send reply', exact: true })).toHaveCount(expected.reply ? 1 : 0);
      if (expected.terminal) await expect(detail.getByRole('button', { name: 'Answer in its terminal', exact: true })).toBeVisible();
    },
    /** The list line of a call in the queue: its title (a line is a button named by its title and the line under it). */
    /** Opens the call whose row holds `title` in the panel beside the list (the first is open at the start). */
    selectQueue: (title: string) => page.locator('#inbox-list .queue-item', { hasText: title }).click(),
    assertQueueLine: (title: string) => expect(page.locator('#inbox-list .queue-item', { hasText: title })).toHaveCount(1),
    /** The call in the Now strip: its title, its meta line (the first one a call has) and the button to its terminal. */
    async assertNowCall(title: string, meta: string) {
      const call = page.locator('#now-call');
      await expect(call.locator('.now-call-title')).toHaveText(title);
      await expect(call.locator('.now-call-meta').first()).toHaveText(meta);
      await expect(call.getByRole('button', { name: /^Answer .+ in its terminal$/ })).toBeVisible();
    },
    sendReply: (name: string, text: string) => detail.getByRole('textbox', { name: `Your answer to ${name}` }).fill(text),
    pressReply: () => detailButton('Send reply').click(),

    /** The line under the heading. */
    assertLede: (text: string) => expect(page.locator('#inbox-lede')).toHaveText(text),
    /** The line under the heading ends with `text` (on a real server, what its own checkup found comes first). */
    assertLedeEnds: (text: string) => expect(page.locator('#inbox-lede')).toHaveText(new RegExp(`${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`)),
    /**
     * To decide holds each session that waits in one place: the call slot (`slot`, the oldest) names the first, the list holds
     * the sessions in `listed`, and a line says the call is above when the slot holds the only one (`line`, else no line).
     */
    async assertToDecide(slot: string, listed: string[], line: string | null) {
      await expect(page.locator('#now-call')).toContainText(slot);
      // With nothing listed there is no details panel: its words would say that nothing needs you while a session waits.
      if (listed.length === 0) await expect(page.locator('#inbox-detail')).toBeHidden();
      else await expect(page.locator('#inbox-detail')).toBeVisible();
      await expect.poll(() => page.locator('#inbox-list .queue-item').evaluateAll((bs) => bs.map((b) => (b as HTMLElement).dataset.key))).toEqual(listed.map((id) => `inbox:waiting:${id}`));
      if (line === null) await expect(page.locator('#inbox-list p.quiet')).toHaveCount(0);
      else await expect(page.locator('#inbox-list p.quiet')).toHaveText(line);
    },
    /** The rail's Inbox link is named `label` (Inbox, 7 need you). */
    assertRailLink: (label: string) => expect(page.getByRole('navigation', { name: 'Views' }).getByRole('link', { name: label, exact: true })).toBeVisible(),
    /** Calls for you holds one module item: its title, the module's name with its detail, its link, counted once. */
    async assertModuleCall(expected: { title: string; module: string; detail: string; link: { label: string; url: string } }) {
      const calls = page.getByRole('region', { name: 'Needs you', exact: true });
      await expect(calls).toBeVisible();
      const call = calls.getByRole('listitem').filter({ hasText: expected.title });
      await expect(call).toHaveCount(1);
      await expect(call).toContainText(`${expected.module} · ${expected.detail}`);
      await expect(call.getByRole('link', { name: expected.link.label })).toHaveAttribute('href', expected.link.url);
      await expect(calls.getByRole('listitem').filter({ hasText: expected.module })).toHaveCount(1);
    },
  };
};
