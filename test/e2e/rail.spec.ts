// The navigation by width, on the demo build (was rail-page.test.ts, 27 tests): the rail from 1200 px (the brand, the Jump
// field that opens the palette, the orchestrator, the sections as links, the plan, the workers, Keep awake and Settings),
// the toolbar's tabs from 760 to 1199 px, the phone's bottom bar (Now, Tasks, Inbox, Terminal, More); Board renamed Repos
// (#/board still opens it); the keys in the rail's order; the terminal dock folded to a strip of its tabs' lamps (⌘J) and
// widened until the middle panel gives way; what Now says when Claude Code cannot be started. Each test is one flow of a
// person at one width. State the test makes (states.ts) is served in place of the demo's own.
import { demoState } from '../../src/demo.ts';
import { MAC_USER_AGENT, demoTest as test, expect } from './fixtures.ts';
import {
  assertBottomBar, assertCallState, assertCallsOnlyInInbox, assertCannotStart, assertCannotStartWraps, assertDock, assertDockWidth, assertFoldedStrip, assertHandle, assertHiddenByDrag, assertInboxCountBelow,
  assertInboxCountOnRail, assertJumpIsAButton, assertMiddle, assertMiddleWidth, assertMoreMenu, assertNoDockHint, assertNoRenameNote, assertPhoneIgnoresDock, assertRailCurrent, assertRailFoot, assertRailLinks,
  assertRailOrchestrator, assertRailStandsDownTheLeft, assertRailStateWhole, assertRepos, assertSectionKeys, assertTabSelected, assertTasksLayout, assertTasksNothingCut, assertTerminalShown, assertToolbarTabs,
  clickDockHandle, clickRailView, closePalette, dockStored, dragDock, edge, followAwakeToHealth, openAwakeThenHealth, openPage, openWithStorage, pressDockLamp, pressFoldKey, pressJump, pressMore, pressOnDockHandle,
  pressRailOrchestrator, releaseDock, reloadPage, savedDock, takeCallsAway,
} from './global.ts';
import { MIN, HOUR, calm, railOrchestrator, twoTerminals } from './states.ts';

// The page names its palette key ⌘K on a Mac (public/app.js PALETTE_KEY); these are the keys of the Mac app's people.
test.use({ userAgent: MAC_USER_AGENT });

