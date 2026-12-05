// Repos on the demo build (was work-page.test.ts, 9 tests, and from app-page the lamp of each session and the
// default name of a new one, 2): what a session runs (subagents, shells) in the repo row, the Now strip, the
// tiles of Tasks and the repo's body; each session's lamp and words; the start form's name. State the test
// makes (states.ts), served in place of the demo's own; the page asks for it at the start (?poll=manual).
import { reposActions } from './actions/repos.ts';
import { tasksActions } from './actions/tasks.ts';
import { demoTest as test, expect, ownServerTest } from './fixtures.ts';
import { answerLineQuestion, answeredWith, assertEmptyView, assertLineMenu, assertLinePrimary, assertLineQuestion, assertLineWord, openLineMenu, openPage, pressLineButton, sentActions } from './global.ts';
import { inboxActions } from './actions/inbox.ts';
import { fakeProcessTable, liveSessions, removed, resumed, stateOf, stopped, storeOf } from './server.ts';
import { HOUR, STOREFRONT, machine, session, storefrontSessions, storefrontWorkers, withWork } from './states.ts';
import { demoState } from '../../src/demo.ts';
import type { SessionView } from '../../src/state.ts';

const PAYMENTS = '/Users/ada/work/payments-api';

test.describe('Repos', () => {
  test('with no repo found is its empty view, the board of lamps empty, with nothing to filter and no board row in any view; Add repo folders… opens Settings at Repo folders', async ({ app }) => {
    const state = machine([]);
    state.repos = [];
    app.demo.useState(state);
    await openPage(app, 'repos');
    await assertEmptyView(app.page.getByRole('list', { name: 'Repos', exact: true }), 'repos');
    await expect(app.page.getByRole('searchbox', { name: 'Filter repos' })).toBeHidden();
    await expect(app.page.getByLabel('Live sessions only')).toBeHidden();
    await expect(app.page.locator('#overview'), 'no board of lamps, in Repos').toBeHidden();
    await openPage(app, 'tasks');
    await expect(app.page.locator('#overview'), 'nor a row of it in another view').toBeHidden();
    await openPage(app, 'repos');
    await app.page.getByRole('button', { name: 'Add repo folders…', exact: true }).click();
    const folders = app.page.locator('#settings-dialog [data-section="repos"]');
    await expect(app.page.locator('#settings-dialog')).toBeVisible();
    await expect(folders.locator(':scope > .disclosure-head > .disclosure-button')).toHaveAttribute('aria-expanded', 'true');
    await expect(folders.getByLabel('Repo folders', { exact: true })).toBeVisible();
  });

  test('says what the workers run in the repo row, the Now strip and the tasks, and takes it back when nothing runs', async ({ app }) => {
    const repos = reposActions(app);
    const tasks = tasksActions(app);
    app.demo.useState(withWork());
    await repos.open();
    await repos.assertWorkLines(STOREFRONT, ['worktree 1', 'agents 3 · 1 shell']);
    await repos.assertWorkLines(PAYMENTS, []); // a repo whose sessions run none shows no line
    await repos.assertNoNumberOnJacks(); // storefront has two live sessions, and no number on the lamps
    await repos.assertWorking(/^\d+ working · 3 agents · 1 shell$/);

    await tasks.fromRail();
    await repos.assertTileWork('[data-task="t6"]', ['agents 2 · 1 shell']);
    await repos.assertTileWork('[data-task="t7"]', []); // a worker that runs none: no line

    await repos.toRepos();
    await app.demo.tweakState((state) => {
      for (const repo of state.repos) for (const s of repo.sessions) delete s.work;
    });
    await app.demo.pollNow();
    await repos.assertWorking(/^\d+ working$/);
    // The worktree line stays while a session works in one; the agents line is gone.
    await repos.assertWorkLines(STOREFRONT, ['worktree 1']);
  });

  test('lists in the repo body the sessions by folder, one line for what each runs and its whole detail, which a key and a tap open', async ({ app }) => {
    const repos = reposActions(app);
    const long = `npm run gate -- --base main > $CLAUDE_JOB_DIR/tmp/gate.log 2>&1; echo exit $?; tail -8 $CLAUDE_JOB_DIR/tmp/gate.log | cut -c1-200 ${'x'.repeat(200)}`;
    const state = withWork();
    storefrontWorkers(state)[0].work!.shells[0]!.command = long;
    app.demo.useState(state);
    await repos.open();
    await repos.openBody(STOREFRONT, 'storefront');
    // The branch is worktree-checkout: the folder's name with Claude Code's prefix, so it is not said again.
    await repos.assertFolders('storefront', [
      { kind: 'repo', name: 'Repo folder', head: 'Repo folder', sessions: ['storefront-review'] },
      { kind: 'worktree', name: 'Folder checkout', head: 'Folder checkout', sessions: ['storefront-checkout'] },
    ]);
    await repos.assertNoWorktreeLabel('storefront');
    await repos.assertWorkLines(STOREFRONT, ['worktree 1', 'agents 3 · 1 shell']); // the chip in the row stays

    await repos.assertRunLines('storefront-checkout', [
      /^general-purpose Fix the flaky refund test 28m \d\ds$/,
      /^Explore Find the callers of charge\(\) 1m \d\ds$/,
      /^npm run gate/,
    ]);
    await repos.assertRunLamps('storefront-checkout', ['busy', 'busy', 'quiet']); // a shell is not a subagent at work
    await repos.assertShellCommandClipped('storefront-checkout');
    await repos.assertDetailOpen('storefront-checkout', false);
    await repos.pressEnterOnDetails('storefront-checkout');
    await repos.assertDetailOpen('storefront-checkout', true);
    await repos.assertDetailHolds('storefront-checkout', long); // the full command, whole
    await repos.assertDetailHolds('storefront-checkout', /Agent\s+general-purpose Fix the flaky refund test · 28m \d\ds · ↓ 364\.6k tokens/);
    await repos.assertDetailHolds('storefront-checkout', /Agent\s+Explore Find the callers of charge\(\) · 1m \d\ds · ↓ 1\.2k tokens/);
    await repos.clickDetails('storefront-checkout');
    await repos.assertDetailOpen('storefront-checkout', false);
  });

  test('names a worktree’s branch only when it is not the folder’s, lights a work line only while something works, and draws a subagent’s description as text', async ({ app }) => {
    const repos = reposActions(app);
    // The branch, and what the folder's head says of it: a table of cases.
    await repos.open();
    for (const [branch, head] of [['checkout-v2', 'Folder checkout on checkout-v2'], ['checkout', 'Folder checkout']] as const) {
      const state = withWork();
      storefrontWorkers(state)[0].branch = branch;
      app.demo.useState(state);
      await repos.reopen();
      await repos.openBody(STOREFRONT, 'storefront');
      await repos.assertFolders('storefront', [
        { kind: 'repo', name: 'Repo folder', head: 'Repo folder', sessions: ['storefront-review'] },
        { kind: 'worktree', name: 'Folder checkout', head: head, sessions: ['storefront-checkout'] },
      ]);
    }

    // Agents and a busy worktree are lit; shells alone and an idle worktree are quiet, the words stay.
    const lit = withWork();
    app.demo.useState(lit);
    await repos.reopen();
    await repos.assertWorkLamp(STOREFRONT, 'agents', 'busy');
    await repos.assertWorkLamp(STOREFRONT, 'worktree', 'busy');
    await repos.assertWorkLines(STOREFRONT, ['worktree 1', 'agents 3 · 1 shell']);
    const [checkout, review] = storefrontWorkers(lit);
    Object.assign(checkout, { status: 'idle', activity: 'idle', work: { agents: [], shells: checkout.work!.shells } });
    Object.assign(review, { work: { agents: [], shells: [] } });
    await repos.reopen();
    await repos.assertWorkLamp(STOREFRONT, 'agents', 'quiet');
    await repos.assertWorkLamp(STOREFRONT, 'worktree', 'quiet');
    await repos.assertWorkLines(STOREFRONT, ['worktree 1', '1 shell']);
    await repos.openBody(STOREFRONT, 'storefront');
    await repos.assertRunLamps('storefront-checkout', ['quiet']);

    // Text from a session is text, not markup.
    const hostile = withWork();
    storefrontWorkers(hostile)[0].work!.agents[0]!.description = '<img src=x onerror=document.title="pwned">';
    app.demo.useState(hostile);
    await repos.reopen();
    await repos.openBody(STOREFRONT, 'storefront');
    await repos.assertNoImageInBody();
    await expect(app.page).not.toHaveTitle('pwned');
  });

  test('lights each session’s lamp in one of three looks and says its state beside it: stopped, ready for a first task, at the limit and on hold are quiet, and say why', async ({ app }) => {
    const repos = reposActions(app);
    const limit = { text: "You've hit your 5-hour limit · resets 3:10pm (Europe/Warsaw)", window: 'five_hour', resetsAt: Date.now() + HOUR, at: Date.now() };
    const note = { sessionId: 'x', what: 'review of #7', since: Date.now(), until: Date.now() + HOUR };
    const state = machine([
      session('stopped-noted', { live: false, activity: 'stopped', waitingOn: note }),
      session('fresh-start', { activity: 'waiting', fresh: true }),
      session('limited-noted', { activity: 'limited', limit, waitingOn: note }),
      session('asks-you', { activity: 'waiting' }),
      session('busy-noted', { activity: 'busy', waitingOn: note }),
      session('busy-plain', { activity: 'busy' }),
      session('api-error', { activity: 'interrupted' }),
    ] as SessionView[]);
    app.demo.useState(state);
    await repos.open(state.repos[0]!.name);
    await repos.assertRepoLamp(state.repos[0]!.path, 'waiting'); // the repo's own lamp shows its most urgent session
    await repos.showStopped(); // the stopped ones are folded in the body
    await repos.assertSessionRows({
      'stopped-noted': ['quiet', 'stopped', 'Stopped'], // a stopped session is stopped, whatever it noted
      'fresh-start': ['quiet', 'idle', 'Ready for a task'], // one that never replied waits for its first task, not for you
      'limited-noted': ['quiet', 'limited', /^At the plan limit, resets \d{1,2}:\d{2}\s?[AP]M$/], // also when it waits on others: it continues by itself
      'asks-you': ['waiting', 'waiting', 'Calling (waiting for you)'],
      'busy-noted': ['quiet', 'others', 'Waiting on others'], // on hold is not working: nothing runs, so the lamp is not lit
      'busy-plain': ['busy', 'busy', 'Working'],
      'api-error': ['quiet', 'idle', 'Stopped on an API error'], // stands idle at its prompt until someone writes to it
    });
    await repos.assertThreeLooks(['busy', 'quiet', 'waiting']);
  });

  test('names a new session after its repo, at most 40 characters of it, and "session" when the repo has no letters to use', async ({ app }) => {
    const repos = reposActions(app);
    const long = machine([]);
    long.repos[0]!.name = 'storefront-'.repeat(6);
    app.demo.useState(long);
    await repos.open(long.repos[0]!.name);
    await repos.assertStartName(`${long.repos[0]!.name.slice(0, 40)}-1`);

    const odd = machine([]);
    odd.repos[0]!.name = '✨✨';
    app.demo.useState(odd);
    await repos.open('✨✨');
    await repos.assertStartName('session-1');

    // A name a review session holds is taken too: the page's lookups find the review sessions, which Activity no longer lists.
    const withReview = machine([]);
    withReview.reviewSessions = [session(`${withReview.repos[0]!.name}-1`, { activity: 'busy' })];
    app.demo.useState(withReview);
    await repos.open(withReview.repos[0]!.name);
    await repos.assertStartName(`${withReview.repos[0]!.name}-2`);
  });
});

