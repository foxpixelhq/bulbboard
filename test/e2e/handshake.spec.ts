// The page's proof before it sends the token, on the real server code in this process (R-in) (was the browser part of
// test/handshake.test.ts, 17 tests, and the browser case of test/launch.test.ts): the page asks the server on its port to
// prove it holds the token (/api/hello) before the token goes there, and keeps the token in memory only. Only a server
// the test controls can stop between two polls, let another program take its port, answer a proof late, hold a read or
// a write on its way, or be an older build, so these run on R-in. What /api/hello answers, and the gate's own rules
// on a clock the test sets, stay node tests (test/handshake.test.ts); so does how `bulbboard open` writes the redirect
// page (test/launch.test.ts). The security cases of test/e2e/INVENTORY.md each have their own test here: the token
// goes only to a server that proved it holds it and nothing to a program that took the port (the second and third
// tests); no token in any browser store, and a reload asks for the link again (the first).
import { mkdirSync } from 'node:fs';
import { request } from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { WebSocket } from 'ws';
import { IN_BUILD, expect, inServerTest as test, machine, tempDir } from './fixtures.ts';
import { FIRST_DRAW_MS, handshakeActions, paths } from './actions/handshake.ts';
import { pauseClock } from './actions/status.ts';
import { openSettings, openSettingsSection } from './global.ts';
// @ts-expect-error: plain JavaScript served to the page, without types.
import { IN_TOUCH_MS, POLL_MS, PROOF_FRESH_MS } from '../../public/handshake.js';
import { openPage as writeRedirect } from '../../src/launch.ts';
import type { Runner } from '../../src/run.ts';
import { result, rotateConfirmed } from '../helpers.ts';

/** How old a proof may be when the token goes out on it. */
const FRESH = PROOF_FRESH_MS as number;
/** What the page says when the server on its port did not prove it holds the token. */
const NO_PROOF = 'could not prove it is your Bulbboard';
/** Questions any program may get: the proof, and which build it runs (version.js), neither with the token. */
const isQuestion = (url: string) => url.startsWith('/api/hello?nonce=') || url === '/api/version';

// A first draw may take a minute on a busy Mac (FIRST_DRAW_MS); a test waits for one or two besides its own steps.
test.describe.configure({ timeout: 3 * FIRST_DRAW_MS });

test('opens from the redirect page bulbboard open writes, signs in with the token of its link, keeps it in no store, and after a reload sends nothing and asks for the link again', { tag: '@webkit' }, async ({ app, inServer, guard, scratch }) => {
  const hand = handshakeActions(app, inServer);
  // The redirect file `bulbboard open` hands the browser, which leads to the page with the token (src/launch.ts).
  const dir = scratch('open');
  const opener: Runner = async (command) => result({ stdout: command === '/usr/bin/osascript' ? '/Applications/Google Chrome.app\n' : '' });
  expect(await writeRedirect(`${inServer.origin}/#token=${inServer.token}`, dir, opener, 'darwin'), 'the redirect page written').toBeNull();
  guard.allow('null'); // the redirect file itself, on disk
  await app.page.clock.install();
  await hand.load(pathToFileURL(path.join(dir, 'open.html')).href);
  await expect(app.page, 'on the page, the token out of the address bar').toHaveURL(new RegExp(`^${inServer.origin}/\\?open=[0-9a-f]{32}$`));
  await hand.honestly(() => hand.readState(), 'the page read the state with the token from its link');
  expect(await hand.stores(), 'no store holds the token').not.toContain(inServer.token);

  // An older version kept the token in its stores; a reload neither uses nor keeps it.
  await hand.storeTokenAsBefore(inServer.token);
  const sent: Array<{ path: string; auth: boolean }> = [];
  app.page.on('request', (r) => void sent.push({ path: new URL(r.url()).pathname, auth: 'authorization' in r.headers() }));
  await app.page.reload();
  const screen = app.page.locator('#status-screen');
  await expect(screen).toHaveAttribute('data-kind', 'link');
  await expect.poll(() => app.page.locator('#status-message').evaluate((m) => (m as HTMLElement).innerText)).toMatch(/^Open Bulbboard again\n[\s\S]*bulbboard open in a terminal/);
  await expect(app.page.locator('#palette-toast'), 'no alarm').toBeHidden();
  expect(await hand.stores(), 'the old token is gone from both stores').toBe('[[],[]]');
  // Two polls' time on the page's clock: it asks no question, and sends no token.
  await app.page.clock.runFor(2 * (POLL_MS as number));
  expect(sent.filter((r) => r.path.startsWith('/api/') || r.auth), 'not a question, and no token').toEqual([]);
});