test.describe('at 1440 px, the rail', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('stands down the left with the brand, Jump, the orchestrator, every section as a link, the plan, the workers, Keep awake and Settings, each section opens with its key, and the old #/board opens Repos with #/repos in the address, nothing said of the old name, and Calls for you on the Inbox only', async ({ app }) => {
    // Two tests' journeys in one (merged within this spec): two tests' time.
    test.setTimeout(test.info().timeout * 2);
    app.demo.useState(railOrchestrator());
    await openPage(app);
    await assertRailStandsDownTheLeft(app, 900);

    // Jump is a real button with ⌘K beside it, that opens the palette.
    await assertJumpIsAButton(app);
    await pressJump(app);
    await closePalette(app);

    // The orchestrator: its lamp, its state, its model and effort on a line of their own; it opens its terminal.
    await assertRailOrchestrator(app, { lamp: 'busy', state: 'Working', facts: 'Opus 5.5 · high' });
    await pressRailOrchestrator(app);
    await expect.poll(() => app.demo.sent('orchestrator.open')).toHaveLength(1);

    // The sections from the registry as links, in order, the one shown marked; a click moves the mark.
    await assertRailLinks(app, 'repos');
    await clickRailView(app, 'tasks');
    await assertRailCurrent(app, 'tasks');
    await assertRailFoot(app);

    // The keys stay as they were, 1 to 6, and Decisions takes 7 and Roadmap 8, as each link says.
    await assertSectionKeys(app);

    // At the plan limit the orchestrator's state is said whole on a line of its own, with the model and effort below it.
    app.demo.useState(
      railOrchestrator({ activity: 'limited', status: 'limited', limit: { text: "You've hit your 5-hour limit", window: 'five_hour', resetsAt: Date.now() + 2 * HOUR, at: Date.now() - MIN } }),
    );
    await reloadPage(app);
    await assertRailOrchestrator(app, { lamp: 'quiet', state: /^At the plan limit, resets /, facts: 'Opus 5.5 · high' });
    await assertRailStateWhole(app);

    // The old name's address opens Repos, with #/repos in the address and no note about the rename.
    app.demo.useState(calm());
    await app.page.goto('about:blank');
    await openPage(app, 'board');
    await assertRepos(app);
    await assertNoRenameNote(app);
    app.demo.useState(demoState(Date.now()));
    await reloadPage(app);
    await assertCallsOnlyInInbox(app);
  });

  test('folds the dock to a strip of its tabs’ lamps on ⌘J, remembers the fold after a reload, opens a tab from its lamp, and opens again on ⌘J', async ({ app }) => {
    app.demo.useState(twoTerminals());
    await openPage(app);
    await assertTerminalShown(app);
    await assertDock(app, 'open');
    await pressFoldKey(app);
    await assertDock(app, 'folded');
    await assertFoldedStrip(app);
    await reloadPage(app);
    await assertDock(app, 'folded'); // still folded
    await pressDockLamp(app, 'demo-second');
    await assertDock(app, 'open');
    await assertTabSelected(app, 'demo-second');
    await pressFoldKey(app);
    await assertDock(app, 'folded');
    await pressFoldKey(app);
    await assertDock(app, 'open');
    await assertTerminalShown(app);
  });

  test('gives the Tasks board its phone layout when the dock leaves the middle panel narrow, snaps the dock closed over the middle panel on a drag past 360 px and says so while the button is down, and keeps what a release above the threshold left', async ({ app }) => {
    app.demo.useState(calm());
    // The dock leaves the middle panel 824 px, then 424: the board is a desktop's, then a phone's; no word cut, no sideways scroll.
    await openWithStorage(app, 'tasks', dockStored(false, 400));
    await assertMiddleWidth(app, 824);
    await assertTasksLayout(app, 3, false);
    await openWithStorage(app, 'tasks', dockStored(false, 800));
    await assertMiddleWidth(app, 424);
    await assertTasksLayout(app, 1, true);
    await assertTasksNothingCut(app);

    // A drag: above the threshold the middle panel stays at the width the drag left it; past it the dock reaches the rail and says what a release does; back above it before the release, open again.
    await openWithStorage(app, 'repos', dockStored(false, 500));
    await assertMiddle(app, 'shown');
    await dragDock(app, edge(600), edge(864));
    await assertMiddle(app, 'shown');
    await assertNoDockHint(app);
    await assertMiddleWidth(app, 360);
    await dragDock(app, edge(100)); // narrower than the dock's least: it stops there
    await assertDockWidth(app, 380);
    await dragDock(app, edge(900));
    await assertHiddenByDrag(app);
    await dragDock(app, edge(700));
    await assertMiddle(app, 'shown');
    await assertNoDockHint(app);
    await dragDock(app, edge(1000));
    await releaseDock(app, edge(1000));
    await assertMiddle(app, 'hidden');
    await assertNoDockHint(app); // the hint goes with the button
    await expect(app.page.locator('body')).not.toHaveClass(/resizing/);
    // Kept like the width: the last width that left the middle panel open, and that it is hidden; also after a reload.
    const kept = await savedDock(app);
    expect(kept.full).toBe(true);
    expect(kept.width >= 380 && kept.width <= 864, `the last open width is kept (${kept.width})`).toBe(true);
    await reloadPage(app);
    await assertMiddle(app, 'hidden');

    // Released above the threshold, the dock is the width of the drag and the middle panel stays open.
    await openWithStorage(app, 'repos', dockStored(false, 500));
    await dragDock(app, edge(650));
    await releaseDock(app, edge(650));
    await assertMiddle(app, 'shown');
    await assertDockWidth(app, 650);
    expect(await savedDock(app)).toEqual({ width: 650, folded: false, full: false });
  });

  test('opens the middle panel again from any link of the rail, from a click on the handle and from the arrow keys, at the last width that left it open, and keeps the Inbox’s count on the rail meanwhile', async ({ app }) => {
    // Eight loads of the page in one journey (each openWithStorage loads it twice): more than a short test's 30 s on a busy Mac.
    test.setTimeout(test.info().timeout * 3);
    app.demo.useState(demoState(Date.now()));
    // From any link of the rail, also the section already shown (the address does not change, the click is what reopens).
    await openWithStorage(app, 'repos', dockStored(true, 640));
    await assertMiddle(app, 'hidden');
    // The Inbox's number is on the rail while the panel is hidden, and follows the state.
    const before = await assertInboxCountOnRail(app);
    await takeCallsAway(app);
    await assertInboxCountBelow(app, before);
    await assertMiddle(app, 'hidden');
    await clickRailView(app, 'inbox');
    await assertMiddle(app, 'shown');
    await assertDockWidth(app, 640);
    expect((await savedDock(app)).full).toBe(false);
    await openWithStorage(app, 'repos', dockStored(true, 640));
    await app.page.locator('#views a[data-view="repos"]').click();
    await assertMiddle(app, 'shown');
    // And the handle: a click on it, with no drag.
    await openWithStorage(app, 'repos', dockStored(true, 640));
    await clickDockHandle(app);
    await assertMiddle(app, 'shown');
    await assertDockWidth(app, 640);

    // The arrow keys reach the hidden state, say so, and come back out the same way.
    await openWithStorage(app, 'repos', dockStored(false, 800));
    await assertHandle(app, 800);
    await pressOnDockHandle(app, 'ArrowLeft', 2);
    await assertMiddle(app, 'shown');
    await assertHandle(app, 864); // 800 and two steps of 32: the widest that leaves 360 px
    await pressMore(app, 'ArrowLeft');
    await assertMiddle(app, 'hidden');
    await assertHandle(app, 1224, '1224 pixels, the middle panel is hidden');
    await expect(app.page.locator('.views-area')).toBeHidden();
    expect((await savedDock(app)).full, 'kept').toBe(true);
    await pressMore(app, 'ArrowLeft');
    await assertMiddle(app, 'hidden'); // wider has nowhere to go
    await pressMore(app, 'ArrowRight');
    await assertMiddle(app, 'shown');
    await assertHandle(app, 864); // back at the last width that left it open
    expect(await savedDock(app)).toEqual({ width: 864, folded: false, full: false });
  });

  test('leaves the middle panel hidden for what is no section (Settings, Jump, Keep awake) and shows it again for what is one (Keep awake’s link to Health)', async ({ app }) => {
    app.demo.useState(calm());
    await openWithStorage(app, 'repos', dockStored(true, 640));
    await assertMiddle(app, 'hidden');
    // Settings is a dialog over the page, not a section: it does not need the middle panel.
    await app.page.getByRole('button', { name: 'Settings', exact: true }).click();
    await expect(app.page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
    await assertMiddle(app, 'hidden');
    await app.page.keyboard.press('Escape');
    await expect(app.page.getByRole('dialog', { name: 'Settings' })).toBeHidden();
    // Jump opens the palette, a dialog too.
    await pressJump(app);
    await assertMiddle(app, 'hidden');
    await closePalette(app);
    // Keep awake opens its own dialog; its link to Health does show a section, and the middle panel comes back with it.
    await openAwakeThenHealth(app);
    await assertMiddle(app, 'hidden');
    await followAwakeToHealth(app);
    await expect(app.page.locator('body')).toHaveAttribute('data-view', 'health');
    await assertMiddle(app, 'shown');
    await assertDockWidth(app, 640);
  });
});

