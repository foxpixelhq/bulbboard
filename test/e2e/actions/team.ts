// The Team page (public/team.js): a blurred preview of a team board from made-up names, one line, one link to
// bulbboard.com; "Hide Team offers" in Settings takes it away. Actions first, then this page's assertions.
import { type App, expect } from '../fixtures.ts';
import { assertNoRailEntry, goTo, openPage, openSettings, saveSetting } from '../global.ts';

export const teamActions = (app: App) => {
  const view = app.page.locator('#view-team');
  return {
    // -------------------------------------------------------------------------------------------------------
    // Actions
    // -------------------------------------------------------------------------------------------------------

    /** Opens the page straight at #/team. */
    open: () => openPage(app, 'team'),

    /** Opens Team from the rail. */
    openFromRail: () => goTo(app, 'Team'),

    /** Turns "Hide Team offers" on or off in Settings and saves; resolves with the server's status (null on the demo). */
    async hideTeamOffers(on: boolean) {
      await openSettings(app);
      return saveSetting(app, 'you', 'Hide Team offers', on ? 'on' : 'off');
    },

    // -------------------------------------------------------------------------------------------------------
    // Assertions
    // -------------------------------------------------------------------------------------------------------

    /** The rail's Team entry: named Team, with no count and no dot. */
    async assertRailEntry() {
      const entry = app.page.locator('#views a[data-view="team"]');
      await expect(entry).toHaveText('Team');
      await expect(entry.locator('[data-count], [data-dot]')).toHaveCount(0);
    },

    /** One line says what Team is, and its one link goes to bulbboard.com in a new tab, rel=noopener. */
    async assertOffer() {
      await expect(view.locator('.team-line')).toHaveText('Bulbboard Team puts everyone’s sessions and tasks on one board.');
      const links = view.getByRole('link');
      await expect(links).toHaveCount(1);
      await expect(links).toHaveText('Learn more at bulbboard.com');
      await expect(links).toHaveAttribute('href', 'https://bulbboard.com');
      await expect(links).toHaveAttribute('target', '_blank');
      await expect(links).toHaveAttribute('rel', 'noopener');
    },

    /** The blurred preview is decoration: hidden from assistive technology, the keyboard and the mouse; made-up names only. */
    async assertPreviewIsDecoration() {
      const preview = view.locator('.team-preview');
      await expect(preview).toHaveAttribute('aria-hidden', 'true');
      await expect(preview).toHaveJSProperty('inert', true);
      await expect(preview).toHaveCSS('filter', /^blur\(/);
      await expect(preview).toHaveCSS('pointer-events', 'none');
      await expect(preview.locator('a, button, input, select, textarea, [tabindex]')).toHaveCount(0);
      await expect(preview.locator('.team-name')).toHaveText(['Ada', 'Marek', 'Noor', 'Tomas']);
    },

    /** Team is gone from the whole page: its rail and tab bar entries, its place, and any link to bulbboard.com. */
    async assertGone() {
      await assertNoRailEntry(app, 'team');
      await expect(app.page.locator('#view-team')).toHaveCount(0);
      // Any link to bulbboard.com, as the old test asked of the whole page: not only the offer's own.
      await expect(app.page.locator('a[href^="https://bulbboard.com"]')).toHaveCount(0);
    },

    /** Team has its rail entry back. */
    async assertBack() {
      await expect(app.page.locator('#views a[data-view="team"]')).toHaveCount(1);
    },
  };
};