test('sends the token to Bulbboard, and not to the program that takes its port next, on a page 10 times slower', async ({ app, inServer, browserName }) => {
  const hand = handshakeActions(app, inServer);
  // The page runs 10 times slower in Chromium, as on the busy Mac this once failed on (load ~55), without loading this one.
  if (browserName === 'chromium') await (await app.page.context().newCDPSession(app.page)).send('Emulation.setCPUThrottlingRate', { rate: 10 });
  await hand.load(app.url());
  await hand.honestly(() => hand.readState(), 'the page read the state');
  const first = (path: string) => inServer.asked.findIndex((r) => r.url.startsWith(path));
  expect(first('/api/hello?'), 'proof first').toBeLessThan(first('/api/state'));

  // Bulbboard stops between two polls, as it does when you quit it: longer after the page's last question than a
  // proof stays good. (Stopped sooner, a request the proof had just cleared could still reach the next program:
  // docs/security-model.md.)
  await expect.poll(() => Date.now() - inServer.asked.at(-1)!.at, { message: 'the page to go quiet until its next poll', timeout: FIRST_DRAW_MS }).toBeGreaterThan(FRESH + 500);
  const handed = inServer.asked.length;
  await inServer.handOver();
  await expect(app.page.locator('body'), 'the page says so').toContainText(NO_PROOF, { timeout: FIRST_DRAW_MS });
  // A poll later, still only questions there, and nothing of the token.
  const said = inServer.asked.length;
  await expect.poll(() => hand.toOther(said).filter((r) => r.url.startsWith('/api/hello?')).length, 'the next poll asks the program again').toBeGreaterThan(0);
  expect(paths(hand.toOther(handed).filter((r) => !isQuestion(r.url) && r.url.startsWith('/api/'))), 'only questions').toEqual([]);
  expect(paths(hand.withToken(handed)), 'nothing of the token').toEqual([]);
});

test('sends no token on a proof that comes back late, once another program holds the port', async ({ app, inServer }) => {
  const hand = handshakeActions(app, inServer);
  // A page under load can get to the answer of /api/hello long after Bulbboard sent it. Here that answer waits: the first
  // question after the page's first state (the Inbox reading a waiting session's screen as it draws) is answered only
  // after Bulbboard stopped, another program took the port, and the proof went stale on the page's clock. Its
  // connection closes after the answer, so the page's next request takes a new one: to the program.
  const stateServed = () => inServer.asked.some((r) => r.url === '/api/state' && r.by === 'bulbboard');
  const late = inServer.hold((url) => url.startsWith('/api/hello?') && stateServed(), { answer: true });
  await app.page.clock.install();
  await hand.load(app.url('inbox'));
  await hand.honestly(() => late.count() > 0, 'a question after the first state');
  // The page's clock stops (no poll of its own meanwhile), the port changes hands, and the page's wall clock moves on.
  await pauseClock(app);
  const now = await app.page.evaluate(() => Date.now());
  // Nothing else on its way back from Bulbboard (a request still on its way could be sent again to the program: docs/security-model.md).
  await expect.poll(() => inServer.unanswered(), { message: 'no other answer on its way', timeout: FIRST_DRAW_MS }).toBe(0);
  const handed = inServer.asked.length;
  await inServer.handOver();
  await app.page.clock.setSystemTime(now + FRESH + 500);
  late.release();
  await expect.poll(() => hand.toOther(handed).length, 'the page turns to the port again').toBeGreaterThan(0);
  await app.page.clock.resume();
  // The next poll finds no proof at the port, so the page says so: nothing more is coming for the read.
  await expect(app.page.locator('body'), 'the page says so').toContainText(NO_PROOF, { timeout: FIRST_DRAW_MS });
  expect(paths(hand.withToken(handed).filter((r) => r.by === 'other')), 'nothing of the token').toEqual([]);
});

