// What the page does over time, rather than how it looks: a terminal whose socket closes connects
// again, a page older than the server offers to reload, a terminal made while hidden opens at the end of
// its output, the terminal tabs follow ARIA, and the sessions kept by the cleanup are a list. Each
// test names the finding it came from (~/.claude/findings). Run it on its own:
//   npx playwright test test/visual/behaviour.spec.ts --project chromium

import { type Page, expect, test } from '@playwright/test';
import { axeProblems, axeReport } from './rules.ts';
import { busy, healthCrowd, notificationsOff, one, PAGE_BUILD, typical } from './fixtures.ts';
import { WIDTHS, openPage, terminalSockets } from './harness.ts';
import { checkRules, checkScreenshot, keptScreenshot, showView, tilesOutOfLine } from './check.ts';
import { MODS_ADVICE } from '../../src/mods.ts';
import { HELP_DECLINED } from '../../src/platform/darwin.ts';

test.describe('a terminal whose socket closed', () => {
  test('connects again with a fresh proof, says so, and does not draw the replayed screen twice', async ({ page }) => {
    test.setTimeout(60_000);
    await page.setViewportSize(WIDTHS.desktop);
    const hellos: number[] = [];
    page.on('request', (r) => {
      if (new URL(r.url()).pathname === '/api/hello') hellos.push(Date.now());
    });
    const data = one();
    data.extras.screens['one-session'] = 'SCREEN-MARKER\r\n';
    // The server closes a page more than 1 MiB behind with 1013; here it does that to the first two sockets.
    await openPage(page, { fixture: data, drop: { code: 1013, count: 2 } });
    const rows = page.locator('.term .xterm-rows');
    await expect(rows).toContainText(/Disconnected from Bulbboard\. Connecting again/i, { timeout: 10_000 });
    const helloAtDrop = hellos.length;
    // Third socket stays open: the screen is replayed once, and the line about the lost link is gone.
    await expect.poll(() => terminalSockets(page), { timeout: 30_000 }).toBeGreaterThanOrEqual(3);
    await expect(rows).not.toContainText(/Disconnected|Connecting again/i);
    await expect(rows).toContainText('SCREEN-MARKER');
    const text = (await rows.textContent()) ?? '';
    expect(text.split('SCREEN-MARKER').length - 1, 'the replayed screen is drawn once').toBe(1);
    expect(hellos.length, 'a new proof was asked for before reconnecting').toBeGreaterThan(helloAtDrop);
  });
});

test.describe('a page older than the running server', () => {
  const NEWER = { version: '1.1.0', commit: null };
  const mark = (page: Page) => page.evaluate(() => ((window as unknown as { loadedBefore: boolean }).loadedBefore = true));
  const reloaded = (page: Page) => page.waitForFunction(() => !(window as unknown as { loadedBefore?: boolean }).loadedBefore, undefined, { timeout: 30_000 });
  const stillThere = (page: Page) => page.evaluate(() => (window as unknown as { loadedBefore?: boolean }).loadedBefore === true);

  /** The page open on the board; `restart()` is Ctrl+C and npm start on newer files. */
  async function setup(page: Page, { hidden = false, idleMs = 0, draft = false } = {}) {
    await page.setViewportSize(WIDTHS.desktop);
    // performance.now() can jump forward, as a minute of nobody touching the page would.
    await page.addInitScript(() => {
      const real = performance.now.bind(performance);
      (window as unknown as { skip: number }).skip = 0;
      performance.now = () => real() + (window as unknown as { skip: number }).skip;
    });
    let server: { version: string; commit: string | null } = { version: PAGE_BUILD.version, commit: PAGE_BUILD.commit };
    const data = one();
    await openPage(page, { fixture: data, polls: true, serverBuild: () => server });
    await page.evaluate(
      ({ hidden, idleMs, draft }) => {
        (window as unknown as { loadedBefore: boolean }).loadedBefore = true;
        (window as unknown as { skip: number }).skip = idleMs;
        if (draft) {
          const field = document.createElement('textarea');
          field.setAttribute('aria-label', 'Draft');
          field.value = 'half a sentence';
          document.body.append(field);
        }
        if (hidden) Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      },
      { hidden, idleMs, draft },
    );
    return () => {
      server = NEWER;
      data.state.updates!.startedAt += 60_000;
    };
  }

  test('reloads itself while the page is hidden', async ({ page }) => {
    test.setTimeout(60_000);
    const restart = await setup(page, { hidden: true });
    restart();
    await reloaded(page);
  });

  test('reloads itself when untouched for a minute and nothing is typed', async ({ page }) => {
    test.setTimeout(60_000);
    const restart = await setup(page, { idleMs: 61_000 });
    restart();
    await reloaded(page);
  });

  test('says Bulbboard was updated, and waits, when the page was just used', async ({ page }) => {
    test.setTimeout(60_000);
    const restart = await setup(page);
    restart();
    // The lamp has the news; the panel it opens has the Reload (no bar over the page).
    const chip = page.locator('#version-chip');
    await expect(chip).toHaveAttribute('data-kind', 'todo', { timeout: 30_000 });
    await chip.click();
    const panel = page.locator('#exchange-panel');
    await expect(panel).toContainText('Bulbboard was updated');
    expect(await stillThere(page)).toBe(true);
    await panel.getByRole('button', { name: 'Reload' }).click();
    await reloaded(page);
  });

  test('says Bulbboard was updated, and keeps what is typed, when a field has text, even when untouched', async ({ page }) => {
    test.setTimeout(60_000);
    const restart = await setup(page, { idleMs: 61_000, draft: true });
    restart();
    await expect(page.locator('#version-chip')).toHaveAttribute('data-kind', 'todo', { timeout: 30_000 });
    await page.locator('#version-chip').click();
    await expect(page.locator('#exchange-panel')).toContainText('Bulbboard was updated');
    expect(await stillThere(page)).toBe(true);
    await expect(page.getByLabel('Draft')).toHaveValue('half a sentence');
  });

  test('says nothing when the server runs the same build as the page', async ({ page }) => {
    await page.setViewportSize(WIDTHS.desktop);
    const data = one();
    await openPage(page, { fixture: data, polls: true });
    data.state.updates!.startedAt += 60_000;
    await page.waitForTimeout(6000);
    await expect(page.locator('#version-chip')).toHaveAttribute('data-kind', 'quiet');
  });
});

