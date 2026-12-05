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
import { assertShownViews, openPage, openSettings, openSettingsSection } from './global.ts';
import { stateOf, storeOf } from './server.ts';
import { type DemoState, demoState } from '../../src/demo.ts';
import { NO_TOOLS } from '../../src/macApp.ts';

const item = (extra: Record<string, unknown>) => ({
  id: 'login', step: 'start', label: 'Start at login', why: 'Bulbboard runs whenever you are logged in.',
  detail: '', canApply: false, canUndo: false, unavailable: null, ...extra,
});

test('the guide and the Setup panel say what Start at login is on Linux, on macOS and where it is not available yet', async ({ app }) => {
  const guide = guideActions(app);

  // Linux: the guide offers the systemd user unit and the panel names it.
  const linux = demoState(Date.now());
  linux.startAtLogin = { on: false, file: '/home/ada/.config/systemd/user/bulbboard.service' };
  app.demo.useState(linux);
  await guide.open();
  await guide.openPlanStep('The app and start at login', [item({ canApply: true, detail: 'Write /home/ada/.config/systemd/user/bulbboard.service and start Bulbboard with systemd.' })]);
  await guide.assertPlan([/Start at login/], /Not available yet|LaunchAgent|systemd|Show the change|Set it up/);
  await expect(guide.power('Start at login'), 'off, and it can be switched on').toHaveAttribute('aria-checked', 'false');
  await expect(guide.power('Start at login')).toBeEnabled();
  // Off, it is not in Health's Setup (only what is done is) but a tile at the top, with the button that sets it up.
  await guide.assertPanel([/the other 1 is at the top\./], [/Start at login/, /LaunchAgent/]);

  // macOS: the panel names the LaunchAgent.
  const mac = demoState(Date.now());
  mac.startAtLogin = { on: true, file: '/Users/ada/Library/LaunchAgents/com.bulbboard.server.plist' };
  app.demo.useState(mac);
  await guide.open();
  await guide.openPlanStep('The app and start at login', [item({ canApply: false })]);
  await guide.assertPlan([/Start at login\s+done/], /Set it up|Not available yet/);
  await expect(guide.power('Start at login'), 'on; nothing of Bulbboard’s to take back here, so it stays').toHaveAttribute('aria-checked', 'true');
  await guide.assertPanel([/Bulbboard starts when you log in \(LaunchAgent\)/], [/systemd/]);

  // Elsewhere: "not available yet" with the platform's reason, not counted as left to set up.
  const elsewhere = demoState(Date.now());
  elsewhere.startAtLogin = null;
  elsewhere.noStartAtLogin = 'Start at login is not available on Windows yet.';
  app.demo.useState(elsewhere);
  await guide.open();
  await guide.openPlanStep('The app and start at login', [item({ unavailable: 'Start at login is not available on Windows yet.' })]);
  await guide.assertPlan([/Start at login is not available on Windows yet\./, /Not available yet/], /Set it up|Done|Show the change/);
  // Health's Setup shows what is done: a step this system does not have is neither there nor at the top.
  await guide.assertPanel([], [/Start at login/]);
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
const STEPS = ['1. Choose your agent', '2. Sign in', '3. You and your repos', '4. Bulbboard powers', '5. The app and start at login', '6. The orchestrator', '7. How it works'];

test.describe('the guide’s first steps on the demo', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('The guide opens on the first step not done; Choose your agent: Claude chosen and ready, the planned agents shown with whether each is on PATH and never a choice by click or key, and no sideways scroll on a phone; Sign in: the check, Model and Effort with the settings’ own choices, locked when an environment variable sets it, what each way to use Claude Code turns off with yours marked, and no key or token to type', async ({ app }) => {
    // Two tests' journeys in one (merged within this spec): two tests' time.
    test.setTimeout(test.info().timeout * 2);
    const guide = guideActions(app);
    app.demo.useState(withSetup());
    await guide.open();
    // Every step is done: the guide opens on the last one, How it works, never on a choice already made.
    await guide.assertSteps(STEPS, '7. How it works');
    await expect(app.page.locator('#view-setup .view-lede')).toHaveText(/^Short steps, from the first one not done\. Nothing changes before you press a button\.$/);
    await guide.openStep('Choose your agent');
    await guide.assertHeading('Choose your agent');
    await guide.assertAgentCards([
      ['claude', 'Claude (Anthropic)', true, false, [/Works today\./, /Found, version 2\.1\.331\./]],
      ['codex', 'ChatGPT / OpenAI (Codex)', false, true, [/Planned, not supported yet\./, /Found on this computer\./]],
      ['opencode', 'OpenCode', false, true, [/Planned, not supported yet\./, /Not found on this computer\./]],
    ]);
    await guide.assertNote(/only looked for on this computer\. Nothing of it is run/);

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
    await guide.assertFocusOnButton('Continue');
    await guide.pressKey('Shift+Tab');
    await guide.assertFocusOnClaude();

    await app.page.setViewportSize({ width: 320, height: 640 });
    expect(await app.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(await app.page.locator('.agent-card').evaluateAll((cs) => cs.every((c) => c.getBoundingClientRect().right <= innerWidth))).toBe(true);

    // Claude Code not found: the card says so.
    app.demo.useState(withSetup((s) => (s.claudeVersion = null)));
    await guide.open();
    await guide.assertSteps(STEPS, '2. Sign in');
    await guide.openStep('Choose your agent');
    await guide.assertAgentCard('claude', /Not found on this computer/);

    // Sign in: the check, Model and Effort with the settings' own choices, locked when an environment variable sets
    // it, what each way to use Claude Code turns off with yours marked, and no key or token to type.
    await app.page.setViewportSize({ width: 1440, height: 900 });
    // The setup is still open (Bulbboard powers is not done): the step has its fields, which a finished setup does not.
    const env = withSetup((s) => (s.statusLine = 'none'));
    env.settings.sources.defaultModel = 'env';
    app.demo.useState(env);
    await guide.open();
    await guide.assertSteps(STEPS, '4. Bulbboard powers');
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
    await expect(app.page.locator('.access-kinds')).toContainText(/An API key set where Bulbboard runs never reaches its sessions/);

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
    await guide.assertSays(/Claude Code\s*needs you\s*Not found on the server’s PATH\./);
  });


  test('You and your repos is done with the default folders once repos are found, with no Setup chip left, and unfinished without repos; on a first start the last step’s Open the dashboard starts the tour', async ({ app }) => {
    const guide = guideActions(app);
    const found = withSetup();
    found.settings.sources.roots = 'default';
    expect(found.repos.length, 'the demo finds repos').toBeGreaterThan(0);
    app.demo.useState(found);
    await guide.open();
    await guide.assertStepLamp('You and your repos', /^busy$/, true);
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
    await guide.assertStepLamp('You and your repos', /^busy$/, false);

    // A first start: the steps to How it works, no tour while the guide runs, the tour once it ends.
    const first = withSetup();
    first.guide = { auto: true, status: null, tour: null };
    app.demo.useState(first);
    await openPage(app, 'setup', { load: 'first' });
    const tour = tourActions(app);
    for (const label of ['Sign in', 'You and your repos', 'Bulbboard powers', 'The app and start at login', 'The orchestrator', 'How it works']) await guide.openStep(label);
    await guide.assertSteps(STEPS, '7. How it works');
    await tour.assertOpen(false);
    await app.demo.reply('guide.finish', { ok: true, body: { ok: true, message: 'Set up.', tour: 'due' } });
    await guide.pressInStep('Open the dashboard');
    await tour.waitOpen();
    await tour.waitStep(1);
    await assertShownViews(app, ['view-repos']);
  });
});

// ---------------------------------------------------------------------------------------------------------
// Findings you have (adopt or own), The app and start at login, and Add folder's system window
// ---------------------------------------------------------------------------------------------------------

/** The steps with Findings you have, which the guide shows while the server asks adopt or own. */
const WITH_FINDINGS = ['1. Choose your agent', '2. Sign in', '3. You and your repos', '4. Findings you have', '5. Bulbboard powers', '6. The app and start at login', '7. The orchestrator', '8. How it works'];
const planItem = (id: string, step: 'connect' | 'start', label: string, extra: Record<string, unknown> = {}) => ({
  id, step, label, why: `Why ${label}.`, detail: `The change of ${label}.`, unavailable: null, canApply: true, canUndo: false, undoDetail: '', ...extra,
});
/** Two items of each step: the same button words beside each, so only their accessible names tell them apart. */
const PLAN = [
  planItem('statusline', 'connect', 'Plan usage and the pause'),
  planItem('trust', 'connect', 'Trust for Bulbboard’s own folders'),
  planItem('app', 'start', 'The Mac app', { detail: 'Build ~/Applications/Bulbboard.app from mac/Bulbboard.swift with swiftc.' }),
  planItem('login', 'start', 'Start at login', { canApply: false, canUndo: true, undoDetail: 'Stop Bulbboard’s LaunchAgent and remove ~/Library/LaunchAgents/com.bulbboard.server.plist.' }),
];
/** The setup not finished (Bulbboard powers is not done), so You and your repos keeps its fields. */
const unfinished = () => withSetup((s) => (s.statusLine = 'none'));

/** The Mac app's script message handler, as the app adds it: its folder window waits until the test answers it. */
function asTheMacApp(page: import('@playwright/test').Page) {
  return page.addInitScript(() => {
    const w = window as unknown as { webkit: unknown; answerFolder?: (answer: unknown) => void };
    w.webkit = {
      messageHandlers: {
        bulbboardApp: {
          postMessage: (message: { kind: string }) =>
            message.kind === 'chooseFolder' ? new Promise((resolve) => (w.answerFolder = resolve)) : Promise.resolve(null),
        },
      },
    };
  });
}

test.describe('plan usage in the guide, the Setup chip and the sidebar', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('the guide’s item and step, the Setup chip and the sidebar say the same: your own status line needs you, Bulbboard’s waits for its first reading (set up, not a step left), a step is what its items say, and a done item says done once and is announced', async ({ app }) => {
    // Ten states, each a reload and two views: too long for the default limit when three runs share a machine.
    test.setTimeout(test.info().timeout * 4);
    const guide = guideActions(app);
    const page = app.page;
    // Set up, and it can be taken back; nothing to make or to take back (settings.json unreadable, a run from npx, your own line that feeds it).
    const item = planItem('statusline', 'connect', 'Plan usage and the pause', { canApply: false, canUndo: true });
    const nothing = planItem('statusline', 'connect', 'Plan usage and the pause', { canApply: false, canUndo: false });
    // What the server offers for a status line of your own and for one whose Bulbboard is gone: switching on makes the change.
    const offer = planItem('statusline', 'connect', 'Plan usage and the pause', { canApply: true, canUndo: false });
    // A working line the server could still point at this install (another install's, or an older form): it can also be taken back.
    const repoint = planItem('statusline', 'connect', 'Plan usage and the pause', { canApply: true, canUndo: true });
    const council = planItem('council', 'connect', 'Council review and analysis');
    const lamps = () => page.locator('#guide-steps li').evaluateAll((els) => els.map((el) => `${(el.textContent ?? '').trim()}|${el.querySelector('.lamp')?.getAttribute('data-activity')}`));
    const needsYou = /^4\. Bulbboard powers needs you( · now)?\|warn$/;
    const done = /^4\. Bulbboard powers done( · now)?\|busy$/;
    const toDo = /^4\. Bulbboard powers to do( · now)?\|off$/;
    const waiting = /Waiting for the first reading: it arrives with the next reply of any Claude Code session\./;
    // [what, state, the plan's items, the item's lamp, sidebar, chip, the item's own words about plan usage, the step's lamp, its switch]
    // The switch is on when set up (and then it takes the change back) and off when not (and then it makes it); it is
    // disabled where there is nothing to make or to take back.
    type Switch = ['on' | 'off', 'enabled' | 'disabled'] | ['fix', string];
    const rows: Array<[string, (s: DemoState) => void, unknown[], string, string, string | null, RegExp, RegExp, Switch]> = [
      ['your own status line, no reading, nothing to change (settings.json unreadable, a run from npx)', (s) => { s.setup!.statusLine = 'other'; s.limits.readAt = null; }, [nothing], 'warn', 'Plan usage: needs you', 'Setup · 1 left', /Your own status line does not feed it\./, needsYou, ['off', 'disabled']],
      ['your own status line, no reading: one button keeps it and adds the reading', (s) => { s.setup!.statusLine = 'other'; s.limits.readAt = null; }, [offer], 'warn', 'Plan usage: needs you', 'Setup · 1 left', /Your own status line does not feed it\./, needsYou, ['fix', 'Add the reading to my status line']],
      ['your own status line, readings arrive: set up, and nothing of Bulbboard’s to take back', (s) => { s.setup!.statusLine = 'other'; s.limits.readAt = Date.now(); }, [offer], 'busy', '46%', null, /Readings arrive through your own status line\./, done, ['on', 'disabled']],
      ['Bulbboard’s script is gone (a brew upgrade removed it): one button points it at this install', (s) => { s.setup!.statusLine = 'stale'; s.limits.readAt = null; }, [offer], 'warn', 'Plan usage: needs you', 'Setup · 1 left', /Its status line runs a Bulbboard or a node that is gone/, needsYou, ['fix', 'Point it at this install']],
      ['Bulbboard’s status line around your own, no reading yet', (s) => { s.setup!.statusLine = 'wrapped'; s.limits.readAt = null; }, [item], 'busy', 'Plan usage: waiting for the first reading', null, waiting, done, ['on', 'enabled']],
      ['Bulbboard’s status line, no reading yet', (s) => { s.setup!.statusLine = 'bulbboard'; s.limits.readAt = null; }, [item], 'busy', 'Plan usage: waiting for the first reading', null, waiting, done, ['on', 'enabled']],
      // Around your own, pointing at another install that is still there: readings arrive, so done everywhere, though the server could point it here.
      ['Bulbboard’s status line around your own, from another install, readings arrive', (s) => { s.setup!.statusLine = 'wrapped'; s.limits.readAt = Date.now(); }, [repoint], 'busy', '46%', null, /Read through the status line, yours kept\./, done, ['on', 'enabled']],
      // The status line was removed, a reading from before is left (readings stay for days): old, so no meter, and to do everywhere.
      ['no status line now, an old reading left', (s) => { s.setup!.statusLine = 'none'; s.limits.readAt = Date.now() - 3_600_000; }, [offer], 'off', 'Plan usage: to do', 'Setup · 1 left', /No status line now: the last reading is old/, toDo, ['off', 'enabled']],
      ['Bulbboard’s script is gone, a reading from before is left', (s) => { s.setup!.statusLine = 'stale'; s.limits.readAt = Date.now() - 3_600_000; }, [offer], 'warn', 'Plan usage: needs you', 'Setup · 1 left', /Its status line runs a Bulbboard or a node that is gone/, needsYou, ['fix', 'Point it at this install']],
      // The setup report says every step is done, but an item of the step is still to do: the step’s lamp is the item’s.
      ['a reading came, and another item is still to do', (s) => { s.setup!.statusLine = 'bulbboard'; s.limits.readAt = Date.now(); }, [item, council], 'busy', '46%', null, /Read from the status line\./, /^4\. Bulbboard powers to do( · now)?\|off$/, ['on', 'enabled']],
    ];
    for (const [what, change, items, lamp, sidebar, chip, words, stepLamp, [switched, enabled]] of rows) {
      const demo = withSetup((s) => (s.statusLine = 'bulbboard'));
      change(demo);
      app.demo.useState(demo);
      if (page.url() !== 'about:blank') await page.reload();
      await openPage(app, 'repos');
      await expect(page.locator('#usage'), what).toContainText(sidebar);
      // A meter only for a reading that is now: one left from before the status line changed is not drawn as now.
      await expect(page.locator('#usage .meter'), `${what}: meters`).toHaveCount(sidebar === '46%' ? 2 : 0);
      if (chip) await expect(page.locator('#setup-chip'), what).toHaveText(chip);
      else await expect(page.locator('#setup-chip'), what).toBeHidden();
      await openPage(app, 'setup');
      await guide.openPlanStep('Bulbboard powers', items);
      expect((await lamps()).find((l) => l.includes('Bulbboard powers')), `${what}: step 4`).toMatch(stepLamp);
      const row = page.locator('#guide-body .setup-items li[data-item="statusline"]');
      await expect(row.locator('.lamp'), what).toHaveAttribute('data-activity', lamp);
      await expect(row.locator('strong .mark-word'), what).toHaveText({ busy: 'done', warn: 'needs you', off: 'to do' }[lamp]!);
      await expect(row.locator('[data-key="guide:item:statusline:usage"]'), `${what}: the item says where plan usage stands`).toContainText(words);
      const power = guide.power('Plan usage and the pause');
      if (switched === 'fix') {
        // What needs you and one change clears: a button named by what it does, in place of the switch, and it makes that change.
        await expect(power, `${what}: no switch beside the fix`).toHaveCount(0);
        const fixButton = row.getByRole('button', { name: `${enabled}: Plan usage and the pause` });
        await expect(fixButton, `${what}: the fix`).toBeEnabled();
        await expect(row.getByRole('button'), `${what}: one button`).toHaveCount(1);
        const before = (await app.demo.sent('setup.apply')).length;
        await fixButton.click();
        await expect.poll(async () => (await app.demo.sent('setup.apply')).slice(before).map((a) => a.body.id), `${what}: the fix makes the change`).toEqual(['statusline']);
      } else {
        // One switch, named by its power: on when set up, and disabled where there is nothing to make or to take back.
        await expect(power, `${what}: the switch`).toHaveAttribute('aria-checked', switched === 'on' ? 'true' : 'false');
        if (enabled === 'enabled') await expect(power, `${what}: can be flipped`).toBeEnabled();
        else await expect(power, `${what}: cannot be flipped`).toBeDisabled();
        // Plan usage has no other button: no Undo, no second way to the same change.
        await expect(row.getByRole('button'), what).toHaveCount(0);
      }
      // Said once: no second "Done" in the row, and no leftover "Done." line.
      await expect(row, what).not.toContainText(/Done/);
    }

    // A change that worked is announced (role=status, WCAG 4.1.3) and not said again on screen; a failed one is a line of its own.
    const set = guide.power('Council review and analysis');
    await app.demo.reply('setup.apply', { ok: true, body: { ok: true, message: 'Council set up.' } });
    await set.click();
    const council_ = page.locator('#guide-body .setup-items li[data-item="council"]');
    await expect(council_.locator('[role="status"]')).toHaveText('Council set up.');
    await expect(council_.locator('[role="status"]'), 'announced, not drawn').toHaveClass(/visually-hidden/);
    await app.demo.reply('setup.apply', { ok: false, body: { ok: false, message: 'Council could not be set up.' } });
    await set.click();
    await expect(council_.locator('.flash[data-tone="bad"]')).toContainText('Council could not be set up.');

    // The word of a step is one unit: on one line at the desktop width (where "4. Bulbboard powers to do" is the longest) and at the
    // width of a phone, never one word of it left behind on the next line.
    for (const width of [1440, 320]) {
      await page.setViewportSize({ width, height: 900 });
      const split = await page.locator('#guide-steps .mark-word').evaluateAll((els) => els.filter((el) => el.getClientRects().length > 1).map((el) => el.textContent));
      expect(split, `a step’s word wraps at ${width}px`).toEqual([]);
    }

  });
});

// The Setup chip counts from the same items as the guide's lamps, from the first paint: the setup report says all is set up,
// an item (Council) is still to do, and the chip, step 4 and the item agree, before the guide was ever opened.
test.describe('the Setup chip from the first paint', () => {
  const report = withSetup((x) => (x.statusLine = 'bulbboard'));
  report.limits.readAt = Date.now();
  const plan = [planItem('statusline', 'connect', 'Plan usage and the pause', { canApply: false }), planItem('council', 'connect', 'Council review and analysis')];
  test.use({ viewport: { width: 1440, height: 900 }, demoState: report, demoReplies: { 'setup.plan': { ok: true, body: { ok: true, message: 'Planned.', items: plan } } } });

  test('counts an item that is to do while the setup report says all is set up, and step 4 says the same', async ({ app }) => {
    await openPage(app, 'repos');
    await expect(app.page.locator('#setup-chip'), 'the report is all set up, an item is to do').toHaveText('Setup · 1 left');
    await openPage(app, 'setup');
    const step = app.page.locator('#guide-steps li', { hasText: 'Bulbboard powers' });
    await expect(step.locator('.lamp'), 'step 4 says what the chip says').toHaveAttribute('data-activity', 'off');
    await expect(step.locator('.mark-word')).toContainText('to do');
  });
});

test.describe('the guide as a whole: no path and no command, one rule for its lamps, steps that end alike, items that stay in their cards', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('no step draws a folder path or a shell command, in a quiet state and in a troubled one; a done item and a check that is fine are lit gold, what needs you is rose, what is off or not known is unlit', async ({ app }) => {
    test.setTimeout(test.info().timeout * 3);
    const guide = guideActions(app);
    const page = app.page;
    const labels = ['Choose your agent', 'Sign in', 'You and your repos', 'Findings you have', 'Bulbboard powers', 'The app and start at login', 'The orchestrator', 'How it works'];
    // A path (~/…, /a/b, a/b/c, a file name with an extension) or a command (a program and its arguments, a flag).
    const PATH_OR_COMMAND = /~\/|\/[\w.-]+\/|\b[\w.-]+\/[\w.-]+\/|\.(json|md|mjs|log|plist|swift|sh)\b|\b(xcode-select|npm run|npm i|brew |claude auth|git config|sudo)\b|\bbulbboard (setup|serve|app|open|sessions)\b| --\w/;
    const quiet = withSetup();
    quiet.guide = { ...quiet.guide, findings: { dir: '~/.claude/findings', count: 3 } };
    quiet.startAtLogin = { on: false, file: '/Users/ada/Library/LaunchAgents/com.bulbboard.server.plist' };
    const troubled = withSetup((s) => {
      s.claudeVersion = null;
      s.git = null;
      s.auth = { ...s.auth, loggedIn: false };
      s.statusLine = 'stale';
    });
    troubled.guide = { ...troubled.guide, findings: { dir: '~/.claude/findings', count: 3 } };
    troubled.macApp = { installed: false, problem: NO_TOOLS };
    const items = [
      planItem('statusline', 'connect', 'Plan usage and the pause'),
      planItem('guardrails', 'connect', 'Guardrails in every new session', { canApply: false, canUndo: true }),
      planItem('cli', 'connect', 'The bulbboard command', { fix: 'Remove the old command' }),
      planItem('trust', 'connect', 'Trust for Bulbboard’s own folders', { canApply: false }),
      planItem('app', 'start', 'The Mac app', { canApply: false, unavailable: 'The Xcode Command Line Tools are not installed, so the app cannot be built here.' }),
      planItem('login', 'start', 'Start at login', { canApply: false, canUndo: true }),
    ];
    // What each lamp is, by the word beside it: the word of a done item or an ok check is lit gold (busy), what needs you is rose (warn), the rest unlit.
    const lampProblems = () =>
      page.evaluate(() => {
        const out: string[] = [];
        for (const mark of document.querySelectorAll<HTMLElement>('#guide-body .mark-word, #guide-steps .mark-word')) {
          const lamp = mark.closest('li, button')?.querySelector<HTMLElement>('.lamp');
          if (!lamp || mark.closest('.how')) continue;
          const word = (mark.textContent ?? '').trim().replace(/ · now$/, '');
          const want = /^(done|ok)$/.test(word) ? 'busy' : /^(needs you|check|failed)$/.test(word) ? 'warn' : /^(to do|not available|unknown|off)$/.test(word) ? 'off' : null;
          const got = lamp.dataset.activity;
          if (want === null) out.push(`a word the rule does not know: "${word}" (lamp ${got})`);
          else if (got !== want) out.push(`"${word}" has a ${got} lamp, not ${want}`);
        }
        return out;
      });
    for (const [what, state] of [['quiet', quiet], ['troubled', troubled]] as const) {
      app.demo.useState(state);
      await guide.open();
      await guide.openPlanStep('Bulbboard powers', items);
      for (const label of labels) {
        await guide.openStep(label);
        const text = await page.locator('#guide-body').innerText();
        expect(text, `${what}: ${label}`).not.toMatch(PATH_OR_COMMAND);
        // Nor a variable's name (ANTHROPIC_API_KEY, PATH), a disclosure to unfold, or text set as code.
        expect(text, `${what}: ${label}: a variable’s name`).not.toMatch(/\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b|\bPATH\b/);
        await expect(page.locator('#guide-body details, #guide-body summary'), `${what}: ${label}: a disclosure`).toHaveCount(0);
        const mono = await page.locator('#guide-body *').evaluateAll((els) =>
          els.filter((el) => [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim()) && /mono/i.test(getComputedStyle(el).fontFamily)).map((el) => el.textContent!.trim().slice(0, 40)),
        );
        expect(mono, `${what}: ${label}: text set as code`).toEqual([]);
        // Every row of a list in the step has its lamp, and a word beside a lamp only where the row has a state (How it works has none).
        expect(await page.locator('#guide-body .how .mark-word').count(), `${what}: ${label}: a state word in How it works`).toBe(0);
        // The rail's rows stay on one line whichever step is open and whatever it says, so no row below jumps (1440 px).
        const rail = await page.locator('#guide-steps button').evaluateAll((els) => els.map((el) => `${Math.round(el.getBoundingClientRect().height)} ${(el.textContent ?? '').trim()}`));
        expect(new Set(rail.map((r) => r.split(' ')[0])).size, `${what}: ${label}: rows of the rail of one height:\n${rail.join('\n')}`).toBe(1);
        const placeholders = await page.locator('#guide-body [placeholder]').evaluateAll((els) => els.map((el) => el.getAttribute('placeholder')));
        for (const placeholder of placeholders) expect(placeholder, `${what}: ${label}: a field’s hint`).not.toMatch(PATH_OR_COMMAND);
        expect(await lampProblems(), `${what}: ${label}: lamps`).toEqual([]);
      }
    }
  });

  test('every step ends the same way: Back on the left (not on the first step), the filled primary on the right, Continue always enabled and saving what the step asks, Open the dashboard in its place on the last step', async ({ app }) => {
    const guide = guideActions(app);
    const page = app.page;
    const asked = unfinished();
    asked.guide = { ...asked.guide, findings: { dir: '~/.claude/findings', count: 3 } };
    app.demo.useState(asked);
    await guide.open();
    await guide.openPlanStep('Bulbboard powers', PLAN);
    // [step, its primary button, the step it goes to (null on the last), what Continue saves (null where nothing)]
    const rows: Array<[string, string, string | null, string | null]> = [
      ['Choose your agent', 'Continue', 'Sign in', 'settings.update'],
      ['Sign in', 'Continue', 'You and your repos', null],
      ['You and your repos', 'Continue', 'Findings you have', 'settings.update'],
      ['Findings you have', 'Continue', 'Bulbboard powers', 'guide.findings'],
      ['Bulbboard powers', 'Continue', 'The app and start at login', null],
      ['The app and start at login', 'Continue', 'The orchestrator', null],
      ['The orchestrator', 'Continue', 'How it works', null],
      ['How it works', 'Open the dashboard', null, null],
    ];
    for (const [label, primary, next, saves] of rows) {
      await guide.openStep(label);
      const body = page.locator('#guide-body');
      const nav = body.locator('.guide-nav');
      await expect(nav, `${label}: one footer`).toHaveCount(1);
      expect(await body.evaluate((el) => (el.lastElementChild as HTMLElement).className), `${label}: nothing after it`).toBe('guide-nav');
      // The footer holds Back and the primary, nothing else; the step's body has no filled button that goes on, no Next and no Skip.
      const names = await nav.getByRole('button').evaluateAll((els) => els.map((el) => (el.textContent ?? '').trim()));
      expect(names, `${label}: the footer`).toEqual(label === 'Choose your agent' ? [primary] : ['Back', primary]);
      await expect(body.getByRole('button', { name: /^(Skip this step|Next|Save .*|Continue with .*)$/ }), label).toHaveCount(0);
      const main = nav.getByRole('button', { name: primary, exact: true });
      await expect(main, `${label}: filled`).toHaveClass(/action-button/);
      await expect(main, `${label}: filled`).not.toHaveClass(/quiet/);
      await expect(main, `${label}: always enabled`).toBeEnabled();
      // Back on the left edge of the footer, the primary on its right edge, whichever is there.
      // Measured in one go in the page: the guide may draw the footer again (a poll, the plan arriving) between two reads.
      const edges = () =>
        body.evaluate((el) => {
          const footer = el.querySelector('.guide-nav')!;
          const buttons = [...footer.querySelectorAll('button')];
          const box = footer.getBoundingClientRect();
          const last = buttons[buttons.length - 1]!.getBoundingClientRect();
          const first = buttons[0]!.getBoundingClientRect();
          return { primaryRight: Math.abs(box.right - last.right) < 2, firstLeft: buttons.length === 1 || Math.abs(first.left - box.left) < 2 };
        });
      await expect.poll(edges, `${label}: Back on the left, the primary on the right`).toEqual({ primaryRight: true, firstLeft: true });
      if (next === null) continue;
      const before = saves ? (await app.demo.sent(saves)).length : 0;
      await main.click();
      await guide.assertHeading(next);
      if (saves) expect((await app.demo.sent(saves)).length, `${label}: Continue saves`).toBe(before + 1);
    }
  });

  test('no text of a power overflows its card from 320 to 1440 px, whatever it holds: a long title, a long reason, a long word', async ({ app }) => {
    const guide = guideActions(app);
    const page = app.page;
    app.demo.useState(withSetup((s) => (s.statusLine = 'stale')));
    await guide.open();
    const long = 'A'.repeat(70);
    const reason = `Not available here because ${'/Library/LaunchAgents/com.example.'.repeat(4)} cannot be written, and ${long}.`;
    await guide.openPlanStep('Bulbboard powers', [
      planItem('statusline', 'connect', `Plan usage and the pause ${long}`, { why: `${long} ${'shows how much of your plan is used and pauses work before the limit. '.repeat(3)}` }),
      planItem('guardrails', 'connect', 'Guardrails in every new session', { canApply: false, canUndo: true }),
      planItem('cli', 'connect', 'The bulbboard command', { fix: 'Remove the old command', why: 'An older copy hides the installed one.' }),
      planItem('trust', 'connect', 'Trust for Bulbboard’s own folders', { canApply: false, canUndo: false, unavailable: reason }),
    ]);
    // An older copy of the command that hides the installed one is a fix, not a power: its own button, no switch, rose.
    const fix = page.locator('#guide-body li[data-item="cli"]');
    await expect(fix).toContainText('An older copy hides the installed one.');
    await expect(fix.locator('.lamp')).toHaveAttribute('data-activity', 'warn');
    await expect(fix.getByRole('button', { name: 'Remove the old command: The bulbboard command' })).toHaveClass(/quiet-button/); // outlined: Continue stays the step's one filled button
    await expect(guide.power('The bulbboard command')).toHaveCount(0);
    const overflows = (selector: string) =>
      page.evaluate((sel) => {
        const out: string[] = [];
        const card = document.querySelector<HTMLElement>(sel)!;
        const cardBox = card.getBoundingClientRect();
        for (const li of card.querySelectorAll<HTMLElement>('.setup-items li')) {
          const liBox = li.getBoundingClientRect();
          if (liBox.left < cardBox.left - 1 || liBox.right > cardBox.right + 1) out.push(`item "${li.dataset.item}" leaves its card: ${Math.round(liBox.left)}..${Math.round(liBox.right)} of ${Math.round(cardBox.left)}..${Math.round(cardBox.right)}`);
          // The lamp sits on the title's first line, beside its word, however many lines the sentence under it takes.
          const lampBox = li.querySelector('.lamp')?.getBoundingClientRect();
          const titleLine = li.querySelector('strong')?.getClientRects()[0];
          if (lampBox && titleLine && ((lampBox.top + lampBox.bottom) / 2 < titleLine.top || (lampBox.top + lampBox.bottom) / 2 > titleLine.bottom)) out.push(`the lamp of "${li.dataset.item}" is not on its title's line`);
          for (const el of li.querySelectorAll<HTMLElement>('*')) {
            // The ink of the element's own text (an inline element has no box of its own width to compare), and its box.
            const range = document.createRange();
            range.selectNodeContents(el);
            const ink = range.getBoundingClientRect();
            const box = el.getBoundingClientRect();
            for (const r of [ink, box]) {
              if (r.width > 0 && (r.right > liBox.right + 1 || r.left < liBox.left - 1)) out.push(`<${el.tagName.toLowerCase()}> "${(el.textContent ?? '').trim().slice(0, 30)}" runs out of its item: ${Math.round(r.left)}..${Math.round(r.right)} of ${Math.round(liBox.left)}..${Math.round(liBox.right)}`);
            }
          }
        }
        // One measure: every item's title and sentence have the same width, whether a switch, a button or a reason is its control.
        const measures = [...card.querySelectorAll<HTMLElement>('.setup-items li')].map((li) => `${li.dataset.item} ${Math.round(li.querySelector<HTMLElement>(':scope > div:not(.button-row)')!.getBoundingClientRect().width)}`);
        if (new Set(measures.map((m) => m.split(' ')[1])).size > 1) out.push(`the items' text has more than one width: ${measures.join(', ')}`);
        for (const word of card.querySelectorAll<HTMLElement>('.setup-items .mark-word')) {
          if (word.getClientRects().length > 1) out.push(`the word "${word.textContent}" is split over two lines`);
        }
        if (document.documentElement.scrollWidth > window.innerWidth) out.push(`the page scrolls sideways: ${document.documentElement.scrollWidth} of ${window.innerWidth} px`);
        return out;
      }, selector);
    for (const width of [320, 390, 700, 1024, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await overflows('#guide-body'), `${width}px`).toEqual([]);
    }
  });
});

