// The Settings dialog on the demo build and on the real server (was preferred-language-page.test.ts, 2 tests, and
// work-pace-page.test.ts, 6; the page token's own tests are in token.spec.ts). On the demo: what the Work pace
// control draws and how it reads the fields. On the real server, since they save a setting: the Preferred language
// and the Work pace level each answer 200, are in the settings file and in the server's state, and follow on the page.
// What the server decides about a level (the knobs it sets, the level it reads back, the words it answers with) is
// tested in test/work-pace.test.ts and test/work-pace-server.test.ts, not here.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { settingsActions } from './actions/settings.ts';
import { demoTest, expect, ownServerTest } from './fixtures.ts';
import { appMessages, installAppBridge, openPage, openSettings, reloadPage, sendIntent } from './global.ts';
import { LAUNCH_AGENT_LABEL, REPO_URL } from '../../src/brand.ts';
import { demoState } from '../../src/demo.ts';
import { PACE_KEYS, type PaceValues, paceView } from '../../src/workPace.ts';

const MAC = { cores: 10, memoryBytes: 24 * 2 ** 30 };
const ROWS = Object.fromEntries(paceView({} as PaceValues, MAC).levels.map((l) => [l.id, l.values])) as Record<string, PaceValues>;

/** The demo state with its Work pace sized to MAC (so the table is the same on every machine), `change`d first. */
function paced(change: (state: ReturnType<typeof demoState>) => void = () => {}) {
  const state = demoState(Date.now());
  change(state);
  state.settings.workPace = paceView(Object.fromEntries(PACE_KEYS.map((k) => [k, state.settings.values[k]])) as PaceValues, MAC);
  return state;
}

demoTest.describe('Work pace in the settings dialog', () => {
  demoTest('is the first thing in Limits, with four levels that each show what they set, and can be used from the keyboard with every state in words; shows Custom for fields edited and not saved, the saved level when they are as they were, and opens on Custom when the saved values match no level', async ({ app }) => {
    // Two tests' journeys in one (merged within this spec): two tests' time.
    demoTest.setTimeout(demoTest.info().timeout * 2);
    const settings = settingsActions(app);
    app.demo.useState(paced());
    await openPage(app, 'repos');
    await settings.openWorkPace();
    await settings.assertPaceFirstInLimits();
    await settings.assertLevelNames(['Light', 'Balanced', 'Full speed', 'Custom']);
    await settings.assertPressed(['balanced']); // the defaults are Balanced
    // No hidden values: each level lists its five numbers, as the table of the server says.
    await settings.assertLevelValues(0, 'Trunks 3 at once · Busy at CPU 60% · Keep memory free 35% · Heavy-run slots 1 · Subagents per worker 1');
    await settings.assertLevelValues(1, 'Trunks 6 at once · Busy at CPU 85% · Keep memory free 20% · Heavy-run slots 2 · Subagents per worker not limited');
    await settings.assertLevelValues(2, `Trunks ${ROWS.full!.maxBackground} at once · Busy at CPU 100% · Keep memory free 5% · Heavy-run slots ${ROWS.full!.heavyRunSlots} · Subagents per worker not limited`);
    // The current level is told in words as well as by its border, and Full speed says what it does to the Mac.
    await settings.assertCurrentMarkOn(1);
    await settings.assertLevelSays(2, /whole Mac[^]*other apps will slow down/);
    await settings.assertPaceMac(/10 cores, 24 GB/);

    // Four buttons in the page's tab order, each with a name and a pressed state a screen reader says; the group is named.
    await settings.assertPaceKeyboardShape(['BUTTON:button:false:Light', 'BUTTON:button:true:Balanced', 'BUTTON:button:false:Full speed', 'BUTTON:button:false:Custom']);
    // The arrow keys apply nothing; Enter on the focused Light applies it, and focus stays where it was.
    await settings.pressArrowsOnBalanced();
    expect(await settings.sentSettings(), 'no arrow key saved a level').toEqual([]);
    await settings.pressEnterOnLevel('Light');
    await settings.assertPressed(['light']);
    await settings.assertFocusOnLevel('Light');
    expect((await settings.sentSettings()).map((s) => [s.action, s.body.level]), 'Enter sent the level').toEqual([['settings.pace', 'light']]);
    // The selected state is not the colour alone: the word, and a border wider than the others'.
    await settings.assertSelectedIsMoreThanColour(0, 1);

    // Fields edited and not saved are Custom; back as they were, the saved level again (Balanced, from a fresh page).
    app.demo.useState(paced());
    await reloadPage(app);
    await settings.openWorkPace();
    const sent = (await settings.sentSettings()).length;
    await settings.editKnob('maxBackground', '5');
    await settings.assertPressed(['custom']);
    await settings.assertLevelValues(3, 'Trunks 5 at once · Busy at CPU 85% · Keep memory free 20% · Heavy-run slots 2 · Subagents per worker not limited'); // Custom lists the values as they stand
    await settings.assertCurrentMarkOn(3);
    await settings.editKnob('maxBackground', '6');
    await settings.assertPressed(['balanced']);
    // Each of the five knobs alone, from Balanced, is Custom; put back it is Balanced again.
    for (const [key, value] of [['maxBackground', '7'], ['busyLoadPercent', '90'], ['minFreeMemoryPercent', '21'], ['heavyRunSlots', '3'], ['workerSubagents', '2']] as const) {
      await settings.editKnob(key, value);
      await settings.assertPressed(['custom']);
      await settings.editKnob(key, String(ROWS.balanced![key]));
      await settings.assertPressed(['balanced']);
    }
    await settings.editKnob('maxBackground', '');
    await settings.assertPressed(['custom']); // an empty field is an edit
    // Light's five values typed in and not saved: still Custom, the page does not read levels off the fields.
    for (const [key, value] of Object.entries(ROWS.light!)) await settings.editKnob(key, String(value));
    await settings.assertPressed(['custom']);
    expect((await settings.sentSettings()).slice(sent), 'editing sends nothing').toEqual([]);

    // Saved knobs that match no level: the dialog opens on Custom, and opening sent nothing.
    app.demo.useState(paced((state) => Object.assign(state.settings.values, { maxBackground: 9, busyLoadPercent: 70 })));
    await reloadPage(app);
    await settings.openWorkPace();
    await settings.assertPressed(['custom']);
    expect((await settings.sentSettings()).slice(sent), 'opening sends nothing').toEqual([]);
  });
});

