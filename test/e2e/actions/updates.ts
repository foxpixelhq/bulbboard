// Updates (public/updates.js): the update window the exchange panel's Update… opens, the same panel under Settings,
// Updates, the Updated window after a Homebrew or npm update, and the status screen that follows an update or a restart
// through its steps. The lamp and its panel are global (global.ts). Actions first, then this page's assertions.
import type { Locator } from '@playwright/test';
import { type App, expect } from '../fixtures.ts';
import { openExchange, openSettings, openSettingsSection, pressPanelButton } from '../global.ts';

export const updatesActions = (app: App) => {
  const page = app.page;
  const win = page.locator('#update-dialog');
  /** Settings, Updates: a folded section (openSettingsUpdates opens it). */
  const settings = page.locator('#settings-dialog [data-section="updates"] .disclosure-body');
  const updated = page.locator('#updated-dialog');
  const toast = page.locator('#palette-toast');
  const chip = page.locator('#version-chip');
  /** What a person reads in a box, its lines run together. */
  const said = (box: Locator) => () => box.evaluate((e) => (e as HTMLElement).innerText.replace(/\s+/g, ' ').trim());
  const box = { window: win, settings, updated, toast } as const;
  type Box = keyof typeof box;
  return {
    // -------------------------------------------------------------------------------------------------------
    // Actions
    // -------------------------------------------------------------------------------------------------------

    /** The lamp, then the panel's Update…: the update window. */
    async openUpdateWindow() {
      await openExchange(app);
      await pressPanelButton(app, 'Update…');
      await expect(win).toBeVisible();
    },
    async openSettingsUpdates() {
      await openSettings(app);
      await openSettingsSection(app, 'updates');
      await expect(settings).toBeVisible();
    },
    /** Presses a button by its name in one of the boxes. */
    press: (where: Box, name: string) => box[where].getByRole('button', { name, exact: true }).click(),
    /** Puts the Updated toast away with its ×. */
    closeToast: () => toast.locator('[data-key="toast:close"]').click(),
    /** Loads the page while an update or a restart holds the status screen over it, and waits for the lamp. */
    async openUnderStatus(load: string) {
      await page.goto('about:blank');
      await page.goto(app.url('repos', { load }));
      await expect(chip).toBeVisible();
    },
    /** Marks this document, so a test can tell when the page has loaded itself again. */
    markDocument: () => page.evaluate(() => void ((window as any).beforeReload = true)),

    // -------------------------------------------------------------------------------------------------------
    // Assertions
    // -------------------------------------------------------------------------------------------------------

    /** A box says each of `says` and none of `never`, its lines run together. */
    async assertSays(where: Box, says: RegExp[], never: RegExp[] = []) {
      for (const re of says) await expect.poll(said(box[where]), { message: String(re) }).toMatch(re);
      for (const re of never) expect(await said(box[where])()).not.toMatch(re);
    },
    /** Says nothing in alarm colours. */
    assertCalm: (where: Box) => expect(box[where].locator('[data-tone="bad"]')).toHaveCount(0),
    assertOpen: (where: 'window' | 'updated', open: boolean) => (open ? expect(box[where]).toBeVisible() : expect(box[where]).toBeHidden()),
    assertToastShown: (shown: boolean) => (shown ? expect.poll(said(toast)).not.toBe('') : expect(toast).toBeHidden()),
    /** A button in a box: there and enabled, there and off, or not there (null). */
    assertButton: (where: Box, name: string | RegExp, state: 'enabled' | 'disabled' | null) => {
      const b = box[where].getByRole('button', { name, exact: typeof name === 'string' });
      return state === null ? expect(b).toHaveCount(0) : state === 'enabled' ? expect(b).toBeEnabled() : expect(b).toBeDisabled();
    },
    assertFocusOn: (where: Box, name: string) => expect(box[where].getByRole('button', { name, exact: true })).toBeFocused(),
    assertFocusOnKey: (key: string) => expect(page.locator(`[data-key="${key}"]`)).toBeFocused(),
    /** The commands the window gives as text, and how many items of the notes have code in them. */
    assertCommands: (commands: string[]) => expect(win.locator('.update-facts code')).toHaveText(commands),
    assertCodeInNotes: (where: Box, count: number) => expect(box[where].locator('.update-notes code')).toHaveCount(count),
    /** The heading over the changes. */
    assertChangesTitle: (title: string) => expect(win.locator('h3.update-title')).toHaveText(title),
    /** The answer under the buttons, and its tone. */
    async assertNote(says: string | RegExp, tone?: 'bad') {
      await expect(win.locator('.update-note')).toHaveText(says);
      if (tone) await expect(win.locator('.update-note')).toHaveAttribute('data-tone', tone);
    },
    /** A link to a release: where, opened without the referrer, in the palette's ink. */
    async assertReleaseLink(where: 'window' | 'updated', key: string, href: string) {
      const link = box[where].locator(`[data-key="${key}"]`);
      await expect(link).toHaveAttribute('href', href);
      await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
      if (where === 'window')
        expect(await link.evaluate((l) => { const s = document.createElement('span'); s.style.color = 'var(--ink)'; document.body.append(s); const ink = getComputedStyle(s).color; s.remove(); return getComputedStyle(l).color === ink; }), 'in the palette’s ink').toBe(true);
    },
    assertNoReleaseLink: () => expect(win.locator('[data-key="update:release"]')).toHaveCount(0),
    assertRestartPending: (says: RegExp | null) => (says === null ? expect(win.locator('[data-key="update:restart-pending"]')).toHaveCount(0) : expect.poll(said(win.locator('[data-key="update:restart-pending"]'))).toMatch(says)),
    /** Nothing in the Updated window was made of the changelog's text, and nothing ran. */
    async assertUpdatedIsText() {
      await expect(updated.locator('img, b, code, strong, script')).toHaveCount(0);
      expect(await page.evaluate(() => (window as any).pwned)).toBeUndefined();
      await expect(updated).toHaveAttribute('aria-labelledby', 'updated-title');
    },
    /** The steps of an update in the window: a step's state (done, now, next). */
    assertStep: (name: string, state: string) => expect(win.locator('.update-steps li').filter({ hasText: new RegExp(`^${name}$`) })).toHaveAttribute('data-state', state),
    /** The status screen over the page: its title (null: down), and whether it is the update's own. */
    async assertStatus(title: string | null, kind?: 'update') {
      if (title === null) return expect(page.locator('#status-screen')).toBeHidden();
      await expect(page.locator('#status-title')).toHaveText(title);
      if (kind) await expect(page.locator('#status-screen')).toHaveAttribute('data-kind', kind);
    },
    assertStatusDetail: (says: RegExp, tone?: 'bad') => Promise.all([expect(page.locator('#status-detail')).toHaveText(says), tone ? expect(page.locator('#status-detail')).toHaveAttribute('data-tone', tone) : null]),
    assertStatusSteps: (count: number) => expect(page.locator('#status-steps .lamp')).toHaveCount(count),
    /** The lamp's word, its count and its kind. */
    async assertChip(word: string, kind?: string, count?: string | null) {
      await expect(chip.locator('.chip-text')).toHaveText(word);
      if (kind) await expect(chip).toHaveAttribute('data-kind', kind);
      if (count === null) await expect(chip.locator('.chip-count')).toHaveCount(0);
      else if (count !== undefined) await expect(chip.locator('.chip-count')).toHaveText(count);
    },
    /** The page has loaded itself again since markDocument, and drawn its lamp. */
    assertReloaded: () =>
      expect.poll(() => page.evaluate(() => document.readyState === 'complete' && (window as any).beforeReload === undefined && !document.getElementById('version-chip')!.hidden).catch(() => false), { timeout: 20_000 }).toBe(true),
  };
};
