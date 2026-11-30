// The status screen (public/status.js) on the real server code in this process (R-in), with the demo machine's state
// (was test/status-page.test.ts, 21 tests): what it says while Bulbboard starts, reads the sessions, updates, is away and
// comes back, and that it covers nothing while the page works; the exchange it shows while Bulbboard works (calls between
// capitals along the lines of a metro map, public/exchange.js), and the board of lamps while it does not. Only a server the
// test controls can be held before its first answer, stopped and brought back on the same port, so these run on R-in.
// The time the exchange waits between calls is the page's clock (Playwright's, installed before the page loads): a test
// moves it on to show that nothing happens, instead of waiting. What the page draws on its own of the same lamp (the
// chip, its panel, a page error's toast) is exchange.spec.ts's, on the demo.
import { type App, expect, inServerTest as test, machine } from './fixtures.ts';
import { type ScreenFacts, callLog, ownExchange, pauseClock, statusActions, watchCalls } from './actions/status.ts';
import { openPage, setCalm, setFocused, setHidden } from './global.ts';
import { type LampFacts, lampFactsScript, shapeOf } from '../lamp-contrast.ts';
// @ts-expect-error: plain JavaScript served to the page, without types.
import { CALL_MS, EVERY_MS, HUB, LOOK, RUN_IN, RUN_OUT, network } from '../../public/exchange.js';
// @ts-expect-error: plain JavaScript served to the page, without types.
import { CAPITALS } from '../../public/capitals.js';
// @ts-expect-error: plain JavaScript served to the page, without types.
import { POLL_MS } from '../../public/handshake.js';

/** A call is over this long after it starts; the next starts this long after the last; the first this long after start. */
const CALL = CALL_MS as number;
const EVERY = EVERY_MS as number;
const FIRST = LOOK.call.firstMs as number;
const net = network();
/** Where `city`'s station is on the map, in tenths, as the page writes it. */
const stationAt = (city: string): number[] => net.stations.get(city).at.map((n: number) => Math.round(n * 10) / 10);
const NO_WRITING = { text: '', labelled: 0, writing: 0, visible: 0 };
/** The board of lamps: 24 columns of 7. */
const BOARD = 24 * 7;
/** An update on its way, for the state. */
const PROGRESS = { from: '0.2.0', to: '9.1.0', message: 'Moving main to v9.1.0.', undo: 'git reset --keep 0123' };
const withProgress = (progress: Record<string, unknown> | null) => {
  const state = machine();
  return { ...state, updates: { ...state.updates!, progress } };
};
/** The page asks for the state this often while the server answers (public/handshake.js POLL_MS). */
const POLL = POLL_MS as number;
/** With no answer for this long it says Bulbboard is not running: public/status.js OFFLINE_AFTER_MS, a module that draws as it loads, so it cannot be imported here. */
const OFFLINE_AFTER = 5000;
const fact = (app: App, key: keyof ScreenFacts) => async () => (await statusActions(app).facts())[key];