test.describe('phone: a terminal made while its view is hidden', () => {
  test('opens at the end of its output, not at the top', async ({ page }) => {
    test.setTimeout(60_000);
    await page.setViewportSize(WIDTHS.phone);
    const data = one();
    data.extras.screens['one-session'] = Array.from({ length: 120 }, (_, i) => `line ${i + 1}`).join('\r\n');
    // Repos first: the dock is display: none until the Terminal view opens.
    await openPage(page, { fixture: data, view: 'board' });
    await showView(page, 'terminal');
    await expect(page.locator('.term .xterm-rows')).toContainText('line 120');
    const gap = await page.evaluate(() => {
      const v = document.querySelector<HTMLElement>('.term:not([hidden]) .xterm-viewport')!;
      return v.scrollHeight - v.clientHeight - v.scrollTop;
    });
    expect(gap, 'pixels the view stands above the end of the output').toBeLessThan(4);
  });
});

test.describe('terminal tabs', () => {
  /** Two terminals: the first is selected. */
  function two() {
    const data = one();
    const first = data.state.terminals[0]!;
    data.state.terminals.push({ ...first, id: 'second-session', label: 'checkout-copy', target: null });
    data.extras.screens['second-session'] = 'second\r\n';
    return data;
  }
  async function watchClosing(page: Page) {
    const closed: string[] = [];
    await page.route('**/api/actions/terminals.close', (route) => {
      closed.push(JSON.parse(route.request().postData() ?? '{}').id);
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, message: 'Done.' }) });
    });
    return closed;
  }

  test('the tablist holds only tabs, and axe has no exception for it', async ({ page }) => {
    await page.setViewportSize(WIDTHS.desktop);
    await openPage(page, { fixture: two() });
    const kinds = await page.evaluate(() => [...document.querySelectorAll('#console-tabs button, #console-tabs a, #console-tabs input')].map((el) => el.getAttribute('role') ?? el.tagName.toLowerCase()));
    expect(kinds).toEqual(['tab', 'tab']);
    expect(await axeProblems(page), axeReport(await axeProblems(page))).toEqual([]);
  });

  test('the mouse closes any tab from its ×, shown on the selected tab and on hover, without selecting it', async ({ page }) => {
    await page.setViewportSize(WIDTHS.desktop);
    await openPage(page, { fixture: two() });
    const closed = await watchClosing(page);
    const [selected, other] = [page.getByRole('tab', { name: /payments-idempotency/ }), page.getByRole('tab', { name: /checkout-copy/ })];
    const x = (tab: ReturnType<Page['getByRole']>) => tab.locator('.tab-x');
    await expect(x(selected)).toHaveCSS('opacity', '1');
    await expect(x(other)).toHaveCSS('opacity', '0');
    await other.hover();
    await expect(x(other)).toHaveCSS('opacity', '1');
    await x(other).click();
    await expect.poll(() => closed).toEqual(['second-session']);
    await expect(selected).toHaveAttribute('aria-selected', 'true');
    await expect(other).toHaveAttribute('aria-selected', 'false');
  });

  test('Delete and Backspace close the focused tab; the button beside the list shows on focus', async ({ page }) => {
    await page.setViewportSize(WIDTHS.desktop);
    await openPage(page, { fixture: two() });
    const closed = await watchClosing(page);
    await page.getByRole('tab', { name: /checkout-copy/ }).focus();
    await page.keyboard.press('Delete');
    await page.getByRole('tab', { name: /checkout-copy/ }).focus();
    await page.keyboard.press('Backspace');
    await expect.poll(() => closed).toEqual(['second-session', 'second-session']);
    const button = page.getByRole('button', { name: /^Close payments-idempotency/ });
    await button.focus();
    expect((await button.boundingBox())?.width ?? 0).toBeGreaterThan(8);
    await page.keyboard.press('Enter');
    await expect.poll(() => closed.length).toBe(3);
    expect(closed[2]).toBe('one-session');
  });
});

