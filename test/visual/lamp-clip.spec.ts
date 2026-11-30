// No lamp is cut by a box that clips (overflow other than visible) on its way up the page (the small
// lamp before "4 working" in the Now strip lost its left side to the counts' overflow: hidden; the lamps
// of Running now in Activity lost theirs to a table that scrolled). Every visible lamp of every view, its
// ring band included, must lie inside the padding box of each clipping ancestor, at the widths the page
// shows, in both themes, lit and moving and with reduced motion. The band is --ring
// all round the lamp's box and is no part of its layout, so it is added here (the measure is test/e2e/lamp-clip-probe.ts).
// Every view is walked: the six of the rail, Roadmap, Agents, Team and the setup guide. Left out on purpose: the terminal
// view (a terminal, not a page of lamps) and the terminal tabs' own scrolling strip. The same walk, at three widths and
// shorter, is in test/e2e/lamps.spec.ts, which the mutation check runs and breaks on purpose. Its own spec:
//   npx playwright test test/visual/lamp-clip.spec.ts
import { expect, test } from '@playwright/test';
import { cutLamps } from '../e2e/lamp-clip-probe.ts';
import { fixture } from './fixtures.ts';
import { openPage, settle, VIEWS } from './harness.ts';

// 700 px: the width at which Running now's table was wider than its column and scrolled, a lamp cut at its edge.
const WIDTHS = [320, 700, 768, 1200, 1440, 1512] as const;

/** The desktop with the terminal dock dragged wide (app.js, DOCK_KEY): the middle panel keeps about 410 px, a narrow column. */
const WIDE_DOCK = { width: 800, folded: false, full: false };

/** Every view the page has, each reached by its address, as the navigation does. */
const ALL_VIEWS = [...VIEWS, 'roadmap', 'notes', 'agents', 'team', 'setup'] as const;

/**
 * The stress state (every lamp state, many sessions) with the orchestrator working, which lights the small lamp in
 * the row of counts, and with names as long as a person gives them (one without a break): a long name widens a table.
 */
function working() {
  const data = fixture('stress');
  for (const repo of data.state.repos) for (const s of repo.sessions) s.name = `${s.name ?? 'session'}-with-a-rather-long-name-that-keeps-going`;
  const orch = data.state.orchestrator.session!;
  data.state.orchestrator.session = { ...orch, status: 'busy', state: 'running', activity: 'busy' };
  return data;
}

for (const scheme of ['light', 'dark'] as const) {
  for (const motion of ['no-preference', 'reduce'] as const) {
    for (const width of [...WIDTHS, 'wide dock'] as const) {
      test(`no lamp is cut by a clipping ancestor in any view, ${width}${width === 'wide dock' ? '' : ' px'}, ${scheme}, motion ${motion}`, async ({ page }) => {
        await page.setViewportSize({ width: width === 'wide dock' ? 1440 : width, height: 900 });
        if (width === 'wide dock') {
          await page.addInitScript((dock) => {
            try {
              localStorage.setItem('bulbboard-dock', JSON.stringify(dock));
            } catch {}
          }, WIDE_DOCK);
        }
        await page.emulateMedia({ colorScheme: scheme, reducedMotion: motion });
        await openPage(page, { fixture: working(), view: 'board' });
        const out: string[] = [];
        let seen = 0;
        for (const view of ALL_VIEWS) {
          await page.evaluate((v) => (location.hash = `#/${v}`), view);
          await expect.poll(() => page.evaluate(() => document.querySelector('main .view:not([hidden])')?.id), { message: `the ${view} view to show` }).toBe(`view-${view === 'board' ? 'repos' : view}`);
          await settle(page);
          const cut = await page.evaluate(cutLamps);
          seen += cut.looked;
          out.push(...cut.found.map((f) => `${view}: ${f}`));
        }
        expect(seen, 'lamps were looked at').toBeGreaterThan(3 * ALL_VIEWS.length);
        expect([...new Set(out)], 'lamps cut by a clipping ancestor').toEqual([]);
      });
    }
  }
}