/** The dialog's sections, most important first, the theme last (SECTION_ORDER in public/settings.js). The app section is drawn where the page can say Start at login. */
const SECTIONS = ['limits', 'you', 'repos', 'sessions', 'orchestrator', 'review', 'cleanup', 'updates', 'app', 'server', 'help', 'theme'];

demoTest.describe('the Settings dialog, folded into sections', () => {
  demoTest('is one folded section for each part, Limits open and the others folded with a sentence each, from the most to the least important with the theme last; its buttons, fields and lists are 44 px tall or more; and each setting has one place to change it', async ({ app }) => {
    // Three tests' journeys in one (merged within this spec): three tests' time.
    demoTest.setTimeout(demoTest.info().timeout * 3);
    const settings = settingsActions(app);
    const state = demoState(Date.now());
    app.demo.useState(state);
    await openPage(app, 'repos');
    await openSettings(app);

    // Folded sections: a button with aria-expanded that controls the section's own body, no browser triangle; only Limits is open.
    const sections = await settings.sections();
    expect(sections.map((s) => s.key), 'most important first, the theme last').toEqual(SECTIONS);
    for (const s of sections) {
      expect(s.button, `${s.key}: a heading with a button`).toMatchObject({ tag: 'BUTTON', type: 'button', controlsItsOwnPanel: true, named: true });
      expect(s.heading).toBe('H3');
      if (s.key === 'limits') expect([s.button!.expanded, s.panelHidden, s.summary], 'Limits is open at the start').toEqual(['true', false, null]);
      else {
        expect([s.button!.expanded, s.panelHidden], `${s.key} is folded`).toEqual(['false', true]);
        expect(s.summary, `${s.key} says in one sentence what it holds`).toMatch(/^[^.!?]{15,}[.]$/);
      }
    }
    await settings.assertNoDetails();
    // A press opens one and hides its sentence, the next press folds it again; the keyboard does the same.
    await settings.toggleSection('you');
    expect((await settings.sections()).find((s) => s.key === 'you'), 'opened').toMatchObject({ button: { expanded: 'true' }, panelHidden: false, summary: null });
    await settings.toggleSection('you');
    expect((await settings.sections()).find((s) => s.key === 'you'), 'folded again').toMatchObject({ button: { expanded: 'false' }, panelHidden: true });
    await settings.pressSectionWithKeyboard('repos', 'Enter');
    await settings.pressSectionWithKeyboard('repos', 'Space');
    expect((await settings.sections()).find((s) => s.key === 'repos'), 'Enter opened it and Space folded it').toMatchObject({ button: { expanded: 'false' }, panelHidden: true });

    // Size: every control of every section.
    expect(await settings.controlsUnder44px(), 'controls shorter than 44 px').toEqual([]);

    // One place for each setting: a field here, or the place that is named (Keep awake is the toolbar's), never both.
    const keys = await settings.fieldKeys();
    expect(keys.filter((key, at) => keys.indexOf(key) !== at), 'a setting with two controls').toEqual([]);
    for (const spec of state.settings.specs) {
      expect(keys.filter((key) => key === spec.key), spec.offDialog ? `${spec.key} is changed in ${spec.offDialog}: no field here` : `${spec.key} has its field here`).toHaveLength(spec.offDialog ? 0 : 1);
    }
    await settings.assertKeepAwakeIsTheToolbars();
  });

  demoTest('closes by the X at its top right, a click outside it and Esc, each giving focus back to the Settings button, and asks before it drops unsaved changes, but not after a save, a level picked, or a field put back', async ({ app }) => {
    // Three tests' journeys in one (merged within this spec): three tests' time.
    demoTest.setTimeout(demoTest.info().timeout * 3);
    const settings = settingsActions(app);
    app.demo.useState(paced());
    await openPage(app, 'repos');
    const ways = ['x', 'outside', 'esc'] as const;

    // Nothing changed: each way closes it, and focus is on the Settings button.
    for (const how of ways) {
      await openSettings(app);
      if (how === 'x') await settings.assertCloseAtTopRight();
      await settings.leave(how);
      await settings.assertClosedFocusOnSettingsButton();
    }

    // Opened from elsewhere (a link to Settings, a click made by the page: focus stays where it was), it still ends on the Settings button.
    await settings.openWithFocusElsewhere();
    await settings.leave('x');
    await settings.assertClosedFocusOnSettingsButton();

    // A field changed and not saved: each way asks first and leaves the dialog open; Keep editing keeps the change; Discard and close drops it.
    for (const how of ways) {
      await openSettings(app);
      await settings.editField('scanDepth', '3');
      await settings.leave(how);
      await settings.assertOpen();
      await settings.assertAsksBeforeClosing(true);
      await settings.keepEditing();
      await settings.assertAsksBeforeClosing(false);
      await settings.assertOpen();
      await settings.assertFieldValue('scanDepth', '3');
      await settings.leave(how);
      await settings.assertAsksBeforeClosing(true);
      await settings.discardAndClose();
      await settings.assertClosedFocusOnSettingsButton();
      await openSettings(app);
      await settings.assertFieldValue('scanDepth', '2'); // the change was dropped
      await settings.leave('x');
      await settings.assertClosedFocusOnSettingsButton();
    }
    // Esc while the question is up answers it (keep editing); a second way out asks again.
    await openSettings(app);
    await settings.editField('scanDepth', '3');
    await settings.leave('esc');
    await settings.assertAsksBeforeClosing(true);
    await settings.leave('esc');
    await settings.assertAsksBeforeClosing(false);
    await settings.assertOpen();
    // A field put back as it was is not a change.
    await settings.editField('scanDepth', '2');
    await settings.leave('x');
    await settings.assertClosedFocusOnSettingsButton();

    // A save is not a change either: closing after it asks nothing.
    await openSettings(app);
    await settings.editField('scanDepth', '3');
    await settings.saveOnDemo();
    await settings.leave('x');
    await settings.assertClosedFocusOnSettingsButton();
    // Nor is a Work pace level picked: it is saved at once, and the fields that follow it are what is saved.
    await openSettings(app);
    await settings.pickLevel('Light');
    await settings.leave('esc');
    await settings.assertClosedFocusOnSettingsButton();
    // A change beside the level picked is still asked about.
    await openSettings(app);
    await settings.editField('scanDepth', '3');
    await settings.pickLevel('Full speed');
    await settings.leave('outside');
    await settings.assertAsksBeforeClosing(true);
    await settings.discardAndClose();

    // The two buttons in Help leave Settings too: with a change not saved they ask first, do nothing while the person keeps editing,
    // and do their work once the change is dropped.
    await openSettings(app);
    await settings.editField('scanDepth', '3');
    await settings.leaveByHelp('Take the tour');
    await settings.assertAsksBeforeClosing(true);
    await settings.assertOpen();
    await settings.assertTour(false);
    await settings.keepEditing();
    await settings.assertTour(false);
    await settings.leaveByHelp('Take the tour');
    await settings.discardAndClose();
    await settings.assertTour(true);
    await settings.skipTour();
    await openSettings(app);
    await settings.editField('scanDepth', '3');
    await settings.leaveByHelp('Run the setup guide');
    await settings.assertAsksBeforeClosing(true);
    await settings.assertGuide(false);
    await settings.discardAndClose();
    await settings.assertGuide(true);
  });
});

