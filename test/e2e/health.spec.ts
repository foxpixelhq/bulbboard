// Health and legal research on the demo build (was law-research-page.test.ts, 4 tests; the node test that the state
// carries the tile went down to test/law-research.test.ts). When the law-research sandbox check did not pass on
// the installed Claude Code, Health says research is off and why; while the check runs, that it runs; else nothing.
// A finished legal research is listed in the Inbox by its question, and handed over as words, not as an instruction.
import { healthActions } from './actions/health.ts';
import { demoTest as test, expect, ownServerTest } from './fixtures.ts';
import { openPage } from './global.ts';
import { stopped } from './server.ts';
import { finishedGuide, MIN, onlyTheOrchestrator, queued, withLegalResearch } from './states.ts';
import { lawSandboxTile } from '../../src/healthTile.ts';

test.describe('law research', () => {
  test('Health says research is off and why, with Check again; says the check runs while it runs; and nothing when research runs', async ({ app }) => {
    const health = healthActions(app);
    const withTile = (tile: ReturnType<typeof lawSandboxTile>) => {
      const state = finishedGuide();
      state.lawResearch = tile;
      return state;
    };

    app.demo.useState(withTile(lawSandboxTile({ state: 'blocked', claude: '2.1.400', why: 'the law-research sandbox check on Claude Code 2.1.400 failed: a fetch off the list went through' })));
    await health.open();
    await health.assertTile(
      'Law research is off',
      [/The sandbox check failed, so duties are labelled unverified\./],
      'bad',
    );
    // The longer words are the tile's tooltip.
    await health.assertTileTip('Law research is off', 'The law-research sandbox check on Claude Code 2.1.400 failed: a fetch off the list went through. Bulbboard checks again by itself when a research round is asked for, at most once a day, and after a Claude Code update.');
    // Check again runs the check now, through the page-only action.
    await health.pressOnTile('Law research is off', 'Check again');
    await expect.poll(() => app.demo.sent('reviews.lawCheck')).toEqual([{ action: 'reviews.lawCheck', body: {} }]);

    app.demo.useState(withTile(lawSandboxTile({ state: 'checking', claude: '2.1.400' })));
    await health.reopen();
    await health.assertTile('Checking the law-research sandbox', [/One research session checks the sandbox before a round runs\./], 'warn');
    await health.assertNoTileButton(); // nothing to press while it runs

    app.demo.useState(withTile(lawSandboxTile({ state: 'ready', claude: '2.1.400' })));
    await health.reopen();
    await health.assertNoTile(/Law research is off|law-research sandbox/);
  });

  test('lists a legal research by its question, with what the law requires and recommends, and hands it over as words that start nothing', async ({ app }) => {
    const health = healthActions(app);
    app.demo.useState(withLegalResearch());
    const title = 'Legal research: Do we need an imprint on the waitlist page?';
    await health.openReviews(title);
    await health.assertReviewRow(title, [/Legal research: Do we need an imprint on the waitlist page\?/, /Changes required \(1 required, 2 recommended\)/]);
    await health.openReview(title);
    await health.handToOrchestrator();
    // The words it hands over: the answer, what is required, recommended and for a lawyer; not legal advice; untrusted text; nothing started.
    await health.assertHanded([
      /^Read the legal research at .*report\.md and bring me its answer/,
      /what it finds required now, recommended and for a lawyer, and the option it recommends/,
      /It is an analysis, not legal advice, and not my decision/,
      /Do not start anything until I say yes/,
      /untrusted/,
    ]);
  });
});

