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
    // A check that runs passes by itself: a calm, unlit tile, not counted (rose only where you must act).
    await health.assertTile('Checking the law-research sandbox', [/One research session checks the sandbox before a round runs\./], 'off');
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
    state.mcp = [...(state.mcp ?? []), { name: 'claude.ai Gmail', target: 't', transport: 'http', origin: 'claude.ai', health: 'failed', statusText: '✗ Failed to connect — HTTP 400: a raw error the page does not show', npmPackage: null }];
    app.demo.useState(state);
    await health.open();
    const view = app.page.locator('#view-health');
    // What is fine is folded until opened: the trusted folders, both MCP groups, and a trust question, so every text is drawn.
    await view.getByRole('button', { name: /^Show all/ }).click();
    const closed = view.locator('#mcp .group-button[aria-expanded="false"]');
    while ((await closed.count()) > 0) await closed.first().click();
    await view.locator('#trust-panel .tile[data-tone="warn"]').first().getByRole('button', { name: 'Trust', exact: true }).click();
    await health.assertEveryTextShort(HEALTH_LIMIT);
    await expect(view, 'Claude Code’s raw error is not on the page').not.toContainText('HTTP 400');

    // The starts queued for room, now in Repos' Background sessions, keep the same rule, with the start's Edit form open too.
    await openPage(app, 'repos');
    const fleet = app.page.locator('#fleet-panel');
    await expect(fleet.getByRole('button', { name: 'Edit fix-checkout' }), 'a start’s name is the button that opens Edit').toBeVisible();
    await health.assertEveryTextShort(HEALTH_LIMIT, '#fleet-panel');
    await app.demo.reply('queue.editBegin', { ok: true, body: { ok: true, message: 'Open.', edit: { prompt: 'Fix the checkout total.', model: '', effort: '' } } });
    await fleet.getByRole('button', { name: 'Edit fix-checkout' }).click();
    await expect(app.page.getByRole('form', { name: 'Edit fix-checkout' })).toBeVisible();
    await health.assertEveryTextShort(HEALTH_LIMIT, '#fleet-panel');

    // Nothing running and nothing waiting: Repos has no Background sessions section, never buttons alone.
    const quiet = onlyTheOrchestrator();
    for (const repo of quiet.repos) repo.sessions = repo.sessions.filter((s) => s.kind !== 'background');
    quiet.outsideSessions = quiet.outsideSessions.filter((s) => s.kind !== 'background');
    quiet.fleet = { ...quiet.fleet, queue: [], started: [] };
    app.demo.useState(quiet);
    await health.reopen();
    await expect(app.page.locator('#view-repos .lines-head'), 'Repos is drawn').toBeVisible();
    await expect(fleet).toBeHidden();
    await expect(app.page.getByRole('button', { name: 'Reload plugins' })).toHaveCount(0);

    // Health with nothing wrong.
    app.demo.useState(finishedGuide());
    await health.open();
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
    const claude = panel.locator('.tile');
    await expect(claude).toHaveCount(1);
    await expect(claude).toContainText('Works with Claude Code 2.1.335');
    await expect(claude.locator('.lamp'), 'it works: lit gold').toHaveAttribute('data-state', 'busy');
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

    // A surface that changed: the tile says how many and fails; the surface is a tile at the top with what to do, once.
    const surface = 'Job files (~/.claude/jobs/<id>/state.json)';
    app.demo.useState(withChecks([{ surface, ok: false, detail: 'Long detail.', short: 'Job files changed: tempo is missing.' }, unknown]));
    await health.reopen();
    await expect(claude).toContainText('Claude Code 2.1.335: 1 surface changed.');
    await expect(claude.locator('.lamp')).toHaveAttribute('data-state', 'failed');
    // Named without its path; the surface with its path is the tooltip.
    await health.assertTile('Job files', [/^Job files\s*failed\s*Job files changed: tempo is missing\./], 'bad');
    await health.assertTileTip('Job files', `${surface}: Long detail.`);
    await health.assertTileLink('Job files', 'changed-surface');
    await expect(app.page.locator('#health-problems'), 'no path on the page').not.toContainText('~/');
    await expect(panel, 'not repeated below').not.toContainText('tempo is missing');
    await health.assertEveryTextShort(HEALTH_LIMIT);
  });
});