test('says Bulbboard is starting, then that it reads your sessions, then shows the board; meanwhile the exchange patches each call through the exchange, and stops with the screen', { tag: '@webkit' }, async ({ app, inServer }) => {
  const status = statusActions(app);
  const reading = machine();
  reading.sources.sessions = { ...reading.sources.sessions, updatedAt: null };
  inServer.state = () => reading;
  const first = inServer.hold((url) => url.startsWith('/api/state'));
  await app.page.clock.install();
  await status.load(app.url());

  // Starting: the words, a live region, modal over the page, the exchange and not the board.
  await expect.poll(status.shown, 'the starting screen').toBe('starting');
  await expect(status.title).toHaveText('One moment, please…');
  await expect(status.detail, 'the detail line says in plain words what it is').toHaveText('Starting Bulbboard…');
  await expect(app.page.locator('#status-message')).toHaveAttribute('role', 'status');
  await expect(app.page.locator('#status-message')).toHaveAttribute('aria-live', 'polite');
  expect(await status.screen.evaluate((s) => s.matches(':modal')), 'over everything, the page under it inert').toBe(true);
  const starting = await status.facts();
  expect([starting.exchange, starting.board], 'the exchange while Bulbboard works, not the board of lamps').toEqual([true, false]);
  expect(starting.stations, 'a ring for each of the largest capitals, and for Warsaw').toBeGreaterThanOrEqual(20);
  expect(await status.focusFilter(), 'the page under the screen takes no focus').toBe(false);
  expect(await status.focusOnScreen()).toBe(true);

  // One call, held still on the page's clock while it is looked at: nine small animations, each as long as the call.
  await expect.poll(async () => (await status.facts()).inCall.length, 'a call').toBe(1);
  await pauseClock(app);
  const call = await status.animations();
  expect(call.durations, 'a call lasts as long as the page says').toEqual([CALL]);
  expect(call.count).toBe(9);
  expect(call.moved.filter((p) => !['offset', 'computedOffset', 'easing', 'composite', 'opacity', 'transform'].includes(p)), 'only the compositor’s properties move').toEqual([]);
  // The lines are one neutral tone, in a call too; the lit route is what shows.
  await expect(status.exchange.locator('.metro-lines'), 'one drawing for every line, one tone').toHaveCount(1);
  expect(await status.paint('.metro-lines', 'stroke')).toBe(await status.tone('--ink-faint'));
  await expect.poll(() => status.exchange.locator('.exchange-spark').evaluateAll((ls) => ls.some((l) => Number(getComputedStyle(l).opacity) > 0.5)), 'the light shows during the call').toBe(true);
  // The light, stopped along its run: at the caller's station as it leaves, on the caller's lit route on its way, at
  // the exchange as it gets there; and from the exchange to the callee's station.
  for (const w of await status.lightAlongItsRun(RUN_OUT, RUN_IN, CALL)) {
    expect(w.off, `the light on its run ${w.run}, at its ${w.at}, is where it should be`).toBeLessThan(1.5);
    expect(w.onRoute, `the light on its run ${w.run}, at its ${w.at}, is on its way along the lines`).toBe(true);
  }
  await expect(app.page.locator('#status-title .status-dots'), 'the title’s … blinks').toHaveCSS('animation-name', 'status-dots');
  await app.page.clock.resume();

  // The first state comes: the sessions are not read yet.
  first.release();
  await expect.poll(status.shown, 'the reading screen').toBe('reading');
  await expect(status.title).toHaveText('One moment, please…');
  await expect(status.detail).toHaveText('Reading your sessions…');
  await expect(app.page.locator('#now-lamps')).toHaveText('Reading your sessions…');

  // They are: the board, the calls stopped, and no new one, even a call's wait later. (Where the focus goes is not
  // asserted: closing the modal screen moves it off in Chromium and WebKit alike, so status.js's blur() after close()
  // could not be seen red in either; merged within this spec.)
  inServer.state = () => machine();
  await status.askNow();
  await expect.poll(status.shown, 'the board').toBeNull();
  await expect.poll(async () => ((f) => f.running + f.inCall.length)(await status.facts()), 'the calls stop once the screen is gone').toBe(0);
  await app.page.clock.runFor(EVERY + 200);
  expect((await status.facts()).inCall, 'no call after the screen is gone').toEqual([]);
});