const savedFile = (appDir: string) => JSON.parse(readFileSync(path.join(appDir, 'settings.json'), 'utf8')) as Record<string, unknown>;
const serverState = async (origin: string, token: string) => (await (await fetch(`${origin}/api/state`, { headers: { Authorization: `Bearer ${token}` } })).json()) as any;

ownServerTest('Work pace: a level picked is saved by the server, in the settings file and its state, and the fields and the level follow; Custom keeps the values', async ({ app, server }) => {
  const settings = settingsActions(app);
  const state = () => serverState(server.origin, server.token());
  await openPage(app, 'repos');
  await settings.openWorkPace();
  const levels = Object.fromEntries((await state()).settings.workPace.levels.map((l: any) => [l.id, l.values as PaceValues]));
  await settings.assertPressed(['balanced']); // nothing saved yet: the defaults
  await settings.assertKnobs(levels.balanced);

  // Light: answered 200, all five values in the file, the state reads it back as Light, the fields follow.
  expect(await settings.pickLevel('Light'), 'the server saved the level').toBe(200);
  expect(savedFile(server.appDir), 'in the settings file').toMatchObject(levels.light);
  expect((await state()).settings.workPace.level, 'the server reads Light back from the values').toBe('light');
  await settings.assertPaceStatus('Work pace: Light.', 'ok');
  await settings.assertKnobs(levels.light);
  await settings.assertPressed(['light']);

  // Full speed (sized to this Mac): the file holds only what is not a default, the state holds all five.
  expect(await settings.pickLevel('Full speed')).toBe(200);
  const file = savedFile(server.appDir);
  for (const key of PACE_KEYS) {
    if (levels.full[key] === levels.balanced[key]) expect(file[key], `${key} is the default: not in the file`).toBeUndefined();
    else expect(file[key], `${key} in the file`).toBe(levels.full[key]);
  }
  expect((await state()).settings.workPace.level).toBe('full');
  await settings.assertKnobs(levels.full);
  await settings.assertPressed(['full']);

  // A hand edit shows Custom at once, and a Save keeps it: the server reads the values back as Custom, also after a reload.
  await settings.editKnob('maxBackground', '5');
  await settings.assertPressed(['custom']);
  expect(await settings.saveSettings(), 'the server saved the field').toBe(200);
  expect(savedFile(server.appDir).maxBackground).toBe(5);
  expect((await state()).settings.workPace.level).toBe('custom');
  await settings.assertPressed(['custom']);
  await reloadPage(app);
  await settings.openWorkPace();
  await settings.assertPressed(['custom']);
  await settings.assertKnobs({ ...levels.full, maxBackground: 5 });

  // Custom changes nothing: the server answers, says what it is, and the focus goes to the first field.
  const before = savedFile(server.appDir);
  expect(await settings.pickLevel('Custom')).toBe(200);
  await settings.assertPaceStatus('Custom: the values below are your own. Change them there.', 'ok');
  await settings.assertFocusOnKnob('maxBackground');
  expect(savedFile(server.appDir), 'Custom wrote nothing').toEqual(before);

  // On a level, Custom says what the values read as, and keeps that level.
  expect(await settings.pickLevel('Balanced')).toBe(200);
  expect(savedFile(server.appDir), 'Balanced is every default: nothing left in the file').not.toHaveProperty('maxBackground');
  expect(await settings.pickLevel('Custom')).toBe(200);
  await settings.assertPaceStatus('The values below are Balanced, so that is what it reads as. Change one of them and it reads as Custom.');
  await settings.assertPressed(['balanced']); // Custom is what the values read as, not a choice
  await settings.assertKnobs(levels.balanced);
});