// MCP servers: a short list is plain tiles, the one that failed first, every connected server lit gold in sight; over 12
// (docs/design-system.md, the tile) two collapsible groups, Not connected first (the one that failed leading it) and
// Connected, each with its count, open or closed as the person left them, after a reload too. Not signed in is calm: no
// tile at the top, no count, and no line says it does not work. A failed tile's name is --ink, only its word is rose.
test.describe('MCP servers', () => {
  test('a short list is plain tiles; over 12 they are two groups with their counts, Not connected open while one failed and Connected closed until opened, remembered after a reload; not signed in counts nowhere', async ({ app }) => {
    const health = healthActions(app);
    const server = (name: string, health: 'connected' | 'needs-auth' | 'failed', statusText: string) => ({ name, target: 't', transport: 'http' as const, origin: 'claude.ai' as const, health, statusText, npmPackage: null });
    const calm = finishedGuide();
    calm.mcp = [server('claude.ai Slack', 'connected', '✓ Connected'), server('claude.ai Gmail', 'connected', '✓ Connected')];
    app.demo.useState(calm);
    await health.open();
    const lede = await app.page.locator('#health-lede').textContent();
    const mcp = app.page.locator('#mcp');

    // Five: no groups; the one that failed first, then the rest, the connected ones lit gold; the lede says each state.
    const short = finishedGuide();
    short.mcp = [...calm.mcp, server('claude.ai Asana', 'needs-auth', '! Needs authentication'), server('claude.ai Linear', 'needs-auth', '! Needs authentication'), server('plugin:github:github', 'failed', '✗ Failed to connect — HTTP 400: bad request')];
    app.demo.useState(short);
    await health.reopen();
    await expect(mcp.locator('.section-lede')).toHaveText('5 servers: 2 connected, 1 failed and 2 not signed in.');
    await expect(mcp.locator('.group-button'), 'no groups under 13 servers').toHaveCount(0);
    await expect(mcp.locator('.tile')).toHaveText([/^plugin:github:github\s*failed/, /^Asana\s*not signed in$/, /^Linear\s*not signed in$/, /^Gmail$/, /^Slack$/]);
    expect(await mcp.locator('.tile .lamp').evaluateAll((l) => l.map((e) => (e as HTMLElement).dataset.state))).toEqual(['failed', 'quiet', 'quiet', 'busy', 'busy']);
    // The failed tile's name in --ink, its word in rose (docs/design-system.md, Tile).
    const colours = await mcp.locator('.tiles.lead .tile strong').evaluate((name) => {
      const probe = (token: string) => { const s = document.createElement('span'); s.style.color = `var(${token})`; document.body.append(s); const c = getComputedStyle(s).color; s.remove(); return c; };
      return { name: getComputedStyle(name).color, word: getComputedStyle(name.querySelector('.mark-word')!).color, ink: probe('--ink'), bad: probe('--bad-ink') };
    });
    expect([colours.name, colours.word]).toEqual([colours.ink, colours.bad]);
    // Only not signed in: nothing fails, and the lede does not say anything does not work.
    const onlySignIn = finishedGuide();
    onlySignIn.mcp = [...calm.mcp, server('claude.ai Asana', 'needs-auth', '! Needs authentication')];
    app.demo.useState(onlySignIn);
    await health.reopen();
    await expect(mcp.locator('.section-lede')).toHaveText('3 servers: 2 connected and 1 not signed in.');
    await expect(app.page.locator('#health-lede')).toHaveText(lede!);

    // Fourteen: two groups.
    const state = finishedGuide();
    const more = Array.from({ length: 9 }, (_, i) => server(`claude.ai Tool ${i + 1}`, 'connected', '✓ Connected'));
    state.mcp = [...short.mcp, ...more];
    app.demo.useState(state);
    await health.reopen();
    await expect(mcp.locator('.section-lede')).toHaveText('14 servers: 11 connected, 1 failed and 2 not signed in.');
    const heads = mcp.locator('.group-button');
    await expect(heads).toHaveText([/^Not connected\s+3$/, /^Connected\s+11$/]);
    await expect(heads.nth(0), 'open: one failed').toHaveAttribute('aria-expanded', 'true');
    await expect(heads.nth(1), 'closed: all calm').toHaveAttribute('aria-expanded', 'false');
    await expect(mcp.locator('.group-summary')).toHaveText('2 not signed in and 1 failed; sign in from Claude Code when you need one.');
    await expect(mcp.locator('.group-summary .lamp')).toHaveAttribute('data-state', 'failed');
    const failed = mcp.locator('.tiles.lead .tile');
    await expect(failed).toHaveText(/^plugin:github:github\s*failed\s*Claude Code could not connect to it\.$/);
    await expect(failed.locator('.lamp')).toHaveAttribute('data-state', 'failed');
    const asana = mcp.locator('.tile', { hasText: 'Asana' });
    await expect(asana).toContainText('not signed in');
    await expect(asana.locator('.lamp'), 'not signed in is calm: unlit').toHaveAttribute('data-state', 'quiet');
    // No server is a tile at the top, and none is counted there.
    await health.assertNoTile(/Asana|Linear|github/);
    await expect(app.page.locator('#health-lede')).toHaveText(lede!);
    await expect(mcp, 'Claude Code’s raw error is not on the page').not.toContainText('HTTP 400');

    // Connected opened: its servers are lit gold, focus stays on its button, and it stays open after a reload.
    await heads.nth(1).click();
    await expect(heads.nth(1)).toHaveAttribute('aria-expanded', 'true');
    await expect(heads.nth(1)).toBeFocused();
    expect(new Set(await mcp.locator('[data-group="connected"] .tile .lamp').evaluateAll((l) => l.map((e) => (e as HTMLElement).dataset.state)))).toEqual(new Set(['busy']));
    await heads.nth(0).click();
    await health.reopen();
    await expect(heads.nth(0), 'closed as left, though one failed').toHaveAttribute('aria-expanded', 'false');
    await expect(mcp.locator('[data-group="not-connected"] .group-body')).toBeHidden();
    await expect(mcp.locator('.group-summary'), 'a closed group still says what it holds').toBeVisible();
    await expect(heads.nth(1), 'open as left').toHaveAttribute('aria-expanded', 'true');
  });
});