test('draws the exchange in the page’s language and the stations as open rings of the site’s sizes, writes no city name, calls on while the page is calm and stops while it is hidden', async ({ app, inServer }) => {
  const status = statusActions(app);
  inServer.hold((url) => url.startsWith('/api/state'));
  await app.page.clock.install();
  await status.load(app.url());
  await expect.poll(status.shown, 'the starting screen').toBe('starting');

  // The rings: the exchange larger, an interchange between, a station smallest, as the site draws them.
  const stations = [...net.stations.values()] as Array<{ capital: { city: string }; lines: string[] }>;
  const ofSize = (r: number) => stations.filter((st) => (st.capital.city === HUB ? LOOK.ring.hub : st.lines.length > 1 ? LOOK.ring.interchange : LOOK.ring.station) === r).length;
  expect(await status.ringSizes()).toEqual({ [LOOK.ring.hub]: 1, [LOOK.ring.interchange]: ofSize(LOOK.ring.interchange), [LOOK.ring.station]: ofSize(LOOK.ring.station) });
  expect(ofSize(LOOK.ring.interchange) >= 3 && ofSize(LOOK.ring.station) >= 15, 'some of each').toBe(true);

  // No name on the map, before a call and in one.
  const names = (CAPITALS as Array<{ city: string }>).map((c) => c.city);
  expect(await status.writingOnMap(names), 'no name before a call').toEqual(NO_WRITING);
  await expect.poll(async () => (await status.facts()).inCall.length, 'a call').toBeGreaterThan(0);
  expect(await status.writingOnMap(names), 'and none in a call').toEqual(NO_WRITING);

  // Each light read at full strength: a call rose with its ring apart, the exchange and the answered line gold.
  await status.lightAll();
  expect(await status.paint('.exchange-rose', 'background-color'), 'rose, as a call for you').toBe(await status.tone('--rose'));
  expect(await status.paint('.exchange-gold', 'background-color'), 'gold, as a working lamp').toBe(await status.tone('--gold-mark'));
  expect(await status.paint('.exchange-core', 'background-color'), 'and the exchange it goes through').toBe(await status.tone('--gold-mark'));
  expect([await status.paint('.exchange-ring', 'border-top-style'), await status.paint('.exchange-ring', 'border-top-color')], 'the call’s ring, apart from its face').toEqual(['solid', await status.tone('--lamp-call-ring')]);
  expect(await status.paint('.exchange-route .route-out', 'stroke'), 'the route out lights rose').toBe(await status.tone('--lamp-call-ring'));
  expect(await status.paint('.exchange-route .route-back', 'stroke'), 'and the route back gold').toBe(await status.tone('--gold-mark'));
  await status.unlight();

  // Calm (no focus for a while: the Mac app's window can be in front while the page has none) does not stop the
  // calls, the only sign that something is happening. calm.js sets it after 10 s; when, is test/calm.test.ts's.
  await setFocused(app, false);
  await setCalm(app);
  await watchCalls(app, '#status-exchange');
  await app.page.clock.runFor(2 * EVERY);
  expect(await status.shown()).toBe('starting');
  expect((await callLog(app)).starts.length, 'calls go on under calm').toBeGreaterThanOrEqual(2);
  expect((await status.animations()).states, 'calm does not freeze the exchange').toEqual(['running']);

  // Hidden: the call cut short, nothing moves, and no call comes; shown again, it calls.
  await setHidden(app, true);
  expect(((f) => [f.inCall, f.running])(await status.facts()), 'hidden: the call cut short, nothing moves').toEqual([[], 0]);
  await app.page.clock.runFor(EVERY + 200);
  expect((await status.facts()).inCall, 'no new call while hidden').toEqual([]);
  await setHidden(app, false);
  await app.page.clock.runFor(FIRST);
  expect((await status.facts()).inCall.length, 'a call soon after it is shown again').toBeGreaterThan(0);
  await expect.poll(fact(app, 'running')).toBeGreaterThan(0);
});

test('holds one connected call still with reduced motion, and the board of lamps still in each look', async ({ app, inServer }) => {
  const status = statusActions(app);
  await app.page.emulateMedia({ reducedMotion: 'reduce' });
  inServer.hold((url) => url.startsWith('/api/state'));
  await app.page.clock.install();
  await status.load(app.url());
  await expect.poll(status.shown, 'the starting screen').toBe('starting');
  // Washington to Tokyo, as on the site: a gold dot at each station and a smaller one at the exchange, two routes.
  const still = await status.stillCall();
  expect(still).toEqual({ still: true, opacity: '1', routes: 2, dots: [[...stationAt('Washington, D.C.'), 5], [...stationAt('Tokyo'), 5], [...stationAt('Warsaw'), 4]], lines: still.lines, lightShows: false });
  expect(still.lines, 'the lines').toBeGreaterThanOrEqual(20);
  expect((await status.animations()).count, 'no light travels').toBe(0);
  const before = await status.facts();
  expect(before.running, 'nothing animates').toBe(0);
  await app.page.clock.runFor(EVERY + 200);
  expect(((f) => [f.stations, f.running, f.inCall.length])(await status.facts()), 'the map as it was, still nothing moves').toEqual([before.stations, 0, 0]);
  await expect(app.page.locator('#status-title .status-dots'), 'the … holds still too').toHaveCSS('animation-name', 'none');
  await expect(status.title, 'the words say what it is doing').toHaveText('One moment, please…');
  await expect(status.detail, 'and the line under them says it plainly').toHaveText('Starting Bulbboard…');

  // The board holds still in each look: Quiet is still anyway, and the Calling error does not pulse.
  await status.show({ kind: 'link', title: 'Open Bulbboard again' });
  expect(await status.board('quiet')).toMatchObject({ count: BOARD, allInLook: true, animations: ['none'] });
  await status.show({ kind: 'error', title: 'Bulbboard cannot read its files' });
  expect(await status.board('waiting'), 'Calling under reduced motion: a still, ringed face, every lamp shown in full').toMatchObject({ count: BOARD, allInLook: true, animations: ['none'], allShow: true });
});

