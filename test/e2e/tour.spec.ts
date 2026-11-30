// The guided tour (public/tour.js), was tour-page.test.ts (21 tests): it starts by itself once after the setup guide on a
// first start (or when the server says it is due), steps with Next, Back and the arrow keys, ends with Skip, Done or Esc,
// keeps the keyboard on its card, points at what is on the page and says what an empty part will show, fits a phone, makes no
// browser dialog and no motion under reduced motion, is told to the server once it was seen, does not start again, and starts
// again from Settings. "Told to the server" is `guide.tour`, an action the server records in guide.json: that runs on the real
// server (status, guide.json, the state, the page); the rest is what the page draws and does on its own, on the demo build.
import { tourActions, TOUR_EMPTY_STEPS, TOUR_STEPS } from './actions/guide.ts';
import { demoTest as test, expect, ownServerTest } from './fixtures.ts';
import { answeredWith, openPage, recordRequests, reloadPage } from './global.ts';
import { stateOf, storeOf } from './server.ts';
import { emptyDemo, withGuide } from './states.ts';

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 320, height: 640 };

test.describe('on a desktop', () => {
  test.use({ viewport: DESKTOP });

  test('Next walks the twelve steps, each in its section pointing at a part on the screen, Back goes to the step and section before, the arrow keys move and stay on the card, Tab never leaves it, and Done and Space on Skip tour end it', async ({ app }) => {
    test.slow(); // 12 steps forward, back and forward again, each waiting for the ring to stop (a second): over 30 s on a busy machine; drop it when a step no longer waits for the ring's move
    const tour = tourActions(app);
    app.demo.useState(withGuide({ tour: 'seen' }));
    await openPage(app);
    await tour.stubBrowserDialogs();
    await tour.fromSettings();
    await tour.waitOpen();

    // The arrow keys move between steps; Left on the first step stays.
    await tour.waitStep(1);
    await tour.assertRingAndCard(1, DESKTOP);
    await tour.press('ArrowRight');
    await tour.waitStep(2);
    await tour.press('ArrowRight');
    await tour.waitStep(3);
    await tour.press('ArrowLeft');
    await tour.waitStep(2);
    await tour.press('ArrowLeft');
    await tour.waitStep(1);
    await tour.press('ArrowLeft');
    await tour.press('ArrowRight'); // were Left to wrap or leave, this would not be step 2
    await tour.waitStep(2);

    // Tab and Shift+Tab never leave the card: Back, Next and Skip, and round again.
    const forward = await tour.tabAround(7);
    tour.assertFocusStaysOnCard(forward);
    tour.assertEveryButtonTakesFocus(forward);
    tour.assertFocusStaysOnCard(await tour.tabAround(7, true));

    // Enter on Next steps on; the section keys do nothing while the tour is open.
    await tour.focusAndPress('Next', 'Enter');
    await tour.waitStep(3);
    await tour.pressSectionKeyOnCard();
    await tour.assertAddress('repos'); // the key 3 opens no section while the tour is open
    await tour.assertOpen(true);

    // Back goes to the step before, and its section with it.
    for (let step = 4; step <= 7; step++) {
      await tour.next();
      await tour.waitStep(step);
    }
    await tour.assertStep(7);
    await tour.assertAddress('inbox');
    await tour.back();
    await tour.waitStep(6);
    await tour.assertStep(6);
    // As the view's lede has it: a decision from a quote of your words needs no Confirm.
    await tour.assertStepText(/your own typed words is in force at once; any other is .not confirmed. until you press Confirm/);
    await tour.back();
    await tour.waitStep(5);
    await tour.assertStep(5);
    await tour.back();
    await tour.waitStep(4);
    await tour.assertStep(4);
    await tour.back();
    await tour.waitStep(3);
    await tour.assertAddress('repos');
    await tour.back();
    await tour.waitStep(2);
    await tour.assertRingAndCard(2, DESKTOP); // the one step the walk below does not start from
    await tour.next();
    await tour.waitStep(3);

    // On to the end: each step in its section, the ring round a box on the screen, Done on the last, and back in the section it started from.
    for (let step = 3; step <= TOUR_STEPS; step++) {
      await tour.waitStep(step);
      await tour.assertStep(step);
      await tour.assertRingAndCard(step, DESKTOP);
      if (step < TOUR_STEPS) await tour.next();
    }
    await tour.done();
    await tour.assertOpen(false);
    await tour.assertAddress('repos');
    await tour.assertCardEmptied();

    // Space on Skip tour ends it.
    await tour.fromSettings();
    await tour.waitStep(1);
    await tour.focusAndPress('Skip tour', ' ');
    await tour.assertOpen(false);
    await tour.assertNoBrowserDialog();
  });

  test('starts after the setup guide ends on a first start and not after one run again from Settings, never by itself when seen, never offered or while the setup guide runs, and does not start again on a poll that still says due', async ({ app }) => {
    const tour = tourActions(app);
    // A first start: the setup guide runs, the tour is not started over it; when the guide ends the server says the tour is due.
    app.demo.useState(withGuide({ auto: true, status: null, tour: null }));
    await openPage(app, 'setup');
    await app.demo.pollNow();
    await tour.assertOpen(false); // while the setup guide runs, no tour
    await app.demo.reply('guide.finish', { ok: true, body: { ok: true, message: 'Skipped. Run it again from Settings.', tour: 'due' } });
    await tour.skipSetupGuide();
    await tour.waitOpen();
    await tour.waitStep(1);
    await tour.assertAddress('repos'); // the tour starts on the dashboard
    await tour.skip();
    await tour.assertOpen(false);
    await tour.assertAddress('repos');

    // Run again from Settings, the tour has been seen: no tour after the guide.
    app.demo.useState(withGuide({ tour: 'seen' }));
    await app.page.goto('about:blank'); // a new page: the tour has not been started in it
    await openPage(app, 'setup');
    await app.demo.reply('guide.finish', { ok: true, body: { ok: true, message: 'Set up.', tour: null } });
    await tour.skipSetupGuide();
    await tour.assertAddress('repos');
    await app.demo.pollNow();
    await tour.assertOpen(false); // run again from Settings: no tour

    // Seen: no tour on a load or a poll; a setup finished before the tour existed: none by itself either.
    await reloadPage(app);
    await app.demo.pollNow();
    await tour.assertOpen(false);
    app.demo.useState(withGuide({ tour: null, status: 'finished' }));
    await reloadPage(app);
    await app.demo.pollNow();
    await tour.assertOpen(false);

    // Esc on a tour the server never heard of closes it and tells the server once; seen on the server, closing it again tells nothing.
    await tour.fromSettings();
    await tour.waitOpen();
    await tour.press('Escape');
    await tour.assertOpen(false);
    await expect.poll(() => app.demo.sent('guide.tour')).toHaveLength(1);
    await tour.fromSettings();
    await tour.waitStep(1);
    app.demo.useState(withGuide({ tour: 'seen' }));
    await reloadPage(app); // the page's record of what it sent starts again with the load
    await tour.fromSettings();
    await tour.waitStep(1);
    await tour.skip();
    await tour.assertOpen(false);
    await app.demo.pollNow();
    expect(await app.demo.sent('guide.tour'), 'already seen on the server: nothing to tell').toHaveLength(0);

    // A poll that still says due (the server has not caught up with the close) does not start it again.
    app.demo.useState(withGuide({ tour: 'due' }));
    await reloadPage(app);
    await tour.waitOpen();
    await tour.waitStep(1);
    await app.demo.reply('guide.tour', { ok: true, body: { ok: true, message: 'Tour seen. Start it again from Settings.' } }); // the answer leaves the state as it was: still due
    await tour.skip();
    await tour.assertOpen(false);
    await expect.poll(() => app.demo.sent('guide.tour')).toHaveLength(1);
    await app.demo.pollNow();
    await tour.assertOpen(false); // the tour stays closed
  });

  test('says what an empty part will show in each step, links the feature list on the last, says nothing of an empty part where there is something, and Settings has the tour beside the setup guide and the feature list', async ({ app }) => {
    test.slow(); // it walks the whole tour twice, 24 steps, each waiting for the ring to stop: over 30 s on a busy machine; drop it when a step no longer waits for the ring's move
    const tour = tourActions(app);
    // Nothing waits, no repo, no task, no review, no reading: every part is empty.
    app.demo.useState(emptyDemo());
    await openPage(app, 'activity');
    await tour.fromSettings();
    tour.assertEmptyParts(await tour.readEmptyParts());

    // With something on every part the tour points at, it says nothing of an empty one.
    app.demo.useState(
      withGuide({ tour: 'seen' }, (s) => {        s.decisions.items = [{ id: 'd1', text: 'Up to 4 workers at a time', quote: null, repo: null, by: 'the orchestrator', createdAt: 1, editedAt: null, retiredAt: null, confirmedAt: null, confirmedBy: null, quoteAt: null, note: null, replaces: null, replacedBy: null, pinned: false, retiredReason: null, retiredBatch: null, restoredAt: null, confirmedBatch: null }];
      }),
    );
    await reloadPage(app);
    await tour.fromSettings();
    await tour.assertNoEmptyPartsFor(TOUR_EMPTY_STEPS);

    // Starting again from Settings closes Settings and leaves the page where it was; the help links sit there.
    await tour.skip();
    await tour.assertOpen(false);
    await tour.openSettings();
    await tour.assertSettingsHelp();
    await tour.press('Escape');
    await tour.fromSettings();
    await tour.waitStep(1);
    await tour.assertSettingsClosed();
  });
});