test('while another program holds the port: cuts off a read on its way, leaves a write on its way, starts no read as it draws, says when it does not know how a write ended, and reads once Bulbboard proved itself again', async ({ app, inServer }) => {
  // Several waits up to FIRST_DRAW_MS each in one journey: more than the 30 s of a short test.
  test.setTimeout(test.info().timeout * 4);
  const hand = handshakeActions(app, inServer);
  const reads = inServer.hold((url) => url === '/api/actions/sessions.read');
  const writes = inServer.hold((url) => url === '/api/actions/terminals.open');
  await app.page.clock.install();
  await hand.load(app.url('inbox'));
  await hand.honestly(() => reads.count() > 0, 'the Inbox asks for the waiting session’s screen');
  // "Answer in its terminal" is a write: Bulbboard has it when the port changes hands, and may have done its work.
  await app.page.getByRole('button', { name: 'Answer in its terminal' }).click();
  await expect.poll(() => writes.count(), 'the write reaches Bulbboard').toBe(1);
  expect([reads.dropped, writes.dropped], 'both on their way').toEqual([[], []]);

  // The port changes hands; the next poll finds no proof. The read is cut off; the write waits for its answer. Nothing
  // else is on its way back from Bulbboard then (a request on its way could be sent again to the program: docs/security-model.md).
  await expect.poll(() => inServer.unanswered(), { message: 'no other answer on its way', timeout: FIRST_DRAW_MS }).toBe(0);
  const handed = inServer.asked.length;
  await inServer.handOver();
  await hand.askNow();
  await expect(app.page.locator('body')).toContainText(NO_PROOF, { timeout: FIRST_DRAW_MS });
  await expect.poll(() => reads.dropped, 'the page drops the read').toEqual(['/api/actions/sessions.read']);
  expect(writes.dropped, 'the write is still on its way').toEqual([]);

  // Read again draws the Inbox anew, which reads the screen as it draws: not before a poll proved the server. (The status
  // screen over the page says why, so the press goes to the button itself: it stands for anything that draws the Inbox.)
  const before = inServer.asked.length;
  await app.page.getByRole('button', { name: 'Read again' }).dispatchEvent('click');
  await expect(app.page.locator('#inbox-detail .screen-preview')).toContainText('Reading…');
  await hand.askNow();
  await expect.poll(() => hand.since(before).length, 'the next poll asks').toBeGreaterThan(0);
  expect(hand.since(before)[0]!.url, 'the first thing asked is the poll’s question').toMatch(/^\/api\/hello\?/);
  expect(paths(hand.since(before).filter((r) => r.url === '/api/actions/sessions.read' || r.auth)), 'no read, and no token').toEqual([]);

  // Nothing answers on the port any more: the write's connection ends, and the page says it does not know how it ended.
  await inServer.stop();
  await expect(app.page.locator('#inbox-detail .flash')).toHaveText('Bulbboard did not answer. The action may or may not have run: check before you try it again.', { timeout: FIRST_DRAW_MS });

  // Bulbboard is back; a poll proves it, and then the Inbox reads the screen: also when the state comes later than
  // IN_TOUCH_MS (6 s) after the poll's question left on the page's clock, as on a Mac under load.
  reads.release();
  const lateState = inServer.hold((url) => url === '/api/state');
  await inServer.start();
  const back = inServer.asked.length;
  await hand.askNow();
  await expect.poll(() => lateState.count(), 'the poll’s state on its way').toBeGreaterThan(0);
  await app.page.clock.setSystemTime((await app.page.evaluate(() => Date.now())) + (IN_TOUCH_MS as number) + 500);
  lateState.release();
  // (Not `honestly`: the status screen still says the server did not prove itself until this poll's state is drawn.)
  await expect.poll(() => hand.since(back).some((r) => r.url === '/api/actions/sessions.read' && r.by === 'bulbboard'), { message: 'the screen read again', timeout: FIRST_DRAW_MS }).toBe(true);
  expect(paths(hand.withToken(handed).filter((r) => r.by === 'other')), 'no token while another program held the port').toEqual([]);
});