test('asks for the link when the page has no token, and shows an error with its cause and a link to help over it, as a board of Calling lamps', async ({ app }) => {
  const status = statusActions(app);
  await status.load(`${app.origin}/?lang=en-US`);
  await expect.poll(status.shown, 'the link screen').toBe('link');
  await expect.poll(() => app.page.locator('#status-message').evaluate((m) => (m as HTMLElement).innerText.replace(/\s+/g, ' ').trim())).toMatch(/^Open Bulbboard again This page keeps its key only while it is open/);
  // The link screen: every lamp of the board Quiet and still, a dark face in its ring; its title is the word.
  expect(await status.board('quiet')).toMatchObject({ count: BOARD, allInLook: true, animations: ['none'], shown: true });
  const quiet = JSON.parse(await app.page.evaluate<string>(lampFactsScript(`document.querySelector('#status-lights .lamp')`))) as LampFacts;
  expect(shapeOf(quiet), 'quiet').toEqual({ problem: null, face: 'full', ring: true, halo: false });
  await expect(status.screen).toHaveAttribute('data-mood', 'quiet');

  // An error comes before the link: its cause, a link to help in a new tab, and the board Calling.
  await status.show({ kind: 'error', title: 'Bulbboard cannot read its files', detail: 'iCloud Drive moved 214 files of Bulbboard out of this Mac.', help: { href: 'https://example.com/help', label: 'How to fix it' } });
  expect(await status.shown(), 'an error comes before the link').toBe('error');
  await expect(status.title).toHaveText('Bulbboard cannot read its files');
  await expect(status.detail).toHaveText('iCloud Drive moved 214 files of Bulbboard out of this Mac.');
  const help = status.actions.getByRole('link', { name: 'How to fix it' });
  await expect(help).toHaveAttribute('href', 'https://example.com/help');
  await expect(help).toHaveAttribute('target', '_blank');
  await expect(status.screen).toHaveAttribute('data-mood', 'alert');
  expect(await status.board('waiting'), 'every lamp of the board a small Calling lamp from lamp(), pulsing').toMatchObject({ count: BOARD, allInLook: true, animations: ['calling'], shown: true });
  // Its pulse stops with calm, as any lamp's does (reduced motion: the test above).
  await setCalm(app);
  expect((await status.board('waiting')).animations, 'calm: the board does not pulse').toEqual(['none']);

  await status.hide('error');
  expect(await status.shown(), 'the link screen again under it').toBe('link');
  await expect(status.screen).toHaveAttribute('data-mood', 'quiet');
  await expect(status.title).toHaveText('Open Bulbboard again');
});

