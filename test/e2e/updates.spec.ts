// Updates (was updates-page, 27 tests): the update window, Settings, Updates, the Updated window and the status screen
// that follows an update or a restart. Every update action (updates.check, apply, restart, rebuildApp) changes the
// machine, so no page test sends one to a server: the fixture guard answers it in the browser, the demo answers it with
// what the test says, and these tests check what the page does with the answer and with the states that follow. On the
// real server, what it says about the clone it runs from is drawn.
// The update window and Settings, Updates are drawn by the Mac app's WebKit too: the test of the window is @webkit.
import { readFileSync } from 'node:fs';
import { updatesActions } from './actions/updates.ts';
import { demoTest as test, expect, ownServerTest } from './fixtures.ts';
import { assertRowText, assertSetting, openExchange, openPage, pollNow, pressRowButton, pressPanelButton } from './global.ts';
import type { Build } from '../../src/build.ts';
import { type DemoState, demoState } from '../../src/demo.ts';
import { ORIGIN_TAGS, type Release } from '../../src/updates.ts';

const RELEASE: Release = {
  version: '9.1.0', tag: 'v9.1.0', source: 'git', commit: 'c'.repeat(40), url: null, claudeCode: null,
  notes: [
    { version: '9.1.0', date: '2026-12-01', groups: [{ name: 'Fixed', items: ['Lamps stay lit after a restart.'] }] },
    { version: '9.0.0', date: '2026-11-20', groups: [{ name: 'Added', items: ['A new view for `npm run app` users.'] }, { name: 'Security', items: ['Tighter checks.'] }] },
  ],
  security: 'yes', lockChanged: true, macChanged: true, node: { range: '>=23.6', ok: true },
};
/** A server that runs `version` at a release, with the same on disk: `current` and the build, as a real server reads both from one package.json. */
const runs = (version: string) => {
  const build: Build = { version, commit: null, ahead: null, label: version };
  return { current: version, build: { running: build, disk: build, staleSince: null, newer: null, changedAt: null, unreleased: null } };
};
/** The demo machine with a newer release on origin, or with origin out of reach. */
function withUpdate(): DemoState {
  const state = demoState(Date.now());
  state.updates = { ...state.updates!, ...runs('0.2.0'), latest: RELEASE };
  return state;
}
function offline(): DemoState {
  const state = demoState(Date.now());
  state.updates = { ...state.updates!, ...runs('0.2.0'), fetchProblem: 'Could not resolve host: github.com', fetchedAt: Date.now() - 3 * 86_400_000 };
  return state;
}
const REGISTRY_RELEASE: Release = {
  version: '1.3.0', tag: 'v1.3.0', source: 'registry', commit: null, url: 'https://github.com/foxpixelhq/bulbboard/releases/tag/v1.3.0',
  claudeCode: { needs: '2.1.330', installed: '2.1.300', older: true }, notes: [], security: 'unknown', lockChanged: false, macChanged: false, node: { range: '>=24.3', ok: true },
};
const BREW_COMMAND = 'brew update && brew upgrade foxpixelhq/tap/bulbboard';
const ASKS = { homebrew: "Homebrew's tap (raw.githubusercontent.com) and registry.npmjs.org", npm: 'registry.npmjs.org', npx: 'registry.npmjs.org' };
const BREW_ROLLBACK = 'Homebrew keeps no older versions, so an update cannot be undone with brew. Wait for a fix, or install the previous version with npm: npm i -g bulbboard@1.2.0';
function packageState(install: { kind: 'homebrew' | 'npm' | 'npx'; prefix: string | null }, how: Partial<NonNullable<DemoState['updates']>['how']>): DemoState {
  const state = demoState(Date.now());
  state.updates = {
    ...state.updates!, ...runs('1.2.0'), install, source: 'registry', asks: ASKS[install.kind], origin: null, latest: REGISTRY_RELEASE,
    how: { kind: install.kind, label: null, prefix: install.prefix, command: null, canApply: false, blocked: null, sudo: null, rollback: null, ...how },
  };
  return state;
}
const homebrew = () => packageState({ kind: 'homebrew', prefix: '/opt/homebrew' }, { label: 'Installed by Homebrew', command: BREW_COMMAND, canApply: true, rollback: BREW_ROLLBACK });
const npm = ({ writable }: { writable: boolean }) =>
  packageState(
    { kind: 'npm', prefix: '/usr/local' },
    {
      label: 'Installed by npm', command: 'npm install -g bulbboard@1.3.0 --no-fund --no-audit', canApply: writable,
      blocked: writable ? null : 'Installing needs administrator rights here: /usr/local is not writable for you. In your own terminal: sudo npm i -g bulbboard@1.3.0',
      sudo: writable ? null : 'sudo npm i -g bulbboard@1.3.0', rollback: 'npm i -g bulbboard@1.2.0',
    },
  );
const npx = () => packageState({ kind: 'npx', prefix: null }, { label: 'Started with npx', blocked: 'This copy was started with npx, so Bulbboard does not update itself. Run npx bulbboard@latest again, or install it with Homebrew or npm.' });

