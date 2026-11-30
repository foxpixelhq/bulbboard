// The Settings dialog (public/settings.js), its Page token group (public/rotate.js): rotating the token from
// the page, in two steps, a confirmation first. Actions first, then this page's assertions.
import { type App, expect } from '../fixtures.ts';
import { openSettings, openSettingsSection } from '../global.ts';

export const settingsActions = (app: App) => {
  const dialog = app.page.getByRole('dialog', { name: 'Settings' });
  const token = dialog.locator('.settings-token');
  const confirmation = token.getByRole('group', { name: 'Confirm the rotation' });
  const language = dialog.getByRole('combobox', { name: 'Preferred language' });
  const pace = dialog.getByRole('group', { name: 'Work pace' });
  const paceOptions = pace.getByRole('button');
  const level = (name: string) => pace.getByRole('button', { name: new RegExp(`^${name}`) });
  const paceStatus = pace.getByRole('status');
  const languageTag = dialog.getByRole('textbox', { name: 'Language tag' });
  const languageName = dialog.getByRole('textbox', { name: 'Language name' });
  const field = (key: string) => dialog.locator(`#setting-${key}`);
  /** The Bulbboard app section (a folded section: openAppGroup opens it). */
  const appGroup = dialog.locator('[data-section="app"] .disclosure-body');
  const startAtLogin = appGroup.getByRole('checkbox', { name: 'Start at login' });
  const quitApp = appGroup.getByRole('combobox', { name: 'When you quit the app' });
  return {
    // -------------------------------------------------------------------------------------------------------
    // Actions
    // -------------------------------------------------------------------------------------------------------

    /** Opens Settings, then Help's line "Link leaked? Rotate the token", and waits for the rotate control it opens in place. */
    async open() {
      await openSettings(app);
      const help = await openSettingsSection(app, 'help');
      await help.getByRole('button', { name: 'Link leaked? Rotate the token' }).click();
      await token.waitFor();
    },

    /** Rotate the page token…: asks the server for a confirmation ticket; resolves with the status it answered. */
    async askToRotate(): Promise<number> {
      const [answer] = await Promise.all([
        app.page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/token/rotate/ticket'),
        token.getByRole('button', { name: 'Rotate the page token…' }).click(),
      ]);
      return answer.status();
    },

    /** Opens Settings (from the top bar) with the Work pace control drawn. */
    async openWorkPace() {
      await openSettings(app);
      await expect(paceOptions).toHaveCount(4);
    },

    /** Opens Settings with the Preferred language field drawn. */
    async openLanguage() {
      await openSettings(app);
      await openSettingsSection(app, 'you');
      await expect(language).toBeVisible();
    },

    /** Chooses a language of the list (by its tag) in Preferred language. */
    chooseLanguage: (tag: string) => language.selectOption(tag),

    /** Chooses Other… in Preferred language and types its tag and name. */
    async typeOtherLanguage(tag: string, name: string) {
      await language.selectOption('__other');
      await expect(languageTag, 'Other… shows its two fields').toBeVisible();
      await languageTag.fill(tag);
      await languageName.fill(name);
    },

    /** Presses Save in the open Settings: resolves with the status the server answered settings.update with. */
    async saveSettings(): Promise<number> {
      const [answer] = await Promise.all([
        app.page.waitForResponse((r) => new URL(r.url()).pathname === '/api/actions/settings.update'),
        dialog.getByRole('button', { name: 'Save', exact: true }).click(),
      ]);
      await expect(dialog.locator('.settings-form > .settings-actions [role="status"]')).not.toHaveText(/^(Saving…)?$/);
      return answer.status();
    },

    /** Presses the Work pace level `name` (Light, Balanced, Full speed, Custom): resolves with the status of settings.pace on the real server, null on the demo (no request). */
    async pickLevel(name: string): Promise<number | null> {
      const press = () => level(name).click();
      let status: number | null = null;
      if (app.harness === 'server') {
        const [answer] = await Promise.all([app.page.waitForResponse((r) => new URL(r.url()).pathname === '/api/actions/settings.pace'), press()]);
        status = answer.status();
      } else await press();
      await expect(paceStatus).not.toHaveText(/^(Setting…)?$/);
      return status;
    },

    /** The settings actions the demo page sent so far: the pace levels and the saves. */
    async sentSettings() {
      return (await app.demo.sent()).filter((s) => s.action === 'settings.pace' || s.action === 'settings.update');
    },

    /** Types `value` into the knob `key` (maxBackground …), as a person edits a field. */
    editKnob: (key: string, value: string) => dialog.locator(`#setting-${key}`).fill(value),

    /** Types a knob and presses Save with Enter in its form (the form's own submit). */
    submitSettingsForm: () => dialog.locator('form.settings-form').evaluate((form) => (form as HTMLFormElement).requestSubmit()),

    /** Presses Enter on the focused Work pace level `name`. */
    async pressEnterOnLevel(name: string) {
      await level(name).focus();
      await app.page.keyboard.press('Enter');
    },

    /** Cancel in the confirmation. */
    cancelRotation: () => confirmation.getByRole('button', { name: 'Cancel' }).click(),

    /** Rotate now in the confirmation; resolves with the HTTP status the server answered the rotation with. */
    async confirmRotation(): Promise<number> {
      const [answer] = await Promise.all([
        app.page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/token/rotate'),
        confirmation.getByRole('button', { name: 'Rotate now' }).click(),
      ]);
      return answer.status();
    },

    // The Bulbboard app group (public/macapp.js): Start at login, and in the Mac app what Quit does and the app's own login item.

    /** Waits for the app group, drawn once the dialog has the server's report. */
    openAppGroup: async () => {
      await openSettings(app);
      await openSettingsSection(app, 'app');
      await expect(appGroup).toBeVisible();
    },
    /** Ticks or unticks Start at login; resolves with the status the real server answered login.set with, and what was sent. */
    async toggleStartAtLogin() {
      const [answer] = await Promise.all([app.page.waitForResponse((r) => new URL(r.url()).pathname === '/api/actions/login.set', { timeout: 10_000 }), startAtLogin.click()]);
      return { status: answer.status(), sent: answer.request().postDataJSON() };
    },
    /** The same on the demo, which answers in the browser. */
    clickStartAtLogin: () => startAtLogin.click(),
    chooseQuit: (value: string) => quitApp.selectOption(value),
    pressAlsoApp: () => appGroup.getByRole('button', { name: 'Open the app at login too' }).click(),

    // -------------------------------------------------------------------------------------------------------
    // Assertions
    // -------------------------------------------------------------------------------------------------------

    /** The group says what a rotation does and how to open the page again, and asks nothing yet. */
    async assertTokenGroupExplains() {
      // innerText: the hidden confirmation says the same words, and must not stand in for the group's own.
      await expect(token).toContainText('every open page and terminal is disconnected', { useInnerText: true });
      await expect(confirmation).toBeHidden();
    },

    /** The confirmation is up, and says this page goes too. */
    async assertConfirmationShown() {
      await expect(confirmation).toBeVisible();
      await expect(confirmation).toContainText('this one too');
      await expect(confirmation).toContainText('earlier links stop working');
    },

    /** The confirmation has gone. */
    assertConfirmationHidden: () => expect(confirmation).toBeHidden(),

    /** Preferred language shows the list entry `tag` chosen and no free text. */
    async assertLanguageListed(tag: string) {
      await expect(language).toHaveValue(tag);
      await expect(dialog.locator('.language-free')).toBeHidden();
    },

    /** Preferred language shows Other… with the free text `tag` and `name`. */
    async assertLanguageOther(tag: string, name: string) {
      await expect(language, 'a language beyond the list is Other').toHaveValue('__other');
      await expect(dialog.locator('.language-free')).toBeVisible();
      await expect(languageTag).toHaveValue(tag);
      await expect(languageName).toHaveValue(name);
    },

    /** Work pace is the first thing in Limits, right after its heading. */
    assertPaceFirstInLimits: () => expect(dialog.locator('[data-section="limits"] > .disclosure-body > :first-child')).toHaveClass(/\bpace\b/),

    /** The Work pace levels by name, in order. */
    assertLevelNames: (names: string[]) =>
      expect.poll(() => paceOptions.evaluateAll((bs) => bs.map((b) => b.querySelector('.pace-name')!.firstChild!.textContent!.trim())), 'the levels').toEqual(names),

    /** What the level number `index` (0 Light, 1 Balanced, 2 Full speed, 3 Custom) lists it sets, as one line. */
    assertLevelValues: (index: number, line: string) => expect(paceOptions.nth(index).locator('.pace-values')).toHaveText(line),

    /** What the level number `index` says it does to the Mac. */
    assertLevelSays: (index: number, says: RegExp) => expect(paceOptions.nth(index).locator('.pace-says')).toHaveText(says),

    /** The Mac the numbers were sized to is told in the control's head. */
    assertPaceMac: (says: RegExp) => expect(dialog.locator('.pace-head small')).toHaveText(says),

    /** Exactly these levels are pressed (the one the values read as: one). */
    assertPressed: (levels: string[]) =>
      expect.poll(() => paceOptions.evaluateAll((bs) => bs.filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => (b as HTMLElement).dataset.level!)), 'the pressed level').toEqual(levels),

    /** The current level is told in words, once. */
    async assertCurrentMarkOn(index: number) {
      await expect(paceOptions.nth(index).locator('.pace-mark')).toHaveText('Current');
      await expect(paceOptions.locator('.pace-mark:not([hidden])')).toHaveCount(1);
    },

    /** The five knobs' fields hold these values. */
    assertKnobs: (values: Record<string, string | number>) =>
      expect
        .poll(() => Promise.all(Object.keys(values).map((key) => field(key).inputValue())), 'the five fields')
        .toEqual(Object.values(values).map(String)),

    /** The line under the levels says `text`, with this tone (ok, bad). */
    async assertPaceStatus(text: string, tone?: 'ok' | 'bad') {
      await expect(paceStatus).toHaveText(text);
      if (tone) await expect(paceStatus).toHaveAttribute('data-tone', tone);
    },

    /** Focus is on the knob `key`. */
    assertFocusOnKnob: (key: string) => expect(field(key)).toBeFocused(),

    /** The levels are four buttons, each with a name and a pressed state a screen reader says; the group is named. */
    async assertPaceKeyboardShape(pressed: string[]) {
      await expect.poll(() => paceOptions.evaluateAll((bs) => bs.map((b) => `${b.tagName}:${(b as HTMLButtonElement).type}:${b.getAttribute('aria-pressed')}:${b.querySelector('.pace-name')!.childNodes[0]!.textContent!.trim()}`))).toEqual(pressed);
      expect(await paceOptions.evaluateAll((bs) => bs.every((b) => (b as HTMLButtonElement).tabIndex === 0 && !(b as HTMLButtonElement).disabled)), 'every level is in the tab order').toBe(true);
      await expect(dialog.locator('[data-section="limits"] .pace')).toHaveAttribute('aria-labelledby', 'pace-title');
    },

    /** The arrow keys apply nothing: press them from the Balanced button. */
    async pressArrowsOnBalanced() {
      await level('Balanced').focus();
      await app.page.keyboard.press('ArrowRight');
      await app.page.keyboard.press('ArrowDown');
    },

    /** The selected level is not the colour alone: its word, and a border wider than the others'. */
    async assertSelectedIsMoreThanColour(index: number, other: number) {
      await expect(paceOptions.nth(index).locator('.pace-mark')).toHaveText('Current');
      await expect(paceOptions.nth(index)).toHaveCSS('border-top-width', '2px');
      await expect(paceOptions.nth(other)).toHaveCSS('border-top-width', '1px');
    },

    /** Focus stays on the level `index` after it was picked. */
    assertFocusOnLevel: (name: string) => expect(level(name)).toBeFocused(),

    /** Settings is closed (under the status screen, after a rotation). */
    assertClosed: () => expect(dialog).toBeHidden(),

    /** Start at login: ticked or not, and whether it can be changed. */
    async assertStartAtLogin(checked: boolean, disabled = false) {
      if (checked) await expect(startAtLogin).toBeChecked();
      else await expect(startAtLogin).not.toBeChecked();
      if (disabled) await expect(startAtLogin).toBeDisabled();
      else await expect(startAtLogin).toBeEnabled();
    },
    /** What the app group says, and what it must not. */
    async assertAppGroupSays(says: RegExp[], never: RegExp[] = []) {
      for (const re of says) await expect(appGroup).toContainText(re, { useInnerText: true });
      for (const re of never) await expect(appGroup).not.toContainText(re, { useInnerText: true });
    },
    assertAppStatus: (says: string | RegExp) => expect(appGroup.locator('.settings-status')).toHaveText(says),
    /** What Quit does: shown only in the app, with the app's answer. */
    assertQuit: (value: string | null, enabled = true) => (value === null ? expect(quitApp).toHaveCount(0) : Promise.all([expect(quitApp).toHaveValue(value), enabled ? expect(quitApp).toBeEnabled() : expect(quitApp).toBeDisabled()])),
    assertAlsoAppOffered: (offered: boolean) => expect(appGroup.getByRole('button', { name: 'Open the app at login too' })).toHaveCount(offered ? 1 : 0),
    /** A choice in another group: the group it is in, its value and its options. */
    async assertChoiceIn(key: string, group: string, value: string, options: string[]) {
      await expect(field(key)).toHaveValue(value);
      expect(await field(key).evaluate((s) => [(s.closest('.disclosure') as HTMLElement | null)?.dataset.section, [...(s as HTMLSelectElement).options].map((o) => o.value)])).toEqual([group, options]);
    },
    /** The dialog has no field for this setting. */
    assertNoField: (key: string) => expect(dialog.locator(`[name="${key}"], #setting-${key}`)).toHaveCount(0),

    // -------------------------------------------------------------------------------------------------------
    // The folded sections, their order and size, one place per setting, and the ways out
    // -------------------------------------------------------------------------------------------------------

    /** Every section of the open dialog in page order: its key, whether its button says it is open, what it controls, and the sentence it shows while folded. */
    sections: () =>
      dialog.locator('[data-section]').evaluateAll((els) =>
        els.map((el) => {
          const button = el.querySelector<HTMLButtonElement>(':scope > .disclosure-head > button');
          const panel = document.getElementById(button?.getAttribute('aria-controls') ?? '');
          const summary = el.querySelector<HTMLElement>('.disclosure-summary');
          return {
            key: (el as HTMLElement).dataset.section!,
            button: button ? { tag: button.tagName, type: button.type, expanded: button.getAttribute('aria-expanded'), controlsItsOwnPanel: Boolean(panel && el.contains(panel)), named: button.textContent!.trim().length > 0 } : null,
            panelHidden: panel?.hidden ?? null,
            summary: summary && !summary.hidden ? summary.textContent!.trim() : null,
            heading: el.querySelector(':scope > .disclosure-head')?.tagName ?? null,
          };
        }),
      ),

    /** Presses the button of the section `key`. */
    toggleSection: (key: string) => dialog.locator(`[data-section="${key}"] > .disclosure-head > button`).click(),

    /** Focuses the button of the section `key` and presses a key on it. */
    async pressSectionWithKeyboard(key: string, press: 'Enter' | 'Space') {
      const button = dialog.locator(`[data-section="${key}"] > .disclosure-head > button`);
      await button.focus();
      await app.page.keyboard.press(press);
      if (press === 'Enter') expect(await button.getAttribute('aria-expanded'), 'Enter opened it').toBe('true');
    },

    /** Types `value` into the field `key` in its section (opened first), as a person edits a field. */
    async editField(key: string, value: string) {
      await openSettingsSection(app, await field(key).evaluate((el) => el.closest<HTMLElement>('[data-section]')!.dataset.section!));
      await field(key).fill(value);
    },
    assertFieldValue: (key: string, value: string) => expect(field(key)).toHaveValue(value),

    /** Presses Save on the demo (no request leaves the page) and waits for the answer to show. */
    async saveOnDemo() {
      await dialog.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(dialog.locator('.settings-form > .settings-actions [role="status"]')).not.toHaveText(/^(Saving…)?$/);
    },

    /** Keep awake is changed by the toolbar's button, the one place it has. */
    async assertKeepAwakeIsTheToolbars() {
      await expect(app.page.locator('#awake')).toHaveCount(1);
      await expect(dialog.locator('#setting-keepAwake, [name="keepAwake"]')).toHaveCount(0);
    },

    /** Opens Settings as a person does: a click on the gear (`how` mouse), or Enter or Space on it after Tab put focus there (keyboard). Resolves once the form is drawn. */
    async openBy(how: 'mouse' | 'mouse-after-key' | 'enter' | 'space') {
      const gear = app.page.getByRole('button', { name: 'Settings', exact: true });
      if (how === 'mouse') await gear.click();
      else if (how === 'mouse-after-key') {
        // The case where the browser itself would draw the ring (what WebKit's WKWebView did): focus came to the gear by the keyboard, so it
        // carries a ring, and a script that moves focus from it hands the ring on. The click is a mouse's (detail 1) that does not take focus.
        await gear.focus();
        await app.page.keyboard.press('Shift');
        await gear.dispatchEvent('click', { detail: 1 });
      } else {
        await gear.focus();
        await app.page.keyboard.press(how === 'enter' ? 'Enter' : 'Space');
      }
      await expect(dialog.locator('form.settings-form')).toBeVisible();
    },

    /** Closes Settings with Esc (what the X does, and it works in every engine's dialog) and waits for it to go. */
    async closeWithX() {
      await app.page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
    },

    /** Where focus is and what ring it draws, as the browser computes it: the element, whether it is in the dialog, the outline's style and width, and its corner radius. */
    focusRing: () =>
      app.page.evaluate(() => {
        const el = document.activeElement as HTMLElement;
        const cs = getComputedStyle(el);
        return { element: el.className, inDialog: Boolean(el.closest('#settings-dialog')), outline: cs.outlineStyle, width: cs.outlineWidth, radius: cs.borderTopLeftRadius };
      }),

    /** The corner radius of the focus ring `selector` draws once focused by the keyboard (an outline follows its element's own border-radius). */
    async ringRadiusOf(selector: string) {
      const el = app.page.locator(selector).first();
      await el.scrollIntoViewIfNeeded();
      await app.page.keyboard.press('Shift'); // the last input was a key, so the ring shows on focus
      await el.focus();
      return el.evaluate((node) => ({ outline: getComputedStyle(node).outlineStyle, radius: getComputedStyle(node).borderTopLeftRadius }));
    },

    /** Presses Send a test beside Notifications (in the You section) and waits for its answer to show; resolves with the answer's text. */
    async sendTest() {
      await openSettingsSection(app, 'you');
      const row = dialog.locator('.setting:has(#setting-notifications)');
      await row.getByRole('button', { name: 'Send a test' }).click();
      const answer = row.getByRole('status');
      await expect(answer).toBeVisible();
      return answer.innerText();
    },

    /** The Send a test button is in the notifications setting's own row, beside its choice, and nowhere else in Settings; the choice itself is still one control. */
    async assertTestBesideTheChoice() {
      await openSettingsSection(app, 'you');
      await expect(dialog.getByRole('button', { name: 'Send a test' })).toHaveCount(1);
      await expect(dialog.locator('.setting:has(#setting-notifications) .setting-control').locator('#setting-notifications, button')).toHaveCount(2);
      await expect(dialog.locator('[name="notifications"]')).toHaveCount(1);
    },

    /** The rotate control is Help's own line, not a section of its own: no Page token section, the control inside Help and open from its line, and it folds again with the same press. */
    async assertRotateLineInHelp() {
      const line = dialog.locator('[data-section="help"]').getByRole('button', { name: 'Link leaked? Rotate the token' });
      await expect(dialog.locator('[data-section="token"]')).toHaveCount(0);
      await expect(dialog.locator('[data-section="help"] .settings-token')).toBeVisible();
      await expect(line).toHaveAttribute('aria-expanded', 'true');
      await line.click();
      await expect(token).toBeHidden();
      await expect(line).toHaveAttribute('aria-expanded', 'false');
      await line.click();
      await expect(token).toBeVisible();
    },

    /** The dialog uses no browser disclosure (a <details> and its triangle). */
    assertNoDetails: () => expect(dialog.locator('details, summary')).toHaveCount(0),

    /** Opens every section, then lists each button, field, list and checkbox label that is shorter than 44 px, by what it is. */
    async controlsUnder44px(): Promise<string[]> {
      for (const key of await dialog.locator('[data-section]').evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.section!))) await openSettingsSection(app, key);
      return dialog
        .locator('button, a.quiet-button, select, textarea, input:not([type="checkbox"]):not([type="radio"]), label:has(input[type="checkbox"]), label:has(input[type="radio"])')
        .evaluateAll((els) =>
          els
            .filter((el) => el.getClientRects().length > 0)
            .map((el) => ({ what: `${el.tagName.toLowerCase()} ${el.getAttribute('aria-label') ?? el.id ?? ''} ${(el.textContent ?? '').trim().slice(0, 30)}`.trim(), height: el.getBoundingClientRect().height }))
            .filter((c) => c.height < 44)
            .map((c) => `${c.what}: ${c.height}px`),
        );
    },

    /** The key of every setting the dialog has a control for (a language's two free-text fields are part of its one control), in page order. */
    fieldKeys: () =>
      dialog.locator('form [name]:not([name$="-tag"]):not([name$="-name"]):not([name="theme"]), form [id^="setting-"]:not([name])').evaluateAll((els) =>
        els.map((el) => el.getAttribute('name') ?? el.id.replace(/^setting-/, '')),
      ),

    /** What the dialog asks before dropping unsaved changes is on screen, or is not. */
    assertAsksBeforeClosing: (asks: boolean) => (asks ? expect(dialog.getByRole('group', { name: 'Unsaved changes' })).toBeVisible() : expect(dialog.getByRole('group', { name: 'Unsaved changes' })).toBeHidden()),

    /** Leaves the dialog the way a person does: the X at the top right, a click outside it, or Esc. */
    async leave(how: 'x' | 'outside' | 'esc') {
      if (how === 'x') await dialog.getByRole('button', { name: 'Close settings' }).click();
      else if (how === 'esc') await app.page.keyboard.press('Escape');
      else await app.page.mouse.click(4, 4);
    },

    /** Leaves by a button in Help (its section is opened first): the tour or the setup guide, which Settings closes for. */
    async leaveByHelp(which: 'Take the tour' | 'Run the setup guide') {
      await openSettingsSection(app, 'help');
      await dialog.getByRole('button', { name: which }).click();
    },
    /** The tour is open, or is not. */
    assertTour: (open: boolean) => expect(app.page.locator('#tour')).toHaveJSProperty('open', open),
    /** The setup guide is on screen, or is not. */
    assertGuide: (shown: boolean) => (shown ? expect(app.page.locator('#guide-body')).toBeVisible() : expect(app.page.locator('#guide-body')).toBeHidden()),
    skipTour: () => app.page.locator('#tour [data-tour=skip]').click(),

    /** Presses Discard and close / Keep editing in the question. */
    discardAndClose: () => dialog.getByRole('button', { name: 'Discard and close' }).click(),
    keepEditing: () => dialog.getByRole('button', { name: 'Keep editing' }).click(),

    /** Opens Settings by a click the page makes (as its links to Settings do), with focus on another link: the browser would give it back there. */
    async openWithFocusElsewhere() {
      await app.page.getByRole('navigation', { name: 'Views' }).getByRole('link').first().focus();
      await app.page.locator('#open-settings').evaluate((el) => (el as HTMLElement).click());
      await expect(dialog.locator('form.settings-form')).toBeVisible();
    },

    /** The dialog is closed and focus is back on the Settings button. */
    async assertClosedFocusOnSettingsButton() {
      await expect(dialog).toBeHidden();
      await expect(app.page.getByRole('button', { name: 'Settings', exact: true })).toBeFocused();
    },

    /** The dialog is still open. */
    assertOpen: () => expect(dialog).toBeVisible(),

    /** The X is at the top right of the dialog: inside its box, at its right edge and its top. */
    async assertCloseAtTopRight() {
      const box = (await dialog.boundingBox())!;
      const x = (await dialog.getByRole('button', { name: 'Close settings' }).boundingBox())!;
      expect(x.x + x.width, 'the X is at the right edge').toBeGreaterThan(box.x + box.width - 40);
      expect(x.y, 'and at the top').toBeLessThan(box.y + 40);
    },
  };
};
