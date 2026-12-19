// What moves on the page, what it costs, and what the lamps say without moving (was page-motion.test.ts, 14 tests): the
// demo build with twenty-odd working sessions and a terminal open, in Chromium with a CDP performance trace
// (`newCDPSession`; not tagged @webkit: the trace is Chromium's, the Mac app's WebKit is judged by the visual suite).
// The lamps speak as on an old telephone exchange: lit and steady is a line at work, pulsing is a call for you, an empty
// ring is a line that is open but quiet, dark is no line. Only the call moves, and with opacity alone, which the
// compositor animates without painting; decorations stop while nobody looks; each state has a shape of its own.
import { demoTest as test, expect } from './fixtures.ts';
import {
  assertAnimatesOnlyComposited, assertFailsLook, assertHaloIsTheCalls, assertLampsStandOff, assertLookColours, assertPaintBudget, assertShapes, assertSteadyAndPulsing, assertThreeLooksWithWords, assertWorkingColours,
  inEachTheme, lampReport, lampsDrawnAgain, markDrawnLamps, openEveryRepo, openPage, pollCount, setCalm, setFocused, setHidden, settle, traceNames, waitForTerminalTabs,
} from './global.ts';
import { MIN, busyDay, queued } from './states.ts';

test.use({ demoState: busyDay(), viewport: { width: 1700, height: 1100 } });

test('holds the working lamps steady and pulses the ones waiting for you, without repainting them, with a terminal open; stops the decorations while the page is hidden and after a while without focus, keeps the lamps in their colours, and starts them again when shown or focused', async ({ app }) => {
  // Two tests' journeys in one (merged within this spec): two tests' time.
  test.setTimeout(test.info().timeout * 2);
  await openEveryRepo(app);
  const lamps = await lampReport(app);
  await assertSteadyAndPulsing(app, lamps);
  // Two seconds are the measuring window: what the page paints in them is the result.
  assertPaintBudget(await traceNames(app, 2000), lamps);
  await assertAnimatesOnlyComposited(app);

  // Nobody looks: the decorations stop while the page is hidden and after a while without focus, the lamps keep their
  // colours, and all of it starts again when the page is shown or focused.
  const shown = lamps;
  expect(shown.running, 'something breathes while the page is shown').toBeGreaterThan(0);

  await setHidden(app, true);
  const hidden = await lampReport(app);
  expect(hidden.calm, 'calm at once when hidden').toBe(true);
  expect(hidden.running, 'nothing animates while hidden').toBe(0);
  expect(hidden.states, 'every lamp keeps its state, so its colour').toBe(shown.states);
  await setHidden(app, false);
  const back = await lampReport(app);
  expect(back.calm, 'shown and focused again: the lamps breathe again').toBe(false);
  expect(back.running).toBe(shown.running);

  // When calm comes (CALM_AFTER_MS without focus) is test/calm.test.ts's, on a mock clock; here, what it does to the lamps in Chrome, and that the page's own focus handler ends it.
  await setFocused(app, false);
  expect((await lampReport(app)).calm, 'a moment in another app changes nothing').toBe(false);
  await setCalm(app);
  expect((await lampReport(app)).running).toBe(0);
  await setFocused(app, true);
  const refocused = await lampReport(app);
  expect(refocused.calm).toBe(false);
  expect(refocused.running).toBeGreaterThan(0);
});

test('tells each state of a session by its shape alone, without motion and without colour, in both themes: three looks in the board’s colours, each with its word, the ring for the call only, every lamp 3:1 from what is behind it, and Fails a still disc cut by a bar', async ({ app }) => {
  await openEveryRepo(app);
  // Three looks and never a fourth, each with the word of its state beside it: the words and the looks do not depend on the theme.
  await assertThreeLooksWithWords(app);
  await inEachTheme(app, async (theme) => {
    // Read from the computed styles of the lamp (test/lamp-contrast.ts), not from a capture of it: with no animation
    // running, its colours and rings are all there is.
    await assertShapes(app, theme);
    await assertHaloIsTheCalls(app, theme);
    await assertLookColours(app, theme);
    await assertWorkingColours(app, theme);
    await assertLampsStandOff(app, theme);
    // Fails is no look of a session: Health draws it, and it is read here from lamps drawn for the occasion.
    await assertFailsLook(app, theme);
  });
});

test('keeps the lamps it drew when the next poll brings nothing new for them, asks the server less often while hidden, and at once when shown again', async ({ app, page }) => {
  // The second poll used to draw the terminal tabs and the Inbox again (their keys were taken before the first draw
  // settled the open terminal and the selected item), replacing lamps 4 s after the page opened, under a click.
  // The page's clock stands still until the lamps are marked, so its own poll timer cannot bring the second poll
  // early, however slow the Mac is.
  // A start waits for room and another started from the queue a while ago: Background sessions holds their ages too.
  const state = busyDay();
  state.fleet = { ...state.fleet, queue: [queued('fix-checkout')], started: [{ key: 'q-1', name: 'earlier-task', kind: 'start', at: state.generatedAt - 5 * MIN, ok: true, message: '' }] };
  app.demo.useState(state);
  await page.clock.install();
  await page.clock.pauseAt(Date.now() + 1000);
  await openPage(app, 'repos', { poll: 'timer' }); // the page's own poll timer, not the fixture's manual polls
  await waitForTerminalTabs(app);
  expect(await markDrawnLamps(app), 'lamps to watch').toBeGreaterThanOrEqual(20);
  expect(await pollCount(app), 'only the first poll so far').toBe(1);
  // The next poll comes a minute later. Every age in Background sessions keeps up in place: a tile's "started 3 min
  // ago", a queued start's "queued 1 min ago" and "earlier-task started 5 min ago" (the minute was in the section's key,
  // which drew all its lamps again whenever a poll came in the next minute).
  const fleet = app.page.locator('#fleet');
  const age = fleet.locator('.tile time').filter({ hasText: /^\d+ min ago$/ }).first();
  const minutes = Number(/^(\d+) min ago$/.exec(await age.innerText())![1]);
  const queuedLine = fleet.locator('.queue-list li', { hasText: 'fix-checkout' });
  const startedLine = fleet.locator('.queue-done', { hasText: 'earlier-task' });
  await expect(queuedLine).toContainText('queued 1 min ago');
  await expect(startedLine).toHaveText('earlier-task started 5 min ago.');
  await page.clock.resume();
  await page.clock.fastForward(60_000); // fires the page's poll timer, and its tick that keeps the ages
  await expect.poll(() => pollCount(app), 'the page’s own next poll').toBeGreaterThanOrEqual(2);
  await settle(app);
  expect(await lampsDrawnAgain(app), 'no lamp was drawn again').toBe(0);
  await expect(age, 'the age of a background session keeps up').toHaveText(`${minutes + 1} min ago`);
  await expect(queuedLine, 'and of a start that waits for room').toContainText('queued 2 min ago');
  await expect(startedLine, 'and of one the queue started').toHaveText('earlier-task started 6 min ago.');
  await settle(app);

  // Hidden, nine seconds of the page's own clock bring at most one poll; shown again, one comes at once.
  await setHidden(app, true);
  const before = await pollCount(app);
  await page.clock.runFor(9000);
  expect((await pollCount(app)) - before, 'at most one poll in 9 s while hidden').toBeLessThanOrEqual(1);
  const hiddenPolls = await pollCount(app);
  await setHidden(app, false);
  await expect.poll(() => pollCount(app), 'a poll right after the page is shown').toBeGreaterThan(hiddenPolls);
});
