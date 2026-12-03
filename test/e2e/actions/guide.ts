// The setup guide (#/setup, public/app.js renderGuide) and the Setup panel beside it: what they say about Start at
// login on this system, from what the server reports. Actions first, then this page's assertions.
import { type App, expect } from '../fixtures.ts';
import { openSettingsSection, showView } from '../global.ts';

export const guideActions = (app: App) => {
  const page = app.page;
  const plan = page.locator('.setup-items');
  const panel = page.locator('#setup');
  return {
    // -------------------------------------------------------------------------------------------------------
    // Actions
    // -------------------------------------------------------------------------------------------------------

    /** Opens the guide (loads the page again when it is open already) and waits for its steps. */
    async open() {
      if (page.url() === 'about:blank') await page.goto(app.url('setup'));
      else await page.reload();
      await expect(page.locator('#status-screen')).toBeHidden();
      await expect(page.getByRole('button', { name: /^1\./ })).toBeVisible();
    },

    /** The guide's plan answers `items` (as the server's setup.plan does), and the step `label` that lists them is opened. */
    async openPlanStep(label: string, items: unknown[]) {
      await app.demo.reply('setup.plan', { ok: true, body: { ok: true, message: 'Planned.', items } });
      await page.locator('#guide-steps').getByRole('button', { name: new RegExp(label) }).click();
      await expect(plan.locator('li').first()).toBeVisible();
    },

    /** The switch of a power of a step (its title is the switch's name). */
    power: (title: string) => page.locator('#guide-body').getByRole('switch', { name: title, exact: true }),

    /** Opens a step from the list of steps on the left. */
    async openStep(label: string) {
      await page.locator('#guide-steps').getByRole('button', { name: new RegExp(label) }).click();
      await expect(page.locator('#guide-body h3')).toHaveText(label);
    },
    /** Presses a button in the step (Continue with Claude Code, Open the dashboard). */
    pressInStep: (name: string) => page.locator('#guide-body').getByRole('button', { name, exact: true }).click(),
    /** The same on a real server: the status and the body the page sent. */
    async pressInStepAnswered(name: string, action: string) {
      const [answer] = await Promise.all([page.waitForResponse((r) => new URL(r.url()).pathname === `/api/actions/${action}`, { timeout: 10_000 }), page.locator('#guide-body').getByRole('button', { name, exact: true }).click()]);
      return { status: answer.status(), sent: answer.request().postDataJSON() };
    },
    /** Clicks a planned agent's card (on its name too), as a person trying to pick it would: a real click on what is disabled. */
    clickAgentCard: async (agent: string) => {
      await page.locator(`.agent-card[data-agent=${agent}]`).click({ force: true });
      await page.locator(`.agent-card[data-agent=${agent}] strong`).click({ force: true });
    },
    /** Puts the focus on the step's heading, where a step that opens puts it. */
    focusHeading: () => page.locator('#guide-body h3').focus(),
    focusClaude: () => page.getByRole('radio', { name: /Claude \(Anthropic\)/ }).focus(),
    pressKey: (key: string) => page.keyboard.press(key),
    /** Picks a value in Model or Effort (the guide's own selects). */
    choose: (label: 'Model' | 'Effort', value: string) => page.locator('#guide-body').getByRole('combobox', { name: new RegExp(`^${label}`) }).selectOption(value),
    async chooseAnswered(label: 'Model' | 'Effort', value: string) {
      const [answer] = await Promise.all([page.waitForResponse((r) => new URL(r.url()).pathname === '/api/actions/settings.update', { timeout: 10_000 }), page.locator('#guide-body').getByRole('combobox', { name: new RegExp(`^${label}`) }).selectOption(value)]);
      return { status: answer.status(), sent: answer.request().postDataJSON() };
    },

    // -------------------------------------------------------------------------------------------------------
    // Assertions
    // -------------------------------------------------------------------------------------------------------

    /** The steps on the left, in order, and the one the guide shows. */
    async assertSteps(labels: string[], current: string) {
      await expect.poll(() => page.locator('#guide-steps button').evaluateAll((bs) => bs.map((b) => (b.querySelector('span:not(.lamp)')?.firstChild?.textContent ?? '').trim()))).toEqual(labels);
      await expect(page.locator('#guide-steps [aria-current=step] span:not(.lamp)').first()).toHaveText(new RegExp(`^${current.replace(/[.]/g, '\\.')}`));
    },
    assertHeading: (label: string) => expect(page.locator('#guide-body h3')).toHaveText(label),
    /** The agent cards: which agent, its name, whether picked, whether it can be picked, and what each says. */
    async assertAgentCards(cards: Array<[agent: string, name: string, checked: boolean, disabled: boolean, says: RegExp[]]>) {
      await expect(page.locator('.agent-card')).toHaveCount(cards.length);
      for (const [i, [agent, name, checked, disabled, says]] of cards.entries()) {
        const card = page.locator('.agent-card').nth(i);
        await expect(card).toHaveAttribute('data-agent', agent);
        await expect(card.locator('strong')).toHaveText(name);
        const radio = card.getByRole('radio');
        if (checked) await expect(radio).toBeChecked();
        else await expect(radio).not.toBeChecked();
        if (disabled) await expect(radio).toBeDisabled();
        else await expect(radio).toBeEnabled();
        for (const re of says) await expect(card).toContainText(re, { useInnerText: true });
      }
    },
    assertAgentCard: (agent: string, says: RegExp) => expect(page.locator(`.agent-card[data-agent=${agent}]`)).toContainText(says, { useInnerText: true }),
    assertNote: (says: RegExp) => expect(page.locator('#agent-note')).toHaveText(says),
    /** Which element has the focus: the Claude radio, or a button by its name. */
    assertFocusOnClaude: () => expect(page.getByRole('radio', { name: /Claude \(Anthropic\)/ })).toBeFocused(),
    assertFocusOnButton: (name: string) => expect(page.locator('#guide-body').getByRole('button', { name, exact: true })).toBeFocused(),
    /** What the step says, in its own words. */
    assertSays: (says: RegExp) => expect(page.locator('#guide-body')).toContainText(says, { useInnerText: true }),
    /** A select's choices and value, and whether it is locked. */
    async assertSelect(label: 'Model' | 'Effort', options: string[] | null, value: string | null, disabled = false) {
      const select = page.locator('#guide-body').getByRole('combobox', { name: new RegExp(`^${label}`) });
      if (options) await expect.poll(() => select.evaluate((s) => [...(s as HTMLSelectElement).options].map((o) => o.value))).toEqual(options);
      if (value !== null) await expect(select).toHaveValue(value);
      if (disabled) await expect(select).toBeDisabled();
      else await expect(select).toBeEnabled();
    },
    /** The ways to use Claude Code, and which one is yours. */
    assertAccessKinds: (kinds: Array<[kind: string, yours: boolean]>) =>
      expect.poll(() => page.locator('.access-kinds li').evaluateAll((ls) => ls.map((l) => [(l as HTMLElement).dataset.access, (l as HTMLElement).dataset.current === 'true']))).toEqual(kinds),
    assertAccessKind: (kind: string, says: RegExp) => expect(page.locator(`.access-kinds li[data-access=${kind}]`)).toContainText(says, { useInnerText: true }),
    /**
     * With the setup done, a step shows none of the settings it set while it was open: no field, one line that says they are in
     * Settings, and its link opens Settings with that section open (and leaves the dialog open).
     */
    async assertPointsToSettings(label: string, section: string) {
      await page.getByRole('button', { name: new RegExp(label) }).click();
      await expect(page.locator('#guide-body input, #guide-body select, #guide-body textarea')).toHaveCount(0);
      const line = page.locator('#guide-body [data-key="guide-in-settings"]');
      await expect(line).toContainText('set in Settings');
      await line.getByRole('button', { name: 'Open Settings' }).click();
      await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
      await expect(page.locator(`#settings-dialog [data-section="${section}"] > .disclosure-head > button`)).toHaveAttribute('aria-expanded', 'true');
    },

    /** The step asks for nothing to be typed: no field but the two selects. */
    async assertOnlySelects() {
      await expect(page.locator('#guide-body input, #guide-body textarea')).toHaveCount(0);
      await expect.poll(() => page.locator('#guide-body select').evaluateAll((ss) => ss.map((s) => (s as HTMLElement).dataset.key))).toEqual(['guide-defaultModel', 'guide-defaultEffort']);
    },
    /** A step's lamp, by what it says (busy, the gold lamp, when done). */
    assertStepLamp: (label: string, activity: RegExp, done: boolean) => {
      const lamp = page.locator('#guide-steps').getByRole('button', { name: new RegExp(label) }).locator('.lamp');
      return done ? expect(lamp).toHaveAttribute('data-activity', activity) : expect(lamp).not.toHaveAttribute('data-activity', activity);
    },

    /** The plan's text says all of `says` and none of `never`. */
    async assertPlan(says: RegExp[], never?: RegExp) {
      for (const words of says) await expect(plan).toContainText(words, { useInnerText: true });
      if (never) await expect(plan).not.toContainText(never, { useInnerText: true });
    },

    /** The Setup panel says all of `says` and none of `never`; with every step done it is one line, so its steps are opened first (Show all). */
    async assertPanel(says: RegExp[], never: RegExp[] = []) {
      // The panel is on Health, which the page draws when it is the view shown: go there, then open the steps.
      await showView(app, 'health');
      await expect(panel.locator('.panel-lede, .source-line').first(), 'the panel is drawn').toBeVisible();
      const all = panel.getByRole('button', { name: /^Show all/ });
      if ((await all.count()) > 0 && (await all.getAttribute('aria-expanded')) === 'false') await all.click();
      for (const words of says) await expect(panel).toContainText(words, { useInnerText: true });
      for (const words of never) await expect(panel).not.toContainText(words, { useInnerText: true });
      // Back to the guide, where open() reloads the page.
      await page.evaluate(() => { location.hash = '#/setup'; });
    },
  };
};