test.describe('on a phone and with reduced motion', () => {
  test.use({ viewport: PHONE, hasTouch: true });

  test('every step fits a 320 px screen with the part pointed at above the card, and the ring moves with a short transition, or none and nothing animating under reduced motion', async ({ app }) => {
    test.slow(); // 12 steps on a phone, then 12 more on a desktop under reduced motion, each waiting for the ring to stop: over 30 s on a busy machine; drop it when a step no longer waits for the ring's move
    const tour = tourActions(app);
    app.demo.useState(withGuide({ tour: 'seen' }));
    await openPage(app);
    await tour.fromSettings();
    for (let step = 1; step <= TOUR_STEPS; step++) {
      await tour.waitStep(step);
      await tour.assertFitsPhone(step, PHONE);
      await tour.next();
    }
    await tour.assertOpen(false);

    // The ring's motion: a short transition, the one motion there is; with reduced motion none, step after step.
    await app.page.setViewportSize(DESKTOP);
    await reloadPage(app);
    await tour.fromSettings();
    await tour.waitStep(1);
    await tour.assertMotion(false, 1);
    await tour.skip();
    await app.page.emulateMedia({ reducedMotion: 'reduce' });
    await reloadPage(app);
    await tour.fromSettings();
    for (let step = 1; step <= TOUR_STEPS; step++) {
      await tour.waitStep(step);
      await tour.assertMotion(true, step);
      await tour.next();
    }
  });
});