const RUNNING: Build = { version: '0.2.0', commit: 'a'.repeat(40), ahead: 53, label: '0.2.0 + 53 commits' };
/** A clone 53 commits past v0.2.0, with what they change under Unreleased in its changelog. */
function unreleased(): DemoState {
  const state = demoState(Date.now());
  const notes = { version: 'Unreleased', date: null, groups: [{ name: 'Added', items: ['A bar for a newer `main` on disk.'] }, { name: 'Fixed', items: ['The version counts commits.'] }] };
  state.updates = { ...state.updates!, current: '0.2.0', build: { running: RUNNING, disk: RUNNING, staleSince: null, newer: null, changedAt: null, unreleased: notes } };
  return state;
}
/** The server kept running 0.2.0 + 53 commits since 15:02 while a pull brought the clone to 0.2.0 + 56 commits. */
const SINCE = new Date().setHours(15, 2, 0, 0);
function stale(): DemoState {
  const state = unreleased();
  const disk: Build = { version: '0.2.0', commit: 'b'.repeat(40), ahead: 56, label: '0.2.0 + 56 commits' };
  state.updates = { ...state.updates!, build: { ...state.updates!.build!, disk, staleSince: SINCE, newer: true, changedAt: SINCE } };
  return state;
}
const withProgress = (state: DemoState, p: Record<string, unknown> & { phase: string }): DemoState => {
  state.updates = { ...state.updates!, progress: { from: '0.2.0', to: '9.1.0', message: 'Moving main to v9.1.0.', undo: 'git reset --keep 0123', at: 1, ...p } as never };
  return state;
};
const UPDATING = { ok: true, body: { ok: true, message: 'Updating to 9.1.0.', updating: true } };

test.use({ viewport: { width: 1440, height: 900 } });

test('shows the version quietly when it is the newest, no network calmly, the commits past the release with what they change, and nothing to do while the server runs what is on disk', async ({ app }) => {
  const updates = updatesActions(app);
  app.demo.useState(offline());
  await openPage(app, 'repos');
  await updates.assertChip('v0.2.0', 'quiet', null);
  await openExchange(app);
  await expect.poll(() => app.page.locator('#exchange-panel').evaluate((p) => (p as HTMLElement).innerText.replace(/\s+/g, ' '))).toMatch(/Running 0\.2\.0 · newest unknown · checked .*Nothing to do\./);
  await expect(app.page.locator('#exchange-panel [data-tone="bad"]'), 'nothing in alarm colours').toHaveCount(0);
  await pressPanelButton(app, 'Check now');
  await expect.poll(async () => (await app.demo.sent('updates.check')).map((s) => s.body)).toEqual([{}]);
  await pressPanelButton(app, 'Close');
  await updates.openSettingsUpdates();
  await updates.assertSays('settings', [/Running 0\.2\.0 Newest unknown/, /Could not reach origin to check \(Could not resolve host: github\.com\)\. The last check that worked was /]);
  await updates.assertCalm('settings');
  await updates.assertButton('settings', /^Update/, null); // nothing to update to
  await expect(app.page.locator('#stale-bar'), 'no bar is left').toHaveCount(0);

  app.demo.useState(unreleased());
  await openPage(app, 'repos', { load: 'unreleased' });
  await updates.assertChip('v0.2.0 + 53 commits', 'quiet');
  await expect(app.page.locator('#version-chip')).toHaveAttribute('aria-label', 'v0.2.0 + 53 commits up to date. Bulbboard v0.2.0 + 53 commits, not released yet');
  await updates.openSettingsUpdates();
  await updates.assertSays('settings', [/Running 0\.2\.0 \+ 53 commits /, /Not released yet: 53 commits since 0\.2\.0 Added A bar for a newer main on disk\. Fixed The version counts commits\./i]);
  await updates.assertCodeInNotes('settings', 1); // backticks become code
});