ownServerTest('Preferred language: a listed language and one typed under Other… are saved as their tag and name, in the file and the server’s state, and come back on the page', async ({ app, server }) => {
  const settings = settingsActions(app);
  const state = () => serverState(server.origin, server.token());
  await openPage(app, 'repos');
  await settings.openLanguage();
  await settings.assertLanguageListed('en');

  await settings.chooseLanguage('pl');
  expect(await settings.saveSettings(), 'the server saved it').toBe(200);
  expect(savedFile(server.appDir).preferredLanguage, 'in the settings file').toEqual({ tag: 'pl', name: 'Polski' });
  expect((await state()).settings.values.preferredLanguage, 'in the server’s state').toEqual({ tag: 'pl', name: 'Polski' });

  // Other…: a tag and a name as typed, trimmed.
  await settings.typeOtherLanguage('sv', ' Svenska (Sverige) ');
  expect(await settings.saveSettings()).toBe(200);
  expect(savedFile(server.appDir).preferredLanguage).toEqual({ tag: 'sv', name: 'Svenska (Sverige)' });
  expect((await state()).settings.values.preferredLanguage).toEqual({ tag: 'sv', name: 'Svenska (Sverige)' });

  // A language beyond the list comes back as Other…, with its text.
  await reloadPage(app);
  await settings.openLanguage();
  await settings.assertLanguageOther('sv', 'Svenska (Sverige)');
});

// ---------------------------------------------------------------------------------------------------------
// The Bulbboard app group and what the Mac app asks of the page (was app-settings-page, 11 tests). In the app the page
// reaches it through the script message handler "bulbboardApp"; here a stand-in put in before the page loads answers
// as mac/Bulbboard.swift does and keeps the messages. What the page draws and sends runs on the demo; Start at login
// runs on the real server, whose switch writes or removes the LaunchAgent file in its home and leaves launchctl alone.
// ---------------------------------------------------------------------------------------------------------

