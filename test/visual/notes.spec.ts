// Agent notes as a person sees it: it opens on what waits for them (guardrails to approve and reviews with an open MUST, as
// tiles), and the rest is in tabs with counts: findings, the guardrails in force, reviews, analyses. Bulk actions (Approve N,
// Mark N as read) say what they did in the group's summary, with Undo. At 320 and 1440 px in both themes; held to the layout
// rules and axe. BULBBOARD_SHOTS=<folder> gets a copy of every state for a person to look at.

import { type Page, type TestInfo, expect, test } from '@playwright/test';
import { type Fixture, type StateName, fixture } from './fixtures.ts';
import { WIDTHS, type Width, openPage, settle } from './harness.ts';
import { checkCounts, checkRules, checkScreenshot } from './check.ts';

/**
 * A screenshot of Agent notes once nothing in it still reads: an open review or analysis draws "Reading…" and reads its report
 * after (app.js, the Report block), and the page grows when the text comes. Shot before it came, the page grows under the
 * capture and the shot's height depends on the run. A folded group's "Reading…" (Done and dropped) is not read until it is
 * opened, and is not on the page's screen.
 */
async function notesShot(page: Page, info: TestInfo, name: string): Promise<void> {
  const view = page.locator('#view-notes');
  await expect(view.getByText('Reading…', { exact: true }).filter({ visible: true })).toHaveCount(0);
  for (const report of await view.locator('.screen-preview').filter({ has: page.getByRole('heading', { name: 'Report', exact: true }) }).all()) {
    if (await report.isVisible()) await expect(report.getByRole('region', { name: 'Report' })).toBeVisible();
  }
  await checkScreenshot(page, info, name, 'page');
}

/**
 * The typical state with a busy install's notes: three guardrails to approve, a review with an open MUST and more that finished
 * with none, so that Mark N as read has something to mark and something to leave.
 */
function busy(): Fixture {
  const data = fixture('typical');
  const state = data.state;
  const base = state.guardrails.items[0]!;
  state.guardrails.items = [
    ...state.guardrails.items,
    { ...base, id: 'f1f1f1f1', rule: 'Run database migrations only on a throwaway copy', repo: null, by: 'payments-refunds', approved: false, retiredAt: null, promoted: false, createdAt: base.createdAt - 5_000 },
    { ...base, id: 'f2f2f2f2', rule: 'Close the browser after each visual run', repo: 'storefront', by: 'storefront-checkout', approved: false, retiredAt: null, promoted: false, createdAt: base.createdAt - 9_000 },
  ];
  const reviews = state.reviews!.items;
  const council = reviews.find((r) => (r.result?.must ?? 0) > 0)!;
  const more = Array.from({ length: 6 }, (_, i) => ({ ...council, id: `2026-10-1${i}-extra-${i}`, title: `branch extra-${i} of payments-api`, createdAt: council.createdAt - (i + 1) * 3_600_000, seenAt: null, result: { ...council.result!, must: 0, should: 1, verdict: 'accept-with-changes' as const } }));
  state.reviews!.items = [...reviews, ...more];
  return data;
}

for (const width of ['phone', 'desktop'] as const satisfies Width[]) {
  for (const scheme of ['light', 'dark'] as const) {
    test(`notes ${width} ${scheme}: opens on what waits, keeps the rest in tabs, and says what a bulk action did, with Undo`, async ({ page }, info) => {
      await page.setViewportSize(WIDTHS[width]);
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
      const data = busy();
      await openPage(page, { fixture: data, view: 'notes' });
      await settle(page);
      const tab = (name: string) => page.getByRole('tab', { name: new RegExp(`^${name}`) });
      const shot = (name: string) => notesShot(page, info, `notes-${name}-${width}-${scheme}`);

      // Waiting for you: the tiles, each with its one named action.
      await expect(tab('Waiting for you')).toHaveAttribute('aria-selected', 'true');
      await expect(page.locator('#notes-list .tile')).toHaveCount(4);
      await expect(page.locator('#notes-list .queue-item')).toHaveCount(0);
      await shot('waiting');
      await checkRules(page, { state: 'typical', view: 'notes', width });
      await checkCounts(page, data.state, 'notes');

      // Guardrails: some chosen, then Approve 2 says what it did.
      await tab('Guardrails').click();
      await page.getByRole('checkbox', { name: 'Select all guardrails to approve' }).click();
      await expect(page.locator('#notes-list .select-count')).toHaveText('3 of 3 chosen');
      await shot('guardrails-selected');
      await page.locator('#notes-list').getByRole('button', { name: 'Approve 3', exact: true }).click();
      await expect(page.locator('#notes-list [data-group="guardrails:approve"] .group-summary')).toContainText('3 approved: every new session reads them.');
      await shot('guardrails-approved');

      // Reviews: Mark N as read leaves the one with an open MUST.
      await tab('Reviews').click();
      await shot('reviews');
      await page.getByRole('button', { name: /^Mark \d+ as read$/ }).click();
      await expect(page.locator('#notes-list [data-group="reviews:unread"] .group-summary')).toContainText('marked as read.');
      await shot('reviews-marked');

      await tab('Findings').click();
      await shot('findings');
      await tab('Analyses').click();
      await shot('analyses');
      await checkRules(page, { state: 'typical', view: 'notes', width });
    });
  }
}

