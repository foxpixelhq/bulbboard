// The exchange lamp on the page, on the demo build (was exchange-lamp-page.test.ts, 39 tests): no full-width bar is left,
// the version chip is a lamp with a count and a word, it opens a non-modal panel with the buttons (focus, Esc, a sheet on a
// phone), what is about Bulbboard itself stays out of Calls for you, results are toasts, a page error is a rose lamp with a
// toast that stays, a release marked security lights the lamp rose. The pure rules are in test/exchange-lamp.test.ts.
// The update actions (updates.restart, updates.rebuildApp, updates.check) change the machine, so a page test never sends
// one to a server: the demo answers them in the page, and the test says what the page did with the answer. Refresh is the
// one action here a server records without changing anything but its own readings, and runs on the real server (last test).
// The chip's size at every width and the panel's place (beside the lamp, a sheet over the bottom bar) are drawn by the
// WebKit of the Mac app as well: the two tests that check them are tagged @webkit (CI runs them in WebKit).
import { demoTest as test, expect, serverTest } from './fixtures.ts';
import {
  assertChip, assertChipKind, assertChipName, assertChipOnAPhone, assertChipTargets, assertChipText, assertChipTextDisplay, assertCheckNow, assertHealthSays, assertLinksLine, assertLinkInPaletteInk, assertNoBars,
  assertNoToast, assertPanelNotText, assertPanelOpensNonModal, assertPanelPlace, assertPanelShut, assertPanelStillOpen, assertPanelText, assertRowButton, assertRowHasNoButton, assertRowLink, assertRows, assertRowSays,
  assertRowText, assertRowTone, assertSettingsUpdateButtons, assertToast, assertToastShown, assertToastText, assertToastWidth, assertUpdateWindowClosedFocusOnLamp, assertUpdateWindowOpen, closeUpdateWindow,
  inboxFacts, makePageUnableToDraw, nowTop, openExchange, openFresh, openSettingsModal, pressChip, pressElsewhere, pressPanelButton, pressPanelLink, pressRefresh, pressRowButton, pressToastButton, pressToastClose,
  restartServerUnderPage, sentActions, showToastAsPage, skew, toastNow, versionCalls, openPage,
} from './global.ts';
import { stateOf } from './server.ts';
import { DISK, LAW_OFF, RELEASE, REGISTRY_URL, RUNNING, SECURITY, SINCE, fromRegistry, quietExchange, trouble, withRelease } from './states.ts';

const DESKTOP = { width: 1000, height: 800 };
const PHONE = { width: 390, height: 844 };
// The time the panel prints for "since": the page's own clock and zone.
const CLOCK = new Date(SINCE).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

test.use({ viewport: DESKTOP });

test('leaves no full-width bar on a desktop or a phone, with everything wrong at once, keeps the Now strip first and still on every view, and counts only your work as calls: newer files and a setting to apply are not calls', async ({ app }) => {
  // 16 loads of the page in one journey (2 widths × 4 views × 2 states), then 2 more: far more than the 30 s of one short test.
  test.setTimeout(test.info().timeout * 4);
  for (const size of [DESKTOP, PHONE]) {
    await app.page.setViewportSize(size);
    for (const route of ['repos', 'tasks', 'inbox', 'health']) {
      app.demo.useState(quietExchange());
      await openFresh(app, route);
      const quiet = await nowTop(app);
      app.demo.useState(trouble());
      await openFresh(app, route);
      await assertNoBars(app, `${route} at ${size.width} px`);
      expect(await nowTop(app), `Now does not move when the lamp has news (${route} at ${size.width} px)`).toBe(quiet);
    }
  }
  await app.page.setViewportSize(DESKTOP);

  // Servers before this version listed newer files and a setting to apply as calls: the page no longer shows them either.
  app.demo.useState(quietExchange());
  await openFresh(app, 'inbox');
  const quiet = await inboxFacts(app);
  const legacy = trouble();
  legacy.needsYou.push({ kind: 'stale', since: SINCE, running: RUNNING, disk: DISK, newer: true } as never, { kind: 'restart', labels: ['Keep awake'] } as never);
  app.demo.useState(legacy);
  await openFresh(app, 'inbox');
  expect(await inboxFacts(app), 'not in the Inbox’s list, its count or the browser tab’s (N) calls').toEqual(quiet);
});

