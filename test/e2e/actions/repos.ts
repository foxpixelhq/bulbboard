// Repos (public/app.js renderRepos, public/work.js): the repo rows with their session chips, a repo's body with its
// folders and sessions, a session's detail, what a session runs (subagents, shells) and the start form.
// Actions first, then this page's assertions.
import { type App, expect } from '../fixtures.ts';
import { goTo, openPage } from '../global.ts';

/** What a person reads in the element, its lines run together. */
const squash = (e: Element) => (e as HTMLElement).innerText.replace(/\s+/g, ' ').trim();

export const reposActions = (app: App) => {
  const page = app.page;
  const row = (repoPath: string) => page.locator(`[data-key="repo:${repoPath}"]`);
  const toggle = (name: string) => page.getByRole('button', { name: `Details for ${name}`, exact: true });
  /** The list item of a session: the one its Details button is in. */
  const sessionRow = (name: string) => toggle(name).locator('xpath=ancestor::li[1]');
  const body = (repo: string) => page.getByRole('group', { name: repo, exact: true });
  const sessionsOf = (repo: string) => page.getByRole('group', { name: `Sessions in ${repo}`, exact: true });
  const detail = async (name: string) => page.locator(`[id="${await toggle(name).getAttribute('aria-controls')}"]`);
  return {
    // -------------------------------------------------------------------------------------------------------
    // Actions
    // -------------------------------------------------------------------------------------------------------

    /** Opens Repos (with `open=<repo>` in the address, when given: that repo's body is open at once) and waits for the list. */
    async open(openRepo?: string) {
      await openPage(app, 'repos', openRepo ? { open: openRepo } : {});
      await expect(page.locator('#repo-list > li').first()).toBeVisible();
    },

    /** Reloads the page from the state the test has set since. */
    async reopen() {
      await page.reload();
      await expect(page.locator('#status-screen')).toBeHidden();
      await expect(page.locator('#repo-list > li').first()).toBeVisible();
    },

    /** Opens the repo's body from its row, and waits for its sessions. */
    async openBody(repoPath: string, repo: string) {
      await row(repoPath).click();
      await expect(sessionsOf(repo)).toBeVisible();
    },

    /** Goes to Repos from the rail. */
    toRepos: () => goTo(app, 'Repos'),

    /** Focuses a session's Details button and presses Enter. */
    async pressEnterOnDetails(name: string) {
      await toggle(name).focus();
      await page.keyboard.press('Enter');
    },

    /** Opens the folded group of stopped sessions in the repo body. */
    /** A `summary` has no role Playwright can find it by: it is found by the words it says. */
    showStopped: () => page.locator('summary', { hasText: /stopped sessions?$/ }).click(),

    /** Presses a session's Details button. */
    clickDetails: (name: string) => toggle(name).click(),

    // -------------------------------------------------------------------------------------------------------
    // Assertions
    // -------------------------------------------------------------------------------------------------------

    /** What a repo row says of the work under it: one line per kind, as a person reads it (worktree 1, agents 3 · 1 shell). */
    assertWorkLines: (repoPath: string, lines: string[]) => expect(row(repoPath).locator('.work-line')).toHaveText(lines),

    /** The lamp of the repo's own row: the state of its most urgent session (data-activity), as the row's lamp draws it. */
    assertRepoLamp: (repoPath: string, activity: string) => expect(row(repoPath).locator('> .lamp')).toHaveAttribute('data-activity', activity),

    /** The lamp of the repo row's work line of `kind` (agents, worktree): Working when lit, Quiet when not. */
    assertWorkLamp: (repoPath: string, kind: 'agents' | 'worktree', look: 'busy' | 'quiet') => expect(row(repoPath).locator(`.work-line[data-kind="${kind}"] .lamp`)).toHaveAttribute('data-state', look),

    /** The lamps of the repo strip carry no number, though a repo has several live sessions, and are still there. */
    async assertNoNumberOnJacks() {
      await expect(page.locator('#board .jack').first()).toBeVisible();
      await expect(page.locator('.jack-count')).toHaveCount(0);
    },

    /** The Now strip's working count, with the agents and shells under it, as one line. */
    assertWorking: (text: RegExp) => expect(page.locator('#now-lamps [data-tone="busy"]')).toHaveText(text),

    /**
     * The work lines in the details of a task's tile (`[data-task=t6]`) or an unplanned session's (`[data-unplanned]`),
     * read with them open and closed again after.
     */
    async assertTileWork(selector: string, lines: string[]) {
      const detail = page.locator('#task-detail');
      await page.locator(`${selector} .task-open`).click();
      await expect(detail).toBeVisible();
      await expect(detail.locator('.work-line')).toHaveText(lines);
      await page.keyboard.press('Escape');
      await expect(detail).toBeHidden();
    },

    /** The repo body's folders, in order: what kind, its name and heading, and the sessions in it. */
    async assertFolders(repo: string, expected: Array<{ kind: string; name: string; head: string; sessions: string[] }>) {
      await expect
        .poll(
          () =>
            sessionsOf(repo).evaluate((list) =>
              [...list.children]
                .filter((g) => g.getAttribute('role') === 'group')
                .map((g) => ({
                  kind: (g as HTMLElement).dataset.folder!,
                  name: g.getAttribute('aria-label')!,
                  head: (g.querySelector('p') as HTMLElement).innerText.replace(/\s+/g, ' ').trim(),
                  sessions: [...g.querySelectorAll('li[data-session]')].map((li) => li.querySelector('button[aria-label^="Details for "]')!.getAttribute('aria-label')!.slice('Details for '.length)),
                })),
            ),
          `the folders of ${repo}`,
        )
        .toEqual(expected);
    },

    /** The body of a repo has no "Worktree" label (the chip in the row says "worktree 1"). */
    assertNoWorktreeLabel: async (repo: string) => expect(body(repo)).not.toContainText(/\bWorktree\b/),

    /** The lines a session runs, one per subagent and shell: their lamps' looks, in order. */
    assertRunLamps: (name: string, looks: string[]) =>
      expect.poll(() => sessionRow(name).locator('ul li .lamp').evaluateAll((lamps) => lamps.map((l) => l.getAttribute('data-state'))), `the lamps of what ${name} runs`).toEqual(looks),

    /** A session's run lines: one for each subagent and shell, matching these in any order. */
    async assertRunLines(name: string, expected: RegExp[]) {
      await expect
        .poll(async () => {
          const lines = await sessionRow(name).locator('ul li').evaluateAll((runs) => runs.map((li) => li.textContent!.replace(/\s+/g, ' ').trim()));
          return [lines.length, ...expected.map((line) => lines.filter((l) => line.test(l)).length)];
        }, `what ${name} runs`)
        .toEqual([expected.length, ...expected.map(() => 1)]);
    },

    /** The shell's command is one line, cut with an ellipsis at the edge of its row, not wrapped. */
    async assertShellCommandClipped(name: string) {
      const command = sessionRow(name).locator('.work-command').first();
      await expect(command).toHaveCSS('text-overflow', 'ellipsis');
      const box = await command.evaluate((c) => ({ height: c.getBoundingClientRect().height, clipped: c.scrollWidth > c.clientWidth }));
      expect(box.height, 'one line high').toBeLessThan(24);
      expect(box.clipped, 'the command is longer than its line').toBe(true);
    },

    /** A session's detail is shut or open, as its button says. */
    async assertDetailOpen(name: string, open: boolean) {
      await expect(toggle(name)).toHaveAttribute('aria-expanded', String(open));
      if (open) await expect(await detail(name)).toBeVisible();
      else await expect(await detail(name)).toBeHidden();
    },

    /** A session's detail holds `text`. */
    assertDetailHolds: async (name: string, text: string | RegExp) => expect(await detail(name)).toContainText(text, { useInnerText: true }),

    /** The repo body holds no image: text from a session is drawn as text, never as markup. */
    assertNoImageInBody: () => expect(page.locator('.repo-body img')).toHaveCount(0),

    /** The tokens line in the session's detail (closed until its button is pressed). */
    assertTokensLine: async (name: string, text: string) => expect((await detail(name)).locator('.tokens-line')).toHaveText(text),

    /** The session's detail has no tokens line (an older server says nothing of them). */
    assertNoTokensLine: async (name: string) => expect((await detail(name)).locator('.tokens-line')).toHaveCount(0),

    /** How many token lines in the open details carry a sign (data-signal), and how many say in their title what was read from the cache. */
    async assertTokenMarks(signed: number, withCacheNumbers: number) {
      await expect(page.locator('.session-detail .tokens-line[data-signal]')).toHaveCount(signed);
      await expect(page.locator('.session-detail .tokens-line[title*="read from the cache"]')).toHaveCount(withCacheNumbers);
    },

    /**
     * Each session of the open repo: its lamp's look and state, and the words beside the lamp, by name. A row is the
     * list item its Details button is in: its lamp and its status words are what the page says of the session.
     */
    async assertSessionRows(expected: Record<string, [look: string, activity: string, words: string | RegExp]>) {
      for (const [name, [look, activity, words]] of Object.entries(expected)) {
        const li = sessionRow(name);
        await expect(li.locator('.lamp').first(), `${name}: the look`).toHaveAttribute('data-state', look);
        await expect(li.locator('.lamp').first(), `${name}: the state behind it`).toHaveAttribute('data-activity', activity);
        await expect(li.locator('.status'), `${name}: the word beside the lamp`).toHaveText(words);
      }
    },

    /** The looks drawn on the page's open repo are three, whatever the sessions: and no more. */
    async assertThreeLooks(looks: string[]) {
      const drawn = await page.getByRole('button', { name: /^Details for / }).evaluateAll((buttons) => [...new Set(buttons.map((b) => b.closest('li')!.querySelector('.lamp')!.getAttribute('data-state')!))].sort());
      expect(drawn, 'three looks on the page, whatever the sessions').toEqual(looks);
    },

    /** The default name of the start form of the open repo. */
    assertStartName: (name: string) => expect(page.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue(name),

    // -------------------------------------------------------------------------------------------------------
    // The sessions of a repo, driven with keys and clicks (was page.test.ts)
    // -------------------------------------------------------------------------------------------------------

    /** The disclosure of the stopped sessions. */
    stoppedSummary: () => page.locator('summary', { hasText: /^\d+ stopped sessions?$/ }),

    /** A session's ⋯ button, and the menu it opens. */
    moreOf: (name: string) => page.getByRole('button', { name: `More actions for ${name}`, exact: true }),
    openMenu: () => page.getByRole('menu'),
    itemOf: (name: string, item: string) => sessionRow(name).getByRole('menuitem', { name: item, exact: true, includeHidden: true }),
    /** What is under a session's row: the confirmation, or the last result. */
    noteOf: (name: string) => sessionRow(name).locator('.confirm, .flash').locator('xpath=..'),
    mainButton: (name: string, text: string) => sessionRow(name).getByRole('button', { name: text, exact: true }),
    row: (name: string) => sessionRow(name),

    /** Scrolls the element into view and focuses it, as Tab would (a scroll closes an open menu, so it comes first). */
    async focused(locator: ReturnType<typeof page.locator>) {
      await locator.evaluate(async (el) => {
        el.scrollIntoView({ block: 'center' });
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        (el as HTMLElement).focus({ preventScroll: true });
      });
    },

    /** The session names of the open repo's list are drawn again (the rename the test made to the state came in). */
    async waitRedrawn(newName: string) {
      await expect(page.locator(`button[aria-label="Details for ${newName}"]`)).toBeAttached(); // in a closed group the button is not in the accessibility tree
    },

    /** Marks the list, so a test can tell it was drawn again. */
    markList: (repo: string) => sessionsOf(repo).evaluate((el) => void ((window as any).__list = el)),
    assertListDrawnAgain: (yes: boolean) => expect.poll(() => page.evaluate(() => !(window as any).__list.isConnected)).toBe(yes),

    /** Tabs from `from` until the focus is on `last` (or 80 stops), and says every stop's name. */
    async tabStops(from: ReturnType<typeof page.locator>, last: string) {
      await this.focused(from);
      const stops: string[] = [];
      for (let i = 0; i < 80 && stops.at(-1) !== last; i++) {
        await page.keyboard.press('Tab');
        stops.push(await page.evaluate(() => document.activeElement!.getAttribute('aria-label') ?? (document.activeElement as HTMLElement).innerText.replace(/\s+/g, ' ').trim()));
      }
      return stops;
    },

    /** Presses `key` once the focus holds on the element (a redraw that comes between replaces it: the one on the page now is focused until it holds). */
    async pressOn(target: ReturnType<typeof page.locator>, key: 'Enter' | ' ' | 'Escape' | 'ArrowDown') {
      await this.focused(target);
      await expect(target).toBeFocused();
      await page.keyboard.press(key);
    },

    /** The page's action buttons are not disabled any more: the action finished and the list was drawn again. */
    waitActionsDone: () => expect(page.locator('[data-key][disabled]')).toHaveCount(0),

    // -------------------------------------------------------------------------------------------------------
    // Assertions
    // -------------------------------------------------------------------------------------------------------

    /** One list with a main action and ⋯ each, no table and no model picker: the orchestrator switches models. */
    assertOneList: (repo: string) => expect(sessionsOf(repo).locator('table, select')).toHaveCount(0),
    assertRowVisible: (name: string, visible: boolean) => (visible ? expect(sessionRow(name)).toBeVisible() : expect(sessionRow(name)).toBeHidden()),
    assertRowSays: (name: string, says: RegExp) => expect.poll(() => sessionRow(name).evaluate(squash), { message: `${name}: ${says}` }).toMatch(says),
    assertRowNotSay: (name: string, says: RegExp) => expect.poll(() => sessionRow(name).evaluate(squash)).not.toMatch(says),
    assertDetailVisible: async (name: string, visible: boolean) => (visible ? expect(await detail(name)).toBeVisible() : expect(await detail(name)).toBeHidden()),
    assertDetailSays: async (name: string, says: RegExp) => expect.poll(async () => (await detail(name)).evaluate(squash), { message: `${name}: ${says}` }).toMatch(says),
    assertDetailNotSay: async (name: string, says: RegExp) => expect.poll(async () => (await detail(name)).evaluate(squash)).not.toMatch(says),
    /** The title of a live session's context column: the whole of it, the model's full id and the effort. */
    assertContextTitle: (name: string, title: RegExp) => expect(sessionRow(name).locator('.session-context .context')).toHaveAttribute('title', title),
    /** A live session's context column says `text` (the size, the model and the effort); null: it has not replied yet, so a dash and no bar. */
    assertContext: (name: string, text: string | null) => {
      const column = sessionRow(name).locator('.session-context');
      return text === null ? Promise.all([expect(column.locator('.context-track')).toHaveCount(0), expect(column.locator('small')).toHaveText(/^–/)]) : expect(column.locator('small')).toHaveText(text);
    },
    assertListNotSay: (repo: string, says: RegExp) => expect(sessionsOf(repo)).not.toHaveText(says),
    assertStoppedOpen: (open: boolean) => expect(page.locator('summary', { hasText: /^\d+ stopped sessions?$/ }).locator('xpath=..')).toHaveJSProperty('open', open),
    assertDetailsExpanded: (name: string, expanded: boolean) => expect(toggle(name)).toHaveAttribute('aria-expanded', String(expanded)),

    /** What a row offers: the main buttons in sight, the ⋯ button (its label, expanded) and what its menu holds. */
    async assertRowActions(name: string, expected: { main: string[]; trigger: Array<{ label: RegExp; expanded: string }>; menu: string[] }) {
      const got = await sessionRow(name).evaluate((row) => {
        const all = [...row.querySelectorAll('button')];
        return {
          main: all.filter((b) => b.getAttribute('role') !== 'menuitem' && !b.hasAttribute('aria-haspopup') && !b.getAttribute('aria-label')?.startsWith('Details for ')).map((b) => b.textContent!),
          trigger: all.filter((b) => b.getAttribute('aria-haspopup') === 'menu').map((b) => ({ label: b.getAttribute('aria-label')!, expanded: b.getAttribute('aria-expanded')! })),
          menu: all.filter((b) => b.getAttribute('role') === 'menuitem').map((b) => b.textContent!),
        };
      });
      expect(got.main, `${name}: the main action`).toEqual(expected.main);
      expect(got.menu, `${name}: its menu`).toEqual(expected.menu);
      expect(got.trigger.length, `${name}: its ⋯ buttons`).toBe(expected.trigger.length);
      expected.trigger.forEach((t, i) => {
        expect(got.trigger[i]!.label).toMatch(t.label);
        expect(got.trigger[i]!.expanded).toBe(t.expanded);
      });
    },

    /** The menu opens under its button, right edges lined up, as tall as its items, inside the window, and its rule has height: auto (WebKit stretched it before). */
    async assertMenuPlace(name: string) {
      const at = await page.evaluate((n) => {
        const box = (el: Element) => el.getBoundingClientRect();
        const button = document.querySelector(`button[aria-label="More actions for ${n}"]`)!;
        const menu = document.getElementById(button.getAttribute('aria-controls')!)!;
        const items = [...menu.querySelectorAll('[role="menuitem"]')].map((item) => box(item).height);
        const rule = [...document.styleSheets].flatMap((s) => { try { return [...s.cssRules]; } catch { return []; } }).find((r) => (r as CSSStyleRule).selectorText === '.row-menu') as CSSStyleRule | undefined;
        return { top: box(menu).top, bottom: box(menu).bottom, right: box(menu).right, height: box(menu).height, items: items.reduce((a, b) => a + b, 0), buttonTop: box(button).top, buttonBottom: box(button).bottom, buttonRight: box(button).right, width: innerWidth, innerHeight, rule: rule?.style.height };
      }, name);
      expect(Math.abs(at.right - at.buttonRight), 'the right edges line up').toBeLessThanOrEqual(1);
      expect(at.top >= at.buttonBottom || at.bottom <= at.buttonTop, 'the menu does not cover its button').toBe(true);
      expect(at.top >= 0 && at.bottom <= at.innerHeight && at.right <= at.width, 'the menu is inside the window').toBe(true);
      expect(at.height, `as tall as its items (${at.height} for ${at.items})`).toBeLessThanOrEqual(at.items + 12);
      expect(at.rule).toBe('auto');
    },

    /** Packages table: named, reachable by keyboard, and the repo foot says where a hidden repo goes. */
    async assertPackagesRegion(repo: string) {
      const region = page.getByRole('region', { name: `Packages of ${repo}` });
      await expect(region).toHaveAttribute('tabindex', '0');
      await expect(region.locator(':scope > table')).toHaveCount(1);
      await expect(page.locator('.repo-foot small')).toContainText(/hidden repos at the end of this list/);
    },
    // -------------------------------------------------------------------------------------------------------
    // A repo's lamp and the hidden group (was page.test.ts)
    // -------------------------------------------------------------------------------------------------------

    /** What each repo's jack (the lamp button on the board) shows: its look, the state behind it, the word beside it, and its name, which starts with that word. */
    async assertJacks(expected: Array<{ path: string; name: string; look: string; activity: string; word: string }>) {
      for (const e of expected) {
        const jack = page.locator(`button[data-key="jack:${e.path}"]`);
        await expect(jack.locator('.lamp'), `${e.name}: the look`).toHaveAttribute('data-state', e.look);
        await expect(jack.locator('.lamp'), `${e.name}: the state behind it`).toHaveAttribute('data-activity', e.activity);
        await expect(jack.locator('.jack-word'), `${e.name}: the word`).toHaveText(e.word);
        await expect(jack, `${e.name}: its name starts with its word (WCAG 2.5.3, label in name)`).toHaveAttribute('aria-label', new RegExp(`^${e.name} ${e.word}`));
      }
    },

    /** The word beside a hidden repo's name in the hidden group: faint only when its look is quiet. */
    async assertHiddenWord(name: string, word: string, faint: boolean) {
      const found = await page.locator('.hidden-names').evaluate((names, [n, w]) => {
        const spans = [...names.querySelectorAll('span')].filter((s) => s.textContent === w && s.parentElement!.textContent!.trim().startsWith(n!));
        return spans.map((s) => s.className);
      }, [name, word] as const);
      expect(found.length, `${name}: its word ${word} beside its name in the hidden group`).toBeGreaterThan(0);
      expect(found[0] === 'quiet', `${name}: the word ${word} is ${faint ? 'faint' : 'plain'} in the hidden group`).toBe(faint);
    },
    assertHiddenGroupWord: (says: RegExp) => expect(page.locator('.hidden-group')).toHaveText(says),
  };
};