test('says Reconnecting… on the exchange lamp when the server goes for a moment and covers nothing; says Bulbboard isn’t running only after a few seconds; comes back by itself; keeps an update screen up', { tag: '@webkit' }, async ({ app, inServer }) => {
  test.slow();
  const status = statusActions(app);
  await app.page.clock.install();
  await openPage(app);
  await expect(status.chip).toBeVisible();
  expect(await status.focusFilter()).toBe(true);

  // A short miss shows on the lamp only, and goes quiet again: the screen never opened.
  await status.watchScreen();
  await inServer.stop();
  await status.askNow();
  await expect(status.chip, 'Reconnecting on the lamp').toHaveAttribute('data-kind', 'reconnecting');
  await inServer.start();
  await status.askNow();
  await expect(status.chip, 'the lamp goes quiet').toHaveAttribute('data-kind', 'quiet');
  expect(await status.screenOpened(), 'the status screen never opened for a short miss').toBe(false);

  // A longer one: the lamp first, nothing over the page, focus where it was.
  await inServer.stop();
  await status.askNow();
  await expect(status.chip, 'Reconnecting on the lamp').toHaveAttribute('data-kind', 'reconnecting');
  expect(await status.shown(), 'no status screen yet').toBeNull();
  expect(await app.page.evaluate(() => document.querySelector('dialog:modal')), 'nothing modal: the page stays usable').toBeNull();
  expect(await status.focused(), 'focus stays').toBe('filter');
  await expect(status.chipText, 'a word, not colour alone').toHaveText('Reconnecting…');
  await expect(status.chip, 'the name starts with what it shows').toHaveAttribute('aria-label', /^Reconnecting…/);
  await expect(status.chip.locator('.lamp'), 'the lamp is steady: only a call moves').toHaveCSS('animation-name', 'none');
  await expect(status.chip.locator('.lamp'), 'a reconnect is at work: the Working look').toHaveAttribute('data-state', 'busy');

  // After a few seconds the screen says it, not the lamp.
  await expect.poll(status.shown, { message: 'not running', timeout: 20_000 }).toBe('offline');
  await expect(status.chip).not.toHaveAttribute('data-kind', 'reconnecting');
  await expect(status.title).toHaveText('Bulbboard isn’t running');
  await expect(status.detail).toHaveText(/npm start .*Bulbboard app.*login item/);
  await expect(status.retry).toHaveText(/^(Checking again in \d s|Checking…)$/);
  await expect(status.screen).toHaveAttribute('data-mood', 'off');
  const offline = await status.facts();
  expect([offline.board, offline.exchange, offline.inCall.length], 'the exchange, dimmed, and no calls; no board of lamps').toEqual([false, true, 0]);
  await expect(status.exchange, 'dimmed').toHaveCSS('opacity', '0.6');
  await expect(status.exchange.locator('.metro-lines'), 'its lines dashed, out of service').not.toHaveCSS('stroke-dasharray', 'none');
  // Nothing animates and nobody calls, not even after a call would have come: no loop, no cost.
  await app.page.clock.runFor(EVERY + 200);
  expect(((f) => [f.running, f.inCall.length, f.stations])(await status.facts()), 'the map as it was, still').toEqual([0, 0, offline.stations]);
  // A change of the motion setting draws the exchange again; out of service it draws no still call and starts none.
  await app.page.emulateMedia({ reducedMotion: 'reduce' });
  expect((await status.stillCall()).still, 'reduced motion: no still call either, it is not connected').toBe(false);
  await app.page.emulateMedia({ reducedMotion: 'no-preference' });
  expect(((f) => f.running + f.inCall.length)(await status.facts()), 'and none starts when motion is back').toBe(0);
  await expect(app.page.locator('#notice'), 'no alarm bar exists').toHaveCount(0);
  await expect(status.actions.getByRole('button', { name: 'Check now' })).toBeVisible();

  // Back: the page comes back by itself, the lamp quiet, focus where it was.
  await inServer.start();
  await expect.poll(status.shown, { message: 'the page to come back by itself', timeout: 20_000 }).toBeNull();
  await expect(status.chip, 'the lamp is quiet again').toHaveAttribute('data-kind', 'quiet');
  expect(await status.focused(), 'focus back where it was').toBe('filter');

  // A screen a module put up (an update's) stays while a poll misses: the lamp redraws, the screen is not asked again.
  await status.show({ kind: 'update', title: 'Updating to 9.1.0…', detail: 'Installing dependencies.', steps: { at: 3, count: 5 } });
  expect(await status.shown()).toBe('update');
  await inServer.stop();
  await status.askNow();
  await expect(status.chip, 'a missed poll on the lamp').toHaveAttribute('data-kind', 'reconnecting');
  expect(await status.shown(), 'the screen a module put up stays').toBe('update');
});

test('takes over an update: its step, the steps as lamps beside the exchange, and a restart left to you can wait', async ({ app, inServer }) => {
  const status = statusActions(app);
  await openPage(app);
  inServer.state = () => withProgress({ ...PROGRESS, phase: 'switching', at: 1 });
  await status.askNow();
  await expect.poll(status.shown, 'the update screen').toBe('update');
  await expect(status.title).toHaveText('Updating to 9.1.0…');
  await expect(status.detail).toHaveText('Moving main to v9.1.0.');
  expect(await status.steps.evaluateAll((ls) => ls.map((l) => `${(l as HTMLElement).dataset.state}/${(l as HTMLElement).dataset.activity}`))).toEqual(['quiet/idle', 'busy/busy', 'quiet/off', 'quiet/off', 'quiet/off']);
  await expect(app.page.locator('#status-steps .status-step-word'), 'the word beside the lamps').toHaveText('Step 2 of 5');
  const updating = await status.facts();
  expect([updating.exchange, updating.board], 'the exchange, not the board').toEqual([true, false]);
  await expect.poll(async () => (await status.facts()).inCall.length, 'a call').toBeGreaterThan(0);

  inServer.state = () => withProgress({ ...PROGRESS, phase: 'restart-needed', message: 'The files are on 9.1.0. Restart Bulbboard to run it.', at: 2 });
  await status.askNow();
  await expect(status.title, 'restart needed').toHaveText('Restart Bulbboard to finish');
  await expect(status.detail).toHaveText('The files are on 9.1.0. Restart Bulbboard to run it.');
  const later = status.actions.getByRole('button', { name: 'Later' });
  await expect(later, 'a restart left to you can wait').toBeVisible();
  await later.click();
  await expect.poll(status.shown, 'Later puts it away').toBeNull();
  await expect(status.chipText).toHaveText('Restart needed');
});