test.describe('For your information, in the Inbox: sessions kept by the cleanup', () => {
  test('are one line with a count, and behind it a list, one on a line each', async ({ page }) => {
    await page.setViewportSize(WIDTHS.desktop);
    const data = busy();
    const need = data.state.needsYou.find((n) => n.kind === 'cleanup-kept');
    if (need?.kind !== 'cleanup-kept') throw new Error('the fixture has no kept sessions');
    need.sessions.push({ id: 'c1c1c1c1', name: 'rebase-spike', reason: 'Unpushed commits' }, { id: 'c2c2c2c2', name: 'docs-trial', reason: 'Uncommitted changes' });
    await openPage(page, { fixture: data, view: 'inbox' });
    // A notice, not a blocker: under For your information, with no warn lamp, and not among what Needs you lists.
    await expect(page.locator('#needs-list .need[data-kind="cleanup-kept"]')).toHaveCount(0);
    const entry = page.locator('#notices-list .need[data-kind="cleanup-kept"]');
    await expect(entry).toHaveAttribute('data-tone', 'info');
    await expect(entry.locator('.lamp[data-activity="warn"]')).toHaveCount(0);
    await expect(entry.locator('strong')).toHaveText('3 stopped sessions kept by the cleanup');
    // The reasons are behind the line: shut, no session is listed; opened, each is.
    const list = entry.getByRole('list', { name: 'Sessions kept by the cleanup', includeHidden: true });
    await expect(list.getByRole('listitem')).toHaveCount(0);
    await entry.getByText('Why removing would lose work').click();
    await expect(list.getByRole('listitem')).toHaveCount(3);
    const tops = await list.getByRole('listitem').evaluateAll((items) => items.map((li) => Math.round(li.getBoundingClientRect().top)));
    expect(new Set(tops).size, `each on its own line: ${tops.join(', ')}`).toBe(3);
  });
});

test.describe('Needs you, in the Inbox: a Claude Code update changed something', () => {
  test('the checkup entry is drawn, with the failed surfaces', async ({ page }) => {
    await page.setViewportSize(WIDTHS.desktop);
    const data = busy();
    data.state.needsYou.push({ kind: 'checkup', version: '2.1.999', failed: ['Flags: --bg, --resume, --name, --model, --effort'], weight: 'blocking' });
    await openPage(page, { fixture: data, view: 'inbox' });
    const entry = page.locator('#needs-list .need[data-kind="checkup"]');
    await expect(entry).toHaveCount(1);
    await expect(entry).toContainText('Claude Code 2.1.999 changed something Bulbboard reads');
    await expect(entry).toContainText('Flags: --bg');
  });
});