test('marks a newer version, and the update window says what changes and keeps the focus on the same button when it is drawn again, what happens to sessions and the Mac app, titles the changes by the version when one release changes something, keeps Update off for a Node it cannot run, Check now off while a check runs, and shows a refusal as a refusal also at status 200', { tag: '@webkit' }, async ({ app }) => {
  // Two tests' journeys in one (merged within this spec): two tests' time.
  test.setTimeout(test.info().timeout * 2);
  const updates = updatesActions(app);
  app.demo.useState(withUpdate());
  await openPage(app, 'repos');
  await updates.openUpdateWindow();
  await updates.assertFocusOn('window', 'Update to 9.1.0');
  // A poll draws the window's buttons again; the focus is on the same button, the new one.
  await updates.assertFocusOnKey('update:apply');
  await app.page.locator('[data-key="update:apply"]').evaluate((b) => void ((window as any).drawn = b));
  await app.demo.tweakState((state: any) => void (state.updates.fetchedAt += 60_000));
  await app.demo.pollNow();
  expect(await app.page.evaluate(() => (window as any).drawn.isConnected), 'the buttons were drawn again').toBe(false);
  await updates.assertFocusOnKey('update:apply');
  await updates.assertSays('window', [
    /Releases from https:\/\/github\.com\/foxpixelhq\/bulbboard\.git, tags on main only\./,
    /Running 0\.2\.0 Newest 9\.1\.0 is available/,
    /What changed since 0\.2\.0 9\.1\.0 · 2026-12-01 Fixed Lamps stay lit after a restart\. 9\.0\.0 · 2026-11-20 Added A new view for npm run app users\. Security Tighter checks\./i,
    /Background sessions keep running during the update\./,
    /Bulbboard restarts by itself \(it runs as the login item\), and this page reloads\./,
    /npm ci runs first/,
    /This version changes the Mac app, and the update does not replace it: rebuild it afterwards with bulbboard app \(or Rebuild the app, which this page then offers\)\./,
  ], [/Installed by|registry|Release notes for|brew upgrade|npm install -g/]);
  await updates.assertCodeInNotes('window', 1);
  await updates.assertChangesTitle('What changed since 0.2.0');
  await updates.assertButton('window', 'Update to 9.1.0', 'enabled');

  // The demo runs nothing: its answer shows, and the update does not start.
  await updates.press('window', 'Update to 9.1.0');
  await updates.assertNote(/^This is the demo/);
  await updates.assertChip('Security'); // the release lists a security fix
  expect((await app.demo.sent('updates.apply')).map((s) => s.body)).toEqual([{ version: '9.1.0' }]);

  // The same under Settings, Updates, with its buttons and without a Close of its own.
  await app.page.keyboard.press('Escape');
  await updates.openSettingsUpdates();
  await updates.assertSays('settings', [/^Running 0\.2\.0 Newest 9\.1\.0 is available/i]);
  await updates.assertButton('settings', 'Update to 9.1.0', 'enabled');
  await updates.assertButton('settings', 'Check now', 'enabled');
  await updates.assertButton('settings', 'Close', null);

  // One release that changes something: titled by its version. A Node it cannot run, or cannot read: Update off, and why.
  const cases: Array<[Release, RegExp | null, string, 'enabled' | 'disabled']> = [
    [{ ...RELEASE, notes: RELEASE.notes.slice(0, 1) }, null, 'What 9.1.0 changes', 'enabled'],
    [{ ...RELEASE, node: { range: '>=99', ok: false } }, /It needs Node >=99, and Bulbboard runs on another Node\. Update Node and restart Bulbboard first\./, 'What changed since 0.2.0', 'disabled'],
    [{ ...RELEASE, node: { range: 'newer-than-pie', ok: null } as never }, /It asks for Node newer-than-pie, which Bulbboard cannot check\. Update by hand\./, 'What changed since 0.2.0', 'disabled'],
  ];
  for (const [n, [latest, says, title, button]] of cases.entries()) {
    const state = withUpdate();
    state.updates!.latest = latest;
    app.demo.useState(state);
    await openPage(app, 'repos', { load: `case-${n}` });
    await updates.openUpdateWindow();
    await updates.assertChangesTitle(title);
    await updates.assertButton('window', 'Update to 9.1.0', button);
    if (says) await updates.assertSays('window', [says]);
  }

  // A check that runs: Check now is off. A refusal answered with 200 is still a refusal.
  const checking = withUpdate();
  checking.updates = { ...checking.updates!, checking: true };
  app.demo.useState(checking);
  await openPage(app, 'repos', { load: 'checking' });
  await updates.openUpdateWindow();
  await updates.assertButton('window', 'Checking…', 'disabled');
  app.demo.useState(withUpdate());
  await openPage(app, 'repos', { load: 'refused' });
  await app.demo.reply('updates.check', { ok: true, body: { ok: false, message: 'Origin said no.' } });
  await updates.openUpdateWindow();
  await updates.press('window', 'Check now');
  await updates.assertNote('Origin said no.', 'bad');
});

