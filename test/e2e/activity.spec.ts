// Activity on the demo build (from app-page.test.ts, 5 of its 11 tests): what its line counts, that it has no list of
// sessions (they are in Repos), how the plan usage meters read and the two token charts, from the state the test makes
// (states.ts). The queue of starts and the buttons for all sessions are in Health, and are run on a real server in
// health.spec.ts.
import { activityActions } from './actions/activity.ts';
import { assertEmptyView, assertNoEmptyView, openPage, reloadPage } from './global.ts';
import { demoTest as test, expect } from './fixtures.ts';
import { HOUR, MIN, machine, onlyTheOrchestrator, session, storefrontSessions } from './states.ts';
import type { SessionView } from '../../src/state.ts';

test.describe('Activity', () => {
  test('says how many live sessions work and how many wait on others, and nothing of the others when none do, and has no Running now, the sessions being in Repos', async ({ app }) => {
    const activity = activityActions(app);
    const note = { sessionId: 'x', what: 'review of #7', since: Date.now(), until: Date.now() + HOUR };
    app.demo.useState(machine([session('busy-one', { activity: 'busy' }), session('busy-two', { activity: 'busy' }), session('noted', { activity: 'busy', waitingOn: note }), session('idle-one'), session('idle-two'), session('gone', { live: false, activity: 'stopped' })]));
    await activity.open();
    await activity.assertLede(/^5 live sessions: 2 working, 1 waiting on others\. /);

    app.demo.useState(machine([session('busy-one', { activity: 'busy' }), session('idle-one')]));
    await activity.reopen();
    await activity.assertLede(/^2 live sessions: 1 working\. /);

    const withReview = machine([session('worker-one', { activity: 'busy' })]);
    withReview.reviewSessions = [session('review-seat', { activity: 'busy' })];
    app.demo.useState(withReview);
    await activity.reopen();
    await activity.assertLede(/^1 live session: 1 working\. /); // a review session is no worker
    await activity.assertNoRunningNow();
  });

  test('rounds the plan usage to a whole percent, marks it warm from 60 and bad from the pause line, keeps a meter over 100 inside its track, draws no pause line when pausing is off, keeps the card to the two meters, the toolbar’s 5h meter as a quiet dash between windows, and while new work is paused says so with Resume anyway, also for a plan with the weekly window alone; draws the tokens per day chart with Fable as its own family, every bar labelled, and no table under it', async ({ app }) => {
    // Three tests' journeys in one (merged within this spec): three tests' time.
    test.setTimeout(test.info().timeout * 3);
    const activity = activityActions(app);
    const limits = (five: number, seven: number, fiveLine: number, weekLine = fiveLine) => {
      const state = machine([]);
      state.limits = { ...state.limits, fiveHour: { usedPercent: five, resetsAt: Date.now() + HOUR }, sevenDay: { usedPercent: seven, resetsAt: Date.now() + 5 * HOUR }, pauseAt: { fiveHour: fiveLine, sevenDay: weekLine } } as typeof state.limits;
      return state;
    };
    // 59.6 reads 60% and is warm; the weekly usage sits exactly on the line the sessions pause at.
    app.demo.useState(limits(59.6, 80, 80));
    await activity.open();
    await activity.assertMeters([
      { tone: 'warm', value: '60%', width: '60%', line: true },
      { tone: 'bad', value: '80%', width: '80%', line: true },
    ]);
    // 59.4 is 59%, not yet warm.
    app.demo.useState(limits(59.4, 12, 80));
    await activity.reopen();
    await activity.assertMeters([
      { tone: 'ok', value: '59%', width: '59%', line: true },
      { tone: 'ok', value: '12%', width: '12%', line: true },
    ]);
    // Over 100 percent the fill stays in its track; with pausing off there is no line.
    app.demo.useState(limits(130, 40, 0));
    await activity.reopen();
    await activity.assertMeters([
      { tone: 'warm', value: '130%', width: '100%', line: false },
      { tone: 'ok', value: '40%', width: '40%', line: false },
    ]);
    // Each window has its own line: the weekly line off leaves the weekly meter without one, however full it is, and the 5-hour meter keeps its own.
    app.demo.useState(limits(90, 90, 80, 0));
    await activity.reopen();
    await activity.assertMeters([
      { tone: 'bad', value: '90%', width: '90%', line: true },
      { tone: 'warm', value: '90%', width: '90%', line: false },
    ]);
    await activity.assertDetailTones(['bad', 'warm']); // the list under them follows each window's own line too

    // The card is the two meters and no more; while new work is paused it says so with Resume anyway; between
    // windows the toolbar's 5h meter is a quiet dash.
    app.demo.useState(onlyTheOrchestrator());
    await activity.reopen();
    await activity.assertUsageCard(2);
    await activity.assertPausedLine(false); // no button and no paused line while nothing is paused

    const held = onlyTheOrchestrator();
    held.limits = { ...held.limits, pauseAt: { fiveHour: 90, sevenDay: 90 }, pause: { paused: true, window: 'fiveHour', usedPercent: 93, resetsAt: Date.now() + HOUR, resumed: false } };
    app.demo.useState(held);
    await activity.reopen();
    await activity.assertUsageCard(2);
    await activity.assertPausedLine(true);

    const between = onlyTheOrchestrator();
    between.limits = { ...between.limits, fiveHour: null };
    app.demo.useState(between);
    await activity.reopen();
    await activity.assertFiveHourDash();

    // An Ultra login has no 5-hour window at all: the weekly one alone, and it is what pauses new work.
    const ultra = onlyTheOrchestrator();
    ultra.limits = { ...ultra.limits, fiveHour: null, weeklyOnly: true, pauseAt: { fiveHour: 30, sevenDay: 30 }, pause: { paused: true, window: 'sevenDay', usedPercent: 31, resetsAt: Date.now() + 5 * HOUR, resumed: false } };
    app.demo.useState(ultra);
    await activity.reopen();
    await activity.assertWeeklyOnly();
    await activity.assertPausedLine(true);

    // No token counted yet (every day of the window with nothing in it): one empty panel, Tokens per day's empty view,
    // and no Tokens per repo until the first token.
    const none = onlyTheOrchestrator();
    none.tokens = none.tokens!.map((d) => ({ ...d, input: 0, output: 0, cacheRead: 0, replies: 0, byModel: {} }));
    // And nothing runs: the lede could count only zeros.
    for (const repo of none.repos) repo.sessions = repo.sessions.filter((s) => !s.live);
    none.outsideSessions = [];
    none.fleet = { ...none.fleet, liveBackground: 0 };
    app.demo.useState(none);
    await activity.reopen();
    await assertEmptyView(app.page.locator('#tokens'), 'activity');
    await expect(app.page.locator('#view-activity').getByRole('heading', { name: /Plan usage|Tokens per day|Tokens per repo/ })).toHaveText(['Plan usage', 'Tokens per day']);
    await expect(app.page.locator('#activity-lede'), 'no lede of zeros over the empty view').toBeHidden();

    // The tokens per day chart beside it: Fable as its own family, every bar labelled, nothing written under it, the day's numbers in a tooltip.
    const state = onlyTheOrchestrator();
    const last = state.tokens!.at(-1)!;
    last.byModel = { 'claude-opus-5-5': 400, 'claude-fable-5-2': 300 };
    last.input = 700;
    last.output = 0;
    // Tokens per repo, for the same days: the server's repos and the rest as Orchestrator, Reviews and Finished sessions.
    const [first, second] = state.repos;
    state.tokensByRepo = {
      repos: [
        { name: first!.name, path: first!.path, newTokens: 1_200_000 },
        { name: second!.name, path: second!.path, newTokens: 450_000 },
      ],
      outside: { orchestrator: 120_000, reviews: 18_000, finished: 12_000 },
    };
    app.demo.useState(state);
    await activity.reopen();
    await assertNoEmptyView(app.page.locator('#view-activity'));
    await expect(app.page.locator('#activity-lede'), 'the lede is back with the first token').toBeVisible();
    await activity.assertTokensChart(state.tokens!.length);
    await activity.assertTokensTooltip();
    await activity.assertTokensByRepo({ rows: [[first!.name, '1.2M'], [second!.name, '450k'], ['Orchestrator', '120k'], ['Reviews', '18k'], ['Finished sessions', '12k']], widths: [100, 37.5, 10, 1.5, 1], days: state.tokens!.length });
  });

  // was page.test.ts: the usage card and the tokens chart (above), the start queue (now in Health) and the session words (now in Repos).
  test('shows starts waiting for room with why, Edit and Cancel and the Mac, names them in Calls for you, and writes model and effort in the context column of Repos', async ({ app }) => {
    const activity = activityActions(app);
    const why = 'The Mac is busy: load 11.0 on 12 cores.';
    const state = onlyTheOrchestrator();
    const now = Date.now();
    state.fleet = {
      ...state.fleet,
      free: 0,
      machine: { allowed: 0, summary: 'load 11.0 on 12 cores, 40% of memory free', limitedBy: 'load 11.0 on 12 cores' },
      queue: [
        { key: 'q-0000000a', name: 'storefront-fix', cwd: state.repos[0]!.path, kind: 'start', queuedAt: now - 2 * MIN, fromPage: false, editable: true, editing: false, why },
        { key: 'q-0000000b', name: 'docs-pass', cwd: state.repos[0]!.path, kind: 'wake', queuedAt: now - MIN, fromPage: true, editable: false, editing: false, why },
      ],
      started: [{ key: 'q-00000009', name: 'earlier-task', kind: 'start', at: now - 5 * MIN, ok: true, message: 'Started earlier-task in the background.' }],
    };
    state.needsYou = [...state.needsYou, { kind: 'queued', names: ['storefront-fix', 'docs-pass'], why, weight: 'informational' as const }];
    app.demo.useState(state);
    await activity.open();
    await activity.assertLede(/background sessions in use\. No room for more now\. The Mac: load 11\.0 on 12 cores, 40% of memory free\.$/);
    await activity.openFleet();
    await activity.assertStartQueue({
      // One sentence and one visible action per row (Cancel); the reason is the sentence's tooltip, and the name of a start opens Edit.
      queue: [/^Waiting to start \(2\)/, /storefront-fix Start in \S+, queued 2 min ago by a session\. Cancel/, /docs-pass Wake in \S+, queued 1 min ago ?\. Cancel/],
      started: /earlier-task started 5 min ago ?\./, // the age is a <time>: a node of its own
      needs: /2 sessions wait to start storefront-fix, docs-pass\. The Mac is busy: load 11\.0 on 12 cores\. They start by themselves when there is room\. Show/,
    });

    // The reason is the sentence's tooltip, not a second sentence; the start's name opens Edit, a wake's name is no button; Cancel is the one visible button.
    const rows = app.page.locator('#start-queue .queue-list li');
    await expect(rows.nth(0).locator('[data-health-text]')).toHaveAttribute('title', why);
    await expect(rows.nth(1).locator('[data-health-text]')).toHaveAttribute('title', why);
    await expect(rows.nth(0).getByRole('button', { name: 'Edit storefront-fix' })).toHaveText('storefront-fix');
    await expect(rows.nth(1).getByRole('button')).toHaveText(['Cancel']);
    await expect(rows.nth(0).getByRole('button', { name: 'Edit', exact: true }), 'no separate Edit button').toHaveCount(0);
    await expect(app.page.locator('#fleet .queue-done')).toHaveAttribute('data-health-text', '');

    // A background session's tile says its model and how long it runs, each only when known, in one sentence; a model of
    // no family it knows is left out, and with nothing known there is no sentence at all.
    const tiles = [
      { name: 'bg-both', context: { model: 'claude-opus-5-5' }, startedAt: now - 3 * MIN, says: 'Opus, started 3 min ago.' },
      { name: 'bg-age', context: null, startedAt: now - 7 * MIN, says: 'Started 7 min ago.' },
      { name: 'bg-model', context: { model: 'claude-sonnet-5-5' }, startedAt: null, says: 'Sonnet.' },
      { name: 'bg-other', context: { model: 'fixture-model-1' }, startedAt: now - 4 * MIN, says: 'Started 4 min ago.' },
      { name: 'bg-none', context: null, startedAt: null, says: null },
    ];
    const withTiles = machine(tiles.map(({ name, context, startedAt }) => session(name, { kind: 'background', activity: 'busy', status: 'busy', context, startedAt } as Partial<SessionView>)));
    app.demo.useState(withTiles);
    await reloadPage(app);
    for (const { name, says } of tiles) {
      const sentence = app.page.locator('#fleet .tile', { hasText: name }).locator('p');
      if (says === null) await expect(sentence, `${name}: no sentence`).toHaveCount(0);
      else await expect(sentence, name).toHaveText(says);
    }
    await expect(app.page.locator('#fleet .tile', { hasText: 'bg-none' }), 'the tile itself is there').toHaveCount(1);

    app.demo.useState(storefrontSessions());
    await openPage(app, 'repos', { open: 'storefront' });
    await activity.assertContextColumn([
      { name: 'storefront-checkout', has: [/120k · Opus 5\.5 · xhigh effort/], hasNot: [/opus-5-5/] },
      { name: 'storefront-1', has: [/120k · Haiku 5\.5 · low effort/, /In another terminal/] },
    ]);
  });
});