test.describe('the guide’s new steps and Add folder on the demo', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('Findings you have: a step of its own while asked, own chosen with one sentence under each choice, counted by the Setup chip; The app and start at login in a browser: where to get the app, each item with its own named button, change and undo, and bulbboard setup --remove', async ({ app }) => {
    const guide = guideActions(app);
    const page = app.page;
    const asked = withSetup();
    asked.guide = { ...asked.guide, findings: { dir: '~/.claude/findings', count: 3 } };
    app.demo.useState(asked);
    await openPage(app, 'repos');
    await expect(page.locator('#setup-chip'), 'the new step counts').toHaveText('Setup · 1 left');
    await openPage(app, 'setup');
    await guide.assertSteps(WITH_FINDINGS, '4. Findings you have');
    await expect(page.getByText('A finding is a note a session leaves about something it noticed. Nothing is deleted either way.')).toBeVisible();
    const own = page.getByRole('radio', { name: /Start with an empty Inbox/ });
    const adopt = page.getByRole('radio', { name: /Use my existing findings/ });
    await expect(page.getByText(/Keep them apart|Adopt ~/), 'the old labels are gone').toHaveCount(0);
    await expect(own).toBeChecked();
    await expect(adopt).not.toBeChecked();
    await expect(own).toHaveAccessibleDescription('Your 3 files in findings stay where they are.');
    await expect(adopt).toHaveAccessibleDescription('The Inbox shows them, and sessions add new ones there.');
    await guide.pressInStep('Continue');
    await guide.assertHeading('Bulbboard powers');
    // Not a second sign-in: Bulbboard powers, each one switched on or off; its first line is one short sentence.
    await expect(page.locator('#guide-body .guide-step > p').first()).toHaveText('Switch on what Bulbboard adds to every Claude Code session; switching off takes it back. The board works without any of them.');
    await guide.openStep('Findings you have');
    await adopt.check();
    await guide.pressInStep('Continue');
    expect((await app.demo.sent('guide.findings')).map((a) => a.body)).toEqual([{ choice: 'own' }, { choice: 'adopt' }]);

    // The two lists of powers: every switch names its item and nothing is the same twice; an item is its title, one short
    // sentence, its lamp and word and its switch. No Show the change, no Undo, no footer about files, and no path or command.
    await guide.openPlanStep('Bulbboard powers', PLAN);
    const names = () => page.locator('#guide-body button').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label') ?? (el.textContent ?? '').trim()));
    for (const label of ['Bulbboard powers', 'The app and start at login']) {
      await guide.openStep(label);
      const all = await names();
      expect(all.length, label).toBeGreaterThan(3);
      expect(new Set(all).size, `${label}: ${all.join(' | ')}`).toBe(all.length);
      await expect(page.locator('#guide-body summary, #guide-body details'), `${label}: no change behind a disclosure`).toHaveCount(0);
      await expect(page.locator('#guide-body .setup-items code'), `${label}: no command`).toHaveCount(0);
      expect(await page.locator('#guide-body').innerText(), `${label}: no path, no file, no command, no Undo`).not.toMatch(/~\/|\/[\w.-]+\/|\.(json|md|mjs|log|plist|swift)\b|show the change|undo|changes\.log|setup --remove|npm run/i);
    }
    await expect(page.locator('#guide-body .setup-items li')).toHaveCount(2);
    const notice = page.locator('#guide-body [data-key="guide-app-notice"]');
    await expect(notice).toContainText('You are using Bulbboard in a browser');
    await expect(notice.locator('code')).toHaveCount(0);
    await expect(page.locator('#guide-body [data-key="guide-app-built"]')).toHaveCount(0);
    // Start at login is on: switching it off takes the change back (the server's setup.undo), and the app is off: switching on makes it.
    await expect(guide.power('Start at login')).toHaveAttribute('aria-checked', 'true');
    await expect(guide.power('The Mac app')).toHaveAttribute('aria-checked', 'false');
    await app.demo.reply('setup.undo', { ok: true, body: { ok: true, message: 'Taken back.' } });
    await guide.power('Start at login').click();
    expect((await app.demo.sent('setup.undo')).map((a) => a.body)).toEqual([{ id: 'login' }]);
    await guide.power('The Mac app').click();
    expect((await app.demo.sent('setup.apply')).map((a) => a.body)).toEqual([{ id: 'app', detail: 'Build ~/Applications/Bulbboard.app from mac/Bulbboard.swift with swiftc.' }]);
    expect((await app.demo.sent('setup.plan')).every((a) => a.body.inApp === false), 'a browser asks for the app’s item').toBe(true);

    // A Mac without the Command Line Tools: the state's macApp as the server gives it (src/macApp.ts AppWatch), and the
    // notice says in one sentence what is missing, in place of how to build; the advice with its command is Health's.
    const noTools = withSetup();
    noTools.macApp = { installed: false, problem: NO_TOOLS };
    expect(NO_TOOLS).toContain('xcode-select --install');
    app.demo.useState(noTools);
    await guide.open();
    await guide.openPlanStep('The app and start at login', PLAN.map((i) => (i.id === 'app' ? { ...i, canApply: false, detail: '', unavailable: 'The Xcode Command Line Tools are not installed, so the app cannot be built here.' } : i)));
    await expect(page.locator('#guide-body [data-key="guide-app-problem"]')).toHaveText('The Xcode Command Line Tools are not installed, so the app cannot be built here.');
    await expect(notice).not.toContainText('Switch it on below');
    await expect(guide.power('The Mac app'), 'no switch where the app cannot be built').toHaveCount(0);
  });

  test('Add folder in a browser: Choose folder… opens the server’s folder window, and its chosen, cancelled and blocked outcomes say so, with the focus back on the button, or on Open Settings when the window cannot open (the guide has no path field); Settings’ Repo folders has the same button and takes a typed path', async ({ app }) => {
    const guide = guideActions(app);
    const page = app.page;
    app.demo.useState(unfinished());
    await guide.open();
    await guide.openStep('You and your repos');
    const choose = page.locator('#guide-body').getByRole('button', { name: 'Choose folder…' });
    const status = page.locator('#guide-body [data-key="guide-pick-status"]');
    const typed = page.locator('#guide-body').getByRole('textbox', { name: 'Folder path' });
    await expect(choose).toHaveClass(/action-button/); // the main button, and the one way to add a folder in the guide
    await expect(typed).toHaveCount(0);

    await app.demo.reply('folders.choose', { ok: true, body: { ok: true, message: '2 repos.', outcome: 'chosen', path: '/Users/ada/work', repos: 2, risk: null } });
    await choose.click();
    await expect(status).toHaveText('Added work: 2 repos.');
    await expect(page.locator('#guide-body').getByRole('checkbox', { name: /^work/ })).toBeChecked();
    await expect(choose).toBeFocused();

    await app.demo.reply('folders.choose', { ok: true, body: { ok: true, message: 'No folder chosen.', outcome: 'cancelled' } });
    await choose.click();
    await expect(status).toHaveText('No folder chosen.');
    await expect(choose).toBeFocused();

    await app.demo.reply('folders.choose', { ok: true, body: { ok: true, message: 'macOS did not open the folder window: Not authorized (-1743) Type the path instead.', outcome: 'blocked' } });
    await choose.click();
    // Blocked: one sentence, no error code and no path field in the guide, which draws no path; Settings, which takes a typed path, is
    // one button away and has the focus.
    await expect(status).toHaveText('The folder window cannot open here. Settings can add a folder you name.');
    const inSettings = page.locator('#guide-body [data-key="guide-pick-settings"]');
    await expect(inSettings).toBeFocused();
    await expect(typed, 'no path field in the guide').toHaveCount(0);
    await inSettings.click();
    await expect(page.locator('#setting-roots'), 'Settings opens at the repo folders').toBeVisible();
    await page.keyboard.press('Escape');

    // Settings, as in the guide: Choose folder… the main button, the folder a line of the field (saved with Save), the typed
    // path under "Type a path instead"; blocked, the Folder path field takes the focus.
    await openSettings(app);
    const repos = await openSettingsSection(app, 'repos');
    const settingsChoose = repos.getByRole('button', { name: 'Choose folder…' });
    await expect(settingsChoose).toHaveClass(/action-button/);
    const settingsTyped = repos.getByRole('textbox', { name: 'Folder path' });
    await expect(settingsTyped).toBeHidden();
    await app.demo.reply('folders.choose', { ok: true, body: { ok: true, message: '2 repos.', outcome: 'chosen', path: '/Users/ada/studio', repos: 2, risk: null } });
    const before = await page.locator('#setting-roots').inputValue();
    await settingsChoose.click();
    await expect(page.locator('#setting-roots'), 'added as the last line, the others kept').toHaveValue(`${before}\n~/studio`);
    await expect(repos.locator('[data-key="settings-pick-status"]')).toHaveText('Added ~/studio: 2 repos. Save to keep it.');
    await expect(settingsChoose).toBeFocused();
    await app.demo.reply('folders.choose', { ok: true, body: { ok: true, message: 'There is no folder window here yet. Type the path instead.', outcome: 'blocked' } });
    await settingsChoose.click();
    await expect(repos.locator('[data-key="settings-pick-status"]')).toHaveText(/Type the path instead\./);
    await expect(settingsTyped).toBeFocused();
    await expect(repos.getByRole('button', { name: 'Type a path instead' }), 'unfolded for it').toHaveAttribute('aria-expanded', 'true');
    await settingsTyped.fill('~/notes');
    await repos.getByRole('button', { name: 'Add folder', exact: true }).click();
    await expect(page.locator('#setting-roots')).toHaveValue(`${before}\n~/studio\n~/notes`);
    await expect(settingsTyped).toHaveValue('');
  });

  test('In the Mac app: The app and start at login says the app is built and lists no item for it, and Choose folder… is the app’s own folder window, busy while it is open', async ({ app }) => {
    const guide = guideActions(app);
    const page = app.page;
    await asTheMacApp(page);
    app.demo.useState(unfinished());
    await guide.open();
    // The plan the server gives the app (setup.plan with inApp, test/guide-server.test.ts): no item for the app.
    await guide.openPlanStep('The app and start at login', PLAN.filter((i) => i.id !== 'app'));
    await expect(page.locator('#guide-body [data-key="guide-app-built"]')).toContainText('it is built already');
    await expect(page.locator('#guide-body [data-key="guide-app-notice"]')).toHaveCount(0);
    await expect(page.locator('#guide-body .setup-items li')).toHaveCount(1);
    expect((await app.demo.sent('setup.plan')).every((a) => a.body.inApp === true)).toBe(true);

    await guide.openStep('You and your repos');
    const choose = page.locator('#guide-body').getByRole('button', { name: 'Choose folder…' });
    const status = page.locator('#guide-body [data-key="guide-pick-status"]');
    await choose.click();
    await expect(choose, 'one window at a time').toBeDisabled();
    await expect(status).toHaveText(/The folder window is open/);
    await app.demo.reply('guide.count', { ok: true, body: { ok: true, message: '3 repos.', path: '/Users/ada/src', repos: 3, risk: null } });
    await page.evaluate(() => (window as unknown as { answerFolder: (a: unknown) => void }).answerFolder({ outcome: 'chosen', path: '/Users/ada/src' }));
    await expect(status).toHaveText('Added src: 3 repos.');
    await expect(choose).toBeFocused();
    expect((await app.demo.sent('guide.count')).map((a) => a.body), 'the app’s folder is counted as a typed one').toEqual([{ path: '/Users/ada/src' }]);
    expect(await app.demo.sent('folders.choose'), 'the server opens no window of its own').toEqual([]);
    await choose.click();
    await page.evaluate(() => (window as unknown as { answerFolder: (a: unknown) => void }).answerFolder({ outcome: 'cancelled' }));
    await expect(status).toHaveText('No folder chosen.');
    await expect(choose).toBeFocused();
  });
});