test('opens a terminal socket only once the server proved it holds the token, closes one still opening when the poll fails, counts a socket that failed as a failure, and after a token rotation the terminal says so and does not get back in', async ({ app, inServer }) => {
  // A long journey whose waits run up to FIRST_DRAW_MS each: the 30 s of one short test would end it before them.
  test.setTimeout(test.info().timeout * 4);
  const hand = handshakeActions(app, inServer);
  inServer.state = () => machine(true);
  await app.page.clock.install();

  // Where the proof holds, the socket opens with the token; held unanswered, it is still opening when the port changes hands.
  const opening = inServer.hold((url) => url.startsWith('/api/terminals/'));
  await hand.load(app.url());
  await hand.honestly(() => opening.count() > 0, 'the terminal socket starts opening');
  expect(inServer.asked.find((r) => r.upgrade)!.protocol, 'with the token in its protocol').toContain(`t.${inServer.token}`);
  // The port changes hands once the reads the first state started are answered, the socket alone still on its way: a
  // request still on its way would be sent again by the browser to whatever holds the port then, on a new connection,
  // the window docs/security-model.md leaves open ("What is left"). This test is about the socket.
  await expect.poll(() => paths(hand.since().filter((r) => !r.upgrade && r.auth)), { message: 'the reads the first state starts', timeout: FIRST_DRAW_MS }).toEqual(expect.arrayContaining(['bulbboard /api/modules', 'bulbboard /api/actions/sessions.read']));
  await expect.poll(() => inServer.unanswered(), { message: 'and their answers', timeout: FIRST_DRAW_MS }).toBe(0);
  const handed = inServer.asked.length;
  await inServer.handOver();
  await hand.askNow();
  await expect.poll(() => opening.dropped.length, { message: 'the page closes the socket', timeout: FIRST_DRAW_MS }).toBeGreaterThan(0);
  expect(paths(hand.toOther(handed).filter((r) => r.upgrade || r.auth)), 'no socket after the port changed hands, and no token').toEqual([]);

  // A socket that fails to open voids the proof, as a failed request does: until the next poll proves the server
  // again, no read starts as the Inbox draws. The socket waits at the port until the page's clock is stopped (no poll
  // and no socket of its own meanwhile), then its connection fails.
  opening.release();
  await inServer.start();
  const failing = inServer.hold((url) => url.startsWith('/api/terminals/'));
  await hand.watchSockets();
  await hand.load(app.url('inbox'));
  await hand.honestly(() => failing.count() > 0 && inServer.asked.some((r) => r.url === '/api/actions/sessions.read'), 'the socket starts opening and the screen is read');
  await pauseClock(app);
  failing.cut();
  await expect.poll(hand.socketsClosed, 'the socket failed, and the page took it').toBeGreaterThan(0);
  const before = inServer.asked.length;
  await app.page.getByRole('button', { name: 'Read again' }).click();
  await expect(app.page.locator('#inbox-detail .screen-preview')).toContainText('Reading…');
  // The page's clock goes on: its next poll proves the server, and only then the read starts.
  await app.page.clock.resume();
  await hand.askNow();
  await hand.honestly(() => hand.since(before).some((r) => r.url === '/api/actions/sessions.read'), 'the read after the next poll');
  const seq = hand.since(before).map((r) => r.url);
  expect(seq.indexOf('/api/state'), `the read waited for the poll: ${seq.join(', ')}`).toBeGreaterThan(-1);
  expect(seq.indexOf('/api/state')).toBeLessThan(seq.indexOf('/api/actions/sessions.read'));
  await expect(app.page.locator('body'), 'the terminal says it lost the socket').toContainText('Disconnected from Bulbboard');

  // The port changes hands right after the state that lists the terminal: its socket never opens.
  inServer.onAnswered((url) => url === '/api/state', () => void inServer.handOver());
  const fresh = inServer.asked.length;
  await hand.load(app.url());
  await expect.poll(() => hand.toOther(fresh).some((r) => r.url.startsWith('/api/hello?')), { message: 'a question after the port changed hands', timeout: FIRST_DRAW_MS }).toBe(true);
  const asked = inServer.asked.length;
  await expect.poll(() => hand.toOther(asked).filter((r) => r.url.startsWith('/api/hello?')).length, 'and on the next poll').toBeGreaterThan(0);
  // What this proves: no socket, and so no token, reaches the program that took the port. A socket at Bulbboard before
  // the hand-over is allowed (the hand-over runs after the state is answered, and a loaded Mac lets the page ask first).
  expect(paths(hand.toOther(fresh).filter((r) => r.upgrade)), 'no socket at the other program, so no token in one').toEqual([]);
  expect(paths(hand.toOther(fresh).filter((r) => r.auth)), 'no request with the token either').toEqual([]);

  // A rotation closes the open terminal with its reason, and the old token does not get a socket again.
  const sockets: WebSocket[] = [];
  await inServer.start({
    rotateToken: async () => 'rotated-token-9876543210',
    connectTerminal: (_id, ws) => {
      sockets.push(ws);
      return true;
    },
  });
  await hand.load(app.url());
  await hand.honestly(() => sockets.length === 1, 'the terminal socket');
  expect((await rotateConfirmed(inServer.origin, inServer.token)).status, 'rotated').toBe(200);
  await expect(app.page.locator('body'), 'the terminal says why it closed').toContainText('Bulbboard’s token was rotated');
  await expect(app.page.locator('body'), 'the page asks for the new link').toContainText('this page’s link is out of date', { timeout: FIRST_DRAW_MS });
  expect(sockets, 'no socket got in again with the old token').toHaveLength(1);
});