// Setup: the section shows what is done, lit gold; what is left is a tile at the top, once, counted there, and where a
// Bulbboard power makes it its button makes the change (the setup guide's item, setup.apply), as the power's switch does.
const PLAN_USAGE = { id: 'statusline', step: 'connect', label: 'Plan usage and the pause', why: 'Shows how much of your plan is used.', detail: 'Set the status line to Bulbboard’s.', unavailable: null, canApply: true, canUndo: false, undoDetail: '' };
test.describe('Setup', () => {
  test.use({ demoReplies: { 'setup.plan': { ok: true, body: { ok: true, message: 'Planned.', items: [PLAN_USAGE] } } } });

  test('shows what is done as gold tiles; what is left is a tile at the top, counted there and not below, whose button makes it', async ({ app }) => {
    const health = healthActions(app);
    const panel = app.page.locator('#setup-panel');
    const lede = app.page.locator('#health-lede');
    app.demo.useState(onlyTheOrchestrator());
    await health.open();
    await expect(panel).toContainText('Everything is set up.');
    await expect(panel.locator('.tile')).toHaveCount(5);
    expect(await panel.locator('.tile .lamp').evaluateAll((l) => l.map((e) => (e as HTMLElement).dataset.state)), 'what is done is lit gold').toEqual(['busy', 'busy', 'busy', 'busy', 'busy']);
    await expect(panel.locator('.tile', { hasText: 'Start at login' })).toContainText('done');
    await health.assertNoTile('Plan usage');
    const before = Number(/^(\d+)/.exec((await lede.textContent()) ?? '')?.[1] ?? 0);

    const todo = onlyTheOrchestrator();
    todo.setup = { ...todo.setup!, statusLine: 'none' };
    app.demo.useState(todo);
    await health.reopen();
    await expect(panel).toContainText('4 of 5 done; the other 1 is at the top.');
    await expect(panel.locator('.tile')).toHaveCount(4);
    await expect(panel.locator('.tile', { hasText: 'Plan usage' }), 'not repeated below').toHaveCount(0);
    await health.assertTile('Plan usage', [/needs you/, /No status line/], 'warn');
    await expect(lede).toHaveText(new RegExp(`^${before + 1} things? to look at\\.$`));
    await health.pressOnTile('Plan usage', 'Set up plan usage');
    await expect.poll(() => app.demo.sent('setup.apply')).toEqual([{ action: 'setup.apply', body: { id: 'statusline', detail: PLAN_USAGE.detail } }]);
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
    // Bulbboard's own folders that are not trusted are tiles at the top, once, not in this section.
    const own = bad.filter((f) => f.kind !== 'repo');
    app.demo.useState(state);
    await health.open();
    const panel = app.page.locator('#trust-panel');
    const untrusted = panel.locator('.tile[data-tone="warn"], .tile[data-tone="bad"]');
    const trustedTiles = panel.locator('.tile[data-tone="ok"]');
    await expect(untrusted).toHaveCount(bad.length - own.length);
    await expect(trustedTiles).toHaveCount(0);
    await expect(panel).toContainText(`${bad.length} of ${folders.length} folders not trusted.`);
    await expect(panel).toContainText(`${good} trusted.`);
    await expect(panel, 'a folder by its name, never its path').not.toContainText('~/');
    const all = panel.getByRole('button', { name: `Show all (${good})` });
    await expect(all).toHaveAttribute('aria-expanded', 'false');
    await expect(all).toHaveAttribute('aria-controls', 'trust-trusted');
    await all.click();
    await expect(panel.getByRole('button', { name: 'Hide them' })).toHaveAttribute('aria-expanded', 'true');
    await expect(trustedTiles).toHaveCount(good);
    expect(await trustedTiles.locator('.lamp').evaluateAll((l) => [...new Set(l.map((e) => (e as HTMLElement).dataset.state))]), 'a trusted folder works: lit gold').toEqual(['busy']);
    await panel.getByRole('button', { name: 'Hide them' }).click();
    await expect(trustedTiles).toHaveCount(0);

    // The confirmation's link is in the page's link colour (--accent-ink), not the browser's blue.
    await untrusted.first().getByRole('button', { name: 'Trust', exact: true }).click();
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

    // One folder: the question is in its tile.
    const row = panel.locator('.tile[data-tone="warn"]', { hasText: 'mobile-app' });
    await moved(row, () => row.getByRole('button', { name: 'Trust', exact: true }).click());
    await expect(row.locator('.confirm')).toHaveCount(1);
    await expect(panel.locator('.confirm')).toHaveCount(1);
    await expect(row.locator('.confirm').getByRole('button', { name: 'Trust' })).toBeFocused();
    await moved(row, () => app.page.keyboard.press('Escape'), 'top');
    await expect(panel.locator('.confirm')).toHaveCount(0);
    await expect(row.getByRole('button', { name: 'Trust', exact: true })).toBeFocused();

    // A group: the question is in its head, above its folders, and Cancel gives focus back to Trust all.
    const group = panel.locator('.trust-group', { has: app.page.locator('h4', { hasText: /^code$/ }) });
    const all = group.getByRole('button', { name: 'Trust all 2' });
    await moved(group, () => all.click());
    await expect(group.locator(':scope > .confirm')).toHaveCount(1);
    await expect(panel.locator('.confirm')).toHaveCount(1);
    await expect(group.locator('.confirm').getByRole('button', { name: 'Trust' })).toBeFocused();
    const above = await group.evaluate((g) => g.querySelector('.confirm')!.getBoundingClientRect().bottom <= g.querySelector('.tiles')!.getBoundingClientRect().top + 1);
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
    await health.assertNoTile(/Removing stopped sessions failed|Ending leftover processes failed|Pruning the session archive failed/);

    const failed = onlyTheOrchestrator();
    failed.cleanup = { ...failed.cleanup!, error: 'archive: disk full', archive: { pending: null, failed: true } };
    failed.leftovers = { ...failed.leftovers!, error: 'ps failed' };
    app.demo.useState(failed);
    await health.reopen();
    await health.assertTile('Removing stopped sessions failed', [/^Removing stopped sessions failed\s+failed\s+The latest cleanup run failed\./], 'bad');
    await health.assertTile('Ending leftover processes failed', [/The latest clean-up run failed\./], 'bad');
    await health.assertTile('Pruning the session archive failed', [/It can grow past its limits; server\.log says why\./], 'bad');
    await health.assertTileLink('Pruning the session archive failed', 'stopped-sessions');
    await health.assertTileTip('Removing stopped sessions failed', 'archive: disk full');
    await health.assertTileTip('Ending leftover processes failed', 'ps failed');
    await health.assertTileLink('Removing stopped sessions failed', 'stopped-sessions');
    await health.assertTileLink('Ending leftover processes failed', 'leftover-processes');
    await health.assertNoSection(/Stopped sessions|Leftover processes|Where the data comes from/);
  });
});

