// WCAG 1.4.11 for the page's selection marks, from the colours the browser computes (as the lamps'
// contrast test does), in both themes: the current-view mark, the selected queue item and the focus line
// of the dock handle must each reach 3:1 against what is behind them. Gold on light paper was 1.2:1 and
// the handle's mauve on the terminal 2.67:1. Its own spec:
//   npx playwright test test/visual/mark-contrast.spec.ts
import { type Page, expect, test } from '@playwright/test';
import { fixture } from './fixtures.ts';
import { WIDTHS, openPage, settle } from './harness.ts';
import { type Rgba, over, parseColor, parseLayers, parseShadows, ratio } from '../lamp-contrast.ts';

const MINIMUM = 3;

interface Facts {
  /** What the mark is drawn with, as computed: a box-shadow or a gradient. */
  mark: string;
  /** The backgrounds it can sit on: the element's own, then each ancestor's, nearest first. */
  behind: string[];
}

/** Computed facts for the three marks, in the theme the page is in now. */
async function facts(page: Page): Promise<Record<'view' | 'queue' | 'handle', Facts>> {
  return page.evaluate(() => {
    const chain = (el: Element) => {
      const list: string[] = [];
      for (let node: Element | null = el; node; node = node.parentElement) list.push(getComputedStyle(node).backgroundColor);
      return list;
    };
    const view = document.querySelector('.views a[aria-current="page"], .tabbar a[aria-current="page"]');
    if (!view) throw new Error('no current view in the nav');
    // A selected queue item: the real class in a real region, since the queue is empty in this fixture.
    const region = document.querySelector('main') ?? document.body;
    const item = document.createElement('div');
    item.className = 'queue-item';
    item.setAttribute('aria-current', 'true');
    item.textContent = 'probe';
    region.append(item);
    const handle = document.getElementById('dock-handle')!;
    handle.focus();
    const out = {
      view: { mark: getComputedStyle(view).boxShadow, behind: chain(view) },
      queue: { mark: getComputedStyle(item).boxShadow, behind: chain(item) },
      handle: { mark: getComputedStyle(handle).backgroundImage, behind: chain(handle) },
    };
    item.remove();
    return out;
  });
}

/** The opaque colour under a list of backgrounds, nearest first: the first opaque one, with translucent ones laid over it. */
function surface(behind: string[]): Rgba {
  const colours = behind.map(parseColor);
  const base = colours.findIndex((c) => c[3] === 1);
  let result: Rgba = base === -1 ? [255, 255, 255, 1] : colours[base]!;
  for (let i = (base === -1 ? colours.length : base) - 1; i >= 0; i--) result = over(colours[i]!, result);
  return result;
}

/** The colour of the mark: the first visible shadow, or gradient stop. */
function markColour(mark: string): Rgba {
  const colour = mark.includes('gradient')
    ? parseLayers(mark).flatMap((l) => l.stops).map((s) => s.color).find((c) => c[3] > 0)
    : parseShadows(mark).map((s) => s.color).find((c) => c[3] > 0);
  if (!colour) throw new Error(`no colour in ${mark}`);
  return colour;
}

for (const scheme of ['light', 'dark'] as const) {
  test(`selection marks reach 3:1 in the ${scheme} theme`, async ({ page }) => {
    await page.setViewportSize(WIDTHS.desktop);
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await openPage(page, { fixture: fixture('typical') });
    await settle(page);
    const got = await facts(page);
    // The handle is drawn over the terminal's dark background, whatever the theme.
    const terminal = await page.evaluate(() => {
      const probe = document.createElement('div');
      probe.style.background = 'var(--terminal-bg)';
      document.body.append(probe);
      const colour = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return colour;
    });
    const low: string[] = [];
    for (const [name, f] of Object.entries(got)) {
      const behind = name === 'handle' ? parseColor(terminal) : surface(f.behind);
      const r = ratio(markColour(f.mark), behind);
      if (r < MINIMUM) low.push(`${name}: ${r.toFixed(2)}:1`);
    }
    expect(low, `marks under ${MINIMUM}:1 in ${scheme}`).toEqual([]);
  });
}

// The Tasks view's left stripe on a task in progress is the palette gold (the New task button's colour), by
// Ada's decision. It is not the only cue (the column heading says In progress), so the 3:1
// non-text rule does not bind it and the gold is not darkened; here it must differ from the quiet lamp's ring.
for (const scheme of ['light', 'dark'] as const) {
  test(`the In progress stripe is the palette gold in the ${scheme} theme and differs from the quiet lamp's ring`, async ({ page }) => {
    await page.setViewportSize(WIDTHS.desktop);
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await openPage(page, { fixture: fixture('typical'), view: 'tasks' });
    await settle(page);
    const got = await page.evaluate(() => {
      const row = document.querySelector('.task-column[data-column="in-progress"] .task:not([data-state="waiting-for-you"])');
      if (!row) throw new Error('no In progress row');
      const waiting = document.querySelector('.task-column[data-column="in-progress"] .task[data-state="waiting-for-you"]');
      const idle = document.createElement('div');
      idle.style.color = 'var(--lamp-off-ring)';
      document.body.append(idle);
      const idleRing = getComputedStyle(idle).color;
      idle.style.color = 'var(--gold)';
      const gold = getComputedStyle(idle).color;
      idle.style.color = 'var(--lamp-call-ring)';
      const red = getComputedStyle(idle).color;
      idle.remove();
      return { red, waiting: waiting ? getComputedStyle(waiting).borderLeftColor : null, stripe: getComputedStyle(row).borderLeftColor, width: getComputedStyle(row).borderLeftWidth, right: getComputedStyle(row).borderRightWidth, gold, idleRing };
    });
    expect(got.width).toBe('3px');
    expect(got.right).toBe('1px');
    expect(got.stripe).toBe(got.gold);
    expect(got.stripe).not.toBe(got.idleRing);
    expect(got.waiting, 'a task waiting for you keeps its red edge').toBe(got.red);
  });
}
