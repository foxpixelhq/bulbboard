// Every state (fixtures.ts: empty, one, typical, stress) at every width, in both themes: each view
// held to the layout rules and axe (rules.ts), its rows counted against the fixture, its empty view there
// exactly where the fixture leaves the view empty (check.ts), and a screenshot compared with the one in
// test/visual/__screenshots__ (per engine). One page load per state, width and theme; the views are opened
// from the views bar, as a person does. The empty state walks every view that has an empty view.

import { expect, test } from '@playwright/test';
import { STATES, fixture } from './fixtures.ts';
import { NO_MATRIX, VIEWS, type View, WIDTHS, type Width, openPage } from './harness.ts';
import { checkCounts, checkRules, checkScreenshot, keptScreenshot, showView } from './check.ts';

const SCHEMES = ['light', 'dark'] as const;

/**
 * The views at a width: on a phone the terminals are a view of their own, opened first. A terminal made
 * while its view is hidden is fitted when the view opens, and where xterm's view then stands depends on
 * when the screen arrives; made in view, it is drawn the same every time. Agents last: its screenshots
 * are agents.spec.ts's, here it is held to the rules, axe and its rows in every state, and its empty view is
 * kept here as every other view's is.
 */
const viewsAt = (width: Width): View[] => (width === 'phone' ? ['terminal', ...VIEWS, 'agents'] : [...VIEWS, 'agents']);

/** The views of the empty state: every one, so each empty view is walked (public/empty.js), Agents still last. */
const emptyViewsAt = (width: Width): View[] => [...viewsAt(width).slice(0, -1), 'roadmap', 'notes', 'team', 'agents'];

for (const name of STATES) {
  test.describe(`${name} state`, () => {
    const data = fixture(name);
    for (const width of Object.keys(WIDTHS) as Width[]) {
      for (const scheme of SCHEMES) {
        test(`${width} (${WIDTHS[width].width} px), ${scheme}`, async ({ page }, info) => {
          // Hundreds of rows: axe and the rules read every one of them, in every view.
          if (name === 'stress') test.setTimeout(240_000);
          await page.setViewportSize(WIDTHS[width]);
          await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'no-preference' });
          const views = name === 'empty' ? emptyViewsAt(width) : viewsAt(width);
          await openPage(page, { fixture: data, view: views[0] });
          for (const view of views) {
            await test.step(view, async () => {
              await showView(page, view);
              await checkRules(page, { state: name, view, width });
              await checkCounts(page, data.state, view, data.extras.agents ?? NO_MATRIX);
              // The repo keeps some of them (keptScreenshot); a stress page is seen by its first screen.
              const kept = view === 'agents' && name !== 'empty' ? null : keptScreenshot(info.project.name, name, width, scheme);
              await checkScreenshot(page, info, `${name}-${view}-${width}-${scheme}`, kept, { stress: name === 'stress' });
            });
          }
        });
      }
    }
  });
}

test.describe('reduced motion', () => {
  const data = fixture('typical');
  for (const width of ['phone', 'desktop'] as const) {
    test(`typical state, ${width}, nothing moves`, async ({ page }, info) => {
      await page.setViewportSize(WIDTHS[width]);
      await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
      await openPage(page, { fixture: data, view: viewsAt(width)[0] });
      for (const view of viewsAt(width)) {
        await test.step(view, async () => {
          await showView(page, view);
          // Animations, not transitions: a transition runs once, in answer to a change (xterm fades its scrollbar).
          const running = await page.evaluate(() =>
            document
              .getAnimations()
              .filter((a) => a.playState === 'running' && !(a instanceof CSSTransition))
              .map((a) => `${(a as CSSAnimation).animationName ?? 'animation'} on ${(a.effect as KeyframeEffect | null)?.target?.className ?? '?'}`),
          );
          expect.soft(running, `${view}: animations running with reduced motion`).toEqual([]);
          await checkScreenshot(page, info, `reduced-motion-${view}-${width}`, null);
        });
      }
    });
  }
});