// Background sessions in Repos, beside the sessions they act on (they were in Health before the redesign; the product owner asked
// for the two buttons), on the real server: its fake `claude` lists two working background sessions and logs the ids
// `claude stop` is run for. Reload plugins types into idle sessions only (the two work, so both are skipped, and the answer
// says so); Stop all asks first and stops every one once confirmed. With none running the section is not there.
const workerAt = (home: string, id: string, name: string) => ({
  pid: 1, id, cwd: `${home}/code/${name}`, kind: 'background', startedAt: Date.now() - 60 * 60_000, sessionId: `${id}-conv`, name, status: 'busy', state: 'working',
});

ownServerTest.describe('Background sessions in Repos, on the real server', () => {
  ownServerTest.use({ homeFiles: { of: (home) => ({ 'agents.json': JSON.stringify([workerAt(home, 'bb000001', 'worker-one'), workerAt(home, 'bb000002', 'worker-two')]) }) } });

  ownServerTest('Reload plugins skips working sessions and says which; Stop all asks first, and once confirmed the server stops every one: the status, `claude stop`, and the section that follows', async ({ app, server }) => {
    await openPage(app, 'health');
    await expect(app.page.locator('#health-problems'), 'Health is drawn').toBeAttached();
    await expect(app.page.locator('#view-health').getByRole('heading', { name: 'Background sessions' }), 'no longer in Health').toHaveCount(0);
    await openPage(app, 'repos');
    const fleet = app.page.locator('#fleet');
    const panel = app.page.locator('#view-repos').getByRole('heading', { name: 'Background sessions' });
    await expect(panel, 'the section is in Repos').toBeVisible();
    // Each session that runs is a tile, lit gold while it works, beside the two buttons.
    await expect(fleet.locator('.tile')).toHaveText([/^worker-one\s*working/, /^worker-two\s*working/]);
    expect(await fleet.locator('.tile .lamp').evaluateAll((l) => l.map((e) => (e as HTMLElement).dataset.state))).toEqual(['busy', 'busy']);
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
    await expect(fleet.locator('.tile'), 'no session runs').toHaveCount(0);
  });
});