test('is a lamp with a count and a word that says each state in the three looks, has a name that starts with what it shows, is 24 px or more at every width, and is on the phone with its word', { tag: '@webkit' }, async ({ app }) => {
  // Many loads of the page in one journey, one per state: more than the 30 s of a short test.
  test.setTimeout(test.info().timeout * 3);
  app.demo.useState(withRelease(RELEASE));
  await openFresh(app);
  await assertChipName(app, 'v0.2.0 + 53 commits update 1. 1 thing to look at. Bulbboard v0.2.0 + 53 commits, not released yet. 9.1.0 is available');
  await assertChip(app, { kind: 'update', state: 'idle', look: 'quiet', word: 'v0.2.0 + 53 commits', tail: 'update', count: '1' }, 'an update waits for you but nothing must be done now: Quiet, with its word and count');

  // Each state, and always with a word.
  app.demo.useState(quietExchange());
  await openFresh(app);
  await assertChip(app, { kind: 'quiet', state: 'idle', look: 'quiet', word: 'v0.2.0 + 53 commits', tail: 'up to date', count: null }, 'nothing to do: Quiet, unlit');
  app.demo.useState(trouble());
  await openFresh(app);
  await assertChip(app, { kind: 'todo', state: 'idle', look: 'quiet', word: 'v0.2.0 + 53 commits', tail: 'to do', count: '4' }, 'newer files, a setting, the Mac app, an update');
  app.demo.useState(withRelease(SECURITY));
  await openFresh(app);
  await assertChip(app, { kind: 'security', state: 'bad', look: 'waiting', word: 'Security', tail: null, count: '1' }, 'a release marked security calls, with the word');
  const working = withRelease(RELEASE);
  working.updates = { ...working.updates!, progress: { phase: 'switching', from: '0.2.0', to: '9.1.0', message: 'Moving main.', undo: '', at: 1 } as never };
  app.demo.useState(working);
  await openFresh(app);
  await assertChip(app, { kind: 'updating', state: 'busy', look: 'busy', word: 'Updating…', tail: null, count: null }, 'an update at work: Working, steady');
  app.demo.useState(quietExchange());
  await openFresh(app);
  await makePageUnableToDraw(app);
  await assertChip(app, { kind: 'failed', state: 'bad', look: 'waiting', word: 'Page error', tail: null, count: null }, 'a page that could not draw calls');

  // A target of at least 24 x 24 CSS px at every width, with a count or without one (WCAG 2.5.8).
  const widths = [{ width: 1400, height: 900 }, DESKTOP, { width: 900, height: 800 }, { width: 761, height: 800 }, { width: 700, height: 800 }, PHONE];
  for (const state of [quietExchange(), trouble()]) {
    app.demo.useState(state);
    await openFresh(app);
    await assertChipTargets(app, widths);
  }

  // On the phone too, with its word, where the version chip was hidden when nothing was new; narrow it is the lamp and its count.
  app.demo.useState(quietExchange());
  await app.page.setViewportSize(PHONE);
  await openFresh(app);
  await assertChipOnAPhone(app, { count: null, word: 'v0.2.0 + 53 commits', named: '' });
  app.demo.useState(trouble());
  await openFresh(app);
  await assertChipOnAPhone(app, { count: '4', word: 'v0.2.0 + 53 commits', named: 'v0.2.0 + 53 commits to do 4.' });
  app.demo.useState(withRelease(SECURITY));
  await openFresh(app);
  await assertChipText(app, 'Security 1'); // a state keeps its word at any width
  await app.page.setViewportSize(DESKTOP);
  app.demo.useState(trouble());
  await openFresh(app);
  await assertChipTextDisplay(app, 'block');
});