// What a person sees with nothing waiting, with a repo where nothing waits, and, on a phone, a note opened in place of its list.
for (const width of ['phone', 'desktop'] as const satisfies Width[]) {
  for (const scheme of ['light', 'dark'] as const) {
    test(`notes ${width} ${scheme}: says nothing waits with the drawing and one line`, async ({ page }, info) => {
      await page.setViewportSize(WIDTHS[width]);
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
      const data = fixture('typical');
      data.state.guardrails.items = data.state.guardrails.items.map((l) => ({ ...l, approved: true }));
      data.state.reviews!.items = data.state.reviews!.items.map((r) => ({ ...r, seenAt: 1 }));
      await openPage(page, { fixture: data, view: 'notes' });
      await settle(page);
      await expect(page.locator('#notes-list .empty-view[data-empty="waiting"]')).toBeVisible();
      await notesShot(page, info, `notes-waiting-empty-${width}-${scheme}`);
      await checkRules(page, { state: 'typical', view: 'notes', width });
    });

    test(`notes ${width} ${scheme}: with a repo chosen where nothing waits, says where else it waits, with no drawing`, async ({ page }, info) => {
      await page.setViewportSize(WIDTHS[width]);
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
      const data = fixture('typical');
      // Only the review of payments-api has an open MUST: nothing waits in storefront.
      data.state.guardrails.items = data.state.guardrails.items.map((l) => ({ ...l, approved: true }));
      await openPage(page, { fixture: data, view: 'notes' });
      await settle(page);
      await page.locator('#notes-repos').getByRole('button', { name: 'storefront', exact: true }).click();
      await expect(page.locator('#notes-list .notes-none')).toHaveText('Nothing waits for you in storefront; 1 waits in other repos.');
      await expect(page.locator('#notes-list .empty-view')).toHaveCount(0);
      await notesShot(page, info, `notes-waiting-filtered-${width}-${scheme}`);
      await checkRules(page, { state: 'typical', view: 'notes', width });
    });
  }
}

for (const scheme of ['light', 'dark'] as const) {
  test(`notes phone ${scheme}: a review opens in place of its list, with the way back above it`, async ({ page }, info) => {
    await page.setViewportSize(WIDTHS.phone);
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await openPage(page, { fixture: busy(), view: 'notes' });
    await settle(page);
    await page.getByRole('tab', { name: /^Reviews/ }).click();
    await page.locator('#notes-list .queue-item[data-kind="review"]').first().click();
    await expect(page.locator('#notes-detail .notes-back')).toBeVisible();
    await expect(page.locator('#notes-list')).toBeHidden();
    await settle(page);
    await notesShot(page, info, `notes-review-open-phone-${scheme}`);
    await checkRules(page, { state: 'typical', view: 'notes', width: 'phone' });
  });
}

// The other states (nothing, one of each, hundreds): held to the same rules.
for (const name of ['empty', 'one', 'stress'] as const satisfies StateName[]) {
  for (const width of ['phone', 'desktop'] as const satisfies Width[]) {
    test(`notes, ${name} state, ${width}: fits and counts every note in its tab`, async ({ page }) => {
      if (name === 'stress') test.setTimeout(240_000);
      const data = fixture(name);
      await page.setViewportSize(WIDTHS[width]);
      await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
      await openPage(page, { fixture: data, view: 'notes' });
      await settle(page);
      await checkRules(page, { state: name, view: 'notes', width });
      await checkCounts(page, data.state, 'notes');
    });
  }
}