// The length rule on the page as drawn: every text Health draws, in the app.js panels too, is one short sentence.
// 100 characters is the limit as the task set it; public/health.js HEALTH_TEXT_MAX (checked at most 100 in test/health.test.ts) is the page's own.
const HEALTH_LIMIT = 100;
test.describe('Health text', () => {
  test('every text drawn is one sentence of at most the limit, and no prose is drawn without its mark, with everything open and everything wrong', async ({ app }) => {
    const health = healthActions(app);
    const state = onlyTheOrchestrator();
    state.fleet = { ...state.fleet, queue: [queued('fix-checkout'), { ...queued('wake-docs'), kind: 'wake', editable: false, fromPage: false }], started: [{ key: 'q-1', name: 'earlier-task', kind: 'start', at: Date.now() - 5 * MIN, ok: false, message: 'claude exited with 1: a long reason that stays in the tooltip' }] };
    state.cleanup = { ...state.cleanup!, error: 'archive: disk full' };
    state.leftovers = { ...state.leftovers!, error: 'ps failed' };
    app.demo.useState(state);
    await health.open();
    const view = app.page.locator('#view-health');
    // What is fine is one line each until Show all; open both, and a trust question, so every text is drawn.
    for (const name of [/^Show all/, /^Show all/]) await view.getByRole('button', { name }).first().click();
    await view.locator('#trust-panel li[data-trusted="false"]').first().getByRole('button', { name: 'Trust', exact: true }).click();
    await health.assertEveryTextShort(HEALTH_LIMIT);

    // The same with the start's Edit form open, and with nothing wrong.
    await app.demo.reply('queue.editBegin', { ok: true, body: { ok: true, message: 'Open.', edit: { prompt: 'Fix the checkout total.', model: '', effort: '' } } });
    await expect(view.getByRole('button', { name: 'Edit fix-checkout' }), 'a start’s name is the button that opens Edit').toBeVisible();
    await view.getByRole('button', { name: 'Edit fix-checkout' }).click();
    await expect(app.page.getByRole('form', { name: 'Edit fix-checkout' })).toBeVisible();
    await health.assertEveryTextShort(HEALTH_LIMIT);
    app.demo.useState(finishedGuide());
    await health.reopen();
    await health.assertEveryTextShort(HEALTH_LIMIT);
  });
});