test('marks a release as security in the chip’s word and in the panel’s row, with a link to the notes for a registry release on GitHub only, and claims nothing where it does not know', async ({ app }) => {
  // Eight rows, each a fresh page load, and two more loads after them: more than the 30 s of a short test.
  test.setTimeout(test.info().timeout * 3);
  const rows: Array<{ what: string; state: ReturnType<typeof withRelease>; kind: string; row: string | RegExp; tone: string | null; link: string | null }> = [
    { what: 'a clone’s release marked security', state: withRelease(SECURITY), kind: 'security', row: '9.1.0 is a security update Its changelog lists a security fix. Update…', tone: 'bad', link: null },
    { what: 'a plain release', state: withRelease(RELEASE), kind: 'update', row: '9.1.0 is available Update…', tone: null, link: null },
    { what: 'a registry release with no known security status', state: withRelease({ ...RELEASE, source: 'registry', notes: [], security: 'unknown' }), kind: 'update', row: /Whether it fixes a security problem is not known here: read its release notes\./, tone: null, link: null },
    { what: 'a registry release marked by the manifest', state: withRelease(fromRegistry({ security: 'yes' })), kind: 'security', row: '9.1.0 is a security update It includes a security fix. Release notes Update…', tone: 'bad', link: REGISTRY_URL },
    { what: 'one whose release page is not known', state: withRelease(fromRegistry({ security: 'yes', url: null })), kind: 'security', row: '9.1.0 is a security update It includes a security fix. Update…', tone: 'bad', link: null },
    { what: 'one whose release page is not GitHub’s', state: withRelease(fromRegistry({ security: 'yes', url: 'https://example.invalid/releases/v9.1.0' })), kind: 'security', row: '9.1.0 is a security update It includes a security fix. Update…', tone: 'bad', link: null },
    { what: 'one whose release page is a script', state: withRelease(fromRegistry({ security: 'yes', url: 'javascript:alert(1)' })), kind: 'security', row: '9.1.0 is a security update It includes a security fix. Update…', tone: 'bad', link: null },
    { what: 'a registry release with none above what runs: not rose, no claim of safety', state: withRelease(fromRegistry({ security: 'no' })), kind: 'update', row: '9.1.0 is available Update…', tone: null, link: null },
  ];
  for (const { what, state, kind, row, tone, link } of rows) {
    app.demo.useState(state);
    await openFresh(app);
    await assertChipKind(app, kind);
    await openExchange(app);
    await assertRowText(app, 'update', row);
    await assertRowTone(app, 'update', tone);
    await assertRowLink(app, 'update', link);
    expect(what).toBeTruthy();
  }
  // The release notes link is drawn in the palette's ink, as the app's other links, not in the browser's blue or lavender.
  for (const theme of ['light', 'dark']) {
    app.demo.useState(withRelease(fromRegistry({ security: 'yes' })));
    await app.page.goto('about:blank');
    await openPage(app, 'repos', { theme });
    await openExchange(app);
    await assertLinkInPaletteInk(app);
  }
});

