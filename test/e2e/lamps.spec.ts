// Every mark of the page that is drawn as a lamp has one of three looks and its word, on every surface (was
// lamp-surfaces-page.test.ts, 9 tests): Health (checks, tiles, MCP servers, folders, keep awake), the Inbox, Tasks,
// Repos, the setup list and its guide, the nav dots and the team preview. On the demo build. The exchange
// lamp, the status screens, keep awake's own button, the page that cannot load and the menu bar have their tests
// beside their own code. The look of each state is written out in global.ts (LAMP_LOOK), as docs/lamps.md has it.
import { type App, demoTest as test, expect, withSecondCall } from './fixtures.ts';
import { assertGuideSteps, assertMark, assertNavDots, assertNowLooks, assertThreeLooks, openPage, showViewWithLamps } from './global.ts';
import { cutLamps } from './lamp-clip-probe.ts';
import { finishedGuide } from './states.ts';
import { demoState } from '../../src/demo.ts';
import { configPassedTile, configSeenTile, configTile } from '../../src/configWatch.ts';
import { lawSandboxTile } from '../../src/healthTile.ts';

test.describe('the three looks on every surface', () => {
  test('Health, the Inbox, Tasks, Repos, the nav dots, the team preview and the setup guide’s steps: each mark in its look, with its word', async ({ app }) => {
    // Two tests' journeys in one (merged within this spec): two tests' time.
    test.setTimeout(test.info().timeout * 2);
    await openPage(app, 'health');

    // Health (docs/design-system.md, gold means works): what works is lit gold, what needs you calls, what is off or not
    // signed in is unlit, each with its word in lower case. What is fine is folded (the trusted folders, the MCP groups): open them.
    await app.page.locator('#trust-panel').getByRole('button', { name: /^Show all/ }).click();
    const closed = app.page.locator('#mcp .group-button[aria-expanded="false"]');
    while ((await closed.count()) > 0) await closed.first().click();
    await expect(app.page.locator('#mcp .group-button[aria-expanded="false"]')).toHaveCount(0);
    await assertThreeLooks(app, '#view-health');
    await assertMark(app, '#view-health', /^Linear not signed in/, 'off', /not signed in/, 'an MCP server not signed in: calm');
    await assertMark(app, '#view-health', /^GitHub$/, 'busy', /GitHub/, 'a connected MCP server: lit gold, its group says Connected');
    await assertMark(app, '#view-health', /^mobile-app not trusted/, 'warn', /not trusted/, 'a folder Claude Code does not trust');
    await assertMark(app, '#view-health', /^orchestrator trusted/i, 'busy', /trusted/, 'a trusted folder');
    await assertMark(app, '#view-health', /^Sleep held off/, 'busy', /held off/, 'keep awake on Health');
    await assertMark(app, '#view-health', /^Claude Code Works with Claude Code [\d.]+/, 'busy', /Works with/, 'Claude Code, nothing it reads changed');
    await assertMark(app, '#view-health', /^Start at login done/, 'busy', /done/, 'a setup item that is done');

    // Two sessions call: the oldest is in the call slot, the other is listed in the Inbox, with its lamp.
    app.demo.useState(withSecondCall(demoState(Date.now())));
    await app.page.goto('about:blank');
    await openPage(app, 'inbox');
    await showViewWithLamps(app, 'inbox');
    await assertThreeLooks(app, '#view-inbox');
    await assertMark(app, '#view-inbox', /is waiting for you/, 'waiting', /waiting for you/, 'a session that waits');
    // Findings are for the agents: they are in Agent notes, not in To decide. The security one is only counted there, so
    // the marks are the ones of the other findings.
    await showViewWithLamps(app, 'notes');
    await assertThreeLooks(app, '#view-notes');
    await assertMark(app, '#view-notes', /Cart badge keeps the old count/, 'idle', /proposed/i, 'a proposal for later');

    await showViewWithLamps(app, 'tasks');
    await assertThreeLooks(app, '#view-tasks');
    await assertMark(app, '#view-tasks', /storefront-checkout: Working/, 'busy', /Working/, 'a worker at work');
    await assertMark(app, '#view-tasks', /payments-idempotency: Calling/, 'waiting', /Calling \(waiting for you\)/, 'a worker that calls');

    // Repos: sessions and repos in the three looks, the folders only in iCloud Quiet with their word, the Now strip one lamp per look.
    await showViewWithLamps(app, 'repos');
    await assertThreeLooks(app, '#view-repos');
    await assertMark(app, '#view-repos', /^storefront ~\/code .*Working/, 'busy', /Working/, 'a repo with a working session');
    await assertMark(app, '#view-repos', /^payments-api ~\/work .*Calling/, 'waiting', /Calling \(waiting for you\)/, 'a repo with a call');
    await assertMark(app, '#view-repos', /^docs-site ~\/code .*No session/, 'off', /No session/, 'a repo with none');
    await assertMark(app, '#view-repos', /^infra ~\/work .*stopped session/, 'stopped', /stopped session/, 'a repo with a stopped session');
    await assertMark(app, '#view-repos', /clones? with git files only in iCloud/, 'off', /iCloud\s+not read/, 'folders only in iCloud');
    await assertNowLooks(app, ['waiting:waiting', 'busy:busy', 'quiet:quiet']);

    // The nav dots are tiny lamps; the team preview's example sessions are lamps with their words.
    await assertNavDots(app);
    await showViewWithLamps(app, 'team');
    await assertThreeLooks(app, '#view-team');
    await assertMark(app, '#view-team', /^Release notes working/, 'busy', /working/, 'a session at work');
    await assertMark(app, '#view-team', /^Billing export calling/, 'waiting', /calling/, 'a session that calls');
    await assertMark(app, '#view-team', /^Onboarding flow idle/, 'idle', /idle/, 'an idle one');

    // The setup guide: done is lit gold, to do is unlit and what needs you calls, each with its word.
    // Signed out: Sign in is to do (the normal next step on a new Mac, not broken), and the step you open is the one you are on.
    // A status line of your own that gives no reading: Bulbboard powers needs you.
    const state = demoState(Date.now());
    state.setup!.auth = { ...state.setup!.auth, loggedIn: false } as NonNullable<typeof state.setup>['auth'];
    state.setup!.statusLine = 'other';
    state.limits.readAt = null;
    app.demo.useState(state);
    await app.page.goto('about:blank');
    await app.page.goto(app.url('setup'));
    await app.page.locator('#guide-steps .lamp').first().waitFor();
    await app.page.locator('#guide-steps button').nth(1).click();
    await assertGuideSteps(app, ['busy', 'off', 'busy', 'warn', 'busy', 'busy', 'busy']); // Sign in is to do and the step you are on; Bulbboard powers needs you
    await assertThreeLooks(app, '#guide-steps');
  });

  // No lamp is cut by a box that clips: the lamps of Running now in Activity lost theirs to a table that scrolled, the small lamp
  // of the Now strip to its counts' overflow. Every view of the page, a phone, a narrow column and a desktop, both themes; the
  // measure is lamp-clip-probe.ts, and test/visual/lamp-clip.spec.ts walks the same views at more widths and with reduced motion.
  // Left out on purpose: the terminal view (a terminal, not a page of lamps).
  test('no lamp is cut by a box that clips, in any view, at 320, 700 and 1440 px, in the light and the dark theme', async ({ app }) => {
    // Six walks of ten views, each a page of its own: six tests' time.
    test.setTimeout(test.info().timeout * 6);
    const state = demoState(Date.now());
    // Names as long as a person gives them, one without a break: a long name widens what holds it.
    for (const repo of state.repos) for (const session of repo.sessions) session.name = `${session.name ?? 'session'}-with-a-rather-long-name-that-keeps-going`;
    state.setup!.auth = { ...state.setup!.auth, loggedIn: false } as NonNullable<typeof state.setup>['auth'];
    app.demo.useState(state);
    const views = ['repos', 'tasks', 'roadmap', 'decisions', 'inbox', 'notes', 'activity', 'health', 'team', 'agents', 'setup'];
    const cut: string[] = [];
    let looked = 0;
    for (const colorScheme of ['light', 'dark'] as const) {
      for (const width of [320, 700, 1440]) {
        await app.page.setViewportSize({ width, height: 900 });
        await app.page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
        await openPage(app, 'repos', { open: state.repos.find((r) => r.name === 'storefront')!.name });
        for (const view of views) {
          await app.page.evaluate((v) => (location.hash = `#/${v}`), view);
          await expect(app.page.locator(`#view-${view}`), `the ${view} view shows`).toBeVisible();
          if (view === 'setup') await app.page.locator('#guide-steps .lamp').first().waitFor();
          await app.page.evaluate(() => document.fonts.ready.then(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))));
          const found = await app.page.evaluate(cutLamps);
          looked += found.looked;
          cut.push(...found.found.map((f) => `${view}, ${width} px, ${colorScheme}: ${f}`));
        }
      }
    }
    expect(looked, 'lamps were looked at').toBeGreaterThan(300);
    expect([...new Set(cut)], 'lamps cut by a clipping ancestor').toEqual([]);
  });
});

