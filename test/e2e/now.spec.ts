// The Now strip on top of every section, on the demo build (was now-page.test.ts, 11 tests): what enters it (the
// oldest call in full, "+N more" to the Inbox, the orchestrator's line, one count per look) and what never does
// (findings, merges, reviews, finished work, an action's result); a fixed height whatever it holds; a polite live
// region that says only a new call; the call's pulse; and the compact card that sticks on a phone.
import { demoTest as test, expect } from './fixtures.ts';
import {
  assertCall, assertCallFailure, assertCallSays, assertLegend, assertNoWaitingPill, assertNowCountsSay, assertOnlyWorkersCounted, assertOrchestratorLine, assertOrchestratorPlace, assertTabTitle, assertNoCall, assertNowCounts, assertNowFits, assertNowIsLiveRegion, assertNowLandmark, assertNowLeavesOut, assertNowShown, assertNowStickyCard,
  assertPulseIsOpacity, assertSaid, measureNow, nowText, openPage, pressCallButton, pressMoreCalls, reloadPage, runningPulses, showView,
} from './global.ts';
import { HOUR, MIN, calm, call, extra, named, onlyTheOrchestrator, onlyTheOrchestratorWaits, queued, threeCalls, workers } from './states.ts';
import type { App } from './fixtures.ts';
import type { DemoState } from '../../src/demo.ts';

/** Opens Repos, the strip's first section, and waits for its list. */
const OPEN_REPOS = async (app: App) => {
  await openPage(app, 'repos');
  await expect(app.page.locator('#repo-list > li').first()).toBeVisible();
};

/** A failure as long as real ones are: it needs two lines in the call's width. */
const LONG_FAIL = 'Could not open the terminal: Terminal.app did not answer within 20 s (osascript exited with 1: execution error: Not authorized to send Apple events to Terminal. (-1743))';