test('opens non-modal with focus on its heading; the lamp, Esc, Close and a press elsewhere close it; Esc is a modal dialog’s; Update… opens the update window and focus comes back to the lamp; beside the lamp on a desktop, a sheet over the bottom bar on a phone', { tag: '@webkit' }, async ({ app }) => {
  app.demo.useState(trouble());
  await openFresh(app);
  await openExchange(app);
  await assertPanelOpensNonModal(app);
  await assertPanelPlace(app, DESKTOP, false);

  await app.page.keyboard.press('Escape'); // Esc closes it, and focus goes back to the lamp
  await assertPanelShut(app);
  await openExchange(app);
  await pressChip(app); // the lamp again closes it, and focus goes to the lamp (a click does not focus a button in WebKit)
  await assertPanelShut(app);
  await openExchange(app);
  await pressPanelButton(app, 'Close');
  await assertPanelShut(app);
  await openExchange(app);
  await pressElsewhere(app); // a press elsewhere puts it away and does not take the focus back to the lamp
  await assertPanelShut(app, false);

  // Esc belongs to a modal dialog while one has it.
  await openExchange(app);
  await openSettingsModal(app);
  await app.page.keyboard.press('Escape');
  await assertPanelStillOpen(app);

  // The update window: the panel gives way, and focus returns to the lamp when it closes, not lost on the button that is gone.
  app.demo.useState(withRelease(RELEASE));
  await openFresh(app);
  await openExchange(app);
  await pressRowButton(app, 'update', 'Update…');
  await assertUpdateWindowOpen(app);
  await closeUpdateWindow(app);
  await assertUpdateWindowClosedFocusOnLamp(app);

  // A phone: a sheet along the whole width, down to the screen's edge over the bottom bar, its heading focused; Esc puts it away.
  app.demo.useState(trouble());
  await app.page.setViewportSize(PHONE);
  await openFresh(app);
  await openExchange(app);
  await assertPanelPlace(app, PHONE, true);
  await app.page.keyboard.press('Escape');
  await assertPanelShut(app);
});

test('lists, in this order, what Bulbboard says about itself, each with its button, says Nothing to do when there is none, lists law research being off with Check again, and does not call the build the newest over a row that says the disk has a newer one', async ({ app }) => {
  app.demo.useState(trouble());
  await openFresh(app);
  await openExchange(app);
  await assertRows(app, ['stale', 'restart-setting', 'app', 'update']);
  await assertPanelText(app, /^Bulbboard itself Close Running 0\.2\.0 \+ 53 commits · newest 9\.1\.0 · checked /);
  await assertRowText(app, 'stale', `Bulbboard on disk is newer than the one running (since ${CLOCK}) Running 0.2.0 + 53 commits, on disk 0.2.0 + 56 commits. Restart to update`);
  await assertRowText(app, 'restart-setting', 'Restart Bulbboard to apply a setting Keep awake. Restart');
  await assertRowText(app, 'app', /^The Bulbboard app is older than this version .* Rebuild the app$/);
  await assertRowText(app, 'update', '9.1.0 is available Update…');
  await assertLinksLine(app, 'Check now Updates in Settings Health');

  app.demo.useState(quietExchange());
  await openFresh(app);
  await openExchange(app);
  await assertRows(app, []);
  await assertPanelText(app, /Nothing to do\./);
  await assertPanelText(app, /Running 0\.2\.0 \+ 53 commits · this is the newest · checked /);
  const stale = trouble();
  stale.updates = { ...stale.updates!, latest: null };
  app.demo.useState(stale);
  await openFresh(app);
  await openExchange(app);
  await assertPanelText(app, /Running 0\.2\.0 \+ 53 commits · checked .*Bulbboard on disk is newer than the one running/);
  await assertPanelNotText(app, /this is the newest/);

  // Law research off: the reason and Check again, after the settings and before the app; one more thing to look at.
  app.demo.useState({ ...trouble(), lawResearch: LAW_OFF } as never);
  await openFresh(app);
  await openExchange(app);
  await assertRows(app, ['stale', 'restart-setting', 'law-research', 'app', 'update']);
  await assertRowText(app, 'law-research', 'Law research is off The law-research sandbox check on Claude Code 2.1.400 failed: a fetch off the list went through. The legal advisor labels every duty unverified meanwhile. Check again');
  await assertChip(app, { kind: 'todo', state: 'idle', look: 'quiet', word: 'v0.2.0 + 53 commits', tail: 'to do', count: '5' }, 'one more thing to look at: Quiet, nothing here is a security update or a failure');
  app.demo.useState({ ...quietExchange(), lawResearch: { ...LAW_OFF, action: null } } as never);
  await openFresh(app);
  await openExchange(app);
  await assertRowHasNoButton(app, 'law-research'); // no button on the row when the tile has no action

  // Check again runs from the row, the answer shows under the rows; the row goes once the state says research is on. (The check starts a research session of Claude Code, so the demo answers; the request is what the page sends.)
  app.demo.useState({ ...quietExchange(), lawResearch: LAW_OFF } as never);
  await openFresh(app);
  await app.demo.reply('reviews.lawCheck', { ok: true, body: { ok: true, message: 'Checking the law-research sandbox on Claude Code 2.1.400: a few minutes.' } });
  await openExchange(app);
  await assertRows(app, ['law-research']);
  await pressRowButton(app, 'law-research', 'Check again');
  await assertPanelText(app, /Checking the law-research sandbox on Claude Code 2\.1\.400/);
  expect(await app.demo.sent('reviews.lawCheck')).toEqual([{ action: 'reviews.lawCheck', body: {} }]);
  // While the check runs the state holds the checking tile (a warn tile): no row, the lamp is quiet again.
  await app.demo.tweakState((state: any) => void (state.lawResearch = { tone: 'warn', title: 'Checking the law-research sandbox', cause: 'One research session checks it.', fix: null }));
  await app.demo.pollNow();
  await assertRows(app, []);
  await assertChipKind(app, 'quiet');
  // Off again after a failed check, then on after a pass (no tile at all).
  await app.demo.untweak();
  await app.demo.tweakState((state: any, tile: unknown) => void (state.lawResearch = tile), LAW_OFF);
  await app.demo.pollNow();
  await assertRows(app, ['law-research']);
  await app.demo.untweak();
  await app.demo.tweakState((state: any) => void (state.lawResearch = null));
  await app.demo.pollNow();
  await assertRows(app, []);
  await assertPanelText(app, /Nothing to do\./);
});