test('reloads after an update signed in only once the new server proved it holds the token, says why it did not reload when it cannot, and does the same for a Settings › Modules link', async ({ app, inServer }) => {
  // Three journeys in one, each with waits up to FIRST_DRAW_MS (a run on a busy Mac took 237 s): more than the 30 s of a short test.
  test.setTimeout(test.info().timeout * 6);
  const hand = handshakeActions(app, inServer);
  const restarting = () => {
    const state = machine();
    return { ...state, updates: { ...state.updates!, progress: { phase: 'restarting', from: '0.2.0', to: '9.1.0', message: 'Restarting.', undo: 'git reset --keep 0123', at: 1 } } };
  };
  /** The new server after the update, which reopened the tabs. */
  const updated = () => {
    const state = machine();
    return { ...state, updates: { ...state.updates!, startedAt: state.updates!.startedAt + 60_000, current: '9.1.0', tabsRestored: true, progress: null } };
  };
  const chipText = app.page.locator('#version-chip .chip-text');

  // Bulbboard restarts and the new one proves itself: the page reloads, and signs in again.
  inServer.state = restarting;
  await hand.load(app.url());
  await hand.honestly(async () => (await chipText.textContent()) === 'Restarting…', 'the page follows the update');
  await hand.mark();
  await inServer.stop();
  inServer.state = updated;
  await inServer.start();
  const before = inServer.asked.length;
  await hand.askNow();
  await expect.poll(hand.reloaded, { message: 'the page reloads itself', timeout: FIRST_DRAW_MS }).toBe(true);
  await hand.honestly(() => hand.readState(before), 'the reloaded page signs in');
  await expect(app.page.locator('#status-screen')).toBeHidden();
  expect(await hand.stores(), 'no store holds the token').not.toContain(inServer.token);

  // Again, but the port changes hands right after the new server's first state: no reload, and the page says why.
  inServer.state = restarting;
  await hand.load(app.url('repos', { again: '1' }));
  await hand.honestly(async () => (await chipText.textContent()) === 'Restarting…', 'the page follows the update');
  await hand.mark();
  inServer.state = updated;
  inServer.onAnswered((url) => url === '/api/state', () => void inServer.handOver());
  const handed = inServer.asked.length;
  await hand.askNow();
  await expect(chipText, 'the lamp says it did not reload').toHaveText('Not reloaded', { timeout: FIRST_DRAW_MS });
  await expect(app.page.locator('#status-title'), 'the status screen says why the page sends no token').toHaveText('Bulbboard did not prove it is yours');
  // Under it, the lamp's panel says what did not happen, and only that: no "Updating to…" line of an update on its way.
  await app.page.locator('#version-chip').dispatchEvent('click');
  await expect(app.page.locator('#exchange-panel')).toBeVisible();
  await expect(app.page.locator('#exchange-panel')).toContainText(/Bulbboard 9\.1\.0 is running, but this page did not reload\. The server on this port could not prove it is your Bulbboard/);
  await expect(app.page.locator('#exchange-panel .update-progress .update-line'), 'no progress line beside the problem').toHaveCount(0);
  expect(await hand.reloaded(), 'not reloaded').toBe(false);
  expect(paths(hand.withToken(handed).filter((r) => r.by === 'other')), 'no token after the port changed hands').toEqual([]);

  // A Settings › Modules link reloads the page signed in: not when another program holds the port. A toast, not a bar.
  // Settings has that section only while a module is installed or the page is without modules, so the page is opened without them
  // and the link is the one that brings them back.
  inServer.state = () => machine();
  await inServer.start();
  await openPageAgain({ modules: 'off' });
  await openSettings(app);
  await openSettingsSection(app, 'modules');
  const modulesOff = app.page.getByRole('dialog', { name: 'Settings' }).getByRole('link', { name: 'Open the page with modules' });
  await expect(modulesOff).toBeVisible();
  const taken = inServer.asked.length;
  await inServer.handOver();
  await hand.mark();
  await modulesOff.click();
  const toast = app.page.locator('#palette-toast');
  await expect(toast).toContainText(NO_PROOF, { timeout: FIRST_DRAW_MS });
  await expect(toast).toHaveAttribute('data-tone', 'bad');
  await expect(app.page.locator('#notice'), 'no bar').toHaveCount(0);
  expect(await hand.reloaded(), 'not reloaded').toBe(false);
  expect(paths(hand.withToken(taken).filter((r) => r.by === 'other')), 'no token to the program').toEqual([]);

  async function openPageAgain(query: Record<string, string> = {}) {
    await hand.load(app.url('repos', { again: '2', ...query }));
    await hand.honestly(() => app.page.locator('#status-screen').isHidden(), 'the page draws');
  }
});