demoTest.describe('the Bulbboard app group on the demo', () => {
  demoTest('in a browser: Start at login names the LaunchAgent on macOS and the systemd unit on Linux, is off with the reason elsewhere, and no Quit; Merge main without asking is off under Sessions; turned-off skills are the Agents page’s, not a field here', async ({ app }) => {
    const settings = settingsActions(app);
    app.demo.useState(demoState(Date.now()));
    await openPage(app, 'repos');
    await settings.openAppGroup();
    await settings.assertStartAtLogin(true);
    await settings.assertQuit(null); // what Quit does is the app's, so a browser does not show it
    await settings.assertAppGroupSays([/Start at login[\s\S]*kept running by launchd; applies at your next login/]);
    await settings.assertChoiceIn('syncMain', 'sessions', 'off', ['off', 'on']);
    await settings.assertChoiceIn('autoMerge', 'sessions', 'off', ['off', 'on']);
    await settings.assertNoField('turnedOffSkills');
    await app.demo.reply('login.set', { ok: true, body: { ok: true, message: 'Bulbboard no longer starts at login.' } });
    await settings.clickStartAtLogin();
    await settings.assertAppStatus('Bulbboard no longer starts at login.');
    expect((await app.demo.sent('login.set')).map((s) => s.body)).toEqual([{ on: false }]);

    const linux = demoState(Date.now());
    linux.startAtLogin = { on: true, file: '/home/ada/.config/systemd/user/bulbboard.service' };
    app.demo.useState(linux);
    await openPage(app, 'repos', { load: 'linux' });
    await settings.openAppGroup();
    await settings.assertStartAtLogin(true);
    await settings.assertAppGroupSays([/kept running by systemd; applies at your next login/], [/launchd/]);

    const elsewhere = demoState(Date.now());
    elsewhere.startAtLogin = null;
    elsewhere.noStartAtLogin = 'Start at login is not available on Windows yet.';
    app.demo.useState(elsewhere);
    await openPage(app, 'repos', { load: 'windows' });
    await settings.openAppGroup();
    await settings.assertStartAtLogin(false, true);
    await settings.assertAppGroupSays([/Start at login\s+Start at login is not available on Windows yet\./], [/launchd|next login/]); // nothing promises a login item that cannot be
  });

  demoTest('in the app: the Quit answer comes from the app and goes back to it, Start at login tells the server and the app, and with the server starting at login already (npm run setup) it offers the app’s half alone, and nothing once the app opens at login too', { tag: '@webkit' }, async ({ app }) => {
    // Two tests' journeys in one (merged within this spec): two tests' time.
    demoTest.setTimeout(demoTest.info().timeout * 2);
    const settings = settingsActions(app);
    const off = demoState(Date.now());
    off.startAtLogin = { on: false, file: '/Users/ada/Library/LaunchAgents/com.bulbboard.server.plist' };
    app.demo.useState(off);
    await installAppBridge(app);
    await openPage(app, 'repos');
    await settings.openAppGroup();
    await settings.assertQuit('stop');
    await settings.chooseQuit('ask');
    await expect.poll(() => appMessages(app, 'quit')).toEqual([{ kind: 'quit', value: 'ask' }]);
    await settings.assertAppStatus('Saved in the app.');
    await app.demo.reply('login.set', { ok: true, body: { ok: true, message: 'Starts at your next login.' } });
    await settings.clickStartAtLogin();
    await settings.assertAppStatus(/Login Items/); // macOS asks first
    expect((await app.demo.sent('login.set')).map((s) => s.body)).toEqual([{ on: true }]);
    expect(await appMessages(app, 'loginItem')).toEqual([{ kind: 'loginItem', on: true }]);
    await settings.assertAlsoAppOffered(false);

    // The server starting at login already (npm run setup): the app offers to open at login too, and nothing once it does.
    const loginSets = (await app.demo.sent('login.set')).length;
    app.demo.useState(demoState(Date.now()));
    await installAppBridge(app, { loginItem: 'notRegistered', approve: 'enabled' });
    await openPage(app, 'repos', { load: 'setup' });
    await settings.openAppGroup();
    await settings.assertAlsoAppOffered(true);
    await settings.pressAlsoApp();
    await settings.assertAlsoAppOffered(false); // the app is in Login Items now
    expect(await appMessages(app, 'loginItem')).toEqual([{ kind: 'loginItem', on: true }]);
    expect((await app.demo.sent('login.set')).slice(loginSets), 'the LaunchAgent is there already').toEqual([]);
    await settings.assertStartAtLogin(true);

    await installAppBridge(app, { loginItem: 'enabled' });
    await openPage(app, 'repos', { load: 'enabled' });
    await settings.openAppGroup();
    await settings.assertQuit('stop');
    await settings.assertAlsoAppOffered(false);
  });

  demoTest('opens a waiting session, the orchestrator, Restart to update and Calls for you when the app asks, from the window or once from the address', async ({ app }) => {
    const actions = async () => (await app.demo.sent()).filter((s) => s.action !== 'sessions.read' && s.action !== 'setup.plan').map((s) => [s.action, s.body]);
    app.demo.useState(demoState(Date.now()));
    await installAppBridge(app);
    await openPage(app, 'repos');
    await sendIntent(app, { kind: 'session', id: 'b2c3d4e5' });
    await sendIntent(app, { kind: 'orchestrator' });
    await sendIntent(app, { kind: 'restart' });
    await expect.poll(actions).toEqual([['terminals.open', { kind: 'attach', id: 'b2c3d4e5' }], ['orchestrator.open', {}], ['updates.restart', {}]]);
    await sendIntent(app, { kind: 'inbox' });
    await expect(app.page).toHaveURL(/#\/inbox$/);
    expect(await actions(), 'a view, not an action').toHaveLength(3);

    // From the address the app loads: once, and only ?app= leaves it (the demo's own ?open=<repo> stays).
    await openPage(app, 'repos', { app: 'inbox', load: 'inbox' });
    await expect(app.page).toHaveURL(/#\/inbox$/);
    expect(new URL(app.page.url()).search).not.toMatch(/app=/);
    await openPage(app, 'repos', { open: 'storefront', app: 'open:b2c3d4e5', load: 'open' });
    await expect.poll(actions).toEqual([['terminals.open', { kind: 'attach', id: 'b2c3d4e5' }]]);
    expect(new URL(app.page.url()).search).not.toMatch(/app=/);
    expect(new URL(app.page.url()).search).toMatch(/open=storefront/);
    await openPage(app, 'repos', { app: 'restart', load: 'restart' });
    await expect.poll(actions).toEqual([['updates.restart', {}]]);
    await openPage(app, 'repos', { app: 'orchestrator', load: 'orchestrator' });
    await expect.poll(actions).toEqual([['orchestrator.open', {}]]);
  });
});

/** A fake launchctl first on the server's PATH: it logs and does nothing, so no test can touch this Mac's launchd. */
const LAUNCHCTL = '#!/bin/sh\necho "$@" >> "$HOME/launchctl.log"\n';
const plist = (home: string) => path.join(home, 'Library', 'LaunchAgents', `${LAUNCH_AGENT_LABEL}.plist`);

ownServerTest.describe('Start at login on the real server, in the app', () => {
  // A LaunchAgent plist and launchctl: macOS. On Linux it is a systemd unit (test/platform-linux.test.ts). On test/allowed-skips.json for linux.
  ownServerTest.skip(process.platform !== 'darwin', 'the LaunchAgent file and launchctl are macOS only');
  ownServerTest.use({ homeFiles: { of: () => ({ [`Library/LaunchAgents/${LAUNCH_AGENT_LABEL}.plist`]: '<plist version="1.0"><dict/></plist>\n', 'bin/launchctl': LAUNCHCTL }) } });

  ownServerTest('the switch removes and writes the LaunchAgent file and tells the app each time, Quit goes to the app alone, and launchctl is left alone: the status, the file, the state, the app’s messages and the group', async ({ app, server }) => {
    const settings = settingsActions(app);
    await installAppBridge(app);
    await openPage(app, 'repos');
    await settings.openAppGroup();
    await settings.assertStartAtLogin(true);
    await settings.assertQuit('stop');
    await settings.chooseQuit('ask');
    await expect.poll(() => appMessages(app, 'quit')).toEqual([{ kind: 'quit', value: 'ask' }]);

    const off = await settings.toggleStartAtLogin();
    expect([off.status, off.sent]).toEqual([200, { on: false }]);
    expect(existsSync(plist(server.home)), 'the LaunchAgent file is gone').toBe(false);
    expect((await serverState(server.origin, server.token())).startAtLogin.on).toBe(false);
    await settings.assertAppStatus(/^Bulbboard no longer starts at login\./);
    await expect.poll(() => appMessages(app, 'loginItem')).toEqual([{ kind: 'loginItem', on: false }]);
    await settings.assertStartAtLogin(false);

    const on = await settings.toggleStartAtLogin();
    expect([on.status, on.sent]).toEqual([200, { on: true }]);
    expect(readFileSync(plist(server.home), 'utf8'), 'written again, for the next login').toContain('<plist');
    expect((await serverState(server.origin, server.token())).startAtLogin.on).toBe(true);
    await expect.poll(() => appMessages(app, 'loginItem')).toEqual([{ kind: 'loginItem', on: false }, { kind: 'loginItem', on: true }]);
    await settings.assertAppStatus(/starts at your next login.*Login Items/);
    const asked = existsSync(path.join(server.home, 'launchctl.log')) ? readFileSync(path.join(server.home, 'launchctl.log'), 'utf8') : '';
    expect(asked, 'launchctl is only read, never told to load or unload: the server that runs now keeps running').not.toMatch(/bootstrap|bootout|load|enable|disable|kickstart/);
  });
});

// What each field says is one short sentence; the rest is in docs/settings.md, one section for each setting (the heading is the label).
demoTest.describe('the help under each setting', () => {
  const HELP_MAX = 100;
  demoTest('is one sentence of at most 100 characters, the Work pace cards are one short line, and every field links to its own section of docs/settings.md', async ({ app }) => {
    app.demo.useState(paced());
    await openPage(app, 'repos');
    await openSettings(app);
    // Read from the page as drawn (every section is in the DOM, folded or not): each field's label, its help, its More link.
    const shown = await app.page.evaluate(() => {
      const text = (el: Element | null) => el?.textContent?.trim() ?? '';
      return {
        fields: [...document.querySelectorAll('#settings-dialog .setting:has([data-key])')].map((el) => ({
          label: text(el.querySelector('label')).replace(/\s*\(.*\)$/, ''),
          // Everything the line under the field says, bar the More link: not only the span that holds the help.
          help: (() => {
            const line = el.querySelector(':scope > small:not(.locked)')?.cloneNode(true) as HTMLElement | undefined;
            line?.querySelectorAll('a').forEach((a) => a.remove());
            return text(line ?? null);
          })(),
          when: [...el.querySelectorAll('[data-when]')].map((w) => text(w)),
          more: [...el.querySelectorAll('a[data-more]')].map((a) => ({ text: text(a), href: (a as HTMLAnchorElement).href })),
        })),
        pace: [...document.querySelectorAll('#settings-dialog .pace-says')].map((el) => text(el)),
        paceHead: { help: text(document.querySelector('#settings-dialog .pace-head [data-help]')), more: [...document.querySelectorAll('#settings-dialog .pace-head a[data-more]')].map((a) => (a as HTMLAnchorElement).href) },
      };
    });
    const docs = readFileSync(new URL('../../docs/settings.md', import.meta.url), 'utf8');
    // GitHub's anchor of a heading, written out here and not imported, so a change to the page's own rule shows up.
    const anchors = new Set([...docs.matchAll(/^#{2,3} (.+)$/gm)].map((m) => m[1]!.toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, '').replaceAll(' ', '-')));
    expect(shown.fields.length, 'the fields of the dialog (the settings changed elsewhere have none)').toBeGreaterThan(30);
    const sentences = (t: string) => t.split(/(?<=[.!?])\s+/).filter(Boolean);
    const bad = [
      ...shown.fields.flatMap((f) => [
        ...(f.help.length === 0 ? [`${f.label}: no help`] : []),
        ...(f.help.length > HELP_MAX ? [`${f.label}: ${f.help.length} characters`] : []),
        ...(sentences(f.help).length > 1 ? [`${f.label}: more than one sentence`] : []),
        // When a change takes effect is a small label beside the name: two words, no sentence.
        ...f.when.filter((w) => !['New sessions', 'After restart'].includes(w)).map((w) => `${f.label}: label "${w}"`),
        ...(f.more.length !== 1 || f.more[0]!.text !== 'More' ? [`${f.label}: not one More link`] : []),
        ...f.more.filter((m) => !m.href.startsWith(`${REPO_URL}/blob/main/docs/settings.md#`)).map((m) => `${f.label}: link to ${m.href}`),
        ...f.more.filter((m) => !anchors.has(new URL(m.href).hash.slice(1))).map(() => `${f.label}: no section in docs/settings.md`),
      ]),
      ...[...shown.pace, shown.paceHead.help].flatMap((t) => [...(t.length === 0 || t.length > HELP_MAX ? [`pace "${t}": ${t.length} characters`] : []), ...(sentences(t).length > 1 ? [`pace "${t}": more than one sentence`] : [])]),
      ...(shown.pace.length === 4 ? [] : [`${shown.pace.length} Work pace cards`]),
      ...[['Your name', 'New sessions'], ['Port', 'After restart']].filter(([label, when]) => shown.fields.find((f) => f.label === label)?.when.join() !== when).map(([label, when]) => `${label}: no "${when}" label`),
      ...(shown.paceHead.more.length === 1 && anchors.has(new URL(shown.paceHead.more[0]!).hash.slice(1)) ? [] : ['Work pace: no More link to a section']),
    ];
    expect(bad).toEqual([]);
  });

  demoTest('the sections the page adds (app, Updates) say one short sentence each with a More link to their section, and every link of the page that is not a button is in the one link style: the theme\'s accent colour, an underline 3 px off, the body ink on hover, the page\'s ring on focus', async ({ app }) => {
    app.demo.useState(paced());
    await openPage(app, 'repos');
    await openSettings(app);
    const shown = await app.page.evaluate(() => {
      const text = (el: Element | null) => el?.textContent?.trim() ?? '';
      return [...document.querySelectorAll('#settings-dialog [data-section]')]
        .map((s) => ({
          section: (s as HTMLElement).dataset.section!,
          // The fields' own help is checked above; here what the page adds to the dialog.
          notes: [...s.querySelectorAll('[data-help]')].filter((n) => !n.closest('.setting:has([data-key^="setting-"]), .pace-head')).map((n) => text(n)),
          more: [...s.querySelectorAll('a[data-more]')].map((a) => (a as HTMLAnchorElement).href),
        }))
        .filter((s) => ['app', 'updates', 'modules', 'token'].includes(s.section)); // modules and token are not there: no module is installed, and the token's line is in Help
    });
    const docs = readFileSync(new URL('../../docs/settings.md', import.meta.url), 'utf8');
    const anchors = new Set([...docs.matchAll(/^#{2,3} (.+)$/gm)].map((m) => m[1]!.toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, '').replaceAll(' ', '-')));
    const bad = shown.flatMap((s) => [
      ...(s.notes.length === 0 ? [`${s.section}: no note`] : []),
      ...s.notes.flatMap((t) => [...(t.length > HELP_MAX ? [`${s.section} (${t.length}): ${t}`] : []), ...(/[.!?]\s+\S/.test(t) ? [`${s.section}: more than one sentence: ${t}`] : [])]),
      ...(s.more.length === 0 || s.more.some((href) => !anchors.has(new URL(href).hash.slice(1))) ? [`${s.section}: no More link to a section of docs/settings.md`] : []),
    ]);
    expect(shown.map((s) => s.section).sort(), 'the demo can start at login, so it has the app group too').toEqual(['app', 'updates']);
    expect(bad).toEqual([]);

    // One link style. The probes read the colours the page's tokens resolve to, so the test follows a palette change.
    const style = () =>
      app.page.evaluate(() => {
        const colour = (variable: string) => {
          const probe = document.createElement('span');
          probe.style.color = `var(${variable})`;
          document.body.append(probe);
          const c = getComputedStyle(probe).color;
          probe.remove();
          return c;
        };
        const more = document.querySelector('#settings-dialog a[data-more]') as HTMLAnchorElement;
        const cs = getComputedStyle(more);
        return { colour: cs.color, accent: colour('--accent-ink'), ink: colour('--ink'), underline: cs.textDecorationLine, offset: cs.textUnderlineOffset, ring: cs.outlineColor, ringWidth: cs.outlineWidth, others: [...document.querySelectorAll('a[href^="http"], a[href="?modules=off"]')].filter((a) => !a.classList.contains('quiet-button') && !a.classList.contains('link-button') && !a.classList.contains('team-link')).filter((a) => !a.classList.contains('doc-link') && !a.closest('.demo-banner')).map((a) => a.outerHTML.slice(0, 200)) };
      });
    const more = app.page.locator('#settings-dialog a[data-more]').first();
    await more.scrollIntoViewIfNeeded();
    const rest = await style();
    expect([rest.colour === rest.accent, rest.underline, rest.offset], 'the accent colour, underlined, 3 px off').toEqual([true, 'underline', '3px']);
    expect(rest.colour, 'not the browser\'s blue').not.toBe('rgb(0, 0, 238)');
    expect(rest.others, 'every link that is not a button is in the link style').toEqual([]);
    await more.hover();
    expect((await style()).colour, 'the body ink on hover').toBe(rest.ink);
    await app.page.keyboard.press('Shift');
    await more.focus();
    const focused = await style();
    expect([focused.ring, focused.ringWidth], 'the page\'s ring on focus').toEqual([rest.accent, '2px']);
  });
});

demoTest.describe('the focus ring of the Settings dialog', () => {
  demoTest('is not drawn when Settings is opened with a click, is drawn round with focus in the dialog when it is opened with Enter or Space on the gear, and comes with the first key after a click; the page\'s one rule rounds a ring where the element has no corners of its own and leaves the ones that have', { tag: '@webkit' }, async ({ app }) => {
    // Several journeys in one (merged within this spec): three times the time.
    demoTest.setTimeout(demoTest.info().timeout * 3);
    const settings = settingsActions(app);
    app.demo.useState(demoState(Date.now()));
    await openPage(app, 'repos');

    // A click: focus is in the dialog, on the first section's button, and no ring is drawn round it.
    await settings.openBy('mouse');
    expect(await settings.focusRing(), 'focus is in the dialog and draws no ring after a click').toMatchObject({ inDialog: true, element: 'disclosure-button', outline: 'none' });
    await settings.closeWithX();
    // A click while the browser holds the keyboard's ring (the gear had it): the ring does not go on into the dialog.
    await settings.openBy('mouse-after-key');
    expect(await settings.focusRing(), 'a click from a gear that had a ring draws none in the dialog').toMatchObject({ inDialog: true, element: 'disclosure-button', outline: 'none' });
    // The first key pressed in it brings the ring back where focus goes next.
    await app.page.keyboard.press('Tab');
    expect(await settings.focusRing(), 'the first Tab after a click draws the ring').toMatchObject({ inDialog: true, outline: 'solid', width: '2px' });
    await settings.closeWithX();

    // The keyboard: Enter, then Space, on the gear: the same focus, with a visible, rounded ring (the token's 6 px; the section's button has no corners of its own).
    for (const key of ['enter', 'space'] as const) {
      await settings.openBy(key);
      expect(await settings.focusRing(), `${key}: focus in the dialog with a round ring`).toEqual({ element: 'disclosure-button', inDialog: true, outline: 'solid', width: '2px', radius: '6px' });
      await settings.closeWithX();
    }
    // Opened by a click again after the keyboard: the ring is gone again (the state is per opening).
    await settings.openBy('mouse');
    expect(await settings.focusRing(), 'a click after a key opening draws no ring').toMatchObject({ outline: 'none' });
    await settings.closeWithX();

    // One rule for the page: a ring is as round as what it surrounds. An element with a radius of its own keeps it (a Work pace level, 8 px; the state on Now, 3 px), the others get the token's (the section's button above, 6 px).
    await settings.openBy('enter');
    expect(await settings.ringRadiusOf('#settings-dialog .pace-option'), 'a level keeps its own 8 px').toEqual({ outline: 'solid', radius: '8px' });
    await settings.closeWithX();
    expect(await settings.ringRadiusOf('.now-orch-state'), 'the orchestrator\'s state on Now keeps its own 3 px').toEqual({ outline: 'solid', radius: '3px' });
  });
});

demoTest.describe('Send a test in Settings', () => {
  demoTest('stands beside the notifications choice, sends the guide\'s notify.test and shows its answer under the button, a refusal too', async ({ app }) => {
    const settings = settingsActions(app);
    app.demo.useState(demoState(Date.now()));
    await openPage(app, 'repos');
    await openSettings(app);
    await settings.assertTestBesideTheChoice();

    // The press sends the action, and the answer the server gave is the one drawn, in the row of the setting.
    await app.demo.reply('notify.test', { ok: true, body: { ok: true, message: 'Sent. Allow notifications for Bulbboard in System Settings.' } });
    expect(await settings.sendTest()).toBe('Sent. Allow notifications for Bulbboard in System Settings.');
    expect((await app.demo.sent('notify.test')).map((s) => s.body), 'one request, no body').toEqual([{}]);
    // A refusal is shown as well, and replaces the answer before it.
    await app.demo.reply('notify.test', { ok: false, body: { ok: false, message: 'Nothing was sent: no notification centre.' } });
    expect(await settings.sendTest()).toBe('Nothing was sent: no notification centre.');
    expect(await app.demo.sent('notify.test'), 'two presses, two requests').toHaveLength(2);
  });
});