ownServerTest.describe('the guide on the real server, run again (the harness has written settings.json and guide.json)', () => {
  ownServerTest.use({ viewport: { width: 1440, height: 900 } });

  ownServerTest('Continue saves Claude as the agent and goes on, Model and Effort save one setting each, and the last step’s Open the dashboard finishes the guide, with no tour when it is not a first start: the status, settings.json, guide.json and the page', async ({ app, server }) => {
    const guide = guideActions(app);
    const settings = () => storeOf<Record<string, unknown>>(server, 'settings.json');
    await openPage(app, 'setup');
    await guide.assertSteps(STEPS, '2. Sign in'); // the first step not done: the harness's claude is not signed in
    await guide.openStep('Choose your agent');
    await guide.focusClaude();
    await guide.pressKey('Tab');
    await guide.assertFocusOnButton('Continue');
    const chosen = await guide.pressInStepAnswered('Continue', 'settings.update');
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
    for (const label of ['You and your repos', 'Bulbboard powers', 'The app and start at login', 'The orchestrator', 'How it works']) await guide.openStep(label);
    await guide.assertSteps(STEPS, '7. How it works');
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
    expect((await stateOf(server)).guide, 'a first start, though settings.json is there').toEqual({ auto: true, status: null, tour: null, findings: null });

    const guide = guideActions(app);
    const tour = tourActions(app);
    await openPage(app, 'repos'); // the link names #/repos: the guide still comes first
    await guide.assertSteps(STEPS, '2. Sign in');
    await tour.assertOpen(false); // no tour while the guide runs
    await guide.openStep('Choose your agent');
    await guide.pressInStepAnswered('Continue', 'settings.update');
    for (const label of ['You and your repos', 'Bulbboard powers', 'The app and start at login', 'The orchestrator', 'How it works']) await guide.openStep(label);
    const done = await guide.pressInStepAnswered('Open the dashboard', 'guide.finish');
    expect(done.status).toBe(200);
    await tour.waitOpen();
    await tour.waitStep(1);
    expect(storeOf<Record<string, unknown>>(server, 'guide.json'), 'finished, and the tour is due until it is closed').toMatchObject({ status: 'finished', tour: 'due' });
    expect((await stateOf(server)).guide, 'the guide does not open by itself again').toEqual({ auto: false, status: 'finished', tour: 'due', findings: null });
  });
});
