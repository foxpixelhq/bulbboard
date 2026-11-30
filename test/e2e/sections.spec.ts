// The section registry on the page (was test/sections-page.test.ts, 4 tests): the page's own sections come from
// it, and a section another script registers while the page runs gets a link in the rail and the phone's bar,
// an address of its own (#/extras), its key, its count and a place that draws from the state; taken out
// again, all of that goes. On the demo build: nothing here asks a server.
import { demoTest as test, expect } from './fixtures.ts';
import {
  assertBarLinks, assertCurrentInRail, assertRegistry, assertShownViews, clickRailLink, openPage, pressSectionKey, registerBroken, registerExtras, removeExtras,
} from './global.ts';

const OWN = ['repos', 'tasks', 'roadmap', 'decisions', 'inbox', 'notes', 'activity', 'health', 'team', 'agents'];

test.describe('sections on the page', () => {
  test('draws the page’s own sections from the registry, then shows, routes to and takes out one registered while it runs; opens one asked for in the address as soon as it registers; and keeps drawing when a registered section fails to draw', async ({ app }) => {
    // Three tests' journeys in one (merged within this spec): three tests' time.
    test.setTimeout(test.info().timeout * 3);
    const view = app.page.locator('#view-extras');
    await openPage(app, 'inbox');
    await assertRegistry(app, ['repos:1', 'tasks:2', 'roadmap:8', 'decisions:7', 'inbox:3', 'notes:9', 'activity:4', 'health:5', 'team:null', 'agents:6']);
    await assertBarLinks(app, 'views', OWN);
    await assertShownViews(app, ['view-inbox']);
    await assertCurrentInRail(app, 'inbox');

    await clickRailLink(app, 'repos');
    await expect(app.page.locator('#repo-list > li').first()).toBeVisible();
    await registerExtras(app);
    await assertBarLinks(app, 'views', [...OWN, 'extras']);
    await assertBarLinks(app, 'tabbar', ['repos', 'tasks', 'inbox', 'terminal', 'roadmap', 'decisions', 'notes', 'activity', 'health', 'team', 'agents', 'extras']);
    const count = app.page.locator('#views [data-count="extras"]');
    await expect(count).toHaveText(/^[1-9]\d*$/);
    const n = await count.innerText();
    await expect(app.page.locator('#views a[data-view="extras"]')).toHaveAttribute('aria-label', `Extras, ${n} repos`);
    await assertShownViews(app, ['view-repos']); // registering it does not move you

    await clickRailLink(app, 'extras');
    await expect(app.page).toHaveURL(/#\/extras$/);
    await assertShownViews(app, ['view-extras']);
    await expect(view).toHaveAttribute('aria-labelledby', 'extras-title');
    await expect(app.page.locator('#extras-title')).toHaveText('Extras');
    await expect(view).toHaveAttribute('data-module', 'extras-matrix');
    await expect(view.locator('.section-body')).toHaveText(`Extras for ${n} repos`);
    await assertCurrentInRail(app, 'extras');

    await pressSectionKey(app, '1');
    await expect(app.page).toHaveURL(/#\/repos$/);
    await pressSectionKey(app, 'x');
    await expect(app.page).toHaveURL(/#\/extras$/);
    await assertShownViews(app, ['view-extras']);

    await removeExtras(app);
    await expect(view).toHaveCount(0);
    await assertBarLinks(app, 'views', OWN);
    await assertShownViews(app, ['view-repos']);

    // Asked for in the address before it registers: Repos until then, the section as soon as it does, Repos once it is out.
    await app.page.goto('about:blank');
    await openPage(app, 'extras');
    await assertShownViews(app, ['view-repos']);
    await registerExtras(app);
    await expect(app.page.locator('#view-extras')).toBeVisible();
    await assertShownViews(app, ['view-extras']);
    await removeExtras(app);
    await expect(app.page.locator('#view-extras')).toHaveCount(0);
    await assertBarLinks(app, 'views', OWN);
    await assertShownViews(app, ['view-repos']);

    // A registered section that fails to draw says so in its place, and the rest of the page draws on.
    await registerBroken(app);
    await expect(app.page.locator('#view-broken .section-body')).toHaveText('Broken could not draw: no data');
    await expect(app.page.locator('#palette-toast'), 'no page-wide alarm: no toast').toBeHidden();
    await expect(app.page.locator('#version-chip'), 'no rose lamp').not.toHaveAttribute('data-kind', 'failed');
    await expect(app.page.locator('#repo-list > li').first(), 'Repos is still drawn').toBeVisible();
  });
});