test.describe('at 390 px, the bottom bar', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test('is Now, Tasks, Inbox, Terminal and More, each at least 44 px; More opens the other sections and closes on Escape and on a choice; the dock’s memory leaves the middle panel a view', async ({ app }) => {
    app.demo.useState(calm());
    await openPage(app);
    await assertBottomBar(app, 844);
    await assertMoreMenu(app);
    // Whatever the dock remembered, the phone keeps the middle panel as a view.
    await openWithStorage(app, 'repos', dockStored(true, 640));
    await assertPhoneIgnoresDock(app);
    await app.page.locator('#tabbar a[data-view="inbox"]').click();
    await expect(app.page.locator('body')).toHaveAttribute('data-view', 'inbox');
    expect((await savedDock(app)).full).toBe(true);
    // Even opened on the terminal (the dock open on a phone), the middle panel is not hidden by what the dock remembered.
    await openWithStorage(app, 'terminal', dockStored(true, 640));
    await assertMiddle(app, 'shown');
  });
});

test.describe('Now, when Claude Code cannot be started', () => {
  const ERROR = 'Claude Code cannot be started: spawn claude ENOENT. It may be updating itself; Bulbboard tries again by itself.';
  const LONG = 'Claude Code cannot be started: spawn /Users/ada/.local/share/claude/versions/2.1.0/claude ENOENT. It may be updating itself; Bulbboard tries again by itself.';

  test('says so where the call goes, instead of No calls for you, whole on wrapped lines at 1440 px and on a phone, still shows a call first, and says No calls for you once Claude Code starts; at 1000 px the toolbar keeps today’s tabs, from the same registry, and leaves out what only the rail has', async ({ app }) => {
    // Two tests' journeys in one (merged within this spec): two tests' time.
    test.setTimeout(test.info().timeout * 2);
    const broken = (error: string) => {
      const state = calm();
      state.sources.sessions.error = error;
      return state;
    };
    app.demo.useState(broken(ERROR));
    await app.page.setViewportSize({ width: 1440, height: 900 });
    await openPage(app);
    await assertCannotStart(app, 'Claude Code cannot be started: spawn claude ENOENT, retrying');

    // Never cut with an ellipsis: on wrapped lines, the whole error in its title, and the card holds it.
    app.demo.useState(broken(LONG));
    for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
      await app.page.setViewportSize(size);
      await reloadPage(app);
      await assertCannotStartWraps(app, size.width);
    }
    await app.page.setViewportSize({ width: 1440, height: 900 });

    // A call comes first; once Claude Code starts, No calls for you.
    const withCall = demoState(Date.now());
    withCall.sources.sessions.error = ERROR;
    app.demo.useState(withCall);
    await reloadPage(app);
    await assertCallState(app, 'call');
    app.demo.useState(calm());
    await reloadPage(app);
    await assertCallState(app, 'calm');
    await expect(app.page.locator('#now-call')).toContainText(/No calls for you/);

    // At 1000 px the rail gives way to the toolbar: today's tabs from the same registry, nothing only the rail has.
    await app.page.setViewportSize({ width: 1000, height: 800 });
    await reloadPage(app);
    await assertToolbarTabs(app);
  });
});