test('says how each install updates: Homebrew with its command, the release link and no way back, npm with the exact version and the way back or the sudo command as text, npx with a link only, an upgrade outside the page waiting to restart, and why the registry’s latest is not offered', async ({ app }) => {
  // Eight loads of the page in one journey: more than the 30 s of a short test when the Mac is busy.
  test.setTimeout(test.info().timeout * 3);
  const updates = updatesActions(app);
  const open = async (state: DemoState, load: string) => {
    app.demo.useState(state);
    await openPage(app, 'repos', { load });
    await updates.openUpdateWindow();
  };
  await open(homebrew(), 'brew');
  await updates.assertSays('window', [
    /The newest version comes from Homebrew's tap \(foxpixelhq\/homebrew-tap\) and registry\.npmjs\.org\./,
    /Running 1\.2\.0 Newest 1\.3\.0 is available Installed by Homebrew \(\/opt\/homebrew\)\./,
    /Release notes for 1\.3\.0 on GitHub\./,
    /Update runs brew update && brew upgrade foxpixelhq\/tap\/bulbboard in a terminal tab/,
    /Going back: Homebrew keeps no older versions, so an update cannot be undone with brew\. Wait for a fix, or install the previous version with npm: npm i -g bulbboard@1\.2\.0/,
    /1\.3\.0 asks for Claude Code 2\.1\.330 or newer, and yours is 2\.1\.300\. Update it with claude update\./,
  ], [/What changed since|npm ci runs first|Mac app/]);
  await updates.assertReleaseLink('window', 'update:release', 'https://github.com/foxpixelhq/bulbboard/releases/tag/v1.3.0');
  await updates.assertCommands(['brew update && brew upgrade foxpixelhq/tap/bulbboard', 'claude update', 'npm i -g bulbboard@1.2.0']);
  await updates.assertRestartPending(null);
  const updateTab = { id: 'update-tab-1', kind: 'update', label: 'Update Bulbboard to 1.3.0', target: null, cwd: null, command: BREW_COMMAND, exited: false, exitCode: null, createdAt: Date.now() };
  await app.demo.reply('updates.apply', { ok: true, body: { ok: true, message: `Running ${BREW_COMMAND} in a terminal tab.`, terminal: updateTab } });
  // The page asks for the state again right after an action, and the demo's state lists no such terminal (a real
  // server's does): that answer would take the tab away again before the check below sees it, as it does on a Mac
  // under load. So that read fails, and the tab is what the press itself drew from the answer to Update.
  await app.demo.failPath('/api/state');
  await updates.press('window', 'Update to 1.3.0');
  await updates.assertOpen('window', false); // it makes room for the terminal tab
  expect((await app.demo.sent('updates.apply')).map((s) => s.body), 'the version is all the page sends').toEqual([{ version: '1.3.0' }]);
  await expect(app.page.locator('#console-tabs').getByRole('tab', { name: /Update Bulbboard to 1\.3\.0/ }).or(app.page.locator('#console-tabs [role="tab"][title="Update Bulbboard to 1.3.0"]')).first()).toBeVisible();
  await app.demo.answerPath('/api/state');

  await open(npm({ writable: true }), 'npm');
  await updates.assertSays('window', [/Installed by npm \(\/usr\/local\)\./, /Update runs npm install -g bulbboard@1\.3\.0 --no-fund --no-audit in a terminal tab/, /Going back: npm i -g bulbboard@1\.2\.0/]);
  await updates.assertButton('window', 'Update to 1.3.0', 'enabled');
  await open(npm({ writable: false }), 'npm-root');
  await updates.assertButton('window', 'Update to 1.3.0', 'disabled');
  await updates.assertSays('window', [/Installing needs administrator rights here: \/usr\/local is not writable for you\. In your own terminal: sudo npm i -g bulbboard@1\.3\.0/]);
  await expect(app.page.locator('#update-dialog .update-facts code', { hasText: 'sudo npm i -g bulbboard@1.3.0' })).toHaveCount(1);
  await open(npx(), 'npx');
  await updates.assertSays('window', [/Started with npx\./, /Newest 1\.3\.0 is available/, /This copy was started with npx, so Bulbboard does not update itself\./]);
  await expect(app.page.locator('#update-dialog [data-key="update:release"]')).toHaveCount(1);
  await updates.assertButton('window', /^Update/, null);

  const waiting = homebrew();
  waiting.updates!.restartPending = ['the terminal "claude in app" is still running', 'a session is starting'];
  await open(waiting, 'pending');
  await updates.assertRestartPending(/restarts by itself as soon as that costs nothing\. Waiting: the terminal "claude in app" is still running; a session is starting\./);

  const refused = homebrew();
  refused.updates = { ...refused.updates!, latest: null, refusal: '2.0.0 needs Node >=26, and this one runs on Node 24.11.0. Update Node and restart Bulbboard, then check again.', fetchProblem: null, fetchedAt: Date.now() - 60_000 };
  app.demo.useState(refused);
  await openPage(app, 'repos', { load: 'refusal' });
  await updates.assertChip('v1.2.0', 'quiet'); // a release that is not offered is nothing to do
  await updates.openSettingsUpdates();
  await updates.assertSays('settings', [/2\.0\.0 needs Node >=26, and this one runs on Node 24\.11\.0\./]);
  const unreachable = homebrew();
  unreachable.updates = { ...unreachable.updates!, latest: null, fetchProblem: 'getaddrinfo ENOTFOUND raw.githubusercontent.com', fetchedAt: null };
  app.demo.useState(unreachable);
  await openPage(app, 'repos', { load: 'unreachable' });
  await updates.openSettingsUpdates();
  await updates.assertSays('settings', [/Could not reach Homebrew's tap \(raw\.githubusercontent\.com\) and registry\.npmjs\.org to check \(getaddrinfo ENOTFOUND raw\.githubusercontent\.com\)\./]);
});

test('after a Homebrew or npm update: an "Updated to" toast whose What changed opens the changelog as plain text with the Release link, and whose × puts it away; the server is told once, and it does not come back', async ({ app }) => {
  const updates = updatesActions(app);
  const updated = (notes: NonNullable<NonNullable<DemoState['updates']>['updated']>['notes'], url: string | null) => {
    const state = homebrew();
    state.updates!.current = '1.3.0';
    state.updates!.latest = null;
    state.updates!.updated = { from: '1.2.0', version: '1.3.0', url, notes };
    return state;
  };
  const seen = async () => (await app.demo.sent('updates.noticeSeen')).map((s) => s.body);
  app.demo.useState(updated([
    { version: '1.3.0', date: '2026-11-10', groups: [{ name: 'Added', items: ['Shows `code` and <img src=x onerror="window.pwned=1"> and **bold** as text.'] }] },
    { version: '1.2.1', date: null, groups: [{ name: 'Fixed', items: ['A fix.'] }] },
  ], 'https://github.com/foxpixelhq/bulbboard/releases/tag/v1.3.0'));
  await openPage(app, 'repos');
  await updates.assertSays('toast', [/^Updated to 1\.3\.0 What changed ×$/]); // a toast, not a window over the page
  await updates.assertOpen('updated', false);
  expect(await seen(), 'the server is told when it was looked at, not when it was shown').toEqual([]);
  await updates.press('toast', 'What changed');
  await updates.assertOpen('updated', true);
  await updates.assertToastShown(false); // the toast goes with its button
  await updates.assertSays('updated', [/Updated to 1\.3\.0/, /Shows `code` and <img src=x onerror="window\.pwned=1"> and \*\*bold\*\* as text\./, /1\.2\.1/]);
  await updates.assertUpdatedIsText();
  await updates.assertReleaseLink('updated', 'updated:release', 'https://github.com/foxpixelhq/bulbboard/releases/tag/v1.3.0');
  await updates.assertFocusOnKey('updated:close');
  expect(await seen(), 'told once').toEqual([{ version: '1.3.0' }]);
  await app.page.keyboard.press('Enter');
  await updates.assertOpen('updated', false);
  await app.demo.pollNow(); // the state still says it: it is not shown again
  await app.demo.pollNow();
  await updates.assertToastShown(false);
  expect(await seen()).toHaveLength(1);

  app.demo.useState(updated([], null));
  await openPage(app, 'repos', { load: 'close' });
  await updates.assertSays('toast', [/^Updated to 1\.3\.0/]);
  await updates.closeToast();
  await updates.assertToastShown(false);
  expect(await seen()).toEqual([{ version: '1.3.0' }]);
  await app.demo.pollNow();
  await app.demo.pollNow();
  await updates.assertToastShown(false);
  await updates.assertOpen('updated', false);
});

test('follows an update through the restart, polling every second: its steps, Reconnecting without the offline alarm, Restoring tabs, then reloads itself', async ({ app }) => {
  const updates = updatesActions(app);
  app.demo.useState(withUpdate());
  await app.page.clock.install(); // runs as the real clock until the test stops it to count the polls
  await openPage(app, 'repos', { poll: 'auto' });
  await updates.markDocument();
  await app.demo.reply('updates.apply', UPDATING);
  await updates.openUpdateWindow();
  await updates.press('window', 'Update to 9.1.0');
  await updates.assertChip('Updating…');
  await updates.assertStatus('Updating to 9.1.0…');
  await app.demo.tweakState((state: any) => void (state.updates.progress = { phase: 'switching', from: '0.2.0', to: '9.1.0', message: 'Moving main to v9.1.0.', undo: 'git reset --keep 0123', at: 1 }));
  await updates.assertStep('Updating files', 'now');
  await updates.assertStep('Saving tabs', 'done');
  await updates.assertStep('Installing dependencies', 'next'); // npm ci is listed: the lock file changes
  await updates.assertSays('window', [/Moving main to v9\.1\.0\./]);
  // At one poll a second (not the page's own 4 s), each of two seconds of the page's clock brings one: the clock stands
  // still between them, so a slow Mac cannot stretch the seconds the polls are counted in.
  // The page's clock runs as the real one: a second from now is ahead of it however slow the page is.
  await app.page.clock.pauseAt(Date.now() + 1000);
  const first = await app.demo.polls();
  for (const more of [1, 2]) {
    await app.page.clock.runFor(1100);
    await expect.poll(() => app.demo.polls(), { timeout: 3_000, message: 'one poll a second while an update runs' }).toBeGreaterThanOrEqual(first + more);
  }
  await app.page.clock.resume();

  await app.demo.untweak();
  await app.demo.tweakState((state: any) => void (state.updates.progress = { phase: 'restarting', from: '0.2.0', to: '9.1.0', message: 'Moving main to v9.1.0.', undo: '', at: 1 }));
  await updates.assertChip('Restarting…');
  await updates.assertStatus('Restarting…');
  // The old server stops: the page waits for the new one, without the "not answering" alarm.
  await app.demo.failPath('/api/state');
  await updates.assertChip('Reconnecting…');
  await updates.assertStep('Reconnecting', 'now');
  await updates.assertStatus('Reconnecting…', 'update');
  await updates.assertToastShown(false);
  await updates.assertSays('window', [/Background sessions keep running\./]);

  // The new server answers, and has not reattached the tabs yet; then it has, and the page loads itself again.
  await app.demo.untweak();
  await app.demo.tweakState((state: any) => void Object.assign(state.updates, { startedAt: state.updates.startedAt + 60_000, current: '9.1.0', latest: null, progress: null, tabsRestored: false }));
  await app.demo.answerPath('/api/state');
  await updates.assertChip('Restoring tabs…');
  await updates.assertStep('Restoring tabs', 'now');
  await updates.assertStatus('Restoring tabs…');
  expect(await app.page.evaluate(() => (window as any).beforeReload), 'not reloaded yet').toBe(true);
  await app.demo.tweakState((state: any) => void (state.updates.tabsRestored = true));
  await updates.assertReloaded();
});

test('goes on following an update past the failure of an earlier try and stops at its own, follows a restart that waits for you on a page opened afterwards, says the server has not come back only after 90 s, reloads once however many polls come, and keeps the focus on the same button when the window is drawn again', async ({ app }) => {
  // Five page loads and about thirty polls in one journey: more than the 30 s of a short test when the Mac is busy.
  test.setTimeout(test.info().timeout * 3);
  const updates = updatesActions(app);
  app.demo.useState(withProgress(withUpdate(), { phase: 'failed', message: 'Could not switch: the tree has changes.', at: 5 }));
  await openPage(app, 'repos');
  await updates.openUpdateWindow();
  await updates.assertSays('window', [/Could not switch: the tree has changes\./]);
  await app.demo.reply('updates.apply', UPDATING);
  await updates.press('window', 'Update to 9.1.0');
  await updates.assertChip('Updating…');
  await updates.assertButton('window', 'Update to 9.1.0', null); // nothing to start again while it runs
  await updates.assertSays('window', [], [/Could not switch/]);
  await app.demo.pollNow(); // the state still carries the old failure: not this update's
  await app.demo.pollNow();
  await updates.assertChip('Updating…');
  await updates.assertStatus('Updating to 9.1.0…');
  await app.demo.tweakState((state: any) => void (state.updates.progress = { phase: 'failed', from: '0.2.0', to: '9.1.0', message: 'Could not switch: it failed again.', undo: '', at: 6 }));
  await app.demo.pollNow();
  await expect(app.page.locator('#version-chip')).toHaveAttribute('data-kind', 'security'); // back to the release it offers
  await updates.assertStatus(null);
  await updates.assertSays('window', [/Could not switch: it failed again\./]);

  app.demo.useState(withProgress(withUpdate(), { phase: 'restart-needed', message: 'Restart Bulbboard to finish.' }));
  await updates.openUnderStatus('needed');
  await updates.assertChip('Restart needed');
  await updates.assertStatus('Restart Bulbboard to finish');

  // The page's clock moved by the test: the server has not come back only after 90 seconds.
  const t0 = Date.now();
  await app.page.clock.setFixedTime(t0);
  app.demo.useState(withProgress(withUpdate(), { phase: 'restarting' }));
  await updates.openUnderStatus('away');
  await app.demo.failPath('/api/state');
  await app.demo.pollNow();
  await updates.assertStatus('Reconnecting…');
  for (const [skew, back] of [[60_000, false], [100_000, true]] as const) {
    await app.page.clock.setFixedTime(t0 + skew);
    await app.demo.pollNow();
    if (back) await updates.assertStatusDetail(/^Bulbboard has not come back in 90 seconds\. Its log is ~\/\.config\/bulbboard\/server\.log\.$/, 'bad');
    else await expect(app.page.locator('#status-detail'), 'one minute is not yet 90 seconds').not.toHaveText(/not come back/);
  }

  // The reload, through the function the page was started with, counted instead of done: once, whatever the polls.
  await app.page.clock.install({ time: Date.now() });
  app.demo.useState(withProgress(withUpdate(), { phase: 'restarting' }));
  await updates.openUnderStatus('reload');
  await updates.assertChip('Restarting…');
  await app.page.evaluate(([updatesJs, demoJs]: [string, string]) => {
    (window as any).reloads = 0;
    return import(updatesJs).then((m) => m.initUpdates({ api: (path: string, init: unknown) => import(demoJs).then((d) => d.answer(path, init)), pollSoon: () => {}, reload: async () => void (window as any).reloads++ }));
  }, ['./updates.js', './demo.js'] as [string, string]);
  await app.demo.tweakState((state: any) => void Object.assign(state.updates, { startedAt: state.updates.startedAt + 60_000, progress: null, tabsRestored: true, current: '9.1.0', latest: null }));
  for (let i = 0; i < 3; i++) await app.demo.pollNow();
  await app.page.clock.runFor(2_000); // the reload waits 0.7 s after the poll that saw the tabs back; one per poll would come by now
  expect(await app.page.evaluate(() => (window as any).reloads)).toBe(1);
});

test('says in the row for newer files that Bulbboard restarts onto them by itself and what it waits for, says once that a build did not start, and has the switch in Settings, Updates', async ({ app }) => {
  const armed = stale();
  armed.updates = { ...armed.updates!, autoRestart: { on: true, armed: true, waiting: ['the terminal "claude auth login" is still running'], failed: null, warn: false } };
  app.demo.useState(armed);
  await openPage(app, 'repos');
  const clock = await app.page.evaluate((t) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }), SINCE);
  const newer = `Bulbboard on disk is newer than the one running (since ${clock}) Running 0.2.0 + 53 commits, on disk 0.2.0 + 56 commits.`;
  await openExchange(app);
  await assertRowText(
    app,
    'stale',
    `${newer} It restarts onto it by itself once the files have not changed for a minute and nothing would be cut off; Settings, Updates switches that off. Waiting: the terminal "claude auth login" is still running. Restart to update`,
  );

  // The build did not start when it restarted onto it by itself: while it is on disk, the row says so and why nothing comes by itself.
  const failed = { version: '0.2.0', commit: 'b'.repeat(40), label: '0.2.0 + 56 commits', at: SINCE };
  await app.demo.tweakState((state: any, f: unknown) => void (state.updates.autoRestart = { on: true, armed: false, waiting: [], failed: { ...(f as object), onDisk: true }, warn: true }), failed);
  await pollNow(app);
  await assertRowText(app, 'stale', `${newer} Bulbboard did not start on 0.2.0 + 56 commits when it restarted onto it by itself at ${clock}, so it does not do that again: Restart to update tries it once more. Restart to update`);
  await expect(app.page.locator('#exchange-panel [data-row="auto-restart-failed"]'), 'one row says it').toHaveCount(0);

  // Gone from disk (put back by hand): a row of its own on the first server after it, with nothing to press.
  await app.demo.untweak();
  await app.demo.tweakState((state: any, f: unknown) => {
    state.updates.build = { ...state.updates.build, disk: state.updates.build.running, staleSince: null, newer: null };
    state.updates.autoRestart = { on: true, armed: false, waiting: [], failed: { ...(f as object), onDisk: false }, warn: true };
  }, failed);
  await pollNow(app);
  await assertRowText(app, 'auto-restart-failed', `Bulbboard did not start on 0.2.0 + 56 commits It restarted onto 0.2.0 + 56 commits by itself at ${clock}, and that build did not start; it runs 0.2.0 + 53 commits now. It does not restart onto 0.2.0 + 56 commits by itself again.`);
  await expect(app.page.locator('#exchange-panel [data-row="auto-restart-failed"] button')).toHaveCount(0);

  // One switch, in Settings, Updates, below the panel, with Check for updates.
  await pressPanelButton(app, 'Updates in Settings');
  await assertSetting(app, 'updates', 'Restart onto a newer build', 'on');
  await assertSetting(app, 'updates', 'Check for updates', 'on');
  await expect(app.page.locator('#settings-dialog [data-section="server"]').getByLabel('Check for updates', { exact: true }), 'one place for each setting').toHaveCount(0);
});