// Health as the accepted mockups drew it (fixtures.ts healthCrowd), from 320 to 1440 px in both themes: every item a tile,
// the tiles line up in every grid of two columns or more and take their own height in one, Not connected before
// Connected with the one that failed leading it, Setup with only what is done, no tile at the top for a server, and
// Background sessions in Repos, not in Health. The page never scrolls sideways.
test.describe('Health laid out as tiles', () => {
  for (const width of [320, 390, 760, 1024, 1440]) {
    for (const scheme of ['dark', 'light'] as const) {
      test(`at ${width} px, ${scheme}`, async ({ page }) => {
        await page.setViewportSize({ width, height: 900 });
        await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
        await page.addInitScript(() => localStorage.setItem('bulbboard-health-groups', JSON.stringify({ 'not-connected': true, connected: true })));
        const data = healthCrowd();
        await openPage(page, { fixture: data, view: 'health' });
        const view = page.locator('#view-health');
        await expect(view.locator('#health-problems .tile')).toHaveCount(4);
        // The repo folder only informs: calm, unlit, with its word, and not among the three counted.
        await expect(view.locator('#health-lede')).toHaveText('3 things to look at.');
        await expect(view.locator('#health-problems .tile', { hasText: 'Repo folder' })).toHaveAttribute('data-weight', 'calm');
        await expect(view.locator('#health-problems .tile', { hasText: 'Repo folder' }).locator('.mark-word')).toHaveText(' worth a look');
        await expect(view.locator('#health-problems .tile').first().getByRole('button', { name: 'Add the reading to my status line' })).toBeVisible();
        expect(await tilesOutOfLine(page), 'tiles line up').toEqual([]);
        const columns = await view.locator('[data-group="connected"] .tiles').evaluate((g) => getComputedStyle(g).gridTemplateColumns.split(' ').length);
        expect(columns, 'three columns of 300 px or more where they fit, one on a phone').toBe(width <= 390 ? 1 : width >= 1440 ? 2 : columns);
        // Not connected first, the one that failed leading it with its own still lamp and one sentence, not Claude Code's error.
        await expect(view.locator('.tile-group h4')).toHaveText([/^Not connected\s+14$/, /^Connected\s+22$/]);
        const failed = view.locator('[data-group="not-connected"] .tiles.lead .tile');
        await expect(failed).toHaveCount(1);
        await expect(failed.locator('.lamp')).toHaveAttribute('data-state', 'failed');
        await expect(failed).toHaveText(/^plugin:code-host:code-host\s*failed\s*Claude Code could not connect to it\.$/);
        await expect(view).not.toContainText('made-up token');
        expect(await view.locator('#setup .tile .lamp').evaluateAll((lamps) => lamps.map((l) => (l as HTMLElement).dataset.state)), 'Setup: only what is done, lit gold').toEqual(['busy', 'busy', 'busy']);
        await expect(view.getByRole('heading', { name: 'Background sessions' })).toHaveCount(0);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways scroll').toBe(true);
        await checkRules(page, { state: 'health-crowd', view: 'health', width: width <= 390 ? 'phone' : width >= 1440 ? 'desktop' : 'tablet' });

        await openPage(page, { fixture: data, view: 'board' });
        const fleet = page.locator('#fleet-panel');
        await expect(fleet.getByRole('heading', { name: 'Background sessions' })).toBeVisible();
        await expect(fleet.getByRole('button', { name: 'Reload plugins' })).toBeVisible();
        await expect(fleet.locator('.tile')).toHaveCount(data.state.fleet.liveBackground);
        // The session that calls stands forward (the needs weight); the others are calm.
        await expect(fleet.locator('.tile[data-weight="needs"]')).toHaveText([/calling/]);
        expect(await tilesOutOfLine(page), 'the sessions’ tiles line up').toEqual([]);
      });
    }
  }
});