test.describe('the first screen of a view, the dots and the Settings button', () => {
  for (const [width, height] of [[1440, 900], [390, 844]] as const) {
    test(`at ${width} px the board of lamps is Repos' own and folds to one row elsewhere that opens it; each dot says what it means; Settings has a line icon, not the ⚙ glyph`, async ({ app }) => {
      await app.page.setViewportSize({ width, height });
      app.demo.useState(demoState(Date.now()));
      const board = app.page.locator('#board');
      const toggle = app.page.locator('#overview-toggle');
      const boardHeight = async () => (await board.boundingBox())?.height ?? 0;

      // Repos: the whole board, no row to fold it.
      await openPage(app, 'repos');
      await expect(board.locator('.rail').first()).toBeVisible();
      await expect(toggle).toBeHidden();
      const full = await boardHeight();
      expect(full, 'the board of the demo takes room').toBeGreaterThan(150);

      // Every other view: one row of the repo count; it opens the board and folds it again; Repos shows it whole again.
      for (const view of ['tasks', 'health', 'activity']) {
        await openPage(app, view);
        await expect(board, `${view}: the board is folded`).toBeHidden();
        await expect(toggle, `${view}: one row says how many repos`).toHaveText(/^\d+ repos at a glance$/);
        await expect(toggle).toHaveAttribute('aria-expanded', 'false');
        expect((await toggle.boundingBox())!.height, `${view}: the row is one line`).toBeLessThan(60);
      }
      await toggle.click();
      await expect(toggle).toHaveAttribute('aria-expanded', 'true');
      await expect(board.locator('.rail').first()).toBeVisible();
      await toggle.click();
      await expect(board).toBeHidden();
      await app.page.goto(app.url('repos'));
      await expect(board.locator('.rail').first()).toBeVisible();
      await expect(toggle).toBeHidden();

      // The dots: a lit one has words on hover (title), the link's name says it, and a dark one has none.
      const lit = await app.page.locator('[data-dot]').evaluateAll((dots) =>
        dots.map((d) => ({ dot: (d as HTMLElement).dataset.dot, tone: (d as HTMLElement).dataset.tone, title: (d as HTMLElement).title, shown: d.checkVisibility() })).filter((d) => d.shown),
      );
      expect(lit.length, 'the demo lights at least one dot').toBeGreaterThan(0);
      for (const d of lit) expect(d.title, `the ${d.dot} dot (${d.tone}) says what it means`).toMatch(/\S/);
      // And as an accessible name, not only a tooltip: a picture named the same, which a screen reader reads.
      const named = await app.page.locator('[data-dot]:not([data-tone=""]):not([data-dot="more"])').evaluateAll((dots) =>
        dots.filter((d) => d.checkVisibility()).map((d) => [d.getAttribute('role'), d.getAttribute('aria-label'), (d as HTMLElement).title, d.getAttribute('aria-hidden')]),
      );
      expect(named.length).toBeGreaterThan(0);
      for (const [role, label, title, hidden] of named) expect([role, label === title && label !== '', hidden]).toEqual(['img', true, null]);
      // More's dot (the phone's bar) is inside the button, so the button is described by it and keeps its name "More".
      const more = app.page.getByRole('button', { name: 'More', exact: true });
      if (await more.isVisible()) {
        const described = await more.evaluate((b) => document.getElementById(b.getAttribute('aria-describedby') ?? '')?.textContent ?? '');
        expect(described === (await app.page.locator('[data-dot="more"]').evaluate((d) => (d as HTMLElement).title)), 'More is described by what its dot means').toBe(true);
      }
      const dark = await app.page.locator('[data-dot][data-tone=""]').evaluateAll((dots) => dots.map((d) => (d as HTMLElement).title));
      for (const title of dark) expect(title, 'a dot that is not lit says nothing').toBe('');
      const activity = app.page.locator('#views [data-view="activity"], #tabbar [data-view="activity"]').first();
      const words = await app.page.locator('.view-dot[data-dot="activity"]').first().evaluate((d) => (d as HTMLElement).title);
      if (words) await expect(activity).toHaveAttribute('title', new RegExp(`· ${words}$`));

      // Settings: a line icon of the page's set (an svg with a stroke, no glyph from a pseudo-element).
      const icon = app.page.locator('#open-settings .settings-icon');
      await expect(icon).toBeVisible();
      expect(await icon.evaluate((svg) => [svg.tagName.toLowerCase(), getComputedStyle(svg).fill, getComputedStyle(svg).strokeWidth])).toEqual(['svg', 'none', '1.8px']);
      expect(await app.page.locator('#open-settings').evaluate((b) => getComputedStyle(b, '::before').content), 'no ⚙ glyph').not.toContain('⚙');
    });
  }
});