test.describe('the Now strip', () => {
  test('is a landmark on every section with the oldest call in full, its Answer and the rest as one link to the Inbox; an action’s result stays out; a failed Answer’s error wraps whole', async ({ app }) => {
    app.demo.useState(threeCalls());
    await OPEN_REPOS(app);
    await assertNowLandmark(app);
    for (const view of ['tasks', 'inbox', 'activity', 'health']) {
      await showView(app, view);
      await assertNowShown(app);
    }

    await assertCall(app, {
      title: 'payments-idempotency asks for your permission', // the oldest of the three
      when: 'Calls for you waiting 10 min',
      meta: 'payments-api · Task t5: Idempotency keys for refunds',
      more: '+2 more · a dialog, a question', // the rest by kind, oldest first
      answer: 'Answer payments-idempotency in its terminal',
    });

    // The call's lamp pulses, and stops when the page is hidden or the person prefers less motion; only its opacity moves.
    await expect.poll(() => runningPulses(app), 'the call pulses').toBe(1);
    await assertPulseIsOpacity(app);
    await app.page.evaluate(() => (document.documentElement.dataset.calm = ''));
    await expect.poll(() => runningPulses(app), 'calm: the page is hidden or nobody looks').toBe(0);
    await app.page.evaluate(() => delete document.documentElement.dataset.calm);
    await app.page.emulateMedia({ reducedMotion: 'reduce' });
    await expect.poll(() => runningPulses(app), 'less motion').toBe(0);
    await app.page.emulateMedia({ reducedMotion: 'no-preference' });

    // Answer opens the call's terminal; its result never enters the strip, and the strip stands as high as before.
    const before = { text: await nowText(app), height: (await measureNow(app)).strip };
    await pressCallButton(app, 'Answer payments-idempotency in its terminal');
    await expect.poll(() => app.demo.sent('terminals.open')).toEqual([{ action: 'terminals.open', body: { kind: 'attach', id: '714ff638' } }]);
    await app.demo.pollNow();
    expect(await nowText(app), 'the strip says what it said').toBe(before.text);
    expect((await measureNow(app)).strip).toBe(before.height);

    // A failed Answer keeps the call's repo and task beside its error, which wraps to whole lines.
    await app.demo.failNext('terminals.open', LONG_FAIL);
    await pressCallButton(app, 'Answer payments-idempotency in its terminal');
    await assertCallFailure(app, LONG_FAIL, 'payments-api · Task t5: Idempotency keys for refunds');

    await pressMoreCalls(app);
    await expect(app.page).toHaveURL(/#\/inbox$/);
    await expect(app.page.locator('#view-inbox')).toBeVisible();
  });

  test('counts one look each (calling, working, quiet) with the quiet one’s words, stopped sessions only when nothing else is, and keeps out what is not a call for you', async ({ app }) => {
    const withQueue = threeCalls();
    withQueue.fleet.queue = [queued('queued-1')];
    app.demo.useState(withQueue);
    await OPEN_REPOS(app);
    await assertNowCounts(app, [
      { lamp: 'waiting', text: '3 calling (waiting for you)' },
      { lamp: 'busy', text: '1 working' },
      { lamp: 'quiet', text: '2 quiet · 1 on hold · 1 queued' },
    ]);
    // The legend draws each look with the lamp itself, and says what it means in plain words.
    await assertLegend(
      app,
      [
        'Working: lit, steady; a session that runs now, or something that works',
        'Calling: waiting for you; a ring around it, pulsing, the only one that moves',
        'Failed: a disc cut by a bar, still; broken until it is fixed',
        'Quiet: unlit; a word beside it says why (idle, on hold, plan limit, stopped, no session)',
      ],
      ['busy', 'waiting', 'failed', 'quiet'],
    );

    const stopped = calm();
    for (const s of workers(stopped)) Object.assign(s, { live: false, status: 'done', state: 'done', activity: 'stopped', waitingOn: null });
    app.demo.useState(stopped);
    await reloadPage(app);
    await assertNowCounts(app, [{ lamp: 'quiet', text: `${workers(stopped).length} quiet · ${workers(stopped).length} stopped` }]);

    // Every Calls for you entry of the demo but the calls stays (findings, merge, guardrails, reviews, MCP); a fresh session waits for its first task.
    const others = calm();
    const fresh = named(others, 'design-tokens');
    Object.assign(fresh, { status: 'idle', state: 'blocked', activity: 'waiting', fresh: true });
    others.needsYou.unshift({ kind: 'waiting', sessionId: fresh.sessionId, id: fresh.id, name: fresh.name!, where: 'design-system', fresh: true, asked: false, weight: 'informational' });
    others.needsYou.push({ kind: 'paused', usedPercent: 92, window: 'fiveHour', resetsAt: Date.now() + 60 * MIN, weight: 'blocking' });
    app.demo.useState(others);
    await reloadPage(app);
    await assertNoCall(app);
    await assertNowLeavesOut(app, /finding|merge|review|guardrail|paused|MCP|done today|Released/i);
    await showView(app, 'inbox');
    await expect(app.page.locator('#inbox-list button, #needs-list > li').first(), 'the page has other things for you').toBeAttached();
  });

  // The server leaves a worker that ended its turn with a question or a wait out of Calls for you while the orchestrator
  // answers it (src/workerAsks.ts); only what the orchestrator passes on (ask-person) is a call, with its question.
  test('a worker that waits on the orchestrator is no call and says so; the question the orchestrator passes on is a call, with the question', async ({ app }) => {
    const state = calm();
    const asks = named(state, 'design-tokens');
    Object.assign(asks, { status: 'idle', state: 'blocked', activity: 'waiting', asked: true, askedTo: 'orchestrator', fresh: false, waitingOn: null });
    app.demo.useState(state);
    await OPEN_REPOS(app);
    await assertNoCall(app);
    await expect(app.page.locator('#repo-list').getByText('Waiting on the orchestrator').first()).toBeVisible();

    Object.assign(asks, { askedTo: 'person', passedQuestion: 'Push the tokens branch?' });
    state.needsYou.unshift({ kind: 'waiting', sessionId: asks.sessionId, id: asks.id, name: asks.name!, where: 'design-system', fresh: false, asked: true, question: 'Push the tokens branch?', weight: 'blocking' });
    app.demo.useState(state);
    await reloadPage(app);
    await expect(app.page.locator('.now-call-title')).toHaveText('design-tokens asked you a question');
    await expect(app.page.locator('#now-call')).toContainText('The orchestrator asks: Push the tokens branch?');
    await expect(app.page.locator('#repo-list').getByText('Waiting on the orchestrator')).toHaveCount(0);
  });

  test('stands at the same height with a call or without, whatever the words, so nothing below it moves, and its counts fit at every width; on a phone the call and its repo and task wrap whole instead', async ({ app }) => {
    const long = threeCalls();
    const s = named(long, 'payments-idempotency');
    const longName = 'payments-idempotency-with-a-very-long-worktree-name-that-goes-on-and-on';
    s.name = longName;
    for (const n of long.needsYou) if (n.kind === 'waiting' && n.sessionId === s.sessionId) Object.assign(n, { name: longName, task: { id: 't99', title: 'A task whose title is much longer than any line of the strip could hold, on and on' } });
    long.orchestrator.session = { ...long.orchestrator.session!, status: 'idle', state: 'blocked', activity: 'limited', limit: { text: 'limit', window: 'five_hour', resetsAt: Date.now() + 3 * 60 * MIN, at: Date.now() } };
    long.fleet.queue = Array.from({ length: 3 }, (_, i) => queued(`queued-${i}`));
    extra(long, 'data-pipeline-3', 'idle-1', 'idle');
    extra(long, 'data-pipeline-3', 'limited-1', 'limited');
    const one = calm();
    call(one, 'payments-idempotency', 'permission', 3 * MIN);
    const states: Array<[string, DemoState]> = [['nothing calls', calm()], ['one call', one], ['three calls, long words, every lamp state', long]];

    await OPEN_REPOS(app);
    for (const width of [1440, 1000, 390, 320]) {
      await app.page.setViewportSize({ width, height: 900 });
      const phone = width <= 760;
      const seen: Array<[string, { strip: number; call: number; board: number }]> = [];
      for (const [name, state] of states) {
        app.demo.useState(state);
        await reloadPage(app);
        await expect(app.page.locator('#now-lamps > li').first()).toBeVisible();
        seen.push([name, await measureNow(app)]);
        await assertNowFits(app, width);
        if (!phone || name === 'nothing calls') continue;
        // A phone has no room for the call on one line: it and its repo and task wrap, shown whole and never cut (WCAG 1.4.10).
        const cut = await app.page.locator('#now-call .now-call-title, #now-call .now-call-meta').evaluateAll((els) =>
          els.filter((el) => !el.checkVisibility() || el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1).map((el) => el.className),
        );
        expect(cut, `at ${width} px, ${name}: lines of the call not shown whole`).toEqual([]);
        await expect(app.page.locator('#now-call .now-call-meta'), `at ${width} px, ${name}: the repo and task`).toBeVisible();
      }
      // Wider than a phone the card holds any call in the same height; on a phone it grows with the words of the call.
      if (phone) continue;
      const numbers = seen.map(([, m]) => JSON.stringify(m));
      expect(new Set(numbers).size, `at ${width} px:\n${seen.map(([n, m]) => `${n}: ${JSON.stringify(m)}`).join('\n')}`).toBe(1);
    }
  });

  test('says a new call aloud, politely, once; not the calls there at the start, not one that goes, not a change of state', async ({ app }) => {
    const state = calm();
    call(state, 'payments-idempotency', 'permission', 3 * MIN);
    app.demo.useState(state);
    await OPEN_REPOS(app);
    await assertNowIsLiveRegion(app);
    await assertSaid(app, ''); // nothing said on load
    const callNode = await app.page.locator('#now-call').locator('> *').first().elementHandle();

    // Nothing new: nothing said, nothing drawn again, only how long it waited moves in place.
    await app.demo.pollNow();
    await assertSaid(app, '');
    expect(await callNode!.evaluate((n) => n.isConnected), 'the call was not drawn again').toBe(true);

    // A worker changes state, and a new call comes: only the call is said.
    await app.demo.tweakState(
      (s, arg) => {
        const all = [...s.repos.flatMap((r: any) => r.sessions), ...s.outsideSessions];
        const busy = all.find((x: any) => x.name === 'storefront-checkout');
        Object.assign(busy, { status: 'idle', activity: 'idle' });
        const asks = all.find((x: any) => x.sessionId === arg.designTokens);
        Object.assign(asks, { status: 'idle', state: 'blocked', activity: 'waiting', asked: true, fresh: false, context: { ...(asks.context ?? {}), at: Date.now() } });
        if (!s.needsYou.some((n: any) => n.sessionId === asks.sessionId)) s.needsYou.unshift({ kind: 'waiting', sessionId: asks.sessionId, id: asks.id, name: asks.name, where: 'design-system', fresh: false, asked: true, weight: 'blocking' });
      },
      { designTokens: named(state, 'design-tokens').sessionId },
    );
    await app.demo.pollNow();
    await assertSaid(app, 'design-tokens asked you a question.');
    await expect(app.page.locator('.now-call-title'), 'the older call stays on top').toHaveText('payments-idempotency asks for your permission');
    const said = await app.page.locator('#now-status').locator('> *').first().elementHandle();

    // The first call goes: nothing said.
    await app.demo.tweakState(
      (s, arg) => {
        s.needsYou = s.needsYou.filter((n: any) => n.sessionId !== arg.payments);
        const p = [...s.repos.flatMap((r: any) => r.sessions), ...s.outsideSessions].find((x: any) => x.sessionId === arg.payments);
        Object.assign(p, { status: 'busy', state: 'working', activity: 'busy', waitingFor: null });
      },
      { payments: named(state, 'payments-idempotency').sessionId },
    );
    await app.demo.pollNow();
    await expect(app.page.locator('.now-call-title')).toHaveText('design-tokens asked you a question');
    expect(await said!.evaluate((n) => n.isConnected), 'the region kept what it said').toBe(true);
    await assertSaid(app, 'design-tokens asked you a question.');
  });
});

test.describe('the Now strip on a phone', () => {
  test.use({ viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true });

  test('becomes a compact card that sticks below the toolbar, with buttons a finger can press, and still reads its counts out', async ({ app }) => {
    app.demo.useState(threeCalls());
    await OPEN_REPOS(app);
    await assertNowStickyCard(app);
    await assertNowCounts(app, [
      { lamp: 'waiting', text: '3 calling (waiting for you)' },
      { lamp: 'busy', text: '1 working' },
      { lamp: 'quiet', text: '1 quiet · 1 on hold' },
    ]);
  });
});

// was page.test.ts (the orchestrator's line, nine tests): one table of the states the line can be in, each with its lamp, its
// words and the title on its state; the counts and the call are the strip's, and they never count the orchestrator as a worker.
test.describe('the orchestrator’s line in the Now strip', () => {
  const TASKS = 'Tasks: 3 in progress · 4 to do';
  /** The line's words start with these: what follows is the ⋯ menu, which is closed. */
  const startingWith = (words: string) => new RegExp(`^${words.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);
  const LIMIT = { text: "You've hit your 5-hour limit · resets 3:10pm (Europe/Warsaw)", window: 'five_hour' as const, resetsAt: Date.now() + 2 * HOUR, at: Date.now() };
  const ENDED = { window: 'fiveHour' as const, usedPercent: 100, resetsAt: Date.now() + 2 * HOUR, endedAt: Date.now() };
  const rows: Array<{ what: string; state: () => DemoState; lamp: [string, string]; says: string; title?: RegExp }> = [
    { what: 'working', state: () => onlyTheOrchestrator(), lamp: ['busy', 'busy'], says: `Orchestrator Working ${TASKS} Open` },
    { what: 'stopped', state: () => onlyTheOrchestrator({ live: false, status: 'done', state: 'done', activity: 'stopped' }), lamp: ['quiet', 'stopped'], says: `Orchestrator Stopped ${TASKS} Wake` },
    { what: 'not started', state: () => onlyTheOrchestrator(null), lamp: ['quiet', 'off'], says: `Orchestrator Not started ${TASKS} Start` },
    { what: 'waiting for you', state: onlyTheOrchestratorWaits, lamp: ['waiting', 'waiting'], says: `Orchestrator Calling (waiting for you) ${TASKS} Open` },
    { what: 'stopped at the plan limit', state: () => onlyTheOrchestrator({ status: 'idle', state: 'blocked', activity: 'limited', limit: LIMIT }), lamp: ['quiet', 'limited'], says: `Orchestrator At the plan limit ${TASKS}`, title: /At the plan limit, resets \d[^"]*\. Show the orchestrator’s board/ },
    { what: 'idle after a turn that ended at a full window', state: () => onlyTheOrchestrator({ status: 'idle', state: 'done', activity: 'idle', keepsAwake: true, endedAtLimit: ENDED }), lamp: ['quiet', 'limited'], says: `Orchestrator At the plan limit ${TASKS}`, title: /Done at the plan limit, resets \d/ },
    { what: 'the same, after the window reset', state: () => onlyTheOrchestrator({ status: 'idle', state: 'done', activity: 'idle', keepsAwake: true, endedAtLimit: { ...ENDED, resetsAt: Date.now() - MIN } }), lamp: ['quiet', 'limited'], says: `Orchestrator At the plan limit ${TASKS}`, title: /Done at the plan limit, which has reset/ },
    {
      what: 'stopped on an API error',
      state: () => onlyTheOrchestrator({ status: 'idle', state: 'blocked', activity: 'interrupted', apiError: { text: 'API Error: Your computer went to sleep mid-response. The response above may be incomplete.', error: 'server_error', at: Date.now() } }),
      lamp: ['quiet', 'idle'],
      says: `Orchestrator API error ${TASKS} Open`,
      title: /^Stopped on an API error\. Show the orchestrator’s board$/,
    },
  ];

  test('says in a lamp and a word whether it works, waits for you, stopped, was not started, is at the plan limit or stopped on an API error, and only a waiting one is a call; has its own full-size lamp in its place above the repo board and not among the repos, the same lamp in the terminal’s header, and counts only workers in the strip, the Activity tab and its lede', async ({ app }) => {
    // Two tests' journeys in one (merged within this spec): two tests' time.
    test.setTimeout(test.info().timeout * 2);
    for (const { what, state, lamp, says, title } of rows) {
      app.demo.useState(state());
      await (what === 'working' ? openPage(app, 'repos') : reloadPage(app));
      await expect(app.page.locator('#orchestrator .lamp'), what).toBeVisible();
      await assertOrchestratorLine(app, { lamp, says: startingWith(says), ...(title ? { title } : {}) });
      if (what === 'waiting for you') {
        await assertNowCountsSay(app, /^1 calling\b/);
        await assertCallSays(app, /^Calls for you waiting .+ Orchestrator is waiting for you Answer$/i);
        await assertTabTitle(app, /^\(1\) calls · /);
        await assertNoWaitingPill(app); // Now shows the call; the toolbar has no pill for it any more
      } else {
        await assertCallSays(app, 'No calls for you'); // a plan limit, an API error or a stop does not call you
        await assertNowCountsSay(app, /^(?!.*calling)/);
      }
    }

    // Working again: its own full-size lamp in its place above the repo board, the same lamp in the terminal's
    // header, and only the workers counted in the strip, the Activity tab and its lede.
    const state = onlyTheOrchestrator();
    app.demo.useState(state);
    await reloadPage(app);
    await assertOrchestratorPlace(app, 'Working');
    await assertOrchestratorLine(app, { lamp: ['busy', 'busy'], says: new RegExp(`^Orchestrator Working ${TASKS} Open`), buttons: ['Working', 'Open', ''] });
    await expect(app.page.locator('#orchestrator').getByRole('button', { name: 'Open orchestrator' }), 'named in full when read out').toBeVisible();
    await expect(app.page.locator('#board .lamp[data-state="busy"]'), 'no repo lamp is lit, so the orchestrator needs its own').toHaveCount(0);
    const workers = [...state.repos.flatMap((r) => r.sessions), ...state.outsideSessions].filter((s) => s.live).length;
    await assertOnlyWorkersCounted(app, workers);
  });
});