test('tells an out-of-date link, an older Bulbboard and a stranger apart, and sends none of them the token', async ({ app, inServer }) => {
  const hand = handshakeActions(app, inServer);
  const title = app.page.locator('#status-title');
  const detail = () => app.page.locator('#status-detail').evaluate((d) => (d as HTMLElement).innerText);

  // A link with a token the server does not hold: it cannot prove itself to it, and the link is likely old.
  await hand.load(`${inServer.origin}/?lang=en-US#/repos&token=stale-token-0123456789`);
  await expect(app.page.locator('body')).toContainText('this page’s link is out of date', { timeout: FIRST_DRAW_MS });
  await expect(title).toHaveText('Bulbboard did not prove it is yours');
  expect(await detail()).toMatch(/open its page again \(bulbboard open in a terminal\)/);
  expect(paths(hand.withToken(0, 'stale-token-0123456789')), 'no request carried a token').toEqual([]);

  // A Bulbboard from before builds were told, sending the page files as they are on disk: older, not a stranger.
  let from = inServer.asked.length;
  await inServer.handOver(await inServer.olderBulbboard(null, null));
  await hand.load(app.url());
  await expect(title, 'the status screen says so').toHaveText('Bulbboard is older than this page', { timeout: FIRST_DRAW_MS });
  const older = await detail();
  expect(older).toMatch(/^This page comes from the files on disk, and port \d+ runs a Bulbboard from before this page, which cannot prove itself the way this page asks\./);
  expect(older).toMatch(/Restart Bulbboard to run the files on disk: press Ctrl\+C where npm start runs and start it again, or quit the Mac app and open it again; the login item restarts with launchctl kickstart -k gui\/\$\(id -u\)\/com\.bulbboard\.server\./);
  expect(older).toMatch(/Until it proves itself, the page sends it no token\.$/);
  await expect(app.page.locator('body')).not.toContainText(/did not prove it is yours/i);
  expect(paths(hand.withToken(from)), 'no request carried the token').toEqual([]);

  // One that tells its build: both builds are named.
  from = inServer.asked.length;
  await inServer.handOver(await inServer.olderBulbboard({ version: '0.2.0', commit: 'a'.repeat(40) }, IN_BUILD));
  await hand.load(app.url('repos', { again: '1' }));
  await expect(title).toHaveText('Bulbboard is older than this page', { timeout: FIRST_DRAW_MS });
  expect(await detail()).toMatch(/^This page comes from the files on disk \(0\.3\.0 \(ccccccc\)\), and port \d+ runs Bulbboard 0\.2\.0 \(aaaaaaa\), which cannot prove itself/);
  expect(paths(hand.withToken(from)), 'no request carried the token').toEqual([]);

  // One of the same build that cannot prove itself is a stranger.
  from = inServer.asked.length;
  await inServer.handOver(await inServer.olderBulbboard({ version: IN_BUILD.version, commit: IN_BUILD.commit }, IN_BUILD));
  await hand.load(app.url('repos', { again: '2' }));
  await expect(title).toHaveText('Bulbboard did not prove it is yours', { timeout: FIRST_DRAW_MS });
  expect(paths(hand.withToken(from)), 'no request carried the token').toEqual([]);

  // A Bulbboard from after the proof and before builds: it proves itself, and neither its state nor its page names a
  // build. The lamp's panel lists the newer files, with no restart to ask that server for.
  inServer.state = () => {
    const state = machine();
    delete (state.updates as Partial<NonNullable<typeof state.updates>>).build;
    return state;
  };
  await inServer.start({ build: null });
  await hand.load(app.url('repos', { again: '3' }));
  await hand.honestly(async () => (await app.page.locator('#version-chip').getAttribute('data-kind')) === 'todo', 'the lamp');
  await app.page.locator('#version-chip').click();
  const stale = app.page.locator('#exchange-panel [data-row="stale"]');
  await expect.poll(() => stale.evaluate((r) => (r as HTMLElement).innerText.replace(/\s+/g, ' ').trim())).toMatch(/^Bulbboard on disk is newer than the one running This page comes from the files on disk, and the server that runs is too old to restart from here\./);
  await expect(stale.getByRole('button'), 'that server has no restart to ask for').toHaveCount(0);
});