// guide.tour on the real server: its home has a guide that finished with the tour due, as a first start leaves it.
ownServerTest.describe('the tour on the real server', () => {
  ownServerTest.use({ viewport: DESKTOP, homeFiles: { of: () => ({ '.config/bulbboard/guide.json': JSON.stringify({ status: 'finished', tour: 'due' }) }) } });

  ownServerTest('starts by itself when the server says it is due, at its first step; Skip tour puts the page back where it was and tells the server it was seen, once: the status, guide.json, the state; it does not start again, and starts again from Settings without telling the server', async ({ app, server }) => {
    const tour = tourActions(app);
    const requests = recordRequests(app);
    await openPage(app, 'inbox');
    await tour.waitOpen();
    await tour.waitStep(1);
    await tour.assertFirstStep();
    await tour.next();
    await tour.waitStep(2);
    await tour.assertAddress('repos'); // the first steps are in Repos
    expect(storeOf<{ tour: string }>(server, 'guide.json').tour, 'not seen yet').toBe('due');

    expect(await answeredWith(app, 'guide.tour', () => tour.skip()), 'the server was told').toBe(200);
    await tour.assertOpen(false);
    await tour.assertAddress('inbox'); // the section it was started from
    expect(storeOf<{ status: string; tour: string }>(server, 'guide.json')).toMatchObject({ status: 'finished', tour: 'seen' });
    expect((await stateOf(server)).guide.tour).toBe('seen');

    // A load after it: seen, so no tour. Started again from Settings it asks the server nothing: it is seen there.
    await reloadPage(app);
    await tour.assertOpen(false);
    await tour.fromSettings();
    await tour.waitStep(1);
    await tour.assertSettingsClosed();
    await tour.press('Escape');
    await tour.assertOpen(false);
    const told = (await requests.sent()).filter((r) => r.path === '/api/actions/guide.tour');
    expect(told, 'told the server once: the close of the first tour').toHaveLength(1);
    expect(told[0]).toMatchObject({ method: 'POST', origin: app.origin });
  });
});