test('restarts from the panel for the newer files and for a setting, rebuilds the Mac app, asks before it cuts off a terminal that runs something, keeps Check now off while a check runs, and has the same buttons in Settings and on Health', async ({ app }) => {
  // The update actions are never real here: the page asks, the demo answers, and the answer is what the page shows.
  app.demo.useState(trouble());
  await openFresh(app, 'health');
  await app.demo.reply('updates.restart', { ok: false, body: { ok: false, message: 'Not here.' } });
  await app.demo.reply('updates.rebuildApp', { ok: true, body: { ok: true, message: 'Building the app.' } });
  await openExchange(app);
  await pressRowButton(app, 'stale', 'Restart to update');
  await assertRowSays(app, 'stale', 'Not here.');
  await pressRowButton(app, 'restart-setting', 'Restart');
  await pressRowButton(app, 'app', 'Rebuild the app');
  await expect.poll(async () => (await sentActions(app)).map((s) => s.action)).toEqual(['updates.restart', 'updates.restart', 'updates.rebuildApp']);
  // Health keeps the same buttons, for good; so does Settings.
  await pressChip(app);
  await assertHealthSays(app, /Restart Bulbboard\s*needs you A setting applies after a restart\./);
  await app.page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(app.page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
  await assertSettingsUpdateButtons(app, ['Update to 9.1.0', 'Restart to update', 'Check now']);
  await app.page.keyboard.press('Escape');

  // Restart to update would cut off a terminal that runs something: the first press says what, Restart anyway goes ahead.
  const cutting = trouble();
  cutting.updates = { ...cutting.updates!, restartCuts: ['the terminal "claude auth login" is still running'] };
  app.demo.useState(cutting);
  await openFresh(app);
  const sentence = 'A restart now would cut off: the terminal "claude auth login" is still running. Restart anyway, or wait until that is done.';
  await app.demo.reply('updates.restart', { ok: false, body: { ok: false, code: 'blocked', message: sentence } });
  await openExchange(app);
  await pressRowButton(app, 'stale', 'Restart to update');
  await assertRowButton(app, 'stale', 'Restart anyway');
  expect(await sentActions(app), 'the server was asked, and refused: nothing restarted').toEqual([{ action: 'updates.restart', body: {} }]);
  await assertRowText(app, 'stale', `Bulbboard on disk is newer than the one running (since ${CLOCK}) Running 0.2.0 + 53 commits, on disk 0.2.0 + 56 commits. ${sentence} Restart anyway`);
  await app.demo.reply('updates.restart', { ok: true, body: { ok: true, message: 'Restarting Bulbboard on 0.2.0 + 56 commits.', updating: true } });
  await pressRowButton(app, 'stale', 'Restart anyway');
  await expect.poll(() => sentActions(app)).toEqual([{ action: 'updates.restart', body: {} }, { action: 'updates.restart', body: { force: true } }]);

  // Check now is off while a check runs, as it is in the Update window.
  const checking = withRelease(RELEASE);
  checking.updates = { ...checking.updates!, checking: true };
  app.demo.useState(checking);
  await openFresh(app);
  await openExchange(app);
  await assertCheckNow(app, 'checking');
  app.demo.useState(withRelease(RELEASE));
  await openFresh(app);
  await openExchange(app);
  await assertCheckNow(app, 'ready');
  // Updates in Settings opens Settings at Updates, and the panel gives way.
  app.demo.useState(trouble());
  await openFresh(app);
  await openExchange(app);
  await pressPanelLink(app, 'Updates in Settings');
  await expect(app.page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
  await expect(app.page.locator('#settings-dialog [data-section="updates"] > .disclosure-head > button'), 'at Updates: that section is open').toHaveAttribute('aria-expanded', 'true');
  await assertPanelShut(app, null);
});

test('answers a failed refresh with a toast at the palette’s place, not a bar, keeps a failed result until its × and lets a good one go after 8 s, shows the box first and fills it a frame later, and uses the width of a phone for a long one', async ({ app }) => {
  app.demo.useState(quietExchange());
  await openFresh(app, 'health');
  await app.demo.failPath('/api/refresh');
  await pressRefresh(app);
  await assertToastShown(app);
  await assertToast(app, 'Could not ask for a refresh: Failed to fetch ×', 'bad', 'status');
  await expect(app.page.locator('#notice')).toHaveCount(0);

  // A good result goes by itself after 8 s; a failed one stays until its ×. The page's own clock runs the seconds.
  await app.page.clock.install();
  await openFresh(app);
  // Installed, the clock still flows with real time; paused, only runFor moves it, however slow the machine is.
  // A moment ahead of the page's clock, which may pass it on a busy machine before the pause lands: then once more.
  await expect(async () => app.page.clock.pauseAt(await app.page.evaluate(() => Date.now() + 250))).toPass({ timeout: 10_000 });
  await toastNow(app, { ok: true, message: 'Saved.' });
  await app.page.clock.runFor(50); // the box is filled a frame later, and the page's frames are on its clock now
  await assertToastText(app, /^Saved\./);
  await app.page.clock.runFor(7_850);
  await assertToastText(app, /^Saved\./);
  await app.page.clock.runFor(200);
  await assertNoToast(app);
  await toastNow(app, { ok: false, message: 'It failed.' });
  await app.page.clock.runFor(50);
  await assertToastText(app, /^It failed\./);
  await app.page.clock.runFor(60_000);
  await assertToastText(app, /^It failed\./); // no timer on a failure
  await pressToastClose(app);
  await assertNoToast(app);
  await app.page.clock.resume(); // the page's frames run again

  // The box is in place and empty at first, so a live region is not born full.
  const seen = await showToastAsPage(app, { ok: false, message: 'It failed.' });
  expect(seen.first, 'in place and empty at first').toEqual({ words: '', hidden: false });
  expect(seen.then).toMatch(/^It failed\./);

  // On a phone a long toast uses the whole width, not the half left of its centre.
  await app.page.setViewportSize(PHONE);
  await openFresh(app);
  await makePageUnableToDraw(app);
  await assertToastShown(app);
  await assertToastWidth(app, PHONE.width);
});

test('says one line, with Restart Bulbboard, when the page cannot draw because its server is older than it, lists it when the page still draws, and tells which build the server runs once however many polls report it', async ({ app }) => {
  const LINE = 'This page is newer than the Bulbboard that serves it';
  const DETAIL = 'This page comes from 0.82.0, and Bulbboard still runs 0.81.2, so the page cannot draw what Bulbboard sends. Restart Bulbboard to run the files on disk.';
  app.demo.useState(quietExchange());
  await openFresh(app);
  await skew(app, '0.82.0', '0.81.2');
  await makePageUnableToDraw(app);
  await assertToastText(app, `${LINE}. ${DETAIL} Restart Bulbboard ×`);
  await expect(app.page.locator('#palette-toast')).not.toHaveText(/could not draw|Reload/, { useInnerText: true });
  await assertChip(app, { kind: 'failed', state: 'bad', look: 'waiting', word: 'Page error', tail: null, count: null });
  await openExchange(app);
  await assertRows(app, ['page-error']); // one row, not a page error and a second one for the same
  await assertRowText(app, 'page-error', `${LINE} ${DETAIL} Restart Bulbboard`);
  await assertRowButton(app, 'page-error', 'Reload', false);
  await pressRowButton(app, 'page-error', 'Restart Bulbboard');
  await expect.poll(() => sentActions(app), 'the existing restart, on the click').toEqual([{ action: 'updates.restart', body: {} }]);
  await app.demo.pollNow();
  await app.demo.pollNow();
  expect(await versionCalls(app), 'three polls, one error, one question to the server').toBe(1);

  // A restart the page did not follow and a page error in the same state: one look at the server's build, shared.
  app.demo.useState(quietExchange());
  await openFresh(app);
  await skew(app, '0.82.0', '0.81.2');
  await app.demo.tweakState((state: any) => {
    state.repos = null;
    state.updates.startedAt += 1;
  });
  await app.demo.pollNow();
  await assertToastText(app, `${LINE}. ${DETAIL} Restart Bulbboard ×`);
  expect(await versionCalls(app), 'overlapping looks share one').toBe(1);

  // The page still draws: the lamp offers the same line.
  app.demo.useState(quietExchange());
  await openFresh(app);
  await assertChip(app, { kind: 'quiet', state: 'idle', look: 'quiet', word: 'v0.2.0 + 53 commits', tail: 'up to date', count: null });
  await skew(app, '0.82.0', '0.81.2');
  await restartServerUnderPage(app, 1);
  await assertChipKind(app, 'todo');
  await openExchange(app);
  await assertRows(app, ['newer-page']);
  await assertRowText(app, 'newer-page', `${LINE} ${DETAIL} Restart Bulbboard`);
  await assertPanelNotText(app, /this is the newest/); // not over a line that says this page is newer than its server
  await skew(app, '0.82.0', '0.82.0'); // once the two agree again the line is gone
  await restartServerUnderPage(app, 2);
  await assertRows(app, []);
  await assertChipKind(app, 'quiet');

  // A server newer than the page is the other way round, and a reload does mend it.
  app.demo.useState(quietExchange());
  await openFresh(app);
  await skew(app, '0.81.2', '0.82.0');
  await restartServerUnderPage(app, 1);
  await openExchange(app);
  await assertRows(app, ['older-page']);
  await assertRowText(app, 'older-page', 'Bulbboard was updated Bulbboard restarted on 0.82.0, and this page was loaded from 0.81.2. Reload to run the same version; what you typed stays until you do. Reload');

  // The same version, older commits: only the server can tell them apart.
  const commits = quietExchange();
  commits.updates = { ...commits.updates!, build: { running: RUNNING, disk: DISK, staleSince: SINCE, newer: true, changedAt: SINCE, unreleased: null } };
  app.demo.useState(commits);
  await openFresh(app);
  await skew(app, '0.82.0', '0.82.0', { pageCommit: DISK.commit!, serverCommit: RUNNING.commit });
  await restartServerUnderPage(app, 1);
  await assertChipKind(app, 'todo');
  await openExchange(app);
  await assertRows(app, ['newer-page']); // one line, not a second row for the disk that is newer
  await assertRowText(app, 'newer-page', `${LINE} This page comes from 0.82.0 (bbbbbbb), and Bulbboard still runs 0.82.0 (aaaaaaa), so the page cannot draw what Bulbboard sends. Restart Bulbboard to run the files on disk. Restart Bulbboard`);
});

test('keeps a page error as a rose lamp and a toast that stays: not timed out, not back after ×, gone with the next good state, and Reload in its toast reloads the page', async ({ app }) => {
  app.demo.useState(quietExchange());
  await openFresh(app);
  await makePageUnableToDraw(app);
  await assertToast(app, /^The page could not draw what Bulbboard sent \(.+\)\. Bulbboard itself answered\. Reload the page; if this stays, the browser console has the details\. Reload ×$/, null, 'alert');
  await assertChip(app, { kind: 'failed', state: 'bad', look: 'waiting', word: 'Page error', tail: null, count: null }, 'a page that could not draw calls');
  await openExchange(app); // its row in the panel has the same Reload
  await assertRows(app, ['page-error']);
  await assertRowButton(app, 'page-error', 'Reload');
  await pressChip(app);

  // Still there after more polls (the same words are no new toast); × puts it away for good while the error lasts.
  await app.demo.pollNow();
  await app.demo.pollNow();
  await assertToastShown(app); // a toast with a button never times out
  await pressToastClose(app);
  await assertNoToast(app);
  await app.demo.pollNow();
  await assertNoToast(app); // not back with the next poll of the same error
  await assertChipKind(app, 'failed');
  // The server was never in doubt: the next state it sends is drawn, and the lamp goes quiet.
  await app.demo.untweak();
  await app.demo.pollNow();
  await assertChipKind(app, 'quiet');
  await assertNoToast(app);

  // Reload in the toast reloads the page: the new page draws again.
  await makePageUnableToDraw(app);
  await assertToastShown(app);
  await app.demo.untweak();
  await Promise.all([app.page.waitForEvent('load'), pressToastButton(app, 'Reload')]);
  await expect(app.page.locator('#status-screen')).toBeHidden();
  await assertChipKind(app, 'quiet');
  await assertNoToast(app);

  // A page that fails on its very first state has no updates view yet: the lamp still calls, without a version.
  const broken: any = quietExchange();
  broken.repos = null;
  broken.updates = null;
  app.demo.useState(broken);
  await app.page.goto('about:blank');
  await app.page.goto(app.url('repos', {}));
  await assertChipKind(app, 'failed'); // the lamp is drawn from a page error alone
  await assertChip(app, { kind: 'failed', state: 'bad', look: 'waiting', word: 'Page error', tail: null, count: null }, 'a page error before the first updates view still shows the lamp');
});

serverTest('Read now on Health asks the real server for a refresh: it answers 202, reads the sessions again, and the page shows the newer reading', async ({ app, bulbboard }) => {
  await openPage(app, 'health');
  const read = async () => (await stateOf(bulbboard)).sources.sessions.updatedAt as number | null;
  await expect.poll(read, 'the server read its sessions once, at its start').not.toBeNull();
  const before = (await read())!;
  const [answer] = await Promise.all([app.page.waitForResponse((r) => new URL(r.url()).pathname === '/api/refresh'), pressRefresh(app)]);
  expect(answer.status(), 'the server accepted the refresh').toBe(202);
  expect(await answer.json()).toEqual({ accepted: true });
  await expect.poll(read, 'the server read its sessions again').toBeGreaterThan(before);
  await expect(app.page.locator('#claude-sessions').getByText(/^Sessions read /)).toBeVisible();
});
