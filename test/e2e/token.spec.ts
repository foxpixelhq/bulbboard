// The page token on the real Bulbboard (was test/token-address-page.test.ts and test/token-rotation-page.test.ts):
// it leaves the address bar at once; Settings rotates it only after the in-page confirmation; a page on the old
// link says its link is out of date and sends the old token nowhere; the new link signs in again. Also the guard
// every page test runs under (fixtures.ts).
import { settingsActions } from './actions/settings.ts';
import { expect, ownServerTest, serverTest } from './fixtures.ts';
import { assertAddress, assertStatusScreen, openPage, recordRequests } from './global.ts';
import { rotateConfirmed } from '../helpers.ts';

const bearer = (token: string) => `Bearer ${token}`;
/** What the server answers a state request with `token`. */
const stateWith = async (origin: string, token: string) => (await fetch(`${origin}/api/state`, { headers: { Authorization: bearer(token) } })).status;

// The guard every test runs under: the browser reaches its own server only, not another port on this machine
// (another worker's Bulbboard, or the person's own).
serverTest('the browser of a test reaches no server but its own, not even another port on this machine', async ({ app, guard }) => {
  await openPage(app);
  const other = 'http://127.0.0.1:9/';
  await expect(app.page.goto(other)).rejects.toThrow(/ERR_BLOCKED_BY_CLIENT|blocked/i);
  expect(guard.blocked).toEqual([`not the page's own server: ${other}`]);
  guard.blocked.length = 0;
});

// WebKit too (the Mac app's engine).
ownServerTest.describe('the page token rotated', () => {
  // A whole poll or two of the page (4 s each) after the rotation, on a busy machine.
  ownServerTest.slow();

  ownServerTest('Settings rotates the token only after the in-page confirmation, then says how to open the page again', { tag: '@webkit' }, async ({ app, server }) => {
    const settings = settingsActions(app);
    const requests = recordRequests(app);
    const rotations = async () => (await requests.sent()).filter((r) => r.method === 'POST' && r.path === '/api/token/rotate');
    await openPage(app);
    const first = server.token();
    await settings.open();
    await settings.assertRotateLineInHelp();
    await settings.assertTokenGroupExplains();

    // The first click only asks: a ticket, and the confirmation. Cancel leaves the token alone.
    expect(await settings.askToRotate(), 'the server gave a confirmation ticket').toBe(200);
    await settings.assertConfirmationShown();
    expect(await rotations(), 'nothing rotated before the confirmation').toEqual([]);
    const cancelled = requests.count();
    await settings.cancelRotation();
    await settings.assertConfirmationHidden();
    // The page's next poll leaves after anything the click sent: then the log holds it.
    await requests.waitFor('/api/state', cancelled);
    expect(await rotations(), 'Cancel sent no rotation').toEqual([]);
    expect(server.token(), 'Cancel rotated nothing').toBe(first);

    expect(await settings.askToRotate(), 'a new ticket, on the token Cancel left alone').toBe(200);
    expect(await settings.confirmRotation(), 'the server rotated').toBe(200);
    await assertStatusScreen(app, 'The token was rotated', /bulbboard open in a terminal/);
    const second = server.token();
    expect(second, 'the token file holds a new token').not.toBe(first);
    await settings.assertClosed();
    expect(await stateWith(app.origin, first), 'the old token is refused').toBe(401);

    // The next polls send no token (the server proves another one) and the screen keeps saying why.
    const after = requests.count();
    await requests.waitFor('/api/hello', after);
    expect((await requests.sent(after)).filter((r) => r.auth), 'no request carried a token after the rotation').toEqual([]);
    await assertStatusScreen(app, 'The token was rotated', /bulbboard open in a terminal/);
  });

  ownServerTest('says its link is out of date and sends no token; the new link signs in again and leaves the address bar at once, keeping the view and the query', { tag: '@webkit' }, async ({ app, server }) => {
    // Two tests' journeys in one (merged within this spec): two tests' time.
    ownServerTest.setTimeout(ownServerTest.info().timeout * 2);
    const requests = recordRequests(app);
    await openPage(app);
    const first = server.token();

    expect((await rotateConfirmed(app.origin, first)).status, 'rotated from outside the page, as the CLI does').toBe(200);
    expect(server.token()).not.toBe(first);

    // The open page's next poll asks the server for its proof, which now holds another token: no token goes out.
    await expect(app.page.locator('body')).toContainText('this page’s link is out of date', { timeout: 30_000 });
    // A request the page sent before it knew can still reach the server after the rotation: count only what
    // leaves after it said so, from the first proof question after that through the next one, a poll later.
    const from = await requests.waitFor('/api/hello', requests.count());
    await requests.waitFor('/api/hello', from + 1);
    expect((await requests.sent(from)).filter((r) => r.auth === bearer(first)), 'the old token was not sent to a server that no longer holds it').toEqual([]);
    await expect(app.page.locator('#status-detail')).toContainText(/bulbboard open in a terminal/);

    // The new link, as `bulbboard open` gives it (app.url reads the token now in the file): openPage waits for the
    // state the page reads with it.
    // The page has the token (openPage waits for the state it reads with it), and the address does not.
    await openPage(app, 'repos', { load: '2' });
    await assertAddress(app, '?lang=en-US&load=2#/repos');
  });
});