test.describe('Health: a Claude Code mod can switch off the worker guard (src/mods.ts)', () => {
  test('Health shows a tile of one sentence and a link, the mod and what to do as its tooltip; without a mod there is none', async ({ page }) => {
    await page.setViewportSize(WIDTHS.desktop);
    const data = busy();
    const text = 'A Claude Code mod is installed: tally, installed plugin tally@m (~/.claude/plugins/cache/m/tally/0.1.0). A worker could push, merge or open a pull request without asking.';
    data.state.checkup = { ...data.state.checkup!, mods: { mods: [{ name: 'tally', where: 'installed plugin tally@m (~/.claude/plugins/cache/m/tally/0.1.0)' }], managed: [], text, advice: MODS_ADVICE } };
    await openPage(page, { fixture: data, view: 'health' });
    // A tile with one sentence and a link to docs; the mod and what to do are its tooltip.
    const tile = page.locator('#health-problems .tile', { hasText: 'Worker guard: Claude Code mods' });
    await expect(tile).toBeVisible();
    await expect(tile).toContainText('A mod can switch off the worker guard.');
    await expect(tile.locator('[data-health-text]')).toHaveAttribute('title', `${text} ${MODS_ADVICE}`);
    await expect(tile.getByRole('link')).toHaveAttribute('href', /docs\/health\.md#mods$/);

    await openPage(page, { fixture: busy(), view: 'health' });
    await expect(page.locator('#health-problems .tile', { hasText: 'Worker guard' })).toHaveCount(0);
  });
});

// The Bulbboard Mac app runs and macOS denied its notifications (src/healthTile.ts, appNotificationsTile): Health says so once,
// with a button, and the Health lamp in the rail counts it. One width, both themes (Chromium keeps the dark one, WebKit the light one).
for (const scheme of ['light', 'dark'] as const) {
  test.describe(`Health: notifications of the Mac app denied, ${scheme}`, () => {
    test('shows the tile with its action, the Health lamp counts it, and the button runs the action; without it there is no tile', async ({ page }, info) => {
      await page.setViewportSize(WIDTHS.desktop);
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'no-preference' });
      // The tile is found by its action (the button's data-key, `health:<action>`), the words by the constants the server uses.
      const off = notificationsOff();
      const action = off.state.appNotifications!.action!.name;
      const hook = (p: Page) => p.locator('#health-problems .tile', { has: p.locator(`[data-key="health:${action}"]`) });
      const counted = async () => Number(((await page.locator('nav a[aria-label^="Health"]').first().getAttribute('aria-label')) ?? '').match(/(\d+) things?/)?.[1] ?? 0);

      await openPage(page, { fixture: typical(), view: 'health' });
      await expect(hook(page)).toHaveCount(0);
      const without = await counted();

      await openPage(page, { fixture: off, view: 'health' });
      const tile = hook(page);
      await expect(tile).toBeVisible();
      await expect(tile.locator('[data-health-text]')).toHaveAttribute('title', HELP_DECLINED.denied);
      expect(await counted(), 'the Health lamp in the rail counts the tile').toBe(without + 1);
      // The button runs the page action with no body; the server opens System Settings at its fixed address.
      const ran = page.waitForRequest((r) => new URL(r.url()).pathname === `/api/actions/${action}`);
      await tile.locator(`[data-key="health:${action}"]`).click();
      expect((await ran).postData() ?? '{}').toBe('{}');

      await checkRules(page, { state: 'notifications-off', view: 'health', width: 'desktop' });
      await checkScreenshot(page, info, `notifications-off-health-desktop-${scheme}`, keptScreenshot(info.project.name, 'notifications-off', 'desktop', scheme));
    });
  });
}

// headless WebKit spent 30-46% of a core on the status screen, because the covered page's own pulsing
// lamp (a call for you) kept running under it. While the screen shows, the page under it stands still.
test.describe('the status screen over the page', () => {
  test('the covered page holds still while the screen shows, and goes on when it closes', async ({ page }) => {
    await page.setViewportSize(WIDTHS.desktop);
    await openPage(page, { hello: 'ok', token: false, ready: false });
    await expect(page.getByRole('heading', { name: 'Open Bulbboard again' })).toBeVisible();
    /** The play state of every animation, split by whether it is the screen's own. */
    const animations = () =>
      page.evaluate(() => {
        const found = { under: [] as string[], screen: [] as string[] };
        for (const a of document.getAnimations()) {
          const target = (a.effect as KeyframeEffect).target as Element;
          (target.closest('dialog') ? found.screen : found.under).push(a.playState);
        }
        return found;
      });
    // An error is the screen whose board of lamps calls: rose, ringed and pulsing (the page's link screen is Quiet, still).
    await page.evaluate(() =>
      import(/* @vite-ignore */ String('/status.js')).then((m: { showStatus: (spec: object) => void }) => m.showStatus({ kind: 'error', title: 'Bulbboard cannot read its files', detail: 'Moved out of this Mac.' })),
    );
    await expect(page.getByRole('heading', { name: 'Bulbboard cannot read its files' })).toBeVisible();
    const shown = await animations();
    // Not vacuous: the page has a pulsing lamp under the screen, and the screen's own board runs.
    expect(shown.under.length, 'an animation under the screen').toBeGreaterThan(0);
    expect(shown.screen.length, "the screen's own animations").toBeGreaterThan(0);
    expect(
      shown.under.filter((s) => s !== 'paused'),
      'the covered page runs nothing',
    ).toEqual([]);
    expect(
      shown.screen.filter((s) => s !== 'running'),
      'the screen keeps moving',
    ).toEqual([]);
    // The screen goes, as it does at the page's first answer: the lamp pulses again, from where it stopped.
    await page.evaluate(() =>
      import(/* @vite-ignore */ String('/status.js')).then((m: { hideStatus: (kind: string) => void }) => {
        m.hideStatus('error');
        m.hideStatus('link');
        m.hideStatus('starting');
      }),
    );
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect.poll(async () => (await animations()).under.filter((s) => s === 'running').length).toBeGreaterThan(0);
  });
});