// ---------------------------------------------------------------------------------------------------------
// The guided tour (public/tour.js): it starts by itself once after the setup guide on a first start (or when the server
// says it is due), steps with Next, Back and the arrow keys, ends with Skip, Done or Esc, keeps the keyboard on its card,
// points at what is on the page and says what an empty part will show, fits a phone, makes no browser dialog and no
// motion under reduced motion, is told to the server once it was seen, and starts again from Settings.
// ---------------------------------------------------------------------------------------------------------

export const TOUR_STEPS = 12;
export const TOUR_TITLES = ['Calls for you', 'Repos and their lamps', 'Give work to the orchestrator', 'The task board', 'The roadmap', 'Decisions to confirm', 'Inbox', 'Agent notes', 'Plan limits and tokens', 'Health', 'Agents and skills', 'Settings, and where to read more'];
export const TOUR_VIEWS = ['repos', 'repos', 'repos', 'tasks', 'roadmap', 'decisions', 'inbox', 'notes', 'activity', 'health', 'agents', 'repos'];
/** The steps that have a part to say is empty (every one before Health): the rest are never empty. */
export const TOUR_EMPTY_STEPS = 9;
export const FEATURES_URL = 'https://github.com/foxpixelhq/bulbboard/blob/main/docs/features.md';

