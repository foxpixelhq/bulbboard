// The Agents section (public/agents.js): two tabs, three filters (used, text, origin), Refresh and its time, the tiles
// grouped by origin that turn over to their back, Delete with its in-page confirmation and Undo, Turn off and Turn on for
// a skill Bulbboard ships, and the names from history that no file defines, folded, with Hide and Show. Actions first,
// then this page's assertions.
import { type App, expect } from '../fixtures.ts';
import { assertEmptyView, openPage } from '../global.ts';

export const agentsActions = (app: App) => {
  const page = app.page;
  const view = page.locator('#view-agents');
  /** One tile: a list item with no name of its own, found by the agent's name. */
  const tile = (name: string) => view.locator(`.agent-tile[data-name="${name.replace(/["\\]/g, '\\$&')}"]`);
  const front = (name: string) => tile(name).locator('.agent-front');
  /** The names from history: a group with no role, found by its origin. */
  const group = (key: string) => view.locator(`.agent-group[data-group="${key}"]`);
  const answered = async (action: string, press: () => Promise<unknown>) => {
    const [answer] = await Promise.all([page.waitForResponse((r) => new URL(r.url()).pathname === `/api/actions/${action}`, { timeout: 10_000 }), press()]);
    return { status: answer.status(), sent: answer.request().postDataJSON(), body: await answer.json() };
  };
  const press = (name: string, button: string) => tile(name).getByRole('button', { name: button, exact: true }).click();
  return {
    // -------------------------------------------------------------------------------------------------------
    // Actions
    // -------------------------------------------------------------------------------------------------------

    /** Opens the page at `at` (Agents unless told) and, for Agents, waits for the tiles. */
    async open(at = 'agents', query: Record<string, string> = {}) {
      await openPage(app, at, query);
      if (at === 'agents') await expect(view.locator('.agent-grid, .matrix-empty, .empty-view').first()).toBeVisible();
    },
    /** Opens Agents from its link in the rail. */
    openFromRail: () => page.getByRole('navigation', { name: 'Views' }).getByRole('link', { name: 'Agents', exact: true }).click(),
    selectTab: (name: 'Agents' | 'Skills') => view.getByRole('tab', { name, exact: true }).click(),
    focusTab: (name: 'Agents' | 'Skills') => view.getByRole('tab', { name, exact: true }).focus(),
    /** All or Used in 30 days. */
    scope: (label: 'All' | 'Used in 30 days') => view.getByRole('group', { name: /^Show (agents|skills)$/ }).getByRole('button', { name: new RegExp(`^${label} \\d+$`) }).click(),
    origin: (label: string) => view.getByRole('group', { name: 'Show by origin' }).getByRole('button', { name: new RegExp(`^${label} \\d+$`) }).click(),
    filter: (text: string) => view.getByRole('searchbox', { name: 'Filter by name or description' }).fill(text),
    /** Presses Refresh and waits until the page has read the matrix again (the button says "Refreshing…" meanwhile; a press then reads nothing). */
    async refresh() {
      const button = view.getByRole('button', { name: 'Refresh', exact: true });
      await button.click();
      await expect(button).toBeEnabled();
    },
    /** Show all, in the note that says how many the scope hides. */
    showAllFromNote: () => view.locator('.matrix-note').getByRole('button').click(),
    pressKey: (key: string) => page.keyboard.press(key),

    /** Turns a tile over with a click and waits until its turn is done, as a person would before clicking on its back. */
    async flip(name: string) {
      await front(name).click();
      await expect(tile(name)).toHaveAttribute('data-flipped', 'true');
      await expect(front(name)).toHaveCSS('visibility', 'hidden');
    },
    /** Turns it back with the button at the head of its back. */
    flipBack: (name: string) => tile(name).locator('.agent-back-head').click(),
    /** Focuses a tile's front with Tab from the control before it, so :focus-visible applies as it does for a person. */
    async tabTo(name: string) {
      await front(name).evaluate((f) => {
        const all = [...document.querySelectorAll<HTMLElement>('#view-agents button:not([inert]), #view-agents input')];
        all[all.indexOf(f as HTMLElement) - 1]!.focus();
      });
      await page.keyboard.press('Tab');
    },
    /** Presses a button on a tile's back (Delete…, Move to archive, Cancel, Undo, Turn off…, Turn off, Turn on). */
    pressOnTile: press,
    pressOnTileAnswered: (name: string, button: string, action: string) => answered(action, () => press(name, button)),

    /** The names from history: Show N names, Fold the list, Hide all N, Show all hidden. */
    pressInNames: (key: string, button: string | RegExp) => group(key).getByRole('button', { name: button, exact: typeof button === 'string' }).click(),
    pressInNamesAnswered: (key: string, button: string | RegExp, action: string) => answered(action, () => group(key).getByRole('button', { name: button, exact: typeof button === 'string' }).click()),

    // -------------------------------------------------------------------------------------------------------
    // Assertions
    // -------------------------------------------------------------------------------------------------------

    /** The tiles shown, in order (by their names). */
    assertTiles: (names: string[]) => expect.poll(() => view.locator('.agent-tile').evaluateAll((ts) => ts.map((t) => (t as HTMLElement).dataset.name))).toEqual(names),
    /** The origin groups, in order, by key. */
    assertGroups: (keys: string[]) => expect.poll(() => view.locator('.agent-group').evaluateAll((gs) => gs.map((g) => (g as HTMLElement).dataset.group))).toEqual(keys),
    assertGroupHeading: (key: string, says: RegExp) => expect(group(key).locator('h3')).toHaveText(says),
    /** The chip on a tile's front, and (when given) what its title explains. */
    async assertChip(name: string, says: string, title?: RegExp) {
      await expect(front(name).locator('.origin-chip')).toHaveText(says);
      if (title) await expect(front(name).locator('.origin-chip')).toHaveAttribute('title', title);
    },
    /** A part of a tile's front: what its back offers, its uses, its availability, a mark. */
    assertFront: (name: string, part: 'turn' | 'usage' | 'avail' | 'off' | 'deleted', says: string | RegExp | null) => {
      const at = tile(name).locator(`.agent-front .agent-${part}`);
      return says === null ? expect(at).toHaveCount(0) : expect(at).toHaveText(says);
    },
    /** Every front is a button that says it is closed and names the back it opens. */
    async assertFrontsAreButtons() {
      const fronts = await view.locator('.agent-front').evaluateAll((bs) => bs.map((b) => ({ tag: b.tagName, expanded: b.getAttribute('aria-expanded'), controls: Boolean(document.getElementById(b.getAttribute('aria-controls') ?? '')) })));
      expect(fronts.length).toBeGreaterThan(5);
      expect(fronts.every((f) => f.tag === 'BUTTON' && f.expanded === 'false' && f.controls)).toBe(true);
    },
    /** Whether a tile shows its back, and what its front button says. */
    async assertFlipped(name: string, flipped: boolean) {
      await expect(tile(name)).toHaveAttribute('data-flipped', String(flipped));
      await expect(front(name)).toHaveAttribute('aria-expanded', String(flipped));
    },
    /** What the back says, part by part. */
    async assertBack(name: string, says: RegExp[]) {
      for (const re of says) await expect(page.getByRole('group', { name: `${name}: details` })).toContainText(re);
    },
    assertWhere: (name: string, lines: string[]) => expect(tile(name).locator('.agent-where li')).toHaveText(lines),
    assertCommands: (name: string, commands: string[]) => expect(tile(name).getByRole('list', { name: 'Commands to run yourself' }).locator('code')).toHaveText(commands),
    /** The buttons on a tile's back, by their text. */
    assertBackButtons: (name: string, texts: string[]) => expect(tile(name).locator('.agent-back button')).toHaveText(texts),
    assertNoButton: (name: string, button: string) => expect(tile(name).getByRole('button', { name: button, exact: true })).toHaveCount(0),
    /** The removal part of a back in a state (confirm, deleted, refused), with what it says. */
    async assertRemoval(name: string, state: 'confirm' | 'deleted' | 'refused' | 'off', says: RegExp[] = [], label?: string) {
      const part = tile(name).locator(`.agent-remove[data-state=${state}]`);
      await expect(part).toBeVisible();
      for (const re of says) await expect(part).toContainText(re);
      if (label) await expect(part).toHaveAttribute('aria-label', label);
    },
    assertNoRemoval: (name: string, state: 'confirm' | 'deleted') => expect(tile(name).locator(`.agent-remove[data-state=${state}]`)).toHaveCount(0),
    assertTileAlert: (name: string, says: RegExp) => expect(tile(name).getByRole('alert')).toHaveText(says),
    /** A tile's marks: moved to the archive, turned off. */
    assertMarked: (name: string, mark: 'deleted' | 'off', on: boolean) => (on ? expect(tile(name)).toHaveAttribute(`data-${mark}`, 'true') : expect(tile(name)).not.toHaveAttribute(`data-${mark}`, 'true')),
    /** Focus: on the back's head, on a named button, on a tile's front, on a tab. */
    assertFocusOnBack: (name: string) => expect(tile(name).locator('.agent-back-head')).toBeFocused(),
    assertFocusOnButton: (name: string, button: string) => expect(tile(name).getByRole('button', { name: button, exact: true })).toBeFocused(),
    assertFocusOnFront: (name: string) => expect(front(name)).toBeFocused(),
    /** The front is out of reach while it faces away. */
    assertFrontInert: (name: string, inert: boolean) => expect(front(name)).toHaveJSProperty('inert', inert),
    /** The tabs: their names, which is selected and in the tab order, which has the focus. */
    assertTabs: async (selected: 'Agents' | 'Skills', focused: boolean) => {
      for (const name of ['Agents', 'Skills'] as const) {
        const tab = view.getByRole('tab', { name, exact: true });
        await expect(tab).toHaveAttribute('aria-selected', String(name === selected));
        await expect(tab).toHaveJSProperty('tabIndex', name === selected ? 0 : -1);
        if (name === selected && focused) await expect(tab).toBeFocused();
      }
      await expect(view.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', `agents-tab-${selected.toLowerCase()}`);
    },
    /** The scope switch: its name and each choice as "pressed label count". */
    async assertScope(group: string, choices: string[]) {
      const at = view.getByRole('group', { name: group, exact: true }).getByRole('button');
      await expect.poll(() => at.evaluateAll((bs) => bs.map((b) => `${b.getAttribute('aria-pressed')} ${b.textContent}`))).toEqual(choices);
    },
    assertOrigins: (choices: string[]) => expect.poll(() => view.getByRole('group', { name: 'Show by origin' }).getByRole('button').evaluateAll((bs) => bs.map((b) => `${b.getAttribute('aria-pressed')} ${b.textContent}`))).toEqual(choices),
    assertNote: (says: RegExp | '') => (says === '' ? expect(view.locator('.matrix-note')).toHaveText('') : expect(view.locator('.matrix-note')).toHaveText(says)),
    assertEmpty: (says: RegExp) => expect(view.locator('.matrix-empty')).toHaveText(says),
    /**
     * The tab shown has no agent or skill at all: its empty view (`agents` or `skills`), and nothing to count or filter:
     * no All / Used in 30 days, no search, no origins; the tabs stay.
     */
    async assertBare(tab: 'agents' | 'skills') {
      await assertEmptyView(view.locator('#agents-panel'), tab);
      await expect(view.locator('.matrix-scope')).toBeHidden();
      await expect(view.getByRole('searchbox')).toBeHidden();
      await expect(view.getByRole('group', { name: 'Show by origin' })).toBeHidden();
      await expect(view.getByRole('tab')).toHaveText(['Agents', 'Skills']);
    },
    assertStatus: (says: RegExp) => expect(view.getByRole('status').first()).toHaveText(says),
    assertAsOf: (says: string | RegExp) => expect(view.locator('.matrix-asof')).toHaveText(says),
    /** The names from history: shown, and hidden. */
    assertNames: (key: string, names: string[]) => expect.poll(() => group(key).locator('.agent-names > li').evaluateAll((ls) => ls.map((l) => (l as HTMLElement).dataset.name))).toEqual(names),
    assertHiddenNames: (key: string, names: string[]) => expect.poll(() => group(key).locator('.agent-hidden-names > li').evaluateAll((ls) => ls.map((l) => (l as HTMLElement).dataset.name))).toEqual(names),
    assertNamesPart: (key: string, part: 'note' | 'hidden' | 'toggle' | 'first', says: string | RegExp | null) => {
      const at = group(key).locator({ note: '.agent-group-note', hidden: '.agent-hidden', toggle: '.agent-group-toggle', first: '.agent-names > li' }[part]).first();
      return says === null ? expect(at).toHaveCount(0) : expect(at).toHaveText(says);
    },
    assertNamesAlert: (key: string, says: RegExp) => expect(group(key).getByRole('alert')).toHaveText(says),
  };
};