test('offers Rebuild the app when the Mac app is older than the source, follows the build, says to open it again, and keeps the button after a failure; lists the newer files on disk in the panel, not the Inbox, and follows Restart to update to a reload', async ({ app }) => {
  // Four page loads and about twenty polls in one journey: more than the 30 s of a short test when the Mac is busy.
  test.setTimeout(test.info().timeout * 3);
  const updates = updatesActions(app);
  const appStale = unreleased();
  appStale.updates = { ...appStale.updates!, appStale: true };
  app.demo.useState(appStale);
  await openPage(app, 'repos');
  await updates.assertChip('v0.2.0 + 53 commits', 'todo', '1');
  await expect(app.page.locator('#app-bar'), 'no bar for it').toHaveCount(0);
  await openExchange(app);
  await assertRowText(app, 'app', 'The Bulbboard app is older than this version It takes about 20 seconds with the Swift compiler of the command line tools; nothing is downloaded. Quit the app and open it again afterwards. Rebuild the app');
  await app.demo.reply('updates.rebuildApp', { ok: true, body: { ok: true, message: 'Building the app. It takes about 20 seconds.' } });
  await pressRowButton(app, 'app', 'Rebuild the app');
  await expect.poll(async () => (await app.demo.sent('updates.rebuildApp')).map((s) => s.body)).toEqual([{}]);
  await app.demo.tweakState((state: any) => void (state.updates.appBuild = { running: true, result: null }));
  await app.demo.pollNow();
  await assertRowText(app, 'app', /^Building the Bulbboard app…/);
  await expect(app.page.locator('#exchange-panel [data-row="app"]').getByRole('button', { name: 'Building…' })).toBeDisabled(); // nothing to press twice
  await app.demo.untweak();
  await app.demo.tweakState((state: any) => void Object.assign(state.updates, { appStale: false, appBuild: { running: false, result: { ok: true, message: 'Built.' } } }));
  await app.demo.pollNow();
  await assertRowText(app, 'app', 'The Bulbboard app was rebuilt Quit the app and open it again to use the new one.');
  await app.demo.untweak();
  await app.demo.tweakState((state: any) => void Object.assign(state.updates, { appStale: true, appBuild: { running: false, result: { ok: false, message: 'swiftc is not on your PATH.' } } }));
  await app.demo.pollNow();
  await assertRowText(app, 'app', /swiftc is not on your PATH\./);
  await expect(app.page.locator('#exchange-panel [data-row="app"]').getByRole('button', { name: 'Rebuild the app' })).toBeVisible();

  // Newer files on disk: a row in the panel and a line in Settings, never a call in the Inbox.
  app.demo.useState(stale());
  await openPage(app, 'inbox', { load: 'stale', poll: 'auto' });
  await updates.markDocument();
  await expect(app.page.locator('#needs-list .need[data-kind="stale"]'), 'a call is someone waiting for you: this is not').toHaveCount(0);
  await updates.assertChip('v0.2.0 + 53 commits', 'todo', '1');
  const clock = await app.page.evaluate((t) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }), SINCE);
  await openExchange(app);
  await assertRowText(app, 'stale', `Bulbboard on disk is newer than the one running (since ${clock}) Running 0.2.0 + 53 commits, on disk 0.2.0 + 56 commits. Restart to update`);
  await pressPanelButton(app, 'Updates in Settings');
  await updates.assertSays('settings', [/Running 0\.2\.0 \+ 53 commits On disk 0\.2\.0 \+ 56 commits, newer/]);
  await updates.assertButton('settings', 'Restart to update', 'enabled');
  await app.page.keyboard.press('Escape');
  await app.demo.reply('updates.restart', { ok: true, body: { ok: true, message: 'Restarting Bulbboard on 0.2.0 + 56 commits.', updating: true } });
  await openExchange(app);
  await pressRowButton(app, 'stale', 'Restart to update');
  await updates.assertStatus('Restarting…');
  expect((await app.demo.sent('updates.restart')).map((s) => s.body)).toEqual([{}]);
  await app.demo.tweakState((state: any) => void (state.updates.progress = { phase: 'restarting', from: '0.2.0 + 53 commits', to: '0.2.0 + 56 commits', message: 'Restarting Bulbboard on 0.2.0 + 56 commits.', undo: '', restart: true, at: 1 }));
  await updates.assertChip('Restarting…');
  await app.demo.failPath('/api/state');
  await updates.assertStatus('Reconnecting…', 'update');
  await updates.assertStatusSteps(4); // saving tabs, restarting, reconnecting, restoring tabs: no files to switch, nothing to install
  await app.demo.untweak();
  await app.demo.tweakState((state: any) => {
    const disk = { version: '0.2.0', commit: 'b'.repeat(40), ahead: 56, label: '0.2.0 + 56 commits' };
    Object.assign(state.updates, { startedAt: state.updates.startedAt + 60_000, progress: null, tabsRestored: true });
    state.updates.build = { running: disk, disk, staleSince: null, newer: null, changedAt: null, unreleased: null };
  });
  await app.demo.answerPath('/api/state');
  await updates.assertReloaded();
});