export const tourActions = (app: App) => {
  const page = app.page;
  const tour = page.locator('#tour');
  const button = (name: string) => tour.getByRole('button', { name, exact: true });
  const count = page.locator('#tour-count');
  const title = page.locator('#tour-title');
  const where = () => page.evaluate(() => (document.activeElement?.closest('#tour') ? ((document.activeElement as HTMLElement).dataset.tour ?? document.activeElement.id ?? document.activeElement.tagName) : `OUTSIDE ${document.activeElement?.tagName}`));
  return {
    // -------------------------------------------------------------------------------------------------------
    // Actions
    // -------------------------------------------------------------------------------------------------------

    /** The step is drawn and focused, and the ring has stopped moving to it (its transition runs 0.18 s). */
    async waitStep(n: number) {
      await expect(count).toHaveText(`Step ${n} of ${TOUR_STEPS}`);
      await expect(title).toBeFocused();
      await expect.poll(() => page.evaluate(() => !document.getAnimations().some((a) => ((a.effect as KeyframeEffect | null)?.target as Element | null)?.classList?.contains('tour-spot'))), 'the ring stopped moving').toBe(true);
    },

    /** Waits for the tour to open by itself or from Settings. */
    waitOpen: () => expect(tour).toBeVisible(),

    /** The card's forward button: Next, and on the last step Done. */
    next: () => tour.getByRole('button', { name: /^(Next|Done)$/ }).click(),
    done: () => button('Done').click(),
    back: () => button('Back').click(),
    skip: () => button('Skip tour').click(),

    /** Settings, then Take the tour: how a person starts it again. */
    async fromSettings() {
      await page.getByRole('button', { name: 'Settings', exact: true }).click();
      const settings = page.getByRole('dialog', { name: 'Settings' });
      await expect(settings).toBeVisible();
      await openSettingsSection(app, 'help');
      await settings.getByRole('button', { name: 'Take the tour' }).click();
    },

    /** Opens Settings (and leaves it open). */
    async openSettings() {
      await page.getByRole('button', { name: 'Settings', exact: true }).click();
      await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
    },

    /** Presses `key` where the focus is. */
    press: (key: string) => page.keyboard.press(key),

    /** Focuses a button of the card (Next, Skip tour) and presses `key`. */
    async focusAndPress(name: string, key: string) {
      await button(name).focus();
      await page.keyboard.press(key);
    },

    /** Presses Tab (or Shift+Tab) `times` times and says where the focus was after each. */
    async tabAround(times: number, shift = false) {
      const seen: string[] = [];
      for (let i = 0; i < times; i++) {
        await page.keyboard.press(shift ? 'Shift+Tab' : 'Tab');
        seen.push(await where());
      }
      return seen;
    },

    /** The page's alert, confirm and prompt, counted from now on. */
    stubBrowserDialogs: () =>
      page.evaluate(() => {
        (window as any).__dialogs = 0;
        const counted = (): any => {
          (window as any).__dialogs++;
          return true;
        };
        window.alert = window.confirm = window.prompt = counted;
      }),

    /** The section key pressed with the focus on the card. */
    pressSectionKeyOnCard: () => page.evaluate(() => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: '3', bubbles: true }))),

    /** Presses the setup guide's skip. */
    skipSetupGuide: () => page.locator('#guide-skip').click(),

    // -------------------------------------------------------------------------------------------------------
    // Assertions
    // -------------------------------------------------------------------------------------------------------

    assertOpen: (open: boolean) => (open ? expect(tour).toBeVisible() : expect(tour).toBeHidden()),

    /** The tour is on step `n`: its title, and its section in the address. */
    async assertStep(n: number) {
      await expect(title).toHaveText(TOUR_TITLES[n - 1]!);
      await expect(page, `step ${n} is in ${TOUR_VIEWS[n - 1]}`).toHaveURL(new RegExp(`#/${TOUR_VIEWS[n - 1]}$`));
    },

    assertAddress: (view: string) => expect(page).toHaveURL(new RegExp(`#/${view}$`)),

    /** The first step: Back has nowhere to go, Next and Skip are there; the card is named by its heading and described by its text; the heading takes focus without being a stop of its own. */
    async assertFirstStep() {
      expect(await tour.getByRole('button').evaluateAll((bs) => bs.map((b) => [b.textContent, (b as HTMLButtonElement).disabled]))).toEqual([['Back', true], ['Next', false], ['Skip tour', false]]);
      await expect(tour).toHaveAttribute('aria-labelledby', 'tour-title');
      await expect(tour).toHaveAttribute('aria-describedby', /tour-text/);
      await expect(title).toHaveJSProperty('tabIndex', -1);
    },

    /** The ring is round a box that is on the screen, the card does not leave it, the count says the step, and the last step ends with Done. */
    async assertRingAndCard(step: number, size: { width: number; height: number }) {
      const rings = await page.evaluate(() => {
        const r = document.querySelector('#tour .tour-spot') as HTMLElement;
        const b = r.getBoundingClientRect();
        const c = document.querySelector('#tour .tour-card')!.getBoundingClientRect();
        return { shown: !r.hidden, x: b.x, y: b.y, w: b.width, h: b.height, card: { x: c.x, y: c.y, w: c.width, h: c.height } };
      });
      expect(rings.shown, `step ${step} rings the part it points at (its target is on the page)`).toBe(true);
      expect((await page.locator('#tour-text').innerText()).trim().length, `step ${step} says something`).toBeGreaterThan(40);
      expect(rings.w > 20 && rings.h > 20 && rings.x >= 0 && rings.y >= 0 && rings.x + rings.w <= size.width && rings.y + rings.h <= size.height, `step ${step}: the ring is on the screen (${JSON.stringify(rings)})`).toBe(true);
      expect(rings.card.x >= 0 && rings.card.y >= 0 && rings.card.x + rings.card.w <= size.width && rings.card.y + rings.card.h <= size.height, `step ${step}: the card is on the screen`).toBe(true);
      await expect(count).toHaveText(`Step ${step} of ${TOUR_STEPS}`);
      await expect(tour.getByRole('button', { name: step < TOUR_STEPS ? 'Next' : 'Done', exact: true }), step < TOUR_STEPS ? 'Next' : 'the last step ends it').toBeVisible();
    },

    /** Heading of the step as the Decisions step says it: a decision from a quote of your words needs no Confirm. */
    assertStepText: (words: RegExp) => expect(page.locator('#tour-text')).toHaveText(words),

    /** Left on the first step stays; the count says step `n`. */
    assertStepCount: (n: number) => expect(count).toHaveText(`Step ${n} of ${TOUR_STEPS}`),

    /** Tab and Shift+Tab never leave the card: Back, Next and Skip, and round again. */
    assertFocusStaysOnCard(seen: string[]) {
      expect(seen.every((s) => !s.startsWith('OUTSIDE')), `focus stayed in the tour: ${seen.join(', ')}`).toBe(true);
    },
    assertEveryButtonTakesFocus(seen: string[]) {
      expect([...new Set(seen)].sort(), 'every button, and nothing else, takes the keyboard').toEqual(['back', 'next', 'skip']);
    },

    /** The card is gone altogether: nothing of it is left. */
    assertCardEmptied: () => expect(tour.locator(':scope > *')).toHaveCount(0),

    assertNoBrowserDialog: async () => expect(await page.evaluate(() => (window as any).__dialogs), 'alert, confirm and prompt were never called').toBe(0),

    /** The ring's transition: none under reduced motion, nothing on the page animates; otherwise a short one, the one motion there is. */
    async assertMotion(reduced: boolean, step: number) {
      const duration = await page.evaluate(() => getComputedStyle(document.querySelector('#tour .tour-spot')!).transitionDuration.split(', ')[0]);
      if (reduced) {
        expect(duration).toBe('0s');
        expect(await page.evaluate(() => document.getAnimations().map((a) => a.constructor.name)), `no animation at step ${step}`).toEqual([]);
      } else expect(duration).toBe('0.18s');
    },

    /** The empty part of each step says so, in the step's own words; the last step links the feature list, the others do not. */
    async readEmptyParts(): Promise<Array<{ empty: string; text: string; ring: boolean }>> {
      const said: Array<{ empty: string; text: string; ring: boolean }> = [];
      for (let step = 1; step <= TOUR_STEPS; step++) {
        await this.waitStep(step);
        await this.assertStep(step); // the title and the section, in order
        said.push({
          empty: (await page.locator('#tour-empty').count()) ? ((await page.locator('#tour-empty').textContent()) ?? '') : '',
          text: (await page.locator('#tour-text').innerText()).trim(),
          ring: await page.evaluate(() => !(document.querySelector('#tour .tour-spot') as HTMLElement).hidden),
        });
        const link = page.locator('#tour .tour-more a');
        if (step === TOUR_STEPS) await expect(link).toHaveAttribute('href', FEATURES_URL);
        else await expect(link, 'the link is on the last step only').toHaveCount(0);
        await this.next();
      }
      return said;
    },

    /** Every step says something, and either rings its target or says what the empty part will show: never a missing target with nothing said. */
    assertEmptyParts(steps: Array<{ empty: string; text: string; ring: boolean }>) {
      const said = steps.map((s) => s.empty);
      expect(said[0]).toMatch(/no calls for you/i);
      expect(said[1]).toMatch(/No repos yet/);
      expect(said[2]).toMatch(/not running yet/);
      expect(said[3]).toMatch(/no tasks yet/i);
      expect(said[3], 'the columns in their board order').toMatch(/To do, In progress and Done fill in/);
      expect(said[4]).toMatch(/no ideas yet/i);
      expect(said[5]).toMatch(/No decisions yet/);
      expect(said[6]).toMatch(/Inbox is empty/);
      expect(said[7]).toMatch(/no notes yet/i);
      expect(said[8]).toMatch(/No reading yet/);
      expect(said.slice(TOUR_EMPTY_STEPS), 'Health, Agents and Settings are never empty').toEqual(['', '', '']);
      for (const [i, s] of steps.entries()) {
        expect(s.text.length, `step ${i + 1} says something`).toBeGreaterThan(40);
        // One or two short sentences: the text split where a full stop, ! or ? (and a closing quote) is followed by a space.
        const sentences = s.text.split(/[.!?]["”]?\s+/).filter(Boolean);
        expect(sentences.length, `step ${i + 1} (${TOUR_TITLES[i]}) is one or two sentences, not ${sentences.length}`).toBeLessThanOrEqual(2);
        for (const sentence of sentences) expect(sentence.length, `step ${i + 1}: a short sentence (${sentence})`).toBeLessThanOrEqual(200);
        expect(s.ring || s.empty !== '', `step ${i + 1} (${TOUR_TITLES[i]}) has no target on the page and says nothing of it`).toBe(true);
      }
      expect(steps.slice(TOUR_EMPTY_STEPS).every((s) => s.ring), 'Health, Agents and Settings always have their part on the page').toBe(true);
    },

    /** Nothing is said of an empty part while there is something on the page for each of the steps that can be empty. */
    async assertNoEmptyPartsFor(steps: number) {
      for (let step = 1; step <= steps; step++) {
        await this.waitStep(step);
        await expect(page.locator('#tour-empty'), `step ${step} has its content in the demo`).toHaveCount(0);
        await this.next();
      }
    },

    /** Settings has the tour next to the setup guide, and the feature list, which is a link to the document opened in a new tab without a referrer. */
    async assertSettingsHelp() {
      await openSettingsSection(app, 'help');
      // The rotate line (a div of its own: the line and its control) is Help's too; it has its own test (token.spec.ts).
      const links = await page.locator('#settings-dialog .settings-help > :not(.settings-rotate)').evaluateAll((es) => es.map((e) => ({ tag: e.tagName, text: e.textContent, href: e.getAttribute('href') })));
      expect(links.map((l) => [l.tag, l.text])).toEqual([['BUTTON', 'Run the setup guide'], ['BUTTON', 'Take the tour'], ['A', 'What Bulbboard can do']]);
      expect(links[2]!.href).toBe(FEATURES_URL);
      const link = page.locator('#settings-dialog .features-link');
      await expect(link).toHaveAttribute('target', '_blank');
      await expect(link).toHaveAttribute('rel', 'noreferrer');
    },

    /** Settings is closed. */
    assertSettingsClosed: () => expect(page.getByRole('dialog', { name: 'Settings' })).toBeHidden(),

    /** On a phone: the card is whole on the screen, a sheet along the bottom (or in the middle when there is nothing to point at), the page does not scroll sideways, the buttons can be touched and none sticks out; the part pointed at starts above the card. */
    async assertFitsPhone(step: number, size: { width: number; height: number }) {
      const fit = await page.evaluate(() => {
        const c = document.querySelector('#tour .tour-card') as HTMLElement;
        const b = c.getBoundingClientRect();
        const ring = document.querySelector('#tour .tour-spot') as HTMLElement;
        return {
          x: b.x, right: b.right, top: b.top, bottom: b.bottom, at: c.dataset.at, scrollW: document.documentElement.scrollWidth, clientW: document.documentElement.clientWidth,
          ring: !ring.hidden, ringTop: ring.getBoundingClientRect().top,
          buttons: [...document.querySelectorAll('#tour .tour-actions button')].map((x) => { const r = x.getBoundingClientRect(); return { w: r.width, h: r.height, right: r.right }; }),
        };
      });
      expect(fit.x >= 0 && fit.right <= size.width && fit.bottom <= size.height && fit.top >= 0, `step ${step}: the card is on a ${size.width} px screen (${JSON.stringify(fit)})`).toBe(true);
      expect(fit.scrollW <= fit.clientW, `step ${step}: no sideways scroll`).toBe(true);
      expect(['sheet', 'center'], `step ${step}: a sheet along the bottom, or in the middle when there is nothing to point at`).toContain(fit.at ?? '');
      for (const b of fit.buttons) expect(b.w >= 24 && b.h >= 24 && b.right <= size.width, `step ${step}: a button of ${b.w} x ${b.h}`).toBe(true);
      // A tall part may run under the card, but what it starts with is in the room above.
      if (fit.ring) expect(fit.ringTop, `step ${step}: the ring starts above the card`).toBeLessThan(fit.top - 24);
    },
  };
};