// The sessions of a repo, driven with keys and clicks (was page.test.ts, ten tests): one list; what a poll that redraws it
// keeps; the keyboard; Remove behind its confirmation; Take over. Actions the page sends (terminals.open, repos.hide,
// sessions.remove, sessions.takeOver) are recorded by the demo: each opens a Terminal, ends a Claude Code in someone's
// terminal or removes the folder of a real session, so the server side of each is proved where Claude Code is faked.
const SF = 'storefront';
const [WORKING, , ELSEWHERE] = storefrontSessions().repos.find((r) => r.name === SF)!.sessions.map((s) => s.name!) as [string, string, string];
const STOPPED = 'checkout-a11y';

test.describe('the sessions of a repo', () => {
  test('are one list: a main action and ⋯ each, the stopped behind “N stopped”, the model and context beside the status, the start behind Details; a poll with nothing new keeps the list', async ({ app }) => {
    const repos = reposActions(app);
    app.demo.useState(storefrontSessions());
    await repos.open(SF);
    await repos.assertOneList(SF);
    await repos.markList(SF);

    // By default: the live sessions with their status; no Model, Context or Started; the stopped one out of sight; the start behind Details.
    await repos.assertRowVisible(WORKING, true);
    await repos.assertRowVisible(ELSEWHERE, true);
    await repos.assertRowVisible(STOPPED, false);
    for (const name of [WORKING, ELSEWHERE]) await repos.assertDetailVisible(name, false);
    await repos.assertRowSays(WORKING, new RegExp(`^${WORKING} Working 120k · Opus 5\\.5 · xhigh effort\\b`));
    await repos.assertRowSays(ELSEWHERE, /120k · Haiku 5\.5 · low effort/);
    await repos.assertRowNotSay(WORKING, /Started|\bago\b/); // when it started is not in the row
    await repos.assertContextTitle(WORKING, /^120,000 tokens in context, claude-opus-5-5, effort xhigh$/);
    await repos.assertStoppedOpen(false);
    await expect(repos.stoppedSummary()).toHaveText('1 stopped sessions');

    // A poll that brings nothing new does not draw the list again (a click on its way would fall on a new one).
    await app.demo.pollNow();
    await repos.assertListDrawnAgain(false);

    // Behind Details, in words, from the latest reply.
    await repos.clickDetails(WORKING);
    await repos.clickDetails(ELSEWHERE);
    await repos.assertDetailSays(WORKING, /^Model Opus 5\.5 xhigh effort Context .*120k tokens Started .* Session [0-9a-f]{8} Folder ~?\//);
    await repos.assertDetailSays(ELSEWHERE, /Model Haiku 5\.5 low effort/);
    await repos.assertRowNotSay(WORKING, /\bbackground\b/); // no kind column

    // The stopped one, once its disclosure is open: its worktree is named, not labelled, and when it stopped.
    await repos.showStopped();
    await repos.assertRowVisible(STOPPED, true);
    await repos.assertRowSays(STOPPED, /^checkout-a11y Stopped · .* · checkout-a11y Sonnet · 120k/);
    await repos.clickDetails(STOPPED);
    await repos.assertDetailSays(STOPPED, /^Model Sonnet 4\.5 Context .* Folder .*\.claude\/worktrees\/checkout-a11y/);
    await repos.assertDetailNotSay(STOPPED, /effort/); // no effort when the reply named none
    await repos.assertListNotSay(SF, /\bWorktree\b/);

    // One main action in sight, the rest in a menu behind a ⋯ button; one in another terminal says so and can be taken over.
    await repos.assertRowActions(WORKING, { main: ['Open'], trigger: [{ label: /^More actions for /, expanded: 'false' }], menu: ['Stop', 'Remove…'] });
    await repos.assertRowActions(STOPPED, { main: ['Wake'], trigger: [{ label: /^More actions for /, expanded: 'false' }], menu: ['Open', 'Remove…'] });
    await repos.assertRowSays(ELSEWHERE, /^storefront-1 Idle In another terminal 120k · Haiku 5\.5 · low effort/);
    await repos.assertRowActions(ELSEWHERE, { main: ['Take over…'], trigger: [], menu: [] }); // nothing to stop or remove from here
    await repos.assertPackagesRegion(SF);
  });

  test('say a turn that is done as idle with the command that still runs in the background, and what a stopped worker said of where it stands as text and not as markup', async ({ app }) => {
    const repos = reposActions(app);
    const state = storefrontSessions();
    const storefront = state.repos.find((r) => r.name === SF)!;
    // `claude agents` said busy; its job file said done and idle, with one shell command in flight. Every other session idle, so the counts say this one alone.
    storefront.sessions = [{ ...storefront.sessions[0]!, status: 'busy', state: 'done', activity: 'idle', keepsAwake: true, inBackground: 'a shell command' }];
    const idle = (s: SessionView): SessionView => (s.live ? { ...s, status: 'idle', state: 'done', activity: 'idle', waitingOn: null } : s);
    for (const repo of state.repos) if (repo !== storefront) repo.sessions = repo.sessions.map(idle);
    state.outsideSessions = state.outsideSessions.map(idle);
    app.demo.useState(state);
    await repos.open(SF);
    await repos.assertSessionRows({ [WORKING]: ['quiet', 'idle', /./] }); // the quiet lamp that says idle, not the working one
    await repos.assertRowSays(WORKING, /Idle Its turn is done; still running in the background: a shell command\. 120k · Opus 5\.5 · xhigh effort/);

    const where = 'last tool: Edit <img src=x onerror=alert(1)> · worktree: 3 uncommitted files · open question';
    const stopped = storefrontSessions();
    const first = stopped.repos.find((r) => r.name === SF)!;
    first.sessions = [{ ...first.sessions[0]!, status: 'idle', state: 'blocked', activity: 'interrupted', where }];
    app.demo.useState(stopped);
    await repos.reopen();
    await repos.assertRowSays(WORKING, /Stopped on an API error Where it stopped: last tool: Edit <img src=x onerror=alert\(1\)> · worktree: 3 uncommitted files · open question 120k · Opus 5\.5 · xhigh effort Open$/);
    await repos.assertNoImageInBody(); // the agent's text is not markup
  });

  test('keep an open “N stopped”, an open Details, the focus and the scroll across a poll that redraws the list, and a closed one stays closed', async ({ app }) => {
    const repos = reposActions(app);
    app.demo.useState(storefrontSessions());
    await repos.open(SF);
    const scrollTop = () => app.page.getByRole('group', { name: `Sessions in ${SF}`, exact: true }).evaluate((list) => {
      for (let p = list.parentElement; p; p = p.parentElement) {
        const o = getComputedStyle(p).overflowY;
        if ((o === 'auto' || o === 'scroll') && p.scrollHeight > p.clientHeight) return p.scrollTop;
      }
      return document.scrollingElement!.scrollTop;
    });
    const scrollTo = (y: number) => app.page.getByRole('group', { name: `Sessions in ${SF}`, exact: true }).evaluate((list, to) => {
      for (let p = list.parentElement; p; p = p.parentElement) {
        const o = getComputedStyle(p).overflowY;
        if ((o === 'auto' || o === 'scroll') && p.scrollHeight > p.clientHeight) return void (p.scrollTop = to);
      }
      document.scrollingElement!.scrollTop = to;
    }, y);
    const redraw = async (rename: string) => {
      await repos.markList(SF);
      await app.demo.untweak();
      await app.demo.tweakState((state, to: string) => {
        for (const s of state.repos.flatMap((r: any) => r.sessions)) if (s.name.startsWith('checkout-a11y')) s.name = to;
      }, rename);
      await app.demo.pollNow();
      await repos.assertListDrawnAgain(true);
      await repos.waitRedrawn(rename);
    };

    await repos.showStopped();
    await repos.clickDetails(WORKING);
    await repos.focused(app.page.getByRole('button', { name: `Details for ${WORKING}`, exact: true }));
    await scrollTo(90);
    const at = await scrollTop();
    await redraw('checkout-a11y-2');
    await repos.assertStoppedOpen(true);
    await repos.assertDetailsExpanded(WORKING, true);
    await repos.assertDetailVisible(WORKING, true);
    await expect(app.page.getByRole('button', { name: `Details for ${WORKING}`, exact: true }), 'focus is on the new button of the same session').toBeFocused();
    expect(await scrollTop(), 'the scroll did not move').toBe(at);

    // Closed by the person, it stays closed at the next redraw: the state is the page's, not left in the old element.
    await repos.stoppedSummary().click();
    await repos.clickDetails(WORKING);
    await redraw('checkout-a11y-3');
    await repos.assertStoppedOpen(false);
    await repos.assertDetailVisible(WORKING, false);
  });

  test('are reached with the keyboard alone: Open, ⋯, Details, “N stopped” and Hide this repo in that order, each doing its job', async ({ app }) => {
    const repos = reposActions(app);
    app.demo.useState(storefrontSessions());
    await repos.open(SF);
    const stops = await repos.tabStops(app.page.locator('summary[data-key^="repo:"]', { hasText: SF }), 'Hide this repo');
    const order = ['Open', `More actions for ${WORKING}`, `Details for ${WORKING}`, '1 stopped sessions', 'Hide this repo'].map((label) => stops.indexOf(label));
    expect(order.every((i) => i >= 0), `every one is a tab stop: ${stops.join(' | ')}`).toBe(true);
    expect(order, 'in reading order, Hide this repo last').toEqual([...order].sort((a, b) => a - b));
    expect(stops.at(-1)).toBe('Hide this repo');

    // Each key goes to the element it was meant for; the action's answer draws the list again, and the poll that follows it comes before the next key.
    const polled = await app.demo.polls();
    await repos.pressOn(repos.mainButton(WORKING, 'Open'), 'Enter');
    await expect.poll(() => app.demo.sent('terminals.open')).toHaveLength(1);
    await repos.waitActionsDone();
    await expect.poll(app.demo.polls).toBeGreaterThan(polled);
    await repos.pressOn(app.page.getByRole('button', { name: `Details for ${WORKING}`, exact: true }), 'Enter');
    await repos.assertDetailVisible(WORKING, true);
    await repos.pressOn(repos.stoppedSummary(), ' ');
    await repos.assertStoppedOpen(true); // Space on “N stopped” opens it, as on any native disclosure
    await repos.pressOn(app.page.getByRole('button', { name: 'Hide this repo', exact: true }), 'Enter');
    await expect.poll(async () => (await app.demo.sent('repos.hide')).map((a) => Object.keys(a.body))).toEqual([['repo']]);
  });

  test('ask before Remove: nothing is sent until it is confirmed, Escape or Cancel takes it back with the focus on ⋯, the menu sits under its button, and a redraw under an open menu keeps it', async ({ app }) => {
    const repos = reposActions(app);
    app.demo.useState(storefrontSessions());
    await repos.open(SF);
    const more = repos.moreOf(WORKING);

    await repos.focused(more);
    await app.page.keyboard.press('Enter');
    await expect(repos.openMenu()).toHaveCount(1);
    await expect(repos.itemOf(WORKING, 'Stop')).toBeFocused();
    await repos.assertMenuPlace(WORKING);
    await app.page.keyboard.press('ArrowDown');
    await expect(repos.itemOf(WORKING, 'Remove…'), 'ArrowDown moves to Remove…').toBeFocused();
    await app.page.keyboard.press('Enter');

    await expect(repos.noteOf(WORKING)).toContainText(new RegExp(`^Stops ${WORKING} in the middle of its work`));
    await expect(repos.noteOf(WORKING), 'it says which folder is deleted').toContainText('~/.claude/jobs/');
    await expect(repos.noteOf(WORKING).getByRole('button', { name: 'Cancel', exact: true }), 'focus starts on Cancel').toBeFocused();
    await repos.assertRowVisible(WORKING, true);
    expect(await sentActions(app), 'nothing sent yet').toEqual([]);

    await app.page.keyboard.press('Escape');
    await expect(repos.noteOf(WORKING)).toHaveCount(0);
    await expect(more, 'focus back on ⋯').toBeFocused();
    await expect(more).toHaveAttribute('aria-expanded', 'false');

    await more.click();
    await expect(repos.openMenu()).toHaveCount(1);
    await repos.itemOf(WORKING, 'Remove…').click();
    await repos.noteOf(WORKING).getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(repos.noteOf(WORKING)).toHaveCount(0);
    expect(await sentActions(app), 'Escape and Cancel sent nothing').toEqual([]);

    // A redraw under an open menu (another session is renamed): the new menu is open on the same item, and Escape gives the focus back to ⋯.
    await repos.focused(more);
    await app.page.keyboard.press('Enter');
    await expect(repos.itemOf(WORKING, 'Stop')).toBeFocused();
    await app.page.keyboard.press('ArrowDown');
    await repos.markList(SF);
    await app.demo.tweakState((state) => {
      for (const s of state.repos.flatMap((r: any) => r.sessions)) if (s.name === 'checkout-a11y') s.name = 'checkout-a11y-2';
    });
    await app.demo.pollNow();
    await repos.assertListDrawnAgain(true);
    await expect(repos.itemOf(WORKING, 'Remove…')).toBeFocused();
    await expect(more).toHaveAttribute('aria-expanded', 'true');
    await app.page.keyboard.press('Escape');
    await expect(repos.openMenu()).toHaveCount(0);
    await expect(more, 'focus on ⋯').toBeFocused();
    expect(await sentActions(app), 'nothing sent').toEqual([]);

    // The menu stays where it opened: a scroll of the page that moves its ⋯ closes it.
    await app.page.keyboard.press('Enter');
    await expect(repos.openMenu()).toHaveCount(1);
    const scrolled = await app.page.evaluate(async () => {
      const from = scrollY;
      const told = new Promise((r) => addEventListener('scroll', r, { once: true, capture: true }));
      scrollBy(0, 60);
      await told;
      return scrollY - from;
    });
    expect(scrolled, 'the page scrolled').toBeGreaterThan(0);
    await expect(repos.openMenu()).toHaveCount(0);
    await expect(more).toHaveAttribute('aria-expanded', 'false');

    // Confirmed, it is sent once, for that session, and the row goes.
    await more.click();
    await repos.itemOf(WORKING, 'Remove…').click();
    await repos.noteOf(WORKING).getByRole('button', { name: 'Stop and remove', exact: true }).click();
    await expect(repos.row(WORKING)).toHaveCount(0);
    expect(await sentActions(app)).toEqual([{ action: 'sessions.remove', body: { id: storefrontSessions().repos.find((r) => r.name === SF)!.sessions[0]!.id } }]);
  });

  test('offer Take over once a session in another terminal has its first reply and is idle, ask before it, and withdraw the offer when the session starts working', async ({ app }) => {
    const repos = reposActions(app);
    const state = storefrontSessions();
    const elsewhere = state.repos.find((r) => r.name === SF)!.sessions[2]!;
    app.demo.useState(state);
    // No reply yet: nothing is known of its model or context, so its context column holds a dash and no bar.
    await repos.open(SF);
    await app.demo.tweakState((s) => void (s.repos.find((r: any) => r.name === 'storefront').sessions[2].context = null));
    await app.demo.pollNow();
    await repos.showStopped();
    await repos.assertRowSays(ELSEWHERE, /Take over after its first reply/); // the row says when the button comes
    await repos.assertRowNotSay(ELSEWHERE, /Take over once idle/);
    await expect(repos.mainButton(ELSEWHERE, 'Take over…')).toHaveCount(0);
    await repos.assertContext(ELSEWHERE, null);

    // With its first reply the button is there, with the model and context in the row.
    await app.demo.untweak();
    await app.demo.pollNow();
    await expect(repos.mainButton(ELSEWHERE, 'Take over…')).toBeVisible();
    await repos.assertContext(ELSEWHERE, '120k · Haiku 5.5 · low effort');

    // Ask: focus starts on Cancel, Escape takes it back to Take over…, nothing sent.
    await repos.focused(repos.mainButton(ELSEWHERE, 'Take over…'));
    await app.page.keyboard.press('Enter');
    await expect(repos.noteOf(ELSEWHERE)).toContainText(/^Ends claude in its terminal/);
    await expect(repos.noteOf(ELSEWHERE).getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();
    await app.page.keyboard.press('Escape');
    await expect(repos.noteOf(ELSEWHERE)).toHaveCount(0);
    await expect(repos.mainButton(ELSEWHERE, 'Take over…'), 'focus back on Take over…').toBeFocused();
    expect(await sentActions(app), 'nothing sent').toEqual([]);

    // It starts a turn while the confirmation is open: the next poll takes the offer away, and idle again brings the button, not the confirmation.
    await repos.mainButton(ELSEWHERE, 'Take over…').click();
    await expect(repos.noteOf(ELSEWHERE)).toHaveCount(1);
    await app.demo.untweak();
    await app.demo.tweakState((s) => void Object.assign(s.repos.find((r: any) => r.name === 'storefront').sessions[2], { status: 'busy', activity: 'busy' }));
    await app.demo.pollNow();
    await expect(repos.noteOf(ELSEWHERE)).toHaveCount(0);
    await repos.assertRowSays(ELSEWHERE, /Take over once idle/);
    await expect(app.page.getByRole('button', { name: /^Take over/ }), 'no Take over button anywhere').toHaveCount(0);
    await app.demo.untweak();
    await app.demo.pollNow();
    await expect(repos.mainButton(ELSEWHERE, 'Take over…')).toBeVisible();
    await expect(repos.noteOf(ELSEWHERE)).toHaveCount(0);
    expect(await sentActions(app), 'nothing sent').toEqual([]);

    await repos.mainButton(ELSEWHERE, 'Take over…').click();
    await repos.noteOf(ELSEWHERE).getByRole('button', { name: 'Take over', exact: true }).click();
    await expect.poll(() => sentActions(app)).toEqual([{ action: 'sessions.takeOver', body: { sessionId: elsewhere.sessionId } }]);
  });
});

// Remove on the real server: a checkout the server finds under its home, a session in it that `claude agents` lists, and a
// `claude` that logs what it was asked: the status, `claude rm`, the state, and the page.
const CHECKOUT_FILES: Record<string, string> = {
  'code/storefront/.git/HEAD': 'ref: refs/heads/main\n',
  'code/storefront/.git/config': '[core]\n\trepositoryformatversion = 0\n',
  'code/storefront/.git/objects/info/.keep': '',
  'code/storefront/.git/refs/heads/.keep': '',
};
const CHECKOUT = '4d2b0824';
ownServerTest.describe('Remove, on the real server', () => {
  ownServerTest.use({
    viewport: { width: 1440, height: 900 },
    homeFiles: {
      of: (home) => ({
        ...CHECKOUT_FILES,
        'agents.json': JSON.stringify([{ pid: 102, kind: 'background', startedAt: Date.now() - 3 * HOUR, status: 'busy', state: 'working', cwd: `${home}/code/storefront`, id: CHECKOUT, sessionId: 'w-checkout', name: 'storefront-checkout' }]),
      }),
    },
  });

  ownServerTest('asks before it removes a session, sends nothing on Escape, and the server runs `claude rm` for that session only once confirmed: the status, the log, the state and the row', async ({ app, server }) => {
    const repos = reposActions(app);
    await repos.open();
    await app.page.locator('[data-key^="repo:"]', { hasText: SF }).first().click(); // the real page has no ?open=: the body opens from its row
    await expect(app.page.getByRole('group', { name: `Sessions in ${SF}`, exact: true })).toBeVisible();
    await repos.assertRowVisible('storefront-checkout', true);
    expect(await liveSessions(server)).toEqual(['storefront-checkout']);

    await repos.moreOf('storefront-checkout').click();
    await repos.itemOf('storefront-checkout', 'Remove…').click();
    await expect(repos.noteOf('storefront-checkout')).toContainText(/^Stops storefront-checkout in the middle of its work/);
    await app.page.keyboard.press('Escape');
    await expect(repos.noteOf('storefront-checkout')).toHaveCount(0);
    expect(removed(server), 'asking and Escape removed nothing').toEqual([]);
    expect(stopped(server)).toEqual([]);

    await repos.moreOf('storefront-checkout').click();
    await repos.itemOf('storefront-checkout', 'Remove…').click();
    expect(await answeredWith(app, 'sessions.remove', () => repos.noteOf('storefront-checkout').getByRole('button', { name: 'Stop and remove', exact: true }).click()), 'the server answered').toBe(200);
    expect(removed(server), '`claude rm` ran for that session, once').toEqual([CHECKOUT]);
    await expect(repos.row('storefront-checkout')).toHaveCount(0);
    expect(await liveSessions(server), 'the server lists it no more').toEqual([]);
  });

  ownServerTest('hides a repo with Hide this repo and shows it again with Show: the status, hidden.json, the state and the page', async ({ app, server }) => {
    const repos = reposActions(app);
    await repos.open();
    await app.page.locator('[data-key^="repo:"]', { hasText: SF }).first().click();
    await expect(app.page.getByRole('group', { name: `Sessions in ${SF}`, exact: true })).toBeVisible();
    const before = await stateOf(server);
    const path = before.repos[0].path as string;
    expect(path).toMatch(/\/code\/storefront$/);
    expect(before.repos[0].hidden, 'not hidden yet').toBe(false);

    expect(await answeredWith(app, 'repos.hide', () => app.page.getByRole('button', { name: 'Hide this repo', exact: true }).click()), 'the server answered').toBe(200);
    expect(storeOf<{ repos: string[] }>(server, 'hidden.json').repos, 'hidden.json holds it').toEqual([path]);
    expect((await stateOf(server)).repos.find((r: any) => r.path === path).hidden, 'the state says so').toBe(true);
    await expect(app.page.locator('.hidden-group')).toContainText(/1 hidden repo/);

    await app.page.locator('[data-key="hidden-group"]').click();
    expect(await answeredWith(app, 'repos.show', () => app.page.getByRole('button', { name: 'Show', exact: true }).click()), 'Show answered').toBe(200);
    expect(storeOf<{ repos: string[] }>(server, 'hidden.json').repos, 'hidden.json is empty again').toEqual([]);
    expect((await stateOf(server)).repos.find((r: any) => r.path === path).hidden, 'the state says shown').toBe(false);
    await expect(app.page.locator('.hidden-group')).toHaveCount(0);
  });
});

test.describe('a repo’s lamp', () => {
  test('lights with the state of its sessions that matters most, in one of three looks, and says it in a word beside the lamp: calling, working, on hold, idle, stopped, none; the word of a hidden repo is faint only when its look is quiet', async ({ app }) => {
    const repos = reposActions(app);
    const state = demoState(Date.now());
    const template = state.repos.flatMap((r) => r.sessions).find((s) => s.live)!;
    let n = 0;
    // `held` marks a busy session as waiting on others (it shows as on hold); `gone` is a stopped one.
    type Kind = SessionView['activity'] | 'held' | 'gone';
    const make = (activity: Kind): SessionView => {
      const id = `aaaa${String(++n).padStart(4, '0')}`;
      const real = activity === 'held' ? 'busy' : activity === 'gone' ? 'stopped' : activity;
      const waitingOn = activity === 'held' ? { sessionId: 'x', what: 'a review', since: Date.now(), until: Date.now() + HOUR } : null;
      return { ...template, id, sessionId: `${id}-0000-4000-8000-000000000000`, name: `s-${n}`, live: activity !== 'gone', fresh: false, asked: false, waitingOn, limit: null, apiError: null, activity: real, status: real === 'busy' ? 'busy' : 'idle' };
    };
    const mixes: Array<[Kind[], look: string, activity: string, word: string]> = [
      [['idle', 'busy', 'waiting'], 'waiting', 'waiting', 'calling'],
      [['idle', 'busy'], 'busy', 'busy', 'working'],
      [['idle', 'held'], 'quiet', 'others', 'on hold'],
      [['idle'], 'quiet', 'idle', 'idle'],
      [['gone'], 'quiet', 'stopped', 'stopped'],
      [[], 'quiet', 'off', 'no session'],
    ];
    const shown = state.repos.filter((r) => !r.hidden && !r.cloud.git).slice(0, mixes.length);
    expect(shown.length, 'the demo has a repo for each mix').toBe(mixes.length);
    shown.forEach((r, i) => (r.sessions = mixes[i]![0].map(make)));
    state.needsYou = state.needsYou.filter((x) => x.kind !== 'waiting');
    app.demo.useState(state);
    await repos.open();
    await repos.assertJacks(shown.map((r, i) => ({ path: r.path, name: r.name, look: mixes[i]![1], activity: mixes[i]![2], word: mixes[i]![3] })));

    // The hidden group: the same words, faint only when the look is quiet; the group's own word is the strongest look's.
    const hidden = demoState(Date.now());
    const hiddenTemplate = hidden.repos.flatMap((r) => r.sessions).find((s) => s.live)!;
    const hiddenRepos = hidden.repos.filter((r) => !r.hidden && !r.cloud.git).slice(0, 3);
    const words: Array<[SessionView['activity'], string, boolean]> = [['waiting', 'calling', false], ['busy', 'working', false], ['idle', 'idle', true]];
    hiddenRepos.forEach((r, i) => {
      r.hidden = true;
      const id = `bbbb${String(i + 1).padStart(4, '0')}`;
      r.sessions = [{ ...hiddenTemplate, id, sessionId: `${id}-0000-4000-8000-000000000000`, name: `h-${i + 1}`, live: true, fresh: false, asked: false, waitingOn: null, limit: null, apiError: null, activity: words[i]![0] }];
    });
    hidden.needsYou = hidden.needsYou.filter((x) => x.kind !== 'waiting');
    app.demo.useState(hidden);
    await repos.reopen();
    for (const [i, r] of hiddenRepos.entries()) await repos.assertHiddenWord(r.name, words[i]![1], words[i]![2]);
    await repos.assertHiddenGroupWord(/\d+ hidden repos calling/);
  });
});

// ---------------------------------------------------------------------------------------------------------
// Restart (was restart-page, 4 tests), on the real server. Its `ps` is a program in its home that prints a process
// table in which the orchestrator and one worker run under a pty host whose service is gone (orphaned: they outlived the
// login, src/outlived.ts) and a third session does not appear (it runs under this login). Each of the two has a
// transcript, so it has a conversation to continue. A restart runs `claude stop` and `claude --bg --resume`, both logged
// by the fake `claude`, which then lists the conversation as a new session. The pids are above the highest a Mac gives:
// no process has them, so the server signals nothing. macOS only, as the server reads a process table only there.
// ---------------------------------------------------------------------------------------------------------

const OLD_ORCH = 'aa0000a1';
const OLD_WORKER = '4d2b08a2';
const transcriptAt = (cwd: string, conversation: string): Record<string, string> => ({
  [`.claude/projects/${cwd.replace(/[^A-Za-z0-9]/g, '-')}/${conversation}.jsonl`]: `${JSON.stringify({ type: 'assistant', message: { model: 'claude-opus-5-5', usage: { input_tokens: 1200 } }, timestamp: '2026-11-23T09:00:00.000Z' })}\n`,
});
const outlivedHome = (home: string): Record<string, string> => {
  const orchDir = `${home}/.config/bulbboard/orchestrator`;
  const at = { kind: 'background', startedAt: Date.now() - 3 * HOUR, status: 'idle', state: 'done' };
  return {
    ...CHECKOUT_FILES,
    '.config/bulbboard/orchestrator/.keep': '',
    'agents.json': JSON.stringify([
      { ...at, pid: 999992, id: OLD_ORCH, sessionId: 'o-conv', name: 'bulbboard-orchestrator', cwd: orchDir },
      { ...at, pid: 999994, id: OLD_WORKER, sessionId: 'w-checkout', name: 'storefront-checkout', cwd: `${home}/code/storefront` },
      { ...at, pid: 999996, id: 'c0ffee01', sessionId: 'w-fresh', name: 'storefront-fresh', cwd: `${home}/code/storefront` },
    ]),
    ...transcriptAt(orchDir, 'o-conv'),
    ...transcriptAt(`${home}/code/storefront`, 'w-checkout'),
    ...fakeProcessTable([
      { pid: 999991, ppid: 1, command: 'claude bg-pty-host' },
      { pid: 999992, ppid: 999991, command: 'claude --bg' },
      { pid: 999993, ppid: 1, command: 'claude bg-pty-host' },
      { pid: 999994, ppid: 999993, command: 'claude --bg' },
    ]),
  };
};
/** Why each live session outlived the login, by name, as the server's state says (null: it runs under this login). */
const outlivedOf = async (server: Parameters<typeof stateOf>[0]): Promise<Record<string, string | null>> => {
  const state = await stateOf(server);
  const all = [...(state.orchestrator.session ? [state.orchestrator.session] : []), ...state.repos.flatMap((r: any) => r.sessions)];
  return Object.fromEntries(all.filter((s: any) => s.live).map((s: any) => [s.name, s.outlived?.why ?? null]));
};

ownServerTest.describe('Restart, on the real server', () => {
  // The login time comes from the console login in `who` (src/outlived.ts): macOS. Both tests are on test/allowed-skips.json for linux.
  ownServerTest.skip(process.platform !== 'darwin', 'a session that outlived a login is found from the console login in who, which macOS has');
  ownServerTest.use({ viewport: { width: 1440, height: 900 }, homeFiles: { of: outlivedHome } });

  ownServerTest('says on the orchestrator’s line and a worker’s row that it started before this login, asks before Restart, offers none to a session under this login, and the server restarts each: the status, `claude stop`, the resume, the state and the page', async ({ app, server }) => {
    const repos = reposActions(app);
    await expect.poll(() => outlivedOf(server), 'the server read the process table').toEqual({ 'bulbboard-orchestrator': 'orphaned', 'storefront-checkout': 'orphaned', 'storefront-fresh': null });
    await openPage(app, 'repos');

    // The orchestrator's line: a few words, Restart first, Open and Stop in its menu; Restart asks, and Cancel restarts nothing.
    await assertLineWord(app, 'Needs a restart');
    await assertLinePrimary(app, 'Restart', 'Restart orchestrator');
    await openLineMenu(app);
    await assertLineMenu(app, ['Open orchestrator', 'Stop orchestrator']);
    await app.page.keyboard.press('Escape');
    await pressLineButton(app, 'Restart orchestrator');
    await assertLineQuestion(app, /^Restart the orchestrator\? It started before you logged in again, so pgrep and copy and paste fail in it\./);
    await answerLineQuestion(app, 'Cancel');
    await assertLineQuestion(app, null);

    // The worker's row: the note and Restart first, Open in its menu; Restart asks under the row, Cancel and Escape close it.
    await app.page.locator('[data-key^="repo:"]', { hasText: SF }).first().click(); // the real page has no ?open=: the body opens from its row
    await expect(repos.row('storefront-checkout').locator('.outlived')).toHaveText('Started before you logged in again; restart it.');
    await repos.moreOf('storefront-checkout').click();
    await expect(repos.openMenu().getByRole('menuitem')).toHaveText(['Open', 'Stop', 'Remove…']);
    await app.page.keyboard.press('Escape');
    await repos.mainButton('storefront-checkout', 'Restart').click();
    await expect(repos.noteOf('storefront-checkout').locator('.confirm p')).toHaveText('Restart storefront-checkout? It started before you logged in again, so pgrep and copy and paste fail in it. It stops and starts again under this login, same conversation; a turn in progress is cut off.');
    await expect(repos.noteOf('storefront-checkout').getByRole('button', { name: 'Cancel', exact: true }), 'focus on Cancel').toBeFocused();
    await repos.noteOf('storefront-checkout').getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(repos.row('storefront-checkout').locator('.confirm')).toHaveCount(0);
    await repos.mainButton('storefront-checkout', 'Restart').click();
    await app.page.keyboard.press('Escape');
    await expect(repos.row('storefront-checkout').locator('.confirm')).toHaveCount(0);
    expect([stopped(server), resumed(server)], 'asking, Cancel and Escape restarted nothing').toEqual([[], []]);
    // A session under this login has no note and no Restart.
    await expect(repos.row('storefront-fresh').locator('.outlived')).toHaveCount(0);
    await expect(repos.mainButton('storefront-fresh', 'Restart')).toHaveCount(0);

    // Confirmed: the server stops the worker, resumes its conversation, and the new session runs under this login.
    expect(await answeredWith(app, 'sessions.restart', async () => {
      await repos.mainButton('storefront-checkout', 'Restart').click();
      await repos.noteOf('storefront-checkout').getByRole('button', { name: 'Restart', exact: true }).click();
    }), 'the server restarted the worker').toBe(200);
    expect(stopped(server), '`claude stop` ran for the worker, once').toEqual([OLD_WORKER]);
    expect(resumed(server), 'and its conversation was resumed').toEqual(['w-checkout']);
    await expect.poll(() => outlivedOf(server), 'the state: the worker runs under this login').toEqual({ 'bulbboard-orchestrator': 'orphaned', 'storefront-checkout': null, 'storefront-fresh': null });
    await expect(repos.row('storefront-checkout').locator('.outlived')).toHaveCount(0);
    await expect(repos.mainButton('storefront-checkout', 'Restart')).toHaveCount(0);

    // The orchestrator, confirmed from its line.
    await pressLineButton(app, 'Restart orchestrator');
    expect(await answeredWith(app, 'sessions.restart', () => answerLineQuestion(app, 'Restart orchestrator')), 'the server restarted the orchestrator').toBe(200);
    expect(stopped(server)).toEqual([OLD_WORKER, OLD_ORCH]);
    expect(resumed(server)).toEqual(['w-checkout', 'o-conv']);
    await expect.poll(() => outlivedOf(server)).toEqual({ 'bulbboard-orchestrator': null, 'storefront-checkout': null, 'storefront-fresh': null });
    expect((await stateOf(server)).orchestrator.session.id, 'a new session holds the orchestrator’s conversation').not.toBe(OLD_ORCH);
    await assertLinePrimary(app, 'Open', 'Open orchestrator');
    await expect(app.page.locator('#orchestrator-line .now-orch-word')).not.toHaveText('Needs a restart');
  });

  ownServerTest('lists the orchestrator in Calls for you with Restart, which the server runs at once: the status, `claude stop`, the resume, the state and the call gone', async ({ app, server }) => {
    const inbox = inboxActions(app);
    await expect.poll(async () => (await stateOf(server)).needsYou.map((n: any) => n.kind), 'the server lists the call').toContain('outlived');
    await inbox.open();
    await inbox.assertNeedsSay([/The orchestrator started before you logged in again.*pgrep and copy and paste fail in it/]);
    expect(await answeredWith(app, 'sessions.restart', () => inbox.pressNeed('Restart')), 'the server restarted it').toBe(200);
    expect([stopped(server), resumed(server)]).toEqual([[OLD_ORCH], ['o-conv']]);
    await expect.poll(async () => (await stateOf(server)).needsYou.map((n: any) => n.kind), 'the call is gone from the state').not.toContain('outlived');
    await inbox.assertNeedsSay([], [/The orchestrator started before you logged in again/]);
  });
});
