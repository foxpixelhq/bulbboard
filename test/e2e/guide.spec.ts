// The setup guide and the Setup panel on the demo build (was guide-login-page.test.ts, 3 tests): they say what Start
// at login is on this system from what the server reports (state.startAtLogin, state.noStartAtLogin, the guide's own
// plan): a LaunchAgent on macOS, a systemd user unit on Linux, and "not available yet" with the platform's reason
// elsewhere. The page never looks at the operating system itself.
// Its first steps (was guide-agent-page, 16 tests): Choose your agent (Claude Code, the planned ones shown and never a
// choice, from the keyboard too), Sign in (the check, Model and Effort, what each way to use Claude Code turns off, no
// key to type) and You and your repos are drawn on the demo; choosing the agent, Model and Effort, and the tour after
// the last step, run on the real server: the status, settings.json, guide.json and the page.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { guideActions, tourActions } from './actions/guide.ts';
import { settingsActions } from './actions/settings.ts';
import { demoTest as test, expect, ownServerTest } from './fixtures.ts';
import { assertShownViews, openPage } from './global.ts';
import { stateOf, storeOf } from './server.ts';
import { type DemoState, demoState } from '../../src/demo.ts';

const item = (extra: Record<string, unknown>) => ({
  id: 'login', label: 'Start at login', why: 'Bulbboard runs whenever you are logged in.',
  detail: '', canApply: false, canUndo: false, unavailable: null, ...extra,
});

test('the guide and the Setup panel say what Start at login is on Linux, on macOS and where it is not available yet', async ({ app }) => {
  const guide = guideActions(app);

  // Linux: the guide offers the systemd user unit and the panel names it.
  const linux = demoState(Date.now());
  linux.startAtLogin = { on: false, file: '/home/ada/.config/systemd/user/bulbboard.service' };
  app.demo.useState(linux);
  await guide.open();
  await guide.openConnectStep([item({ canApply: true, detail: 'Write /home/ada/.config/systemd/user/bulbboard.service and start Bulbboard with systemd.' })]);
  await guide.assertPlan([/Start at login/, /Set it up/, /Show the change/], /Not available yet|LaunchAgent/);
  await guide.assertPanel([/systemd user unit/], [/LaunchAgent/]);

  // macOS: the panel names the LaunchAgent.
  const mac = demoState(Date.now());
  mac.startAtLogin = { on: true, file: '/Users/ada/Library/LaunchAgents/com.bulbboard.server.plist' };
  app.demo.useState(mac);
  await guide.open();
  await guide.openConnectStep([item({ canApply: false })]);
  await guide.assertPlan([/Start at login/, /Done/], /Set it up|Not available yet/);
  await guide.assertPanel([/Bulbboard starts when you log in \(LaunchAgent\)/], [/systemd/]);

  // Elsewhere: "not available yet" with the platform's reason, not counted as left to set up.
  const elsewhere = demoState(Date.now());
  elsewhere.startAtLogin = null;
  elsewhere.noStartAtLogin = 'Start at login is not available on Windows yet.';
  app.demo.useState(elsewhere);
  await guide.open();
  await guide.openConnectStep([item({ unavailable: 'Start at login is not available on Windows yet.' })]);
  await guide.assertPlan([/Start at login is not available on Windows yet\./, /Not available yet/], /Set it up|Done|Show the change/);
  await guide.assertPanel([/Start at login is not available on Windows yet\./], [/npm run setup can start it at login/, /\d+ things? left to set up/]);
});

// ---------------------------------------------------------------------------------------------------------
// Choose your agent, Sign in, You and your repos
// ---------------------------------------------------------------------------------------------------------

type Setup = NonNullable<DemoState['setup']>;
/** The demo with the setup report changed by `change`. */
function withSetup(change: (setup: Setup) => void = () => {}): DemoState {
  const state = demoState(Date.now());
  state.guide = { auto: false, status: 'finished', tour: 'seen' };
  change(state.setup!);
  return state;
}
const STEPS = ['1. Choose your agent', '2. Sign in', '3. You and your repos', '4. Connect to Claude Code', '5. The orchestrator', '6. How it works'];

