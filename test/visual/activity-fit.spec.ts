// The Activity view fits its column at the widths of a phone: nothing in Plan usage, Tokens per day or Tokens
// per repo (or the lede above them) reaches past the column's edge, and no box in them scrolls sideways (a
// table that did cut its lamps and its text at the edge). Repos have long names, and one name has no break in
// it. (The lamps of every view are in test/visual/lamp-clip.spec.ts.) Its own spec:
//   npx playwright test test/visual/activity-fit.spec.ts
import { expect, test } from '@playwright/test';
import { fixture } from './fixtures.ts';
import { openPage } from './harness.ts';

function longNames() {
  const data = fixture('typical');
  const byRepo = data.state.tokensByRepo!;
  for (const r of byRepo.repos) r.name = `${r.name}-with-a-rather-long-name-that-keeps-going`;
  byRepo.repos[0]!.name = 'a'.repeat(70);
  return data;
}

for (const width of [320, 390, 700]) {
  test(`Activity fits its column at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await openPage(page, { fixture: longNames(), view: 'activity' });
    const found = await page.evaluate(() => {
      const view = document.querySelector('#view-activity')!;
      const edge = view.querySelector('.view-column')!.getBoundingClientRect().right;
      const out: string[] = [];
      const name = (el: Element) => `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : el.className ? `.${String(el.className).split(' ')[0]}` : ''} "${(el.textContent ?? '').slice(0, 30)}"`;
      if (document.documentElement.scrollWidth > innerWidth) out.push(`the page scrolls sideways (${document.documentElement.scrollWidth} > ${innerWidth})`);
      if (!view.querySelector('.repo-bars li')) out.push('no repo in Tokens per repo was looked at');
      for (const el of view.querySelectorAll<HTMLElement>('*')) {
        if (el.closest('thead')) continue; // read by a screen reader only
        const box = el.getBoundingClientRect();
        if (box.width > 0 && box.right > edge + 0.5) out.push(`${name(el)} ends ${Math.round(box.right - edge)} px past the column`);
        const css = getComputedStyle(el);
        if (css.overflowX !== 'visible' && el.scrollWidth > el.clientWidth + 1) out.push(`${name(el)} scrolls sideways (${el.scrollWidth} > ${el.clientWidth})`);
      }
      return [...new Set(out)];
    });
    expect(found).toEqual([]);
    // Breaking a long text must not cut it: the whole 70-letter name is in its card, and the lede is whole to its last sentence.
    await expect(page.locator('#tokens-repo').getByText('a'.repeat(70), { exact: true })).toHaveCount(1);
    await expect(page.locator('#activity-lede')).toHaveText(/^\d+ live sessions?: .* background sessions in use\./);
  });
}