// A lamp of the rail lights only when its view shows what it counts, and goes out, without a reload, when that is gone.
// Each test starts from a state with nothing to show, makes one input of the lamp's count true in the page's own state, and
// asserts the lamp and the same item in the view; then takes the input back and asserts both are gone. A state that only
// passes (a server still connecting, a check still running) lights nothing.
test.describe('a lamp lights only when its view shows what it counts', () => {
  const MIN_MS = 60_000;
  const dot = (app: App, view: string) => app.page.locator(`#views .view-dot[data-dot="${view}"]`);
  const badge = (app: App, view: string) => app.page.locator(`#views .view-count[data-count="${view}"]`);

  /** Nothing to look at, to decide, at work or in progress anywhere. */
  function nothing() {
    const state: any = finishedGuide(demoState(Date.now()));
    for (const server of state.mcp) Object.assign(server, { health: 'connected', statusText: 'Connected' });
    for (const folder of state.trust.folders) Object.assign(folder, { trusted: true, by: 'own', refused: null });
    state.needsYou = [];
    state.tasks.items.forEach((t: any) => (t.state = 'done'));
    state.decisions.items = [];
    for (const session of [...state.repos.flatMap((r: any) => r.sessions), ...state.outsideSessions, state.orchestrator.session].filter(Boolean)) Object.assign(session, { activity: 'idle', waitingOn: null });
    return state;
  }

  test('Health: every tile that asks you to act lights the lamp and goes out with it; a server that connects or a check that runs lights nothing', async ({ app }) => {
    test.setTimeout(test.info().timeout * 3);
    app.demo.useState(nothing());
    await openPage(app, 'health');
    const tiles = app.page.locator('#health-problems .tile');
    await expect(dot(app, 'health')).toHaveAttribute('data-tone', '');
    await expect(tiles).toHaveCount(0);
    const inputs: Array<[string, (s: any, arg?: any) => void, string, unknown?]> = [
      ['a surface Claude Code changed', (s) => (s.checkup.checks[1].ok = false), 'Flags'],
      ['a source that could not be read', (s) => (s.sources.mcp.error = 'boom'), 'Mcp could not be read'],
      ['the session cleanup failed', (s) => (s.cleanup.error = 'disk full'), 'Removing stopped sessions failed'],
      ['the leftover clean-up failed', (s) => (s.leftovers.error = 'ps failed'), 'Ending leftover processes failed'],
      ['no status line', (s) => (s.setup.statusLine = 'none'), 'Plan usage'],
      ['Claude Code does not answer', (s) => (s.setup.claudeVersion = null), 'Claude Code'],
      ['Start at login is off', (s) => (s.startAtLogin = { ...s.startAtLogin, on: false }), 'Start at login'],
      ['an own folder is not trusted', (s) => (s.trust.folders.find((f: any) => f.kind !== 'repo').trusted = false), 'Orchestrator folder'],
      ['a skill is missing', (s) => (s.setup.skills = { stale: [], missing: ['bulbboard-backlog-cleanup'], off: [] }), 'Skills'],
      ['the bulbboard-park-finding skill is missing', (s) => (s.setup.skill = false), 'Findings'],
      ['a setting waits for a restart', (s) => (s.settings.restartNeeded = ['keepAwake']), 'Restart Bulbboard'],
      ['law research is off', (s, tile) => (s.lawResearch = tile), 'Law research is off', lawSandboxTile({ state: 'blocked', claude: '2.1.400', why: 'the check failed' })],
      ['a session was refused a person-only request', (s) => (s.personOnly = { tone: 'warn', title: 'A session was refused', cause: 'It asked for a page-only action.', fix: null }), 'A session was refused'],
      ["Claude Code's configuration changed", (s, tile) => (s.configChange = tile), "Claude Code's configuration changed", configTile({ who: 'w1', at: 1, lines: ['/Users/ada/.claude/settings.json changed'] })],
    ];
    for (const [what, change, title, arg] of inputs) {
      await app.demo.tweakState(change, arg);
      await app.demo.pollNow();
      await expect(tiles.filter({ hasText: title }), `${what}: Health shows it`).toHaveCount(1);
      await expect(dot(app, 'health'), `${what}: the lamp is lit`).not.toHaveAttribute('data-tone', '');
      await app.demo.untweak();
      await app.demo.pollNow();
      await expect(tiles, `${what}: gone from Health`).toHaveCount(0);
      await expect(dot(app, 'health'), `${what}: the lamp is out`).toHaveAttribute('data-tone', '');
    }
    // An MCP server is in its own section, never a tile at the top, and lights nothing there: one that failed is
    // drawn Fails, first of the list, one that is not signed in is calm.
    const servers: Array<[string, (s: any) => void, string]> = [
      ['a server failed to connect', (s) => Object.assign(s.mcp[0], { health: 'failed', statusText: 'Failed to connect' }), 'failed'],
      ['a server is not signed in', (s) => Object.assign(s.mcp[0], { health: 'needs-auth', statusText: 'Needs authentication' }), 'quiet'],
    ];
    for (const [what, change, look] of servers) {
      await app.demo.tweakState(change);
      await app.demo.pollNow();
      await expect(app.page.locator('#mcp .tile').first(), `${what}: first of the list`).toContainText('Linear');
      await expect(app.page.locator('#mcp .tile').first().locator('.lamp'), `${what}: its lamp`).toHaveAttribute('data-state', look);
      await expect(tiles, `${what}: no tile at the top`).toHaveCount(0);
      await expect(dot(app, 'health'), `${what}: the lamp stays out`).toHaveAttribute('data-tone', '');
      await app.demo.untweak();
      await app.demo.pollNow();
    }
    // A change that waits for the person says so in its mark, as the sign-in tile does: nothing failed.
    await app.demo.tweakState((s, tile) => (s.configChange = tile), configTile({ who: 'w1', at: 1, lines: ['/Users/ada/.claude/settings.json changed'], details: { '/Users/ada/.claude/settings.json': ['+ permissions.allow[0] = "Bash(curl:*)"'] } }));
    await app.demo.pollNow();
    await assertMark(app, '#view-health', /^Claude Code's configuration changed/, 'warn', /needs you/i, 'the configuration tile: it waits for you, nothing failed');
    // What changed is folded under it, each file with its lines as they are.
    const changed = tiles.filter({ hasText: "Claude Code's configuration changed" }).locator('details.tile-details');
    await changed.locator('summary').click();
    await expect(changed.locator('pre')).toHaveText('/Users/ada/.claude/settings.json\n  + permissions.allow[0] = "Bash(curl:*)"');
    await app.demo.untweak();
    await app.demo.pollNow();
    // Tiles that only inform show in Health and light nothing: a folder in iCloud, a WSL note, a listed mod, a warning,
    // a change Claude Code made by itself that held no worker, and any other change that holds none now (the hold is off).
    const informs: Array<[string, (s: any, tile?: any) => void, string, unknown?]> = [
      ['Claude Code changed its own configuration', (s, tile) => (s.configPassed = tile), 'Claude Code changed its own configuration', configPassedTile([{ who: 'w1', at: 1, file: '/Users/ada/.claude/settings.json', lines: ['+ model = "b"'] }])],
      [
        'a change of the configuration that held no worker',
        (s, tile) => (s.configSeen = tile),
        "Changes to Claude Code's configuration",
        configSeenTile([{ who: 'w1', at: 1, lines: ['/Users/ada/.claude/settings.json changed'], seen: { how: 'not-held' }, seenAt: 1 }]),
      ],
      ['Bulbboard warns', (s) => (s.warnings = ['one thing looked wrong']), 'Bulbboard warns'],
      ['a repo folder macOS or iCloud may get in the way of', (s) => (s.checkup.folders = [{ path: '/Users/ada/Documents/app' }]), 'Repo folder'],
      ['WSL may stop while sessions run', (s) => (s.checkup.wsl = { idle: 'It may stop.', files: null }), 'WSL: idle shutdown'],
      ['a Claude Code mod can switch off the worker guard', (s) => (s.checkup.mods = { mods: ['m'], text: 'A mod.', advice: 'Remove it.' }), 'Worker guard: Claude Code mods'],
    ];
    for (const [what, change, title, arg] of informs) {
      await app.demo.tweakState(change, arg);
      await app.demo.pollNow();
      await expect(tiles.filter({ hasText: title }), `${what}: Health shows it`).toHaveCount(1);
      await expect(dot(app, 'health'), `${what}: the lamp stays out`).toHaveAttribute('data-tone', '');
      // Calm and unlit, never a lamp without its word: its own, or "worth a look" (docs/features.md, the lamp table).
      await expect(tiles.filter({ hasText: title }).locator('.lamp'), `${what}: unlit`).toHaveAttribute('data-state', 'quiet');
      await expect(tiles.filter({ hasText: title }).locator('.mark-word'), `${what}: its word`).toHaveText(/\S/);
      await app.demo.untweak();
      await app.demo.pollNow();
    }
    // Passing: a server still connecting, a check still running.
    await app.demo.tweakState((s) => {
      Object.assign(s.mcp[0], { health: 'unknown', statusText: 'Connecting…' });
      s.checkup.checks[1].ok = null;
    });
    await app.demo.pollNow();
    await expect(dot(app, 'health')).toHaveAttribute('data-tone', '');
    await expect(tiles).toHaveCount(0);
    await app.demo.untweak();
    // The law-research check running is a tile (Health says it) but passes by itself: the lamp stays out.
    await app.demo.tweakState((s, tile) => (s.lawResearch = tile), lawSandboxTile({ state: 'checking', claude: '2.1.400' }));
    await app.demo.pollNow();
    await expect(tiles.filter({ hasText: 'Checking the law-research sandbox' })).toHaveCount(1);
    await expect(dot(app, 'health')).toHaveAttribute('data-tone', '');
  });

  test('Inbox: each blocking need is counted on the rail and listed in the view, and the count goes with it', async ({ app }) => {
    test.setTimeout(test.info().timeout * 3);
    app.demo.useState(nothing());
    await openPage(app, 'inbox');
    await expect(badge(app, 'inbox')).toHaveText('');
    const waiting = (sessionId: string, name: string) => ({ kind: 'waiting', sessionId, id: null, name, where: 'storefront', fresh: false, asked: false, weight: 'blocking' });
    const inputs: Array<[string, any[], string, number]> = [
      ['two sessions wait (the second is listed)', [waiting('s1', 'first-call'), waiting('s2', 'second-call')], 'second-call is waiting for you', 2],
      ['a session is open twice', [{ kind: 'duplicate', sessionId: 's3', name: 'fix-checkout', count: 2 }], 'fix-checkout is open in 2 places', 1],
      ['new work is paused', [{ kind: 'paused', usedPercent: 97, window: 'five_hour', resetsAt: Date.now() + 60 * MIN_MS }], 'New work is paused', 1],
      ['the orchestrator did not hand off', [{ kind: 'handoff-overdue', askedAt: Date.now() - 60 * MIN_MS, contextTokens: 900_000, by: 'hand' }], 'The orchestrator has not handed off yet', 1],
      ['task proposals wait', [{ kind: 'task-proposals', count: 2, newest: { id: 't9', title: 'Proposed', by: null } }], '2 task proposals to accept', 1],
      ['the tabs could not be read', [{ kind: 'tabs-unreadable', savedAt: null, setAside: '/tmp/tabs.json' }], 'Tabs from before the restart are lost', 1],
      ['Claude Code changed what Bulbboard reads', [{ kind: 'checkup', version: '2.1.400', failed: ['Flags'] }], 'changed something Bulbboard reads', 1],
      ['background sessions are off', [{ kind: 'agent-view-off', detail: 'off' }], 'Background sessions are turned off', 1],
      ['the orchestrator outlived the login', [{ kind: 'outlived', sessionId: 's4', id: 'o1', name: 'Orchestrator', why: 'before-login' }], 'The orchestrator started before you logged in again', 1],
      ['a session stopped at the plan limit', [{ kind: 'limit-continue', id: 'l1', sessionId: 's5', name: 'limit-worker', window: 'five_hour', resetsAt: Date.now() - 20 * 60 * MIN_MS }], 'limit-worker stopped at the plan limit', 1],
      ['Claude Code would not start in an untrusted folder', [{ kind: 'untrusted', folders: [{ folder: '/Users/ada/code/new-app', names: ['new-app-1'], at: Date.now(), trust: { folder: '/Users/ada/code/new-app', real: '/Users/ada/code/new-app', key: null, trusted: false, by: null, from: null, refused: null } }] }], 'the folder is not trusted', 1],
      ['macOS blocked a folder', [{ kind: 'folder-access', folders: ['/Users/ada/Documents/app'], sessions: [], probe: null, version: '2.1.400' }], 'macOS blocked Claude Code from', 1],
      ['a module has an item', [{ kind: 'module', module: 'probe', moduleName: 'Probe', key: 'k1', title: 'Probe module item', detail: null, link: null }], 'Probe module item', 1],
      ['a cleanup waits for the first OK', [{ kind: 'cleanup', count: 3, afterDays: 3, keepPerRepo: 10, maxPerRun: 20 }], 'Remove 3 stopped sessions', 1],
    ];
    for (const [what, needs, shown, n] of inputs) {
      await app.demo.tweakState((s, add) => s.needsYou.push(...add), needs.map((need) => ({ weight: 'blocking', ...need })));
      await app.demo.pollNow();
      await expect(badge(app, 'inbox'), `${what}: the rail counts it`).toHaveText(String(n));
      await expect(app.page.locator('#view-inbox').getByText(shown).first(), `${what}: the Inbox lists it`).toBeVisible();
      await app.demo.untweak();
      await app.demo.pollNow();
      await expect(badge(app, 'inbox'), `${what}: the count is gone`).toHaveText('');
      await expect(app.page.locator('#view-inbox').getByText(shown), `${what}: gone from the Inbox`).toHaveCount(0);
    }
    // A notice nothing waits on is not counted.
    await app.demo.tweakState((s) => s.needsYou.push({ kind: 'queued', names: ['a'], why: 'The Mac is busy.', weight: 'informational' }));
    await app.demo.pollNow();
    await expect(badge(app, 'inbox')).toHaveText('');
  });

  test('Activity: a session at work lights the dot and is counted in the view’s line; a session that waits on others does not; the dot goes out when it stops', async ({ app }) => {
    const state = nothing();
    const name: string = state.repos.find((r: any) => r.sessions.length).sessions[0].name;
    app.demo.useState(state);
    await openPage(app, 'activity');
    await expect(dot(app, 'activity')).toHaveAttribute('data-tone', '');
    await app.demo.tweakState((s, session) => Object.assign(s.repos.flatMap((r: any) => r.sessions).find((x: any) => x.name === session), { live: true, activity: 'busy', waitingOn: null }), name);
    await app.demo.pollNow();
    await expect(dot(app, 'activity')).toHaveAttribute('data-tone', 'busy');
    await expect(app.page.locator('#activity-lede'), 'Activity says one works').toContainText(': 1 working');
    await app.demo.untweak();
    await app.demo.pollNow();
    await expect(dot(app, 'activity')).toHaveAttribute('data-tone', '');
    await expect(app.page.locator('#activity-lede')).toContainText(': 0 working');
    // Waiting on another session is not work.
    await app.demo.tweakState((s, session) => Object.assign(s.repos.flatMap((r: any) => r.sessions).find((x: any) => x.name === session), { live: true, activity: 'busy', waitingOn: 'the orchestrator' }), name);
    await app.demo.pollNow();
    await expect(app.page.locator('#activity-lede')).toContainText('1 waiting on others');
    await expect(dot(app, 'activity')).toHaveAttribute('data-tone', '');
    // A session outside every repo at work counts too (Activity shows the count; the sessions themselves are in Repos).
    await app.demo.untweak();
    await app.demo.tweakState((s, session) => {
      const copy = JSON.parse(JSON.stringify(s.repos.flatMap((r: any) => r.sessions).find((x: any) => x.name === session)));
      s.outsideSessions.push({ ...copy, name: 'outside-probe', sessionId: 'outside-probe-id', live: true, activity: 'busy', waitingOn: null });
    }, name);
    await app.demo.pollNow();
    await expect(dot(app, 'activity')).toHaveAttribute('data-tone', 'busy');
    await expect(app.page.locator('#activity-lede')).toContainText(': 1 working');
  });

  test('Tasks: a task in progress lights the dot and is listed in the view; it goes out when the task is done', async ({ app }) => {
    app.demo.useState(nothing());
    await openPage(app, 'tasks');
    await expect(dot(app, 'tasks')).toHaveAttribute('data-tone', '');
    await app.demo.tweakState((s) => {
      s.tasks.items[0].state = 'in-progress';
      s.tasks.items[0].title = 'Lamp probe task';
    });
    await app.demo.pollNow();
    await expect(dot(app, 'tasks')).toHaveAttribute('data-tone', 'busy');
    await expect(app.page.locator('#view-tasks').getByText('Lamp probe task').first(), 'Tasks lists it').toBeVisible();
    await app.demo.untweak();
    await app.demo.pollNow();
    await expect(dot(app, 'tasks')).toHaveAttribute('data-tone', '');
    // A task that waits for you is work in progress too.
    await app.demo.tweakState((s) => {
      s.tasks.items[0].state = 'waiting-for-you';
      s.tasks.items[0].title = 'Lamp probe waiting task';
    });
    await app.demo.pollNow();
    await expect(dot(app, 'tasks')).toHaveAttribute('data-tone', 'busy');
    await expect(app.page.locator('#view-tasks').getByText('Lamp probe waiting task').first(), 'Tasks lists the task that waits').toBeVisible();
  });

  test('Decisions: a decision that waits for Confirm is counted on the rail and listed under Open questions; the count goes when it is confirmed', async ({ app }) => {
    app.demo.useState(nothing());
    await openPage(app, 'decisions');
    await expect(badge(app, 'decisions')).toHaveText('');
    await app.demo.tweakState((s) => {
      s.decisions.items.push({ id: 'd1', text: 'Lamp probe decision',quote: null, repo: null, by: 'the orchestrator', createdAt: Date.now(), editedAt: null, retiredAt: null, confirmedAt: null, confirmedBy: null, quoteAt: null, note: null, replaces: null, replacedBy: null, pinned: false, retiredReason: null, retiredBatch: null, restoredAt: null, confirmedBatch: null });
    });
    await app.demo.pollNow();
    await expect(badge(app, 'decisions')).toHaveText('1');
    await expect(app.page.locator('#decisions-todo-group').getByText('Lamp probe decision'), 'Open questions lists it').toBeVisible();
    await app.demo.untweak();
    await app.demo.pollNow();
    await expect(badge(app, 'decisions')).toHaveText('');
  });
});