test.describe('the guide’s first steps on the demo', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('Choose your agent: the first of six steps, Claude chosen and ready, the planned agents shown with whether each is on PATH and never a choice by click or key, and no sideways scroll on a phone; Sign in: the check, Model and Effort with the settings’ own choices, locked when an environment variable sets it, what each way to use Claude Code turns off with yours marked, and no key or token to type', async ({ app }) => {
    // Two tests' journeys in one (merged within this spec): two tests' time.
    test.setTimeout(test.info().timeout * 2);
    const guide = guideActions(app);
    app.demo.useState(withSetup());
    await guide.open();
    await guide.assertSteps(STEPS, '1. Choose your agent');
    await guide.assertHeading('Choose your agent');
    await expect(app.page.locator('#view-setup .view-lede')).toHaveText(/^Six short steps/);
    await guide.assertAgentCards([
      ['claude', 'Claude (Anthropic)', true, false, [/Works today\./, /Found: 2\.1\.331/]],
      ['codex', 'ChatGPT / OpenAI (Codex)', false, true, [/Planned, not supported yet\./, /codex is on your PATH/]],
      ['opencode', 'OpenCode', false, true, [/Planned, not supported yet\./, /opencode is not on your PATH/]],
    ]);
    await guide.assertNote(/only looked for on your PATH\. Nothing of it is run/);

    // A planned agent cannot be picked: a click on its card, an arrow key on the Claude radio.
    await guide.clickAgentCard('codex');
    await guide.clickAgentCard('opencode');
    await guide.focusClaude();
    await guide.pressKey('ArrowDown');
    await guide.pressKey('ArrowRight');
    await expect(app.page.getByRole('radio', { name: /Claude \(Anthropic\)/ })).toBeChecked();
    await expect(app.page.locator('#guide-body').getByRole('radio', { checked: true })).toHaveCount(1);
    expect(await app.demo.sent('settings.update'), 'nothing saved').toEqual([]);
    await guide.assertHeading('Choose your agent'); // the guide stays on the step

    // Tab reaches Claude and skips the planned radios.
    await guide.focusHeading();
    await guide.pressKey('Tab');
    await guide.assertFocusOnClaude();
    await guide.pressKey('Tab');
    await guide.assertFocusOnButton('Continue with Claude Code');
    await guide.pressKey('Shift+Tab');
    await guide.assertFocusOnClaude();

    await app.page.setViewportSize({ width: 320, height: 640 });
    expect(await app.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(await app.page.locator('.agent-card').evaluateAll((cs) => cs.every((c) => c.getBoundingClientRect().right <= innerWidth))).toBe(true);

    // Claude Code not found: the card says so.
    app.demo.useState(withSetup((s) => (s.claudeVersion = null)));
    await guide.open();
    await guide.assertAgentCard('claude', /Not found on your PATH/);

    // Sign in: the check, Model and Effort with the settings' own choices, locked when an environment variable sets
    // it, what each way to use Claude Code turns off with yours marked, and no key or token to type.
    await app.page.setViewportSize({ width: 1440, height: 900 });
    // The setup is still open (Connect to Claude Code is not done): the step has its fields, which a finished setup does not.
    const env = withSetup((s) => (s.statusLine = 'none'));
    env.settings.sources.defaultModel = 'env';
    app.demo.useState(env);
    await guide.open();
    await guide.openStep('Sign in');
    await guide.assertSays(/Claude Code\s*ok\s*2\.1\.331/);
    await guide.assertSays(/Signed in\s*ok\s*claude\.ai · max · ada@example\.com/);
    await guide.assertSelect('Model', ['', 'fable', 'opus', 'opus[1m]', 'sonnet', 'sonnet[1m]', 'haiku'], '', true);
    await guide.assertSelect('Effort', ['', 'low', 'medium', 'high', 'xhigh', 'max'], '', false);
    await guide.assertAccessKinds([['plan', true], ['console', false], ['cloud', false]]);
    await guide.assertAccessKind('plan', /A Claude plan · yours/);
    await guide.assertAccessKind('plan', /plan usage, the pause at plan usage and continuing after a limit resets/);
    await guide.assertAccessKind('console', /Console account/);
    await guide.assertAccessKind('console', /plan usage, the pause and continuing after a limit are off/);
    await guide.assertAccessKind('cloud', /Bedrock, Google Vertex or Microsoft Foundry/);
    await expect(app.page.locator('.access-kinds')).toContainText(/ANTHROPIC_API_KEY or ANTHROPIC_AUTH_TOKEN where Bulbboard runs never reaches its sessions/);

    const as = (loggedIn: boolean, method: string | null, provider: string | null): DemoState => withSetup((s) => (s.auth = { loggedIn, method, provider, plan: null, email: null }));
    for (const [state, yours] of [[as(true, 'apiKey', 'firstParty'), 'console'], [as(true, 'cloud', 'bedrock'), 'cloud'], [as(false, null, null), null]] as const) {
      app.demo.useState(state);
      await guide.open();
      await guide.openStep('Sign in');
      await guide.assertAccessKinds((['plan', 'console', 'cloud'] as const).map((k) => [k, k === yours]));
    }
    await guide.assertSays(/Signed in\s*needs you\s*No/);
    await expect(app.page.locator('#guide-body').getByRole('button', { name: 'Sign in in a terminal' }), 'the terminal sign-in is still offered').toBeVisible();
    await guide.assertOnlySelects();

    // claude not on the server's PATH: the same advice as Health's Claude Code tile (public/health.js claudeSetupText).
    app.demo.useState(withSetup((s) => {
      s.claudeVersion = null;
      s.agents = s.agents.map((a) => (a.id === s.agent ? { ...a, onPath: false } : a));
    }));
    await guide.open();
    await guide.openStep('Sign in');
    await guide.assertSays(/Claude Code\s*needs you\s*Not on the server's PATH: run bulbboard setup in a terminal where it works\./);
  });


  test('You and your repos is done with the default folders once repos are found, with no Setup chip left, and unfinished without repos; on a first start the last step’s Open the dashboard starts the tour', async ({ app }) => {
    const guide = guideActions(app);
    const found = withSetup();
    found.settings.sources.roots = 'default';
    expect(found.repos.length, 'the demo finds repos').toBeGreaterThan(0);
    app.demo.useState(found);
    await guide.open();
    await guide.assertStepLamp('You and your repos', /^ok$/, true);
    await openPage(app, 'repos', { load: 'chip' });
    await expect(app.page.locator('#setup-chip'), 'every step before How it works is done').toBeHidden();
    // The setup is done, so the guide is not a second place for the settings it set: each of its steps points to Settings, which has
    // the one control of Model, Effort, your name, the folders and the notifications.
    const settings = settingsActions(app);
    await openPage(app, 'setup', { load: 'none' });
    await guide.assertPointsToSettings('Sign in', 'sessions');
    expect((await settings.fieldKeys()).filter((k) => ['defaultModel', 'defaultEffort'].includes(k)), 'Settings has one control of each').toEqual(['defaultModel', 'defaultEffort']);
    await settings.leave('esc');
    await guide.assertPointsToSettings('You and your repos', 'you');
    expect((await settings.fieldKeys()).filter((k) => ['operatorName', 'notifications'].includes(k)), 'and of each of these').toEqual(['operatorName', 'notifications']);
    await settings.leave('esc');
    await openPage(app, 'repos', { load: 'chip' });

    const none = withSetup();
    none.settings.sources.roots = 'default';
    none.repos = [];
    app.demo.useState(none);
    await openPage(app, 'setup', { load: 'none' });
    await guide.assertStepLamp('You and your repos', /^ok$/, false);

    // A first start: the six steps to How it works, no tour while the guide runs, the tour once it ends.
    const first = withSetup();
    first.guide = { auto: true, status: null, tour: null };
    app.demo.useState(first);
    await openPage(app, 'setup', { load: 'first' });
    const tour = tourActions(app);
    for (const label of ['Sign in', 'You and your repos', 'Connect to Claude Code', 'The orchestrator', 'How it works']) await guide.openStep(label);
    await guide.assertSteps(STEPS, '6. How it works');
    await tour.assertOpen(false);
    await app.demo.reply('guide.finish', { ok: true, body: { ok: true, message: 'Set up.', tour: 'due' } });
    await guide.pressInStep('Open the dashboard');
    await tour.waitOpen();
    await tour.waitStep(1);
    await assertShownViews(app, ['view-repos']);
  });
});

ownServerTest.describe('the guide on the real server, run again (the harness has written settings.json and guide.json)', () => {
  ownServerTest.use({ viewport: { width: 1440, height: 900 } });

  ownServerTest('Continue saves Claude as the agent and goes on, Model and Effort save one setting each, and the last step’s Open the dashboard finishes the guide, with no tour when it is not a first start: the status, settings.json, guide.json and the page', async ({ app, server }) => {
    const guide = guideActions(app);
    const settings = () => storeOf<Record<string, unknown>>(server, 'settings.json');
    await openPage(app, 'setup');
    await guide.assertSteps(STEPS, '1. Choose your agent');
    await guide.focusClaude();
    await guide.pressKey('Tab');
    await guide.assertFocusOnButton('Continue with Claude Code');
    const chosen = await guide.pressInStepAnswered('Continue with Claude Code', 'settings.update');
    expect([chosen.status, chosen.sent]).toEqual([200, { agent: 'claude' }]);
    expect(settings(), 'settings.json written: the guide is no first start any more').toBeTruthy();
    expect((await stateOf(server)).settings.values.agent, 'in the state').toBe('claude');
    await guide.assertHeading('Sign in');
    await guide.assertSteps(STEPS, '2. Sign in');

    const model = await guide.chooseAnswered('Model', 'opus');
    expect([model.status, model.sent]).toEqual([200, { defaultModel: 'opus' }]);
    const effort = await guide.chooseAnswered('Effort', 'high');
    expect([effort.status, effort.sent]).toEqual([200, { defaultEffort: 'high' }]);
    expect(settings(), 'one setting each, in settings.json').toMatchObject({ defaultModel: 'opus', defaultEffort: 'high' });
    expect((await stateOf(server)).settings.values, 'in the state').toMatchObject({ defaultModel: 'opus', defaultEffort: 'high' });
    await guide.assertSelect('Model', null, 'opus');
    await guide.assertSelect('Effort', null, 'high');

    const tour = tourActions(app);
    for (const label of ['You and your repos', 'Connect to Claude Code', 'The orchestrator', 'How it works']) await guide.openStep(label);
    await guide.assertSteps(STEPS, '6. How it works');
    await tour.assertOpen(false); // no tour while the guide runs
    const done = await guide.pressInStepAnswered('Open the dashboard', 'guide.finish');
    expect(done.status).toBe(200);
    const saved = storeOf<Record<string, unknown>>(server, 'guide.json');
    expect([saved.status, saved.tour], 'finished; no tour due, as this is no first start').toEqual(['finished', 'seen']);
    expect((await stateOf(server)).guide).toMatchObject({ auto: false, status: 'finished', tour: 'seen' });
    await assertShownViews(app, ['view-repos']);
    await tour.assertOpen(false);
  });
});

/** The CLI a person runs after the install: `bulbboard setup`, here in the server's home before the server starts. */
const CLI_SCRIPT = fileURLToPath(new URL('../../bin/bulbboard.mjs', import.meta.url));

ownServerTest.describe('the first start after bulbboard setup (the documented install: setup, then the page)', () => {
  // setup writes a LaunchAgent plist and the test reads it: macOS (Linux gets a systemd unit). On test/allowed-skips.json for linux.
  ownServerTest.skip(process.platform !== 'darwin', 'setup writes a LaunchAgent plist, which only macOS has');
  ownServerTest.use({
    viewport: { width: 1440, height: 900 },
    // A home that never saw the page: no guide.json; setup writes the rest (settings.json is there, as setup leaves it).
    homeFiles: { of: () => ({ '.config/bulbboard/guide.json': null, 'bin/launchctl': '#!/bin/sh\necho "$@" >> "$HOME/launchctl.log"\n' }) },
    beforeStart: {
      // --no-app: no Mac app is built. The LaunchAgent is written into this home, and the fake launchctl first on PATH starts nothing.
      run: (home, env) => {
        const setup = spawnSync(process.execPath, [CLI_SCRIPT, 'setup', '--yes', '--no-app'], { env, cwd: home, encoding: 'utf8', timeout: 90_000 });
        writeFileSync(path.join(home, 'setup.out'), `${setup.stdout}${setup.stderr}`);
        if (setup.status !== 0) throw new Error(`bulbboard setup --yes ended with ${setup.status}:\n${setup.stdout}${setup.stderr}`);
      },
    },
  });
  // The setup run (a login shell's look for claude, the skills copied) comes before the server and the page.
  ownServerTest.describe.configure({ timeout: 120_000 });

  ownServerTest('opens the setup guide first, over the view the link names, and the tour once it ends: setup’s last words, the LaunchAgent’s PATH, guide.json, the state and the page', async ({ app, server }) => {
    const said = readFileSync(path.join(server.home, 'setup.out'), 'utf8');
    expect(said, 'setup ends by naming the command that opens the page').toMatch(/Open the page: bulbboard open\b/);
    const plist = readFileSync(path.join(server.home, 'Library', 'LaunchAgents', 'com.bulbboard.server.plist'), 'utf8');
    expect(plist, "the LaunchAgent's PATH starts with the folder of the claude setup found").toContain(`<key>PATH</key>\n    <string>${path.join(server.home, 'bin')}:`);
    expect(existsSync(path.join(server.appDir, 'settings.json')) && !existsSync(path.join(server.appDir, 'guide.json')), 'settings.json is there, guide.json is not').toBe(true);
    expect((await stateOf(server)).guide, 'a first start, though settings.json is there').toEqual({ auto: true, status: null, tour: null });

    const guide = guideActions(app);
    const tour = tourActions(app);
    await openPage(app, 'repos'); // the link names #/repos: the guide still comes first
    await guide.assertSteps(STEPS, '1. Choose your agent');
    await tour.assertOpen(false); // no tour while the guide runs
    await guide.pressInStepAnswered('Continue with Claude Code', 'settings.update');
    for (const label of ['You and your repos', 'Connect to Claude Code', 'The orchestrator', 'How it works']) await guide.openStep(label);
    const done = await guide.pressInStepAnswered('Open the dashboard', 'guide.finish');
    expect(done.status).toBe(200);
    await tour.waitOpen();
    await tour.waitStep(1);
    expect(storeOf<Record<string, unknown>>(server, 'guide.json'), 'finished, and the tour is due until it is closed').toMatchObject({ status: 'finished', tour: 'due' });
    expect((await stateOf(server)).guide, 'the guide does not open by itself again').toEqual({ auto: false, status: 'finished', tour: 'due' });
  });
});
