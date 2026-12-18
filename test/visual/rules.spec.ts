// The checks fail when they should: each layout rule, axe and the row counts are shown a page broken
// on purpose (a word too long for its box, a label taken away, a row too many) and must report it, then
// pass once the break is undone. Without this, a rule that never fires would look like a page that is fine.

import { type Page, expect, test } from '@playwright/test';
import { fixture } from './fixtures.ts';
import { WIDTHS, openPage, settle } from './harness.ts';
import { checkCounts } from './check.ts';
import { type Rule, axeProblems, layoutProblems } from './rules.ts';

const data = fixture('typical');

/** Adds `html` at the end of the Repos region and returns a function that takes it away again. */
async function inject(page: Page, html: string): Promise<() => Promise<void>> {
  await page.getByRole('region', { name: 'Repos', exact: true }).evaluate((board, markup) => {
    const holder = document.createElement('div');
    holder.dataset.injected = '';
    holder.innerHTML = markup;
    board.append(holder);
  }, html);
  await settle(page);
  return async () => {
    await page.evaluate(() => document.querySelector('[data-injected]')?.remove());
    await settle(page);
  };
}

const rules = async (page: Page, rule: Rule) => (await layoutProblems(page)).filter((p) => p.rule === rule);

test.describe('the checks catch what they are for', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize(WIDTHS.desktop);
    await openPage(page, { fixture: data });
    // The page as it is passes every rule: what each test sees comes from what it breaks.
    expect(await layoutProblems(page)).toEqual([]);
  });

  test('page-scroll: something wider than the screen', async ({ page }) => {
    const undo = await inject(page, '<div style="width: 3000px; height: 10px"></div>');
    expect(await rules(page, 'page-scroll')).toHaveLength(1);
    await undo();
    expect(await rules(page, 'page-scroll')).toEqual([]);
  });

  test('cut-text: a long word cut off without an ellipsis', async ({ page }) => {
    const word = 'Pneumonoultramicroscopicsilicovolcanoconiosis';
    const undo = await inject(page, `<p style="width: 120px; overflow: hidden; white-space: nowrap">${word}</p>`);
    expect(await rules(page, 'cut-text')).toEqual([expect.objectContaining({ detail: expect.stringContaining('without an ellipsis') })]);
    await undo();
    expect(await rules(page, 'cut-text')).toEqual([]);
  });

  test('cut-text: an ellipsis, but the whole text nowhere', async ({ page }) => {
    const word = 'Pneumonoultramicroscopicsilicovolcanoconiosis';
    const cut = `width: 120px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis`;
    const undo = await inject(page, `<p style="${cut}">${word}</p>`);
    expect(await rules(page, 'cut-text')).toEqual([expect.objectContaining({ detail: expect.stringContaining('no title or accessible name') })]);
    await undo();
    // The same box with its whole text in a title passes.
    const titled = await inject(page, `<p style="${cut}" title="${word}">${word}</p>`);
    expect(await rules(page, 'cut-text')).toEqual([]);
    await titled();
  });

  test('cut-text: a row wider than the column that clips it', async ({ page }) => {
    const undo = await inject(page, '<div style="width: 200px; overflow: hidden"><div style="display: flex; gap: 8px; width: 420px"><span>Repo name</span><span>2 changed, 1 untracked</span></div></div>');
    expect(await rules(page, 'cut-text')).toEqual([expect.objectContaining({ element: expect.stringContaining('2 changed'), detail: expect.stringContaining('cuts it off') })]);
    await undo();
    expect(await rules(page, 'cut-text')).toEqual([]);
  });

  test('cut-text: a row wider than its list item, running under what is beside it', async ({ page }) => {
    const undo = await inject(page, '<ul><li style="width: 200px"><div style="display: flex; gap: 8px; width: 420px"><span>Repo name</span><span>2 changed, 1 untracked</span></div></li></ul>');
    expect(await rules(page, 'cut-text')).toEqual([expect.objectContaining({ element: expect.stringContaining('2 changed'), detail: expect.stringContaining('over what is beside it') })]);
    await undo();
    expect(await rules(page, 'cut-text')).toEqual([]);
  });

  test('broken-word: a chip that breaks its state label mid-word, as the Repos chips did', async ({ page }) => {
    const good = (style: string) => `<span class="chip" style="${style}"><span class="chip-name">storefront-checkout</span><em>Working</em></span>`;
    // The old CSS: anywhere-wrapping in a narrow chip, so "Working" came out as "Workin / g".
    const old = '<span class="chip" style="width: 44px; overflow-wrap: anywhere"><span style="min-width: 0">storefront-checkout</span><em style="white-space: normal">Working</em></span>';
    const undo = await inject(page, old);
    expect(await rules(page, 'broken-word')).not.toHaveLength(0);
    await undo();
    // The chip as it is drawn now: the name gives way with an ellipsis and the state stays whole.
    const whole = await inject(page, good('width: 120px'));
    expect(await rules(page, 'broken-word')).toEqual([]);
    await whole();
  });

  test('never-cut: the orchestrator’s band cut as it was before the board, even with an ellipsis and a title', async ({ page }) => {
    const state = page.locator('#orchestrator-line .now-orch-state');
    const before = await state.evaluate((el: HTMLElement) => ({ style: el.getAttribute('style'), title: el.title, html: el.innerHTML }));
    // What the band showed for a failed Open: the error in place of its state, on one line cut with an
    // ellipsis, the whole text in its title. The general rule lets that pass; this one does not.
    const error = 'Could not open the orchestrator: Terminal.app did not answer within 20 s';
    await state.evaluate((el: HTMLElement, text) => {
      el.textContent = text;
      el.title = text;
      el.style.cssText = 'display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 120px';
    }, error);
    await settle(page);
    expect(await rules(page, 'cut-text'), 'the general rule lets an ellipsis with a title pass').toEqual([]);
    expect(await rules(page, 'never-cut')).toEqual([expect.objectContaining({ element: expect.stringContaining('Orchestrator: ') })]);
    await state.evaluate((el: HTMLElement, was) => {
      el.innerHTML = was.html;
      el.title = was.title;
      if (was.style === null) el.removeAttribute('style');
      else el.setAttribute('style', was.style);
    }, before);
    await settle(page);
    expect(await rules(page, 'never-cut')).toEqual([]);
  });

  test('outside: a button wider than its row', async ({ page }) => {
    const undo = await inject(page, '<ul><li style="width: 100px"><button type="button" style="white-space: nowrap">A label far too long for this row</button></li></ul>');
    expect(await rules(page, 'outside')).toEqual([expect.objectContaining({ element: expect.stringContaining('A label far too long') })]);
    await undo();
    expect(await rules(page, 'outside')).toEqual([]);
  });

  test('outside: a tab past the edge of a bar that scrolls sideways on its own is fine, one past a box that does not is not', async ({ page }) => {
    const tabs = (overflow: string) => `<div style="width: 200px; overflow-x: ${overflow}"><div style="display: flex; width: max-content"><button type="button" style="width: 150px">One</button><button type="button" style="width: 150px">Two</button><button type="button" style="width: 2000px">Far</button></div></div>`;
    const undo = await inject(page, tabs('auto'));
    expect(await rules(page, 'outside'), 'a bar that scrolls').toEqual([]);
    await undo();
    const again = await inject(page, tabs('visible'));
    expect((await rules(page, 'outside')).length, 'a bar that does not').toBeGreaterThan(0);
    await again();
  });

  test('bar-controls: six links in a fixed bar of five columns, as the phone tab bar was', async ({ page }) => {
    const labels = ['Repos', 'Inbox', 'Terminal', 'Activity', 'Health', 'Tasks'];
    const bar = (columns: number, width: number) =>
      `<nav aria-label="Injected bar" style="position: fixed; left: 0; bottom: 0; width: ${width}px; display: grid; grid-template-columns: repeat(${columns}, minmax(0, 1fr))">` +
      labels.map((l) => `<a href="#${l}" style="white-space: nowrap; display: block; text-align: center">${l}</a>`).join('') +
      '</nav>';
    // Narrowed bar: the sixth link wraps onto the next grid row, over nothing, but a bar made too narrow for
    // its labels has text wider than its box and, with negative margins as the old bar had, overlaps.
    const narrow = await inject(page, bar(6, 150));
    expect(await rules(page, 'bar-controls')).toEqual(expect.arrayContaining([expect.objectContaining({ detail: expect.stringContaining('wider than its box') })]));
    await narrow();
    const overlap = await inject(page, bar(6, 400).replace('<a href="#Inbox"', '<a style="margin-left: -40px" href="#Inbox"'));
    expect(await rules(page, 'bar-controls')).toEqual([expect.objectContaining({ detail: expect.stringContaining('overlaps') })]);
    await overlap();
    // The same bar with room for every label passes.
    const fine = await inject(page, bar(6, 600));
    expect(await rules(page, 'bar-controls')).toEqual([]);
    await fine();
  });

  test('empty-frame: a section with nothing but its heading', async ({ page }) => {
    const undo = await inject(page, '<section aria-label="Injected"><h3>Injected</h3></section>');
    expect(await rules(page, 'empty-frame')).toEqual([expect.objectContaining({ element: expect.stringContaining('Injected') })]);
    await undo();
    const said = await inject(page, '<section aria-label="Injected"><h3>Injected</h3><p>Nothing here yet.</p></section>');
    expect(await rules(page, 'empty-frame')).toEqual([]);
    await said();
  });

  test('empty-frame: the token chart with no days and no words, as it was before this branch', async ({ page }) => {
    await page.getByRole('navigation', { name: 'Views' }).getByRole('link', { name: /^Activity\b/ }).click();
    const tokens = page.getByRole('region', { name: 'Tokens per day' });
    await expect(tokens).toBeVisible();
    // What renderTokens drew for an empty list of days: nothing under the heading.
    await tokens.evaluate((region) => region.querySelector('h3')?.nextElementSibling?.replaceChildren());
    expect(await rules(page, 'empty-frame')).toEqual([expect.objectContaining({ element: expect.stringContaining('Tokens per day') })]);
  });

  test('axe: a button without a name and a field without a label', async ({ page }) => {
    const ids = (problems: Awaited<ReturnType<typeof axeProblems>>) => [...new Set(problems.map((p) => p.rule))].sort();
    expect(await axeProblems(page)).toEqual([]);
    const settings = page.getByRole('button', { name: 'Settings' });
    const filter = page.getByRole('searchbox', { name: 'Filter repos' });
    await settings.evaluate((b) => {
      b.removeAttribute('aria-label');
      b.replaceChildren();
    });
    // Its placeholder would still name it for axe; both go.
    await filter.evaluate((f) => {
      f.removeAttribute('aria-label');
      f.removeAttribute('placeholder');
    });
    expect(ids(await axeProblems(page))).toEqual(['button-name', 'label']);
  });

  test.describe('row counts', () => {
    // Expected to fail: the fixture says one more repo than the page was given, so the count is wrong.
    test.fail();
    test('a repo the page does not show', async ({ page }) => {
      const extra = structuredClone(data.state);
      extra.repos.push({ ...extra.repos[0]!, path: '/Users/ada/code/one-more', name: 'one-more', hidden: false, cloud: { git: false, npm: false } });
      await checkCounts(page, extra, 'board');
    });

    test('a task the page does not show', async ({ page }) => {
      const extra = structuredClone(data.state);
      extra.tasks.items.push({ ...extra.tasks.items.find((t) => t.state === 'next')!, id: 't999', title: 'One more task' });
      // On Repos: the orchestrator's line counts one more to do than it shows.
      await checkCounts(page, extra, 'board');
    });

    test('a row in a list the fixture says is empty', async ({ page }) => {
      // The page shows the typical MCP servers; the fixture says there are none. Counting 0 against 0
      // without asking the page, as the empty lists once did, would pass this.
      await openPage(page, { fixture: data, view: 'health' });
      await checkCounts(page, { ...structuredClone(data.state), mcp: [] }, 'health');
    });
  });

  test('the typical fixture has MCP servers, so the case above has rows to find', () => {
    expect(data.state.mcp?.length).toBeGreaterThan(0);
  });
});