test('stays away while the page works, so a folder macOS blocked shows in the Inbox with its buttons usable; and says a state the page cannot draw is the page’s fault, not a server that is not answering', async ({ app, inServer }) => {
  const status = statusActions(app);
  const blocked = machine();
  const folder = `${blocked.home}/Documents/ada-labs`;
  blocked.needsYou.push({
    kind: 'folder-access',
    folders: [folder],
    sessions: [{ name: 'ada-labs-b7', id: 'd0a1b2c3', cwd: folder, refusedStart: true, running: true, detail: 'exit 1 before init: Error: EPERM: operation not permitted, uv_cwd' }],
    probe: null,
    version: '2.1.322',
    weight: 'blocking',
  } as never);
  inServer.state = () => blocked;
  // The page's clock, so the test makes each poll happen (POLL) and can let the seconds pass that make a server away.
  await app.page.clock.install();
  await openPage(app, 'inbox');
  const entry = app.page.locator('#needs-list [data-kind="folder-access"]');
  await expect(entry, 'the folder-access entry, in the Inbox').toBeVisible();
  expect(await status.shown(), 'no status screen over a working page').toBeNull();
  await expect(app.page.locator('#needs')).toBeVisible();
  const tryAgain = entry.getByRole('button', { name: 'Try again' });
  await tryAgain.focus();
  await expect(tryAgain, 'not inert: its buttons take focus').toBeFocused();

  // A state the page cannot draw (no repos list): a bug in the page, while the server answers.
  const errors: string[] = [];
  app.page.on('console', (m) => void (m.type() === 'error' && errors.push(m.text())));
  inServer.state = () => ({ ...machine(), repos: null });
  const drawFailures = () => errors.filter((e) => /could not draw/.test(e)).length;
  await app.page.clock.runFor(POLL);
  await expect.poll(drawFailures, 'the next poll got the state it cannot draw').toBe(1);
  const toast = app.page.locator('#palette-toast');
  await expect(toast, 'said at once').toHaveAttribute('role', 'alert');
  await expect.poll(() => toast.evaluate((t) => (t as HTMLElement).innerText.replace(/\s+/g, ' ').trim())).toMatch(/^The page could not draw what Bulbboard sent \(.+\)\. Bulbboard itself answered\. Reload the page.* Reload ×$/);
  await expect(app.page.locator('#notice'), 'no bar').toHaveCount(0);
  await expect(status.chip, 'the lamp is rose, with a word').toHaveAttribute('data-kind', 'failed');
  await expect(status.chip).toHaveAttribute('data-state', 'bad');
  await expect(status.chipText).toHaveText('Page error');
  expect(await status.shown(), 'no status screen: no Starting…, Reconnecting… or not running').toBeNull();
  expect(errors.some((e) => /could not draw/.test(e) && /TypeError/.test(e)), `the error in the console, with its cause: ${errors.join(' | ')}`).toBe(true);
  // And it stays so while the state stays one the page cannot draw: each answer is an answer, so the poll keeps its
  // pace and, past the seconds after which a server that does not answer is said not to run, nothing covers the page.
  // (The console line comes as the page handles the answer, in the task that also sets the next poll's timer.)
  for (let since = POLL; since < OFFLINE_AFTER + POLL; since += POLL) {
    await app.page.clock.runFor(POLL);
    await expect.poll(drawFailures, `one poll each ${POLL} ms, the pace of a server that answers (${since} ms on)`).toBe(1 + since / POLL);
  }
  expect(await status.shown(), 'still no status screen: the server answered every time').toBeNull();
  await expect(status.chipText).toHaveText('Page error');

  // The server was never in doubt: the next state it sends is drawn, and the toast goes.
  inServer.state = () => machine();
  await app.page.clock.runFor(POLL);
  await expect(toast).toBeHidden();
  await expect(status.chip).toHaveAttribute('data-kind', 'quiet');
  expect(await status.shown()).toBeNull();
});