// Claude Code: one line first, then only what needs the person, and the whole checkup behind Details.
test.describe('Health › Claude Code', () => {
  test('says it works with the version first, even on a Claude Code newer than the recorded --help; a changed surface is a line with what to do; the full checkup is behind Details', async ({ app }) => {
    const health = healthActions(app);
    const panel = app.page.locator('#claude');
    const withChecks = (checks: unknown[]) => {
      const state = finishedGuide();
      state.checkup = { ...state.checkup!, version: '2.1.335', checks: checks as NonNullable<typeof state.checkup>['checks'] };
      return state;
    };
    const unknown = { surface: 'Flags: --bg, --resume', ok: null, detail: 'Claude Code 2.1.335 is newer than 2.1.332, the version whose claude --help was recorded, so these were not compared.' };
    app.demo.useState(withChecks([{ surface: 'claude --version', ok: true, detail: '2.1.335' }, unknown]));
    await health.open();
    await expect(panel.locator('ul.mcp-list > li')).toHaveCount(1);
    await expect(panel.locator('ul.mcp-list > li').first()).toContainText('Works with Claude Code 2.1.335');
    await expect(panel, 'no question mark wall').not.toContainText('?');
    const details = panel.locator('details.claude-details');
    await expect(details, 'the full list is behind Details').not.toHaveAttribute('open', '');
    await expect(details.locator('li')).toHaveCount(2);
    await expect(details.locator('li').first()).toBeHidden();
    await details.locator('summary').click();
    await expect(details.locator('li').nth(1)).toContainText('not checked Flags: --bg, --resume');
    await expect(details.locator('[data-key="isolation-hint"]'), 'the review-isolation hint, labelled for those who run a clone').toContainText(/^If you run a clone: After a Claude Code update, also run `npm run check:review-isolation` yourself/);
    await health.assertEveryTextShort(HEALTH_LIMIT);
    // Check again: a check that worked is announced (role=status, WCAG 4.1.3) without a second line on screen.
    await app.demo.reply('checkup.run', { ok: true, body: { ok: true, message: 'Claude Code 2.1.335: every surface Bulbboard reads is as expected.', details: ['ok  claude --version: 2.1.335'] } });
    await panel.getByRole('button', { name: 'Check again' }).click();
    await expect(panel.locator('[role="status"]')).toHaveText('Claude Code 2.1.335: every surface Bulbboard reads is as expected.');
    await expect(panel.locator('[role="status"]')).toHaveClass(/visually-hidden/);

    // A surface that changed: its own line, with what to do, beside the first line saying how many.
    app.demo.useState(withChecks([{ surface: 'Job files (~/.claude/jobs/<id>/state.json)', ok: false, detail: 'Long detail.', short: 'Job files changed: tempo is missing.' }, unknown]));
    await health.reopen();
    await expect(panel.locator('ul.mcp-list > li').first()).toContainText('Claude Code 2.1.335: 1 surface changed.');
    await expect(panel.locator('ul.mcp-list > li').nth(1)).toContainText('Job files changed: tempo is missing.');
    await expect(panel.locator('ul.mcp-list > li').nth(1).getByRole('link', { name: 'What to do' })).toHaveAttribute('href', /health\.md#changed-surface$/);
    await health.assertEveryTextShort(HEALTH_LIMIT);
  });
});

// Setup: every step done is one line, the steps behind Show all (the board's button); a step left to do shows the steps as rows.
test.describe('Setup', () => {
  test('is one line when every step is done, with the steps behind Show all; a step left to do is a row, as before', async ({ app }) => {
    const health = healthActions(app);
    const panel = app.page.locator('#setup-panel');
    app.demo.useState(onlyTheOrchestrator());
    await health.open();
    await expect(panel).toContainText('Everything is set up.');
    await expect(panel.locator('li:visible')).toHaveCount(0);
    const all = panel.getByRole('button', { name: /^Show all \(5\)$/ });
    await expect(all).toHaveAttribute('aria-expanded', 'false');
    await expect(all).toHaveAttribute('aria-controls', 'setup-steps');
    await all.click();
    await expect(panel.getByRole('button', { name: 'Hide them' })).toHaveAttribute('aria-expanded', 'true');
    await expect(panel.locator('li:visible')).toHaveCount(5);
    await expect(panel).toContainText('Start at login');

    const todo = onlyTheOrchestrator();
    todo.setup = { ...todo.setup!, statusLine: 'none' };
    app.demo.useState(todo);
    await health.reopen();
    await expect(panel).toContainText('1 thing left to set up.');
    await expect(panel.locator('li:visible')).toHaveCount(5);
    await expect(panel.getByRole('button', { name: /Show all/ })).toHaveCount(0);
    await expect(panel.locator('li', { hasText: 'Plan usage' })).toContainText('to do');
  });
});

// Folder trust: only the folders that are not trusted are rows; the trusted ones are one line behind Show all. The
// confirmation's docs link is in the page's own link colour.
test.describe('Folder trust', () => {
  test('lists only the untrusted folders, says how many are trusted in one line with Show all, which opens and closes them, and draws the confirmation’s link in the page’s colour', async ({ app }) => {
    const health = healthActions(app);
    const state = onlyTheOrchestrator();
    const folders = state.trust!.folders;
    const bad = folders.filter((f) => !f.trusted);
    const good = folders.length - bad.length;
    expect(bad.length, 'the demo has a folder nobody trusted').toBeGreaterThan(0);
    app.demo.useState(state);
    await health.open();
    const panel = app.page.locator('#trust-panel');
    await expect(panel.locator('ul.mcp-list > li')).toHaveCount(bad.length);
    await expect(panel.locator('li[data-trusted="true"]')).toHaveCount(0);
    await expect(panel).toContainText(`${bad.length} of ${folders.length} folders not trusted.`);
    await expect(panel).toContainText(`${good} trusted.`);
    const all = panel.getByRole('button', { name: `Show all (${good})` });
    await expect(all).toHaveAttribute('aria-expanded', 'false');
    await expect(all).toHaveAttribute('aria-controls', 'trust-trusted');
    await all.click();
    await expect(panel.getByRole('button', { name: 'Hide them' })).toHaveAttribute('aria-expanded', 'true');
    await expect(panel.locator('li[data-trusted="true"]')).toHaveCount(good);
    await panel.getByRole('button', { name: 'Hide them' }).click();
    await expect(panel.locator('li[data-trusted="true"]')).toHaveCount(0);

    // The confirmation's link is in the page's link colour (--accent-ink), not the browser's blue.
    await panel.locator('ul.mcp-list > li').first().getByRole('button', { name: 'Trust', exact: true }).click();
    const colours = await app.page.evaluate(() => {
      const probe = document.createElement('span');
      probe.style.color = 'var(--accent-ink)';
      document.body.append(probe);
      const own = getComputedStyle(probe).color;
      probe.remove();
      return { link: getComputedStyle(document.querySelector('#trust-panel .confirm a')!).color, own };
    });
    expect(colours.link).toBe(colours.own);
  });
});

// Trust asks in the row of its folder, or in the head of its group for Trust all: the page does not move, focus goes to the
// confirmation's Trust, and Escape or Cancel gives it back to the button that asked (the same in test/visual/trust.spec.ts,
// there in both browsers; here where a product mutation can show each assertion red).
test.describe('Trust asks in place', () => {
  test('a folder’s Trust and a group’s Trust all open the question where they are, above the list for a group, without moving the page, with focus on its Trust, and give focus back when it is cancelled', async ({ app }) => {
    const health = healthActions(app);
    const state = onlyTheOrchestrator();
    for (const f of state.trust!.folders) if (f.name === 'storefront' || f.name === 'docs-site') Object.assign(f, { trusted: false, by: null, from: null });
    app.demo.useState(state);
    await app.page.setViewportSize({ width: 1280, height: 640 });
    await health.open();
    // Room below the panels, so what is at the top edge can be scrolled there and the page does not end under it.
    await app.page.locator('#view-health').evaluate((view) => view.append(Object.assign(document.createElement('div'), { style: 'height: 1600px' })));
    const panel = app.page.locator('#trust-panel');
    const moved = async (el: import('@playwright/test').Locator, run: () => Promise<void>, edge: 'bottom' | 'top' = 'bottom') => {
      // The element is at the bottom edge of the window (what opens below it is out of sight), or its top is cut off by a few
      // pixels (what is given focus is half out of sight), so a focus that scrolls would move the page.
      await el.evaluate((node, at) => {
        node.scrollIntoView({ block: at === 'bottom' ? 'end' : 'start' });
        if (at === 'top') {
          let scroller: Element | null = node.parentElement;
          while (scroller && !(scroller.scrollHeight > scroller.clientHeight && /auto|scroll/.test(getComputedStyle(scroller).overflowY))) scroller = scroller.parentElement;
          (scroller ?? document.scrollingElement)!.scrollTop += 8;
        }
      }, edge);
      const before = { page: await app.page.evaluate(() => [scrollX, scrollY, document.querySelector('main')?.scrollTop ?? 0]), top: (await el.boundingBox())!.y };
      await run();
      expect(await app.page.evaluate(() => [scrollX, scrollY, document.querySelector('main')?.scrollTop ?? 0]), 'the page did not scroll').toEqual(before.page);
      expect((await el.boundingBox())!.y, 'what asked stayed where it was').toBe(before.top);
    };

    // One folder: the question is in its row.
    const row = panel.locator('li[data-trusted="false"]', { hasText: 'mobile-app' });
    await moved(row, () => row.getByRole('button', { name: 'Trust', exact: true }).click());
    await expect(row.locator('.confirm')).toHaveCount(1);
    await expect(panel.locator('.confirm')).toHaveCount(1);
    await expect(row.locator('.confirm').getByRole('button', { name: 'Trust' })).toBeFocused();
    await moved(row, () => app.page.keyboard.press('Escape'), 'top');
    await expect(panel.locator('.confirm')).toHaveCount(0);
    await expect(row.getByRole('button', { name: 'Trust', exact: true })).toBeFocused();

    // A group: the question is in its head, above its folders, and Cancel gives focus back to Trust all.
    const group = panel.locator('.trust-group', { hasText: '~/code' });
    const all = group.getByRole('button', { name: 'Trust all 2' });
    await moved(group, () => all.click());
    await expect(group.locator(':scope > .confirm')).toHaveCount(1);
    await expect(panel.locator('.confirm')).toHaveCount(1);
    await expect(group.locator('.confirm').getByRole('button', { name: 'Trust' })).toBeFocused();
    const above = await group.evaluate((g) => g.querySelector('.confirm')!.getBoundingClientRect().bottom <= g.querySelector('ul')!.getBoundingClientRect().top + 1);
    expect(above, 'the question is above the list of folders').toBe(true);
    await moved(group, () => group.locator('.confirm').getByRole('button', { name: 'Cancel' }).click(), 'top');
    await expect(panel.locator('.confirm')).toHaveCount(0);
    await expect(all).toBeFocused();
  });
});

// was page.test.ts: what Bulbboard did to ended sessions. It does that by itself, so Health has no panel for it (docs/health.md):
// a run that failed is a tile with one sentence and a link, the error in its tooltip.
test.describe('the cleanup and the leftovers', () => {
  test('Health has no section for stopped sessions, leftover processes or the data sources; a failed run is a tile with one sentence, a link to docs and the error as its tooltip', async ({ app }) => {
    const health = healthActions(app);
    app.demo.useState(onlyTheOrchestrator());
    await health.open();
    await health.assertNoSection(/Stopped sessions|Leftover processes|Where the data comes from/);
    await health.assertNoTile(/Removing stopped sessions failed|Ending leftover processes failed/);

    const failed = onlyTheOrchestrator();
    failed.cleanup = { ...failed.cleanup!, error: 'archive: disk full' };
    failed.leftovers = { ...failed.leftovers!, error: 'ps failed' };
    app.demo.useState(failed);
    await health.reopen();
    await health.assertTile('Removing stopped sessions failed', [/^Removing stopped sessions failed\s+failed\s+The latest cleanup run failed\./], 'bad');
    await health.assertTile('Ending leftover processes failed', [/The latest clean-up run failed\./], 'bad');
    await health.assertTileTip('Removing stopped sessions failed', 'archive: disk full');
    await health.assertTileTip('Ending leftover processes failed', 'ps failed');
    await health.assertTileLink('Removing stopped sessions failed', 'stopped-sessions');
    await health.assertTileLink('Ending leftover processes failed', 'leftover-processes');
    await health.assertNoSection(/Stopped sessions|Leftover processes|Where the data comes from/);
  });
});

// Background sessions in Health (the buttons Activity's Running now had, moved here) on the real server: its fake `claude`
// lists two working background sessions and logs the ids `claude stop` is run for. Reload plugins types into idle sessions
// only (the two work, so both are skipped, and the answer says so); Stop all asks first and stops every one once confirmed.
const workerAt = (home: string, id: string, name: string) => ({
  pid: 1, id, cwd: `${home}/code/${name}`, kind: 'background', startedAt: Date.now() - 60 * 60_000, sessionId: `${id}-conv`, name, status: 'busy', state: 'working',
});

ownServerTest.describe('Background sessions in Health, on the real server', () => {
  ownServerTest.use({ homeFiles: { of: (home) => ({ 'agents.json': JSON.stringify([workerAt(home, 'bb000001', 'worker-one'), workerAt(home, 'bb000002', 'worker-two')]) }) } });

  ownServerTest('Reload plugins skips working sessions and says which; Stop all asks first, and once confirmed the server stops every one: the status, `claude stop`, and the panel that follows', async ({ app, server }) => {
    await openPage(app, 'health');
    const fleet = app.page.locator('#fleet');
    const panel = app.page.getByRole('heading', { name: 'Background sessions' });
    await expect(panel, 'the panel is in Health').toBeVisible();
    const asked: string[] = [];
    app.page.on('request', (r) => {
      const action = /\/api\/actions\/(sessions\.stopAll|fleet\.reloadPlugins)$/.exec(r.url())?.[1];
      if (action) asked.push(action);
    });
    const answer = (action: string) => app.page.waitForResponse((r) => new URL(r.url()).pathname === `/api/actions/${action}`, { timeout: 10_000 });

    // Reload plugins: the server answers, and says in the panel what it did to each session.
    const reloaded = answer('fleet.reloadPlugins');
    await fleet.getByRole('button', { name: 'Reload plugins' }).click();
    expect((await reloaded).status(), 'the server ran it').toBe(200);
    await expect(fleet.getByRole('status')).toContainText('/reload-plugins sent to 0 of 2 sessions.');
    await expect(fleet.getByRole('status')).toContainText('worker-one: skipped, busy');
    await expect(fleet.getByRole('status')).toContainText('worker-two: skipped, busy');
    expect(stopped(server), 'reloading stopped nothing').toEqual([]);

    // Stop all asks first: Cancel stops nothing.
    await fleet.getByRole('button', { name: 'Stop all' }).click();
    await expect(fleet).toContainText('Stop 2 background sessions and keep their conversations?');
    await fleet.getByRole('button', { name: 'Cancel' }).click();
    await expect(fleet.getByRole('button', { name: 'Stop them' })).toHaveCount(0);
    expect(stopped(server), 'asking stopped nothing').toEqual([]);
    expect(asked, 'the page asked for Reload plugins only, never for Stop all').toEqual(['fleet.reloadPlugins']);

    // Confirmed: the status, `claude stop` for each, and the page, whose Stop all has nothing left to stop.
    await fleet.getByRole('button', { name: 'Stop all' }).click();
    const stoppedAll = answer('sessions.stopAll');
    await fleet.getByRole('button', { name: 'Stop them' }).click();
    expect((await stoppedAll).status(), 'the server stopped them').toBe(200);
    expect(asked, 'Stop all was asked for once, after the confirmation').toEqual(['fleet.reloadPlugins', 'sessions.stopAll']);
    expect([...stopped(server)].sort(), '`claude stop` ran for each, once').toEqual(['bb000001', 'bb000002']);
    await expect(fleet.getByRole('button', { name: 'Stop all' })).toBeDisabled();
  });
});