// The server reads the release tags of origin its clone has fetched (src/updates.ts ORIGIN_TAGS). The test's server runs
// from the clone the test runs in, whose fetched tags are whatever that clone's Bulbboard last fetched: a newer release
// there would light the lamp with an update. So here the server's git knows none, as a clone that never fetched: a
// `git` first on its PATH answers the questions about those tags with nothing, and hands every other one to git.
const NO_FETCHED_TAGS = `#!/bin/sh
for a in "$@"; do case "$a" in ${ORIGIN_TAGS}/*) exit 0;; esac; done
PATH=/usr/bin:/bin exec git "$@"
`;

ownServerTest.describe('on the real server', () => {
  ownServerTest.use({ homeFiles: { of: () => ({ 'bin/git': NO_FETCHED_TAGS }) } });

  ownServerTest('the lamp and Settings, Updates say which version the server runs, from the clone it runs from, whatever release tags that clone has fetched', async ({ app }) => {
    // The real server starts in its own home and the page loads from it: more than the 30 s of a short test when the Mac is busy.
    ownServerTest.setTimeout(ownServerTest.info().timeout * 3);
    const updates = updatesActions(app);
    const version = (JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string }).version.replace(/\./g, '\\.');
    await openPage(app, 'repos');
    await expect(app.page.locator('#version-chip .chip-text')).toHaveText(new RegExp(`^v${version}`));
    await updates.openSettingsUpdates();
    await updates.assertSays('settings', [new RegExp(`Running ${version}`)]);
    await updates.assertButton('settings', 'Check now', 'enabled'); // pressed only on the demo: the guard fails a test that sends an update action
  });
});