test.describe('the exchange, on its own', () => {
  // The page without its token: its scripts load, and each exchange is built here in a stage of its own, on the
  // page's clock stopped where it is: only the test moves it, so each call comes exactly when the page says.
  test.beforeEach(async ({ app }) => {
    await app.page.clock.install();
    await statusActions(app).load(`${app.origin}/?lang=en-US`);
    await pauseClock(app);
  });

  test('draws every capital whatever the seed, the seed picks the calls; starts a call every 3.6 s, each over after 4.8 s, two in flight at most, and stops every call and timer on stop; waits while the page is hidden and goes on when it is shown; holds still with reduced motion: one call, no timer', async ({ app }) => {
    // Two tests' journeys in one (merged within this spec): two tests' time.
    test.setTimeout(test.info().timeout * 2);
    const own = ownExchange(app);
    const firstCall = async (seed: number) => {
      await own.make(seed);
      await own.start();
      await app.page.clock.runFor(FIRST);
      const { inCall } = await own.facts();
      await own.stop();
      return inCall;
    };
    const cities = await own.make(11);
    expect(await own.make(12), 'every capital whatever the seed').toEqual(cities);
    expect(cities.length >= 20 && !cities.includes(HUB), 'every station but the exchange can call').toBe(true);
    const call = await firstCall(11);
    expect(call).toHaveLength(1);
    expect(await firstCall(11), 'the same seed, the same call').toEqual(call);
    expect(await firstCall(12), 'another seed, another call').not.toEqual(call);

    await own.make(5);
    expect((await own.facts()).pending, 'nothing runs before start').toBe(0);
    await watchCalls(app, '#own');
    await own.start();
    expect((await own.facts()).pending, 'the first call waits its moment').toBe(1);
    await app.page.clock.runFor(FIRST);
    expect(((f) => [f.calls, f.inCall.length, f.routes])(await own.facts()), 'one call, in a slot of the two, each with the two routes it can light').toEqual([1, 1, 4]);
    await app.page.clock.runFor(3 * EVERY);
    const log = await callLog(app);
    expect([log.starts.length, log.ends.length], 'four calls in 10.8 s, the first two over').toEqual([4, 2]);
    expect(log.starts.slice(1).map((t, i) => t - log.starts[i]!), 'one every 3.6 s').toEqual([EVERY, EVERY, EVERY]);
    expect(log.ends.map((t, i) => t - log.starts[i]!), 'each over 4.8 s after it starts').toEqual(log.ends.map(() => CALL));
    expect(log.most, 'two in flight at most, the first still holding as the second starts').toBe(2);

    await own.stop();
    expect(((f) => [f.running, f.pending, f.inCall.length, f.animations])(await own.facts()), 'stop ends every call, timer and light').toEqual([false, 0, 0, 0]);
    const calls = (await own.facts()).calls;
    await app.page.clock.runFor(2 * EVERY);
    expect((await own.facts()).calls, 'no call after stop').toBe(calls);

    // Hidden, it waits; shown, it goes on; with reduced motion it holds one call still, and nothing waits.
    await own.make(6);
    await setHidden(app, true);
    await own.start();
    expect(((f) => [f.running, f.calls, f.pending])(await own.facts()), 'started hidden: nothing runs').toEqual([true, 0, 0]);
    await setHidden(app, false);
    await app.page.clock.runFor(FIRST);
    expect(((f) => [f.calls, f.pending > 0])(await own.facts()), 'shown: a call, and the next one waits').toEqual([1, true]);
    await setHidden(app, true);
    expect(((f) => [f.pending, f.inCall.length, f.animations])(await own.facts()), 'hidden again: no timer, no call, no light').toEqual([0, 0, 0]);
    await setHidden(app, false);
    await own.stop();

    await own.make(9, false);
    await own.start();
    expect(((f) => [f.pending, f.inCall.length, f.still, f.animations])(await own.facts()), 'reduced motion: the still call, nothing waits or moves').toEqual([0, 0, true, 0]);
    await own.stop();
    expect((await own.facts()).still).toBe(false);
  });
});