// The harness the tests above stand on (test/e2e/fixtures.ts, hold with `answer`): a request released before Bulbboard has
// its answer ready gets that answer as soon as it is, instead of waiting for a release that already came.
test('the harness: a request held with its answer and released before Bulbboard answers it still gets the answer', async ({ inServer }) => {
  const held = inServer.hold((url) => url === '/api/actions/sessions.read', { answer: true });
  const body = JSON.stringify({ id: 'd0a1b2c3' });
  let status = 0;
  const req = request(`${inServer.origin}/api/actions/sessions.read`, {
    method: 'POST',
    headers: { authorization: `Bearer ${inServer.token}`, origin: inServer.origin, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
  });
  req.on('response', (res) => res.resume().on('end', () => void (status = res.statusCode ?? -1))).on('error', () => void (status = -1));
  req.flushHeaders();
  // Bulbboard has the request and waits for its body, so it can answer only after the release.
  await expect.poll(() => held.count(), 'the request is held').toBe(1);
  held.release();
  req.end(body);
  await expect.poll(() => status, 'the answer arrives').toBe(200);
});

// So that a page that never read the state says why where only its message is left (a CI run): the same wait runs out for a
// page that asked and drew, and for one whose own thread stands still.
test('the harness: a wait that runs out says whether the page still answers and what the server was asked', async ({ app, inServer }) => {
  const hand = handshakeActions(app, inServer);
  await hand.load(app.url());
  await hand.honestly(() => hand.readState(), 'the page read the state');
  const saw = () => hand.honestly(() => false, 'what never comes', 300).then(() => 'no error', (err: Error) => err.message);
  const alive = await saw();
  expect(alive).toMatch(/^what never comes: not within 300 ms\nthe page: complete, visible, its status screen says ""\nthe server: \d+ requests, \d+ not answered yet; the last ones:\n/);
  expect(alive).toMatch(/\d+ ms ago bulbboard \/api\/state with the token/);
  expect(alive, 'the token itself is not in it').not.toContain(inServer.token);
  // Its thread waits for an answer the server holds, until the message is there: no time to guess.
  const still = inServer.hold((url) => url === '/api/hello?still');
  await app.page.evaluate(() => void setTimeout(() => { const ask = new XMLHttpRequest(); ask.open('GET', '/api/hello?still', false); ask.send(); }, 0));
  await expect.poll(() => still.count(), 'the page waits').toBe(1);
  const frozen = await saw();
  still.release();
  expect(frozen).toContain('the page: stands still: no answer to a question of ours in 2 s');
});
