// Tasks on the demo build: the tokens a session and a task spent (was tokens-page.test.ts, 5 tests), and the
// orchestrator's band and board that top every section (was orch-board-page.test.ts, 10). State the test makes
// (states.ts) is served in place of the demo's own; every action the page sends is recorded by the demo, never run.
import { reposActions } from './actions/repos.ts';
import { boardActions, tasksActions } from './actions/tasks.ts';
import { demoTest as test, expect, ownServerTest } from './fixtures.ts';
import type { RealServer } from './fixtures.ts';
import { assertCurrentInRail, assertEmptyView, assertNoEmptyView, emptyOffCentre, assertRailOrder, assertShownViews, openPage, pollNow } from './global.ts';
import { stateOf, stopped, storeOf } from './server.ts';
import { type DemoState, demoState } from '../../src/demo.ts';
import type { Task, WorkerLamp } from '../../src/tasks.ts';
import { parseColor, ratio } from '../lamp-contrast.ts';
import { ORCH_ID, ORCH_NOW, machine, orchestratorOutlived, orchestratorWorking, session, task, usage } from './states.ts';

test.describe('tokens', () => {
  test('writes the tokens, the model and the signs of every session and task, says unknown where nothing was read, and Activity has no list of the costliest tasks, whatever the tasks cost today', async ({ app }) => {
    // Two tests' journeys in one (merged within this spec): two tests' time.
    test.setTimeout(test.info().timeout * 2);
    const tasks = tasksActions(app);
    const repos = reposActions(app);
    const state = machine([
      session('hog', { usage: usage(1_240_000, ['above-average', 'large-context']) }),
      session('long', { usage: usage(950, ['long-output'], { model: 'sonnet-5-5' }) }),
      session('calm', { usage: usage(8_400) }),
      session('fresh', { usage: null }),
      session('older-server'),
    ]);
    state.tasks = {
      items: [
        task('t1', 'Runaway', {}, { usage: usage(2_400_000, ['above-average', 'large-context', 'long-output']) }),
        task('t2', 'Partly known', {}, { usage: usage(310_000, [], { sessions: { known: 1, of: 2 } }) }),
        task('t3', 'No transcript', {}, { usage: null }),
        task('t4', 'Done and counted', { state: 'done', finishedAt: Date.now() }, { usage: usage(8_400) }),
        task('t5', 'Nobody on it', { state: 'next', worker: null }, { usage: null }),
        task('t6', 'Older server', {}),
        task('t7', 'Yesterday', {}, { usage: usage(500, [], { today: 0 }) }),
        task('t8', 'Mid', {}, { usage: usage(40_000) }),
        task('t9', 'Larger', {}, { usage: usage(120_000) }),
        task('t10', 'Smallest today', {}, { usage: usage(3_000) }),
      ],
      unplanned: [],
    };
    app.demo.useState(state);

    // Activity: tasks with tokens today, and no list of them (it had one, the costliest, until it left for Tasks' cards).
    await tasks.openActivity();
    await tasks.assertNoCostliest();

    // Repos: a line in each session's detail, shut until its button is pressed, the signs marked, the numbers of the cache in the title.
    await repos.open('storefront');
    await repos.assertDetailOpen('hog', false);
    for (const name of ['hog', 'long', 'calm', 'fresh', 'older-server']) await repos.clickDetails(name);
    await repos.assertDetailOpen('hog', true);
    await repos.assertTokensLine('hog', '1.2M new tokens · opus · above 3× average · large context');
    await repos.assertTokensLine('long', '950 new tokens · sonnet · long output');
    await repos.assertTokensLine('calm', '8k new tokens · opus');
    await repos.assertTokensLine('fresh', 'tokens unknown');
    await repos.assertNoTokensLine('older-server');
    await repos.assertTokenMarks(2, 3);

    // Tasks: on each card, how many of its sessions are counted, unknown where there is no transcript, nothing where nobody works.
    await tasks.fromRail();
    await tasks.assertCardTokens('t1', '2.4M new tokens · opus · above 3× average · large context · long output');
    await tasks.assertCardTokens('t2', '310k new tokens · opus · 1 of 2 sessions counted');
    await tasks.assertCardTokens('t3', 'tokens unknown');
    await tasks.assertCardTokens('t4', '8k new tokens · opus');
    await tasks.assertCardTokens('t5', null); // a task nobody works on has no tokens, known or unknown
    await tasks.assertCardTokens('t6', null); // an older server says nothing
    await tasks.assertCardTokens('t7', '500 new tokens · opus');
  });
});

const LONG_ERROR =
  'Could not open the orchestrator: Terminal.app did not answer within 20 s (osascript exited with 1: execution error: Not authorized to send Apple events to Terminal. (-1743)) in /Users/ada/.config/bulbboard/orchestrator';

test.describe('the orchestrator’s band and board', () => {
  test('keeps the band to its lamp, a short state and a mark when an action failed, and holds the whole error in the board, with Try again and Copy', async ({ app }) => {
    const orch = tasksActions(app);
    await app.page.clock.setFixedTime(ORCH_NOW);
    app.demo.useState(orchestratorWorking());
    await orch.openBand('Working');
    await orch.failOpen(LONG_ERROR);
    // The band: the state stays, the error is not in it, a mark and a short sentence say the last action failed; nothing cut at any width.
    await orch.assertBandFailed('Working', /Could not|Terminal\.app|osascript/);
    for (const width of [320, 768, 1440]) {
      await orch.resize(width);
      await orch.assertNothingCutInBand(`${width} px`);
    }

    // The board: the whole message, what failed, and on a phone the error wraps and nothing scrolls sideways.
    await orch.openBoard();
    await orch.assertBoardError(LONG_ERROR, /^Open orchestrator · /);
    await orch.resize(320, 640);
    await orch.assertBoardFits();
    await orch.resize(1440);
    await orch.copyError();
    await orch.assertCopied(LONG_ERROR);

    const before = (await app.demo.sent()).length;
    await orch.tryAgain();
    await orch.assertBoardErrorGone();
    expect((await app.demo.sent()).slice(before), 'the same action again').toEqual([{ action: 'orchestrator.open', body: {} }]);
    await orch.assertBandMark(false);
  });

  test('opens the board from the band’s state and lamp, and shows its state, tasks, what waits on you and a day when it started before midnight; focus stays in and Escape gives it back', async ({ app }) => {
    const orch = tasksActions(app);
    await app.page.clock.setFixedTime(ORCH_NOW);
    app.demo.useState(orchestratorWorking());
    await orch.openBand('Working');
    await orch.assertBandOpensDialog();
    await orch.openBoard();
    await orch.assertBoardOpen();
    await orch.assertCloseFirst();

    await orch.assertBoardState('Working', /^Last activity (just now|\d+ s ago|\d+ min ago) · Running since 11:00(\s?AM)? \(3 h ago\) · Opus 5\.5 xhigh$/);
    await orch.assertBoardLamp('busy'); // the orchestrator's own lamp: working
    await orch.assertBoardList('In progress', [
      't5 Idempotency keys for refunds payments-idempotency: Calling (waiting for you)',
      't6 Checkout v2: the address form storefront-checkout: Working',
      't7 Contrast pass on the design tokens design-tokens: Idle',
    ]);
    // A call, a worker at work, and an idle worker that is quiet and says idle.
    await orch.assertBoardTaskLamps([['waiting', 'waiting'], ['busy', 'busy'], ['quiet', 'idle']]);
    await orch.assertBoardGroups(['In progress 3', 'To do 4', 'Waits on you']);
    await orch.assertBoardList('To do', ['t8 Terraform 1.9 upgrade follow-up', 't9 Backfill October for the data pipeline', 't10 Rewrite the getting-started page']);
    await orch.assertBoardList('Waits on you', ['payments-idempotency asks for your permission']);
    await orch.assertBoardLinks('+1 more in Tasks', /^Inbox: \d+ needs? you$/);
    await orch.assertBoardNoError();
    await orch.tabAround();

    await orch.closeBoard();
    await orch.assertBoardShut();
    await orch.assertFocusOnBand();
    await orch.openBoardFromLamp();
    await orch.assertBoardOpen();
    // The page redraws the band while the board is open (a task went): the button that opened it is a new one,
    // and focus still comes back to the band when the board closes.
    const fewer = orchestratorWorking();
    fewer.tasks!.items = fewer.tasks!.items.slice(0, -1);
    app.demo.useState(fewer);
    await app.demo.pollNow();
    await orch.closeBoard();
    await orch.assertBoardShut();
    await orch.assertFocusOnBand();
    await orch.pressTasksLink();
    await expect(app.page).toHaveURL(/#\/tasks$/);
    await orch.assertBoardShut(); // the tasks link does not open it

    // Started before midnight: the day is named too, whatever the time zone.
    const early = new Date(2026, 10, 16, 1, 0).getTime();
    await app.page.clock.setFixedTime(early);
    app.demo.useState(orchestratorWorking(early));
    await orch.reopen();
    await orch.openBoard();
    await expect(app.page.locator('#orch-board .orch-board-facts')).toHaveText(/Running since Sun, Nov 15, 10:00(\s?PM)? \(3 h ago\)/);
  });

  test('opens the terminal from the board, closing it first, asks before Stop and Restart, and sends Restart only when confirmed', async ({ app }) => {
    const orch = tasksActions(app);
    await app.page.clock.setFixedTime(ORCH_NOW);
    app.demo.useState(orchestratorWorking());
    await orch.openBand('Working');
    await orch.openBoard();
    await orch.assertBoardActions(['Open', 'Stop']); // what the band and its menu offer for a live orchestrator under this login

    await orch.pressInBoard('Open');
    await orch.assertBoardShut();
    await expect.poll(() => app.demo.sent('orchestrator.open')).toEqual([{ action: 'orchestrator.open', body: {} }]);

    await orch.openBoard();
    await orch.pressInBoard('Stop');
    await orch.assertBoardQuestion(/^Stop the orchestrator\? The conversation is kept/, 'orch-board:stop-cancel');
    await orch.closeBoard(); // Escape there cancels only the question
    await orch.assertBoardQuestion(null);
    await orch.assertBoardOpen();
    expect(await app.demo.sent('sessions.stop'), 'nothing was stopped by asking').toEqual([]);
    // Also with focus outside the question: Escape takes the question away, not the board.
    await orch.pressInBoard('Stop');
    await orch.focusBoardClose();
    await orch.closeBoard();
    await orch.assertBoardQuestion(null);
    await orch.assertBoardOpen();
    // Confirming Stop is proven on the real server, below.

    // Started before this login: the band says only that it needs a restart; the board says why and asks before Restart.
    app.demo.useState(orchestratorOutlived());
    await orch.reopen();
    await orch.assertBandWord('Needs a restart');
    await orch.openBoard();
    await orch.assertBoardState('Started before you logged in again; restart it', /./);
    await orch.assertBoardActions(['Restart', 'Open', 'Stop']);
    await orch.pressInBoard('Restart');
    await orch.assertBoardQuestion(/^Restart the orchestrator\?/);
    expect(await app.demo.sent('sessions.restart'), 'asking sends nothing').toEqual([]);
    await orch.answerInBoard('Restart orchestrator');
    await expect.poll(() => app.demo.sent('sessions.restart')).toEqual([{ action: 'sessions.restart', body: { id: ORCH_ID } }]);
  });
});

// Stop on the real server: its fake `claude` lists the orchestrator (a background session in the orchestrator's own
// folder) and takes it off the list when it is stopped. Restart and Open are proven by the request alone, above: a
// session that outlived a login needs the Mac's login time, and Open starts a Terminal window.
const orchestratorAt = (home: string) => ({
  pid: 1, id: 'aa000001', cwd: `${home}/.config/bulbboard/orchestrator`, kind: 'background', startedAt: Date.now() - 3 * 60 * 60_000,
  sessionId: 'o-conv', name: 'bulbboard-orchestrator', status: 'busy', state: 'working',
});

ownServerTest.describe('the orchestrator on the real server', () => {
  ownServerTest.use({ homeFiles: { of: (home) => ({ 'agents.json': JSON.stringify([orchestratorAt(home)]) }) } });

  ownServerTest('asks before Stop, and once confirmed the server stops it: the status, `claude stop`, and the band and board that follow', async ({ app, server }) => {
    const orch = tasksActions(app);
    await orch.openBand();
    await orch.assertBandWord('Working');
    await orch.openBoard();
    await orch.pressInBoard('Stop');
    await orch.assertBoardQuestion(/^Stop the orchestrator\? The conversation is kept/, 'cancel');
    await orch.closeBoard(); // Escape there cancels only the question
    await orch.assertBoardQuestion(null);
    expect(stopped(server), 'asking stopped nothing').toEqual([]);

    await orch.pressInBoard('Stop');
    expect(await orch.answerInBoardAnswered('Stop orchestrator', 'sessions.stop'), 'the server stopped it').toBe(200);
    expect(stopped(server), '`claude stop` ran for the orchestrator, once').toEqual(['aa000001']);
    await orch.assertBandWord('Not started');
    await orch.assertBoardStateWord('Not started');
  });
});

// ---------------------------------------------------------------------------------------------------------
// The task board (was tasks-page, 24 tests). What the board draws from a state (the lists, what each worker shows, the
// counts, the band's line, the repo chips, the cards' buttons, a session no task has, steps, a report and a spec as
// text) runs on the demo build. Every action on a task runs on the real server, from a task store in its home: New
// task, Edit and its refusals, Move, Accept and Drop of a proposal, Clear finished, Acknowledge a report
// and Accept a spec, each with the status, `worklist.json`, the state and the page.
// ---------------------------------------------------------------------------------------------------------

const DAY = 24 * 60 * 60_000;
/** Task ids as the board numbers them. */
const tid = (n: number) => `t${n}`;
const boardTask = (n: number, title: string, state: Task['state'], extra: Partial<Task> = {}): Task => ({
  id: tid(n), title, note: '', state, order: n, worker: null, sessionId: null, repo: null, model: null, effort: null, branch: null, release: null,
  addedAt: Date.now() - 20 * DAY, startedAt: null, finishedAt: null, addedBy: null, changes: [], ...extra,
});

/** A board with a task of every kind, and the lamp each worker shows. */
function board(): DemoState {
  const state = demoState(Date.now());
  const now = Date.now();
  const running: Array<[Task['state'], WorkerLamp, string]> = [
    ['waiting-for-you', 'waiting', 'Prompt worker'],
    ['in-progress', 'busy', 'Busy worker'],
    ['in-progress', 'idle', 'Idle worker'],
    ['in-progress', 'limited', 'Limited worker'],
    ['in-progress', 'stopped', 'Stopped worker'],
    ['in-progress', 'off', 'Missing worker'],
  ];
  const tasks: Task[] = [
    ...running.map(([taskState, lamp, title], i) => boardTask(i + 1, title, taskState, { worker: `w-${lamp}`, model: 'opus', effort: 'high', branch: `branch-${lamp}`, note: i === 0 ? 'Needs the migration approved.' : '' })),
    boardTask(7, 'First planned', 'next'),
    boardTask(8, 'Second planned', 'next', { note: 'With a note.' }),
    boardTask(9, 'Third planned', 'next'),
    boardTask(10, 'Shipped today', 'done', { finishedAt: now, release: '1.8.2' }),
    boardTask(11, 'Dropped today', 'dropped', { finishedAt: now }),
    boardTask(12, 'Shipped yesterday', 'done', { finishedAt: now - 2 * DAY, release: '1.8.0' }),
    boardTask(13, 'Shipped long ago', 'done', { finishedAt: now - 9 * DAY }),
  ];
  const lampOf = new Map(running.map(([, lamp, title]) => [title, lamp] as const));
  state.tasks = { items: tasks.map((t) => ({ ...t, session: lampOf.get(t.title) ?? null, steps: null })), unplanned: [] };
  return state;
}
/** No task, while sessions no task has run (the demo's two): Tasks starts empty all the same. */
const emptyBoard = () => {
  const state = board();
  state.tasks = { items: [], unplanned: demoState(Date.now()).tasks.unplanned };
  return state;
};

/** `n` finished tasks, the newest first, one in seven dropped, an hour apart (the oldest past a week from 169 on). */
const finishedTasks = (n: number): Task[] =>
  Array.from({ length: n }, (_, i) => boardTask(100 + i, `Finished ${i + 1}`, i % 7 === 3 ? 'dropped' : 'done', { finishedAt: Date.now() - (i + 1) * HOUR }));
const HOUR = 60 * 60_000;

/** The colour an element draws behind itself: its own background, or the first one under it. */
const backdropOf = (el: Element): string => {
  for (let e: Element | null = el; e; e = e.parentElement) {
    const bg = getComputedStyle(e).backgroundColor;
    if (bg && !/rgba\(0, 0, 0, 0\)|transparent/.test(bg)) return bg;
  }
  return getComputedStyle(document.documentElement).backgroundColor;
};

test.describe('the task board on the demo', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('draws To do, In progress and Done in the Tasks section with the counts, each tile’s state in words beside its lamp, the gold edge of In progress, and one line of it in the band; its empty view when there is no task, even with sessions running', async ({ app }) => {
    const tasks = boardActions(app);
    app.demo.useState(board());
    await tasks.open();
    await assertShownViews(app, ['view-tasks']);
    await expect.poll(() => app.page.locator('#view-tasks > *').evaluateAll((es) => es.map((e) => e.id || e.className).join(' ')), 'the board and its live region are in the section').toBe('view-head task-bar task-form task-board task-status');
    await expect(app.page.getByRole('region', { name: 'Tasks', exact: true })).toBeVisible(); // the section is named by its heading
    await tasks.assertCounts('6 in progress · 3 to do · 1 done today');
    await tasks.assertColumns(['To do', 'In progress', 'Done']);
    await expect.poll(() => app.page.locator('#task-board .task-column').evaluateAll((cs) => cs.map((c) => (c as HTMLElement).dataset.column)), 'reading and Tab order follow the columns').toEqual(['to-do', 'in-progress', 'done']);
    await tasks.assertTitles('In progress', ['Prompt worker', 'Busy worker', 'Idle worker', 'Limited worker', 'Stopped worker', 'Missing worker']);
    await tasks.assertTitles('To do', ['First planned', 'Second planned', 'Third planned']);
    await tasks.assertTitles('Done', ['Shipped today', 'Dropped today', 'Shipped yesterday', 'Shipped long ago']);
    await expect(app.page.locator('#task-board details'), 'nothing folded away').toHaveCount(0);

    // What each tile says it is: the look of its lamp, the state behind it, the words; only a call and a worker at work are not quiet.
    const states = (name: string) =>
      app.page.getByRole('list', { name, exact: true }).locator('.board-tile-status').evaluateAll((ps) => ps.map((p) => ({ lamp: p.querySelector('.lamp')?.getAttribute('data-state'), activity: p.querySelector('.lamp')?.getAttribute('data-activity'), text: p.querySelector('.board-tile-state')?.textContent })));
    await expect
      .poll(() => states('In progress'))
      .toEqual([
        { lamp: 'waiting', activity: 'waiting', text: 'w-waiting: Calling (waiting for you)' },
        { lamp: 'busy', activity: 'busy', text: 'w-busy: Working' },
        { lamp: 'quiet', activity: 'idle', text: 'w-idle: Idle' },
        { lamp: 'quiet', activity: 'limited', text: 'w-limited: At the plan limit' },
        { lamp: 'quiet', activity: 'stopped', text: 'w-stopped: Stopped' },
        { lamp: 'quiet', activity: 'off', text: 'w-off: No session' },
      ]);
    await expect.poll(() => states('To do').then((all) => all.map((s) => s.text))).toEqual(['To do', 'To do', 'To do']);
    await expect.poll(() => states('Done').then((all) => all.map((s) => [s.activity, s.text?.split(' · ')[0]]))).toEqual([['ok', 'Released in 1.8.2'], ['stopped', 'Dropped'], ['ok', 'Released in 1.8.0'], ['ok', 'Done']]);
    await tasks.assertCardPart(tid(1), 'note', 'Needs the migration approved.');

    // The edge: gold on In progress, red on one waiting for you, none on the others; 3 px on the left only.
    const edges = await app.page.locator('#task-board .task').evaluateAll((cards) => {
      const colour = (v: string) => {
        const d = document.createElement('div');
        d.style.color = `var(${v})`;
        document.body.append(d);
        const c = getComputedStyle(d).color;
        d.remove();
        return c;
      };
      const gold = colour('--gold');
      const red = colour('--lamp-call-ring');
      return cards.map((e) => {
        const s = getComputedStyle(e);
        const group = (e.closest('.task-column') as HTMLElement).dataset.column;
        return { group, edge: s.borderLeftColor === red ? 'red' : s.borderLeftColor === gold ? 'gold' : 'other', width: s.borderLeftWidth, right: s.borderRightWidth, waiting: (e as HTMLElement).dataset.state === 'waiting-for-you' };
      });
    });
    expect(edges.some((e) => e.edge === 'gold'), 'a gold row is checked').toBe(true);
    for (const e of edges) {
      expect([e.width, e.right], `${e.group}: a 3 px left edge, nothing on the right`).toEqual(['3px', '1px']);
      expect(e.edge, `${e.group} edge`).toBe(e.group !== 'in-progress' ? 'other' : e.waiting ? 'red' : 'gold');
    }

    // The band keeps one line of it, a link to the section.
    await tasks.open('repos');
    await expect.poll(() => app.page.locator('#orchestrator > *').evaluateAll((es) => es.map((e) => e.id).join(' ')), 'the band is its heading and one line').toBe('orchestrator-title orchestrator-line');
    await expect.poll(() => app.page.locator('#orchestrator-line > *').evaluateAll((es) => es.map((e) => e.className.split(' ')[0])), 'lamp, state, tasks and its button on one line').toEqual(['jack-socket', 'now-orch-state', 'now-orch-tasks', 'now-orch-actions']);
    const link = app.page.locator('#orchestrator-line').getByRole('link', { name: /^Tasks:/ });
    await expect(link).toHaveText('Tasks: 6 in progress · 3 to do');
    await link.click();
    await assertShownViews(app, ['view-tasks']);
    await assertCurrentInRail(app, 'tasks');

    // No task, two sessions no task has running: the board starts empty, its drawing and line in the board's
    // place, with no counts, no repo filter and no tile; New task stays where it is.
    const empty = emptyBoard();
    expect(empty.tasks.unplanned.length, 'sessions with no task run').toBeGreaterThan(0);
    app.demo.useState(empty);
    await tasks.open('tasks', { load: 'empty' });
    await assertEmptyView(app.page.locator('#task-board'), 'tasks');
    await expect(app.page.locator('#task-board').getByRole('list')).toHaveCount(0);
    await expect(app.page.locator('#task-board .task')).toHaveCount(0);
    await expect(app.page.locator('#task-counts')).toBeHidden();
    await expect(app.page.locator('#task-repos')).toBeHidden();
    await expect(app.page.getByRole('button', { name: 'New task' })).toBeVisible();
    // Its content is a full-width board, so the empty view stands on the board's middle (every other view keeps it
    // left aligned): the drawing's ink and the line, at a desktop width and a phone's.
    const size = app.page.viewportSize()!;
    for (const width of [1440, 390]) {
      await app.page.setViewportSize({ width, height: 900 });
      const off = await emptyOffCentre(app.page.locator('#task-board .empty-view'));
      expect(off.ink, `the drawing on the board's middle at ${width} px`).toBeLessThanOrEqual(1);
      expect(off.line, `the line on the board's middle at ${width} px`).toBeLessThanOrEqual(1);
    }
    await app.page.setViewportSize(size);
    await expect(app.page.locator('#orchestrator-line').getByRole('link', { name: /^Tasks:/ })).toHaveText('Tasks: No tasks yet');
    // The first task added lands on the board: the empty view goes, the columns and the counts come.
    await tasks.openNewTask();
    await tasks.fillTaskForm({ title: 'The first one' });
    await tasks.pressInForm('Add task');
    await tasks.assertTitles('To do', ['The first one']);
    await assertNoEmptyView(app.page.locator('#task-board'));
    await tasks.assertCounts('0 in progress · 1 to do · 0 done today');
  });

  test('lists In progress as Calling, Working, Quiet in the plan’s order, moves a tile when its lamp changes with no reload, and keeps the columns To do, In progress, Done side by side while a phone puts In progress on top', async ({ app }) => {
    const tasks = boardActions(app);
    // Plan order t1..t6; lamps shuffled so neither the plan order nor the lamp alone gives the list.
    const lamps: Array<[WorkerLamp | null, string]> = [['idle', 'Quiet first'], ['busy', 'Working first'], ['waiting', 'Calling first'], [null, 'No session'], ['busy', 'Working second'], ['waiting', 'Calling second']];
    const withLamps = (now: Array<WorkerLamp | null>): DemoState => {
      const state = board();
      state.tasks.items = [
        ...lamps.map(([, title], i) => ({ ...boardTask(i + 1, title, 'in-progress', { worker: `w${i + 1}` }), session: now[i] ?? 'off', steps: null })),
        ...state.tasks.items.filter((t) => t.state !== 'in-progress' && t.state !== 'waiting-for-you'),
      ];
      return state;
    };
    app.demo.useState(withLamps(lamps.map(([lamp]) => lamp)));
    await tasks.open();
    await tasks.assertTitles('In progress', ['Calling first', 'Calling second', 'Working first', 'Working second', 'Quiet first', 'No session']);
    await tasks.assertTitles('To do', ['First planned', 'Second planned', 'Third planned']);

    // A worker's state changes: its tile moves to its place at the next poll, the page is not reloaded.
    await app.page.evaluate(() => ((window as unknown as { stayed: boolean }).stayed = true));
    await app.demo.tweakState((s, next) => (next as Array<string | null>).forEach((lamp, i) => (s.tasks.items.find((t: any) => t.id === `t${i + 1}`).session = lamp ?? 'off')), ['idle', 'busy', 'idle', null, 'waiting', 'waiting']);
    await pollNow(app);
    await tasks.assertTitles('In progress', ['Working second', 'Calling second', 'Working first', 'Quiet first', 'Calling first', 'No session']);
    expect(await app.page.evaluate(() => (window as unknown as { stayed?: boolean }).stayed), 'no reload').toBe(true);

    // Wide: side by side, To do, In progress, Done. A phone, until the columns sit side by side: In progress above To do.
    const lefts = () => app.page.locator('#task-board .task-column').evaluateAll((cs) => cs.map((c) => [(c as HTMLElement).dataset.column, Math.round(c.getBoundingClientRect().left), Math.round(c.getBoundingClientRect().top)] as const));
    for (const [width, phone] of [[1440, false], [1100, false], [900, true], [320, true]] as const) {
      await app.page.setViewportSize({ width, height: 900 });
      if (phone) {
        await expect.poll(async () => (await lefts()).map(([id]) => id).join(), `${width} px`).toBe('to-do,in-progress,done');
        await expect.poll(async () => { const c = await lefts(); return new Set(c.map(([, l]) => l)).size === 1; }, `${width} px: one column`).toBe(true);
        await expect.poll(async () => { const c = Object.fromEntries((await lefts()).map(([id, , top]) => [id, top])); return [c['in-progress']! < c['to-do']!, c['to-do']! < c.done!]; }, `${width} px: In progress, To do, Done from the top`).toEqual([true, true]);
      } else {
        await expect.poll(async () => { const c = await lefts(); return c.every(([, , top]) => top === c[0]![2]) && c[0]![1] < c[1]![1] && c[1]![1] < c[2]![1]; }, `${width} px: To do, In progress, Done left to right`).toBe(true);
      }
    }
  });

  test('opens Tasks from the rail, the phone’s bar and its key, second in the rail with a dot while tasks run, and names the task a waiting worker holds up in its Inbox entry', async ({ app }) => {
    const state = board();
    const waiting = state.needsYou.find((n) => n.kind === 'waiting')!;
    if (waiting.kind === 'waiting') waiting.task = { id: tid(1), title: 'Idempotency keys for refunds' };
    app.demo.useState(state);
    await openPage(app, 'repos');
    await expect.poll(() => app.page.locator('#views a').evaluateAll((as) => as.map((a) => (a as HTMLElement).dataset.view))).toEqual(['repos', 'tasks', 'roadmap', 'decisions', 'inbox', 'notes', 'activity', 'health', 'team', 'agents']);
    await expect.poll(() => app.page.locator('#tabbar a').evaluateAll((as) => as.map((a) => (a as HTMLElement).dataset.view))).toEqual(['repos', 'tasks', 'inbox', 'terminal', 'roadmap', 'decisions', 'notes', 'activity', 'health', 'team', 'agents']);
    await assertRailOrder(app, 'repos', 'tasks');
    await expect(app.page.getByRole('navigation', { name: 'Views' }).getByRole('link', { name: 'Tasks, 6 in progress', exact: true })).toBeVisible();
    await expect(app.page.locator('#views [data-dot="tasks"]'), 'a dot while tasks are in progress').toHaveAttribute('data-tone', 'busy');
    for (const [key, view] of [['2', 'tasks'], ['1', 'repos'], ['3', 'inbox']] as const) {
      await app.page.keyboard.press(key);
      await expect(app.page).toHaveURL(new RegExp(`#/${view}`));
    }
    await assertShownViews(app, ['view-inbox']);
    // The one call that waits is in the call slot, with the task it holds up.
    await expect(app.page.locator('#now-call')).toContainText('Task t1: Idempotency keys for refunds');
  });

  test('keeps a tile to its title (the one button that opens its details), its grip and its state, and puts every action in the details: Start, Edit, Drop, Move to, Up and Down in To do, Accept on a proposal, none on a finished task, who added and moved each; the repo chips remembered, Clear finished only for one older than a week', async ({ app }) => {
    const tasks = boardActions(app);
    const state = board();
    const orchestrator = { kind: 'orchestrator' } as const;
    state.tasks.items = [
      ...state.tasks.items.map((t) =>
        t.title === 'First planned' ? { ...t, addedBy: orchestrator } : t.title === 'Shipped today' ? { ...t, addedBy: { kind: 'page' as const }, changes: [{ to: 'in-progress' as const, by: orchestrator, at: 1 }, { to: 'done' as const, by: { kind: 'page' as const }, at: 2 }] } : t,
      ),
      { ...boardTask(14, 'Retry the upload', 'proposed', { addedBy: { kind: 'session', sessionId: 'w5-conv', name: 'w5' } }), session: null, steps: null },
      { ...boardTask(15, 'From a shell', 'proposed', { addedBy: { kind: 'cli' } }), session: null, steps: null },
    ];
    app.demo.useState(state);
    await tasks.open();
    // A tile: its title opens its details (a dialog, named by its id and title); its grip drags it; nothing else.
    await tasks.assertButtonNames('To do', ['t7 First planned', 'Move t7 First planned', 't8 Second planned', 'Move t8 Second planned', 't9 Third planned', 'Move t9 Third planned']);
    await tasks.assertButtonNames('Done', [`${tid(10)} Shipped today`, `${tid(11)} Dropped today`, `${tid(12)} Shipped yesterday`, `${tid(13)} Shipped long ago`]); // a finished task is not dragged
    await expect(app.page.locator('#task-board .task-open'), 'every title opens a dialog').toHaveCount(15);
    await expect(app.page.locator('#task-board .task-open:not([aria-haspopup="dialog"])')).toHaveCount(0);
    await expect(app.page.locator('#task-board .board-grip:not([aria-describedby="task-drag-help"])'), 'every grip says how to drag it').toHaveCount(0);

    // Proposals: a group of their own at the top of To do, inside a boundary, each tile saying who proposed it.
    await expect(app.page.locator('[data-column="to-do"] .task-proposed + [data-drop-zone="todo"]'), 'Proposed stands above To do').toHaveCount(1);
    await expect(app.page.locator('.task-proposed .task-proposed-title')).toHaveText('Proposed (2)');
    expect(await app.page.locator('.task-proposed').evaluate((g) => getComputedStyle(g).borderTopStyle), 'a visible boundary').toBe('dashed');
    await tasks.assertTitles('Proposed', ['Retry the upload', 'From a shell']);
    await tasks.assertCardPart(tid(14), 'state', 'Proposed by w5');
    await tasks.assertCounts('6 in progress · 3 to do · 2 proposed · 1 done today');

    // The details hold every action, by the task's state, and who added and moved it.
    const details: Array<[string, string, string[], RegExp | string]> = [
      [tid(7), 't7 First planned', ['Start', 'Drop', 'In progress', 'Done', 'More actions for First planned', 'Edit First planned', 'Move First planned up', 'Move First planned down'], 'Added by the orchestrator'],
      [tid(14), `${tid(14)} Retry the upload`, ['Accept Retry the upload into To do', 'Drop Retry the upload', 'To do', 'In progress', 'Done'], 'Added by w5'],
      [tid(15), `${tid(15)} From a shell`, ['Accept From a shell into To do', 'Drop From a shell', 'To do', 'In progress', 'Done'], 'Added by the CLI outside a session'],
      [tid(2), 't2 Busy worker', ['Drop', 'To do', 'Done', 'More actions for Busy worker', 'Edit Busy worker'], /^Added /],
      [tid(10), 't10 Shipped today', [], 'Added by you · started by the orchestrator · done by you'],
    ];
    for (const [id, name, actions, by] of details) {
      await tasks.openDetail(id);
      await tasks.assertDetail(name);
      await tasks.assertDetailActions(actions);
      await tasks.assertDetailPart('by', by);
      await tasks.closeDetail();
    }
    await tasks.openDetail(tid(7));
    await expect.poll(() => app.page.locator('#task-detail [aria-disabled="true"]').evaluateAll((bs) => bs.map((b) => b.getAttribute('aria-label'))), 'the end one says it cannot move').toEqual(['Move First planned up']);
    await tasks.closeDetail();
    await tasks.openDetail(tid(10));
    await expect(app.page.locator('#task-detail footer')).toHaveText('A finished task stays in Done until Clear finished takes it.');
    await tasks.closeDetail();
    await tasks.assertHasButton('Clear finished older than a week', true);

    // The repo chips: All first, every repo the tasks are in and No repo (a task in none), a tile's repo, the choice kept in this browser.
    app.demo.useState(demoState(Date.now()));
    await tasks.open('tasks', { load: 'chips' });
    const chips = app.page.getByRole('group', { name: 'Show the tasks of' }).getByRole('button');
    await expect(chips).toHaveText(['All', 'data-pipeline', 'design-system', 'infra', 'mobile-app', 'payments-api', 'storefront', 'No repo']);
    await expect.poll(() => chips.evaluateAll((bs) => bs.map((b) => b.getAttribute('aria-pressed')))).toEqual(['true', 'false', 'false', 'false', 'false', 'false', 'false', 'false']);
    await expect(app.page.locator('#task-repos .board-filter-on'), 'while it shows all, the filter says nothing').toHaveCount(0);
    await tasks.assertCardPart('t6', 'repo', 'Repo: storefront');
    await tasks.chooseRepo('storefront');
    await expect(app.page.locator('#task-repos .board-filter-on'), 'the filter says in words that it is on').toHaveText('Only storefront');
    // The session no task has in storefront is not on the board, nor in its counts.
    await tasks.assertTitles('In progress', ['Checkout v2: the address form']);
    await expect(app.page.getByRole('list', { name: 'To do' }).getByRole('listitem')).toHaveText(['Nothing planned.']);
    await tasks.assertCounts(/^1 in progress · 0 to do/);
    await tasks.open('tasks', { load: 'chips-again' });
    await expect(chips.filter({ hasText: /^storefront$/ }), 'still storefront after a load').toHaveAttribute('aria-pressed', 'true');
    // No repo: the tasks in none, and the counts count what shows.
    await tasks.chooseRepo('No repo');
    await expect(app.page.locator('#task-repos .board-filter-on')).toHaveText('Only no repo');
    await expect(app.page.locator('#task-board .task-column .task:not(:has(.task-repo))'), 'every tile shown is in no repo').toHaveCount(await app.page.locator('#task-board .task-column .task').count());
    await expect(app.page.locator('#task-board .task-column .task-repo')).toHaveCount(0);
    await tasks.assertTitles('To do', ['Rewrite the getting-started page']);
    await tasks.assertTitles('In progress', []);
    await tasks.assertCounts(/^0 in progress · 1 to do/);
    await tasks.open('tasks', { load: 'no-repo-again' });
    await expect(chips.filter({ hasText: /^No repo$/ }), 'still No repo after a load').toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => app.page.evaluate(() => localStorage.getItem('bulbboard-task-repo'))).toBe('none');
    await tasks.chooseRepo('All');
    await expect.poll(() => app.page.evaluate(() => localStorage.getItem('bulbboard-task-repo'))).toBe('all');

    // Nothing finished more than a week ago: no Clear.
    const recent = board();
    recent.tasks.items = recent.tasks.items.filter((t) => t.title !== 'Shipped long ago');
    app.demo.useState(recent);
    await tasks.open('tasks', { load: 'recent' });
    await tasks.assertHasButton('Clear finished older than a week', false);
  });

  test('keeps a 120-character title and one without spaces inside its tile, wrapped, and a long note to two lines, on a wide screen and at 320 px', async ({ app }) => {
    const tasks = boardActions(app);
    const LONG = 'Move every payment retry to idempotency keys kept for one day, and prove with a test that a second charge never happens.';
    const SOLID = 'packages/src/payments/retries/idempotency/keys/storage/expiry/cleanup/scheduler/worker/tests/fixtures/recorded/charges.j';
    expect([LONG.length, SOLID.length, SOLID.includes(' ')]).toEqual([120, 120, false]);
    const state = board();
    state.tasks.items = state.tasks.items.map((t) =>
      t.title === 'First planned' ? { ...t, title: LONG, note: 'n '.repeat(119) + 'end' } : t.title === 'Busy worker' ? { ...t, title: SOLID } : t,
    );
    app.demo.useState(state);
    await tasks.open();
    for (const width of [1440, 320]) {
      await app.page.setViewportSize({ width, height: 900 });
      await expect(tasks.card(tid(7)).locator('.task-title-text')).toHaveText(LONG); // the whole title, never cut
      const fit = await app.page.locator('#task-board .task').evaluateAll((tiles) =>
        tiles.map((t) => {
          const note = t.querySelector('.task-note');
          const line = note ? parseFloat(getComputedStyle(note).lineHeight) : 0;
          return { id: (t as HTMLElement).dataset.task ?? '', wide: t.scrollWidth > t.clientWidth + 1, noteLines: note ? Math.round(note.getBoundingClientRect().height / line) : 0 };
        }),
      );
      expect(fit.filter((f) => f.wide), `${width} px: no tile wider than its column`).toEqual([]);
      expect(fit.find((f) => f.id === tid(7))?.noteLines, `${width} px: the note on two lines`).toBe(2);
      expect(await app.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${width} px: nothing scrolls sideways`).toBe(true);
    }
  });

  test('shows Done as the newest five and Show all (N) for the rest, a dropped task framed apart, and Clear finished apart and quieter, at 0, 1, 5 and 200 finished tasks', async ({ app }) => {
    const tasks = boardActions(app);
    const doneList = app.page.getByRole('list', { name: 'Done', exact: true });
    const showAll = app.page.locator('#task-board .board-more');
    for (const n of [0, 1, 5, 200]) {
      const state = board();
      state.tasks.items = [...state.tasks.items.filter((t) => t.state !== 'done' && t.state !== 'dropped'), ...finishedTasks(n).map((t) => ({ ...t, session: null, steps: null }))];
      app.demo.useState(state);
      await tasks.open('tasks', { load: `done-${n}` });
      if (n === 0) await expect(doneList.getByRole('listitem')).toHaveText(['Nothing finished yet.']);
      else await tasks.assertTitles('Done', finishedTasks(Math.min(n, 5)).map((t) => t.title)); // the newest first
      await expect(showAll, `${n}: Show all only past five`).toHaveCount(n > 5 ? 1 : 0);
    }
    await expect(showAll).toHaveText('Show all (200)');
    await expect(showAll).toHaveAttribute('aria-expanded', 'false');
    await expect(showAll).toHaveAttribute('aria-controls', 'task-done-list');
    await showAll.click();
    await expect(showAll).toHaveAttribute('aria-expanded', 'true');
    await expect(showAll).toHaveText('Show the newest 5');
    await expect(doneList.getByRole('listitem')).toHaveCount(200);
    await expect(showAll).toBeFocused();
    await showAll.press('Enter');
    await expect(doneList.getByRole('listitem')).toHaveCount(5);

    // Dropped: its own word and a dashed frame, apart from Done's solid one.
    const frames = await doneList.locator('.task').evaluateAll((ts) => ts.map((t) => [(t as HTMLElement).dataset.state, getComputedStyle(t).borderTopStyle, t.querySelector('.board-tile-state')?.textContent?.split(' · ')[0]]));
    expect(frames).toContainEqual(['dropped', 'dashed', 'Dropped']);
    expect(frames.filter(([state]) => state === 'done').every(([, style]) => style === 'solid')).toBe(true);
    // Clear: under the list, not in it, and quieter than Show all (no frame, the faintest ink).
    const clear = app.page.locator('[data-column="done"] > .task-clear').getByRole('button', { name: 'Clear finished older than a week' });
    await expect(clear).toBeVisible();
    const looks = await Promise.all([clear, showAll].map((b) => b.evaluate((e) => [getComputedStyle(e).borderTopColor, getComputedStyle(e).color])));
    expect(looks[0]![0], 'Clear has no frame').toBe('rgba(0, 0, 0, 0)');
    expect(looks[0]![1], 'and a quieter ink than Show all').not.toBe(looks[1]![1]);
  });

  test('opens a task’s details as a modal with a click or Enter on its title; Escape gives the focus back to the title, also when the task moved, and to New task when it is gone, said aloud', async ({ app }) => {
    const tasks = boardActions(app);
    app.demo.useState(board());
    await tasks.open();
    await tasks.openDetail(tid(7));
    await tasks.assertDetail('t7 First planned');
    await tasks.assertFocus('Close');
    // Focus stays in it: Shift+Tab from Close goes to its last control, Tab from there back to Close.
    await tasks.pressKey('Shift+Tab');
    await tasks.assertFocus('More actions for First planned');
    await tasks.pressKey('Tab');
    await tasks.assertFocus('Close');
    // Its ⋯ menu, opened with Enter, stays open while the page under the modal scrolls: its button does not move once
    // the details stand still (their opening animation moves it).
    const edit = app.page.locator('#task-detail').getByRole('menuitem', { name: 'Edit First planned', exact: true });
    await app.page.locator('#task-detail').evaluate((d) => Promise.all(d.getAnimations().map((a) => a.finished)));
    await tasks.pressKey('Shift+Tab');
    await tasks.pressKey('Enter');
    await expect(edit).toBeFocused();
    const scrolled = await app.page.evaluate(async () => {
      const from = scrollY;
      const told = new Promise((r) => addEventListener('scroll', r, { once: true, capture: true }));
      scrollBy(0, 120);
      await told;
      return scrollY - from;
    });
    expect(scrolled, 'the page under the details scrolled').toBeGreaterThan(0);
    await expect(edit, 'the menu is still open, on Edit').toBeFocused();
    await tasks.pressKey('Escape');
    await tasks.assertFocus('More actions for First planned');
    await tasks.assertDetail('t7 First planned');
    await tasks.pressKey('Tab');
    // The heading and the actions stay in sight while the body scrolls.
    expect(await app.page.locator('#task-detail').evaluate((d) => [getComputedStyle(d.querySelector('header')!).position, getComputedStyle(d.querySelector('footer')!).position])).toEqual(['sticky', 'sticky']);
    await tasks.closeDetail();
    await tasks.assertOpenerFocused(tid(7));
    await tasks.openDetail(tid(8), 'Enter');
    await tasks.assertDetail('t8 Second planned');
    await tasks.closeDetail('Close');
    await tasks.assertOpenerFocused(tid(8));
    // Closed and another opened at once (a quick Escape and click): the close told a moment later leaves the new ones be.
    await tasks.openDetail(tid(7));
    await app.page.evaluate(() => {
      (document.getElementById('task-detail') as HTMLDialogElement).close();
      document.querySelector<HTMLElement>('#task-board [data-key="task:t8:open"]')!.click();
    });
    await app.page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await tasks.assertDetail('t8 Second planned');
    await expect(app.page.locator('#task-detail h2')).toHaveText(/Second planned/);
    await tasks.closeDetail();
    await tasks.assertOpenerFocused(tid(8));

    // It moved to Done while open: the focus finds its title there.
    await tasks.openDetail(tid(9));
    await app.demo.tweakState((s) => Object.assign(s.tasks.items.find((t: any) => t.id === 't9'), { state: 'done', finishedAt: Date.now() }));
    await pollNow(app);
    await tasks.assertTitles('Done', ['Third planned', 'Shipped today', 'Dropped today', 'Shipped yesterday', 'Shipped long ago']);
    await tasks.closeDetail();
    await tasks.assertOpenerFocused(tid(9));
    // It was cleared while open: the details say so, and the focus goes to New task, said aloud.
    await tasks.openDetail(tid(8));
    await app.demo.tweakState((s) => void (s.tasks.items = s.tasks.items.filter((t: any) => t.id !== 't8')));
    await pollNow(app);
    await expect(app.page.locator('#task-detail')).toContainText('t8 is no longer on the board: it was cleared.');
    await tasks.closeDetail();
    await tasks.assertFocusOnNewTask();
    await tasks.assertStatus('That task is no longer on the board. Focus is on New task.');
  });

  test('draws a held tile, the marker and the zone it is over in palette inks with an outline and words, at 3:1 in both themes; its targets are 24 px or more, and nothing moves under reduced motion', async ({ app }) => {
    const tasks = boardActions(app);
    app.demo.useState(board());
    for (const theme of ['light', 'dark']) {
      await tasks.open('tasks', { theme });
      await tasks.keyboardDrag(tid(9), [' ', 'ArrowUp']);
      await tasks.assertMarker('To do', ['First planned', '|', 'Second planned']);
      await tasks.assertDropState('To do', 'valid');
      const looks = async () =>
        app.page.evaluate((backdrop) => {
          const held = document.querySelector('[data-drag]')!;
          const zone = document.querySelector('[data-drop]')!;
          const marker = document.querySelector('.board-marker');
          const bg = (0, eval)(`(${backdrop})`)(zone);
          const before = getComputedStyle(zone, '::before');
          const words = `${before.content.includes('\u2715') || before.content.includes('✕') ? '✕ ' : ''}${(zone as HTMLElement).dataset.dropNote}`;
          return { held: [getComputedStyle(held).outlineStyle, getComputedStyle(held).outlineColor], zone: [getComputedStyle(zone).outlineStyle, getComputedStyle(zone).outlineColor, before.content === 'none' ? 'no words' : words], marker: marker ? getComputedStyle(marker).borderTopColor : null, bg };
        }, String(backdropOf));
      const valid = await looks();
      expect([valid.held[0], valid.zone[0], valid.zone[2]], `${theme}: the held tile and the zone outlined, the zone in words`).toEqual(['dashed', 'dashed', 'Drop to place it here']);
      for (const ink of [valid.held[1]!, valid.zone[1]!, valid.marker!]) expect(ratio(parseColor(ink), parseColor(valid.bg)), `${theme}: ${ink} on ${valid.bg}`).toBeGreaterThanOrEqual(3);
      await tasks.pressKey('ArrowRight');
      await tasks.assertDropState('In progress', 'refused');
      const refused = await looks();
      expect(refused.zone[2], `${theme}: a refusal in words beside its mark`).toBe('✕ Cannot move here');
      expect(refused.marker, 'no marker where it cannot land').toBeNull();
      expect(ratio(parseColor(refused.zone[1]!), parseColor(refused.bg)), `${theme}: the refusal's ink`).toBeGreaterThanOrEqual(3);
      expect(refused.zone[1], 'not the ink of a place it may land').not.toBe(valid.zone[1]);
      await tasks.pressKey('Escape');
      await tasks.assertDropState(null);
    }

    // Targets: the grip, the titles, Show all and the details' buttons are 24 by 24 px at least.
    const small = (selector: string) => app.page.locator(selector).evaluateAll((es) => es.filter((e) => e.checkVisibility()).map((e) => e.getBoundingClientRect()).filter((r) => r.width < 24 || r.height < 24).length);
    expect(await small('#task-board .board-grip, #task-board .task-open, #task-board .board-more')).toBe(0);
    await tasks.openDetail(tid(7));
    expect(await small('#task-detail button')).toBe(0);
    await tasks.closeDetail();

    // Reduced motion: the details open without an animation, a lifted tile without a transition.
    await app.page.emulateMedia({ reducedMotion: 'reduce' });
    await tasks.openDetail(tid(7));
    expect(await app.page.locator('#task-detail').evaluate((d) => d.getAnimations().length)).toBe(0);
    await tasks.closeDetail();
    await tasks.mouseDrag(tid(9), tasks.card(tid(7)), { release: false });
    expect(await app.page.locator('[data-drag="lifted"]').evaluate((t) => [getComputedStyle(t).transitionDuration, t.getAnimations().length])).toEqual(['0s', 0]);
    await tasks.pressKey('Escape');
    await tasks.mouseUp();
    await tasks.assertDropState(null);
  });

  test('shows only the tasks, never a session no task has, and in the details a task’s steps, a worker’s report and a spec as the text they are', async ({ app }) => {
    const tasks = boardActions(app);
    await tasks.open();
    // The demo runs two sessions no task has (storefront-review, data-pipeline-3): not on the board, nor counted.
    expect(demoState(Date.now()).tasks.unplanned.map((u) => u.name)).toEqual(['storefront-review', 'data-pipeline-3']);
    await tasks.assertCards('In progress', ['t5 Idempotency keys for refunds', 't6 Checkout v2: the address form', 't7 Contrast pass on the design tokens']);
    await expect(app.page.locator('#task-board')).not.toContainText('storefront-review');
    await expect(app.page.locator('#task-board')).not.toContainText('data-pipeline-3');
    await tasks.assertCounts(/^3 in progress · /);
    for (const [id, steps] of [['t6', /^3\/7 steps done · Writing the address form tests$/], ['t7', null], ['t8', null]] as const) {
      await tasks.openDetail(id);
      await tasks.assertDetailPart('steps', steps); // t7 keeps no list; t8 is in To do, with no session
      await tasks.closeDetail();
    }
    const evil = '<img src=x onerror="window.pwned = 1"> Profiling';
    await app.demo.tweakState((state, current) => {
      state.tasks.items.find((t: any) => t.id === 't6').steps = { done: 4, total: 7, current };
    }, evil);
    await pollNow(app);
    await tasks.openDetail('t6');
    await expect(app.page.locator('#task-detail .task-steps-now')).toHaveText(evil);
    await tasks.closeDetail();

    // A report and a spec, from a worker and the orchestrator: as text, open until acknowledged or accepted.
    const state = board();
    const reported = { state: 'reported' as const, at: Date.now() - 60_000, sessionId: 'w-idle-conv', acknowledgedAt: null, changed: 'Parser in <b>src/outcome.ts</b>\nand the card', tests: '812 passed, 0 failed.', notDone: '', decide: 'Cut the report at 4 KB?' };
    const spec = (extra: Partial<NonNullable<Task['spec']>> = {}): NonNullable<Task['spec']> => ({
      problem: 'Retries <img src=x onerror="window.pwned=1"> charge twice.', discovery: ['No key is kept.', 'src/pay.ts charges.'], solution: 'Keep a key per request.',
      requirements: ['One charge per key.', 'Keys live a day.', 'A test fails without the check.'], hash: '0123456789abcdef', at: Date.now() - 60_000, by: 'orchestrator', accepted: null, ...extra,
    });
    state.tasks.items = state.tasks.items.map((t) =>
      t.title === 'Idle worker' ? { ...t, outcome: reported }
      : t.title === 'Shipped today' ? { ...t, outcome: { ...reported, state: 'acknowledged' as const, acknowledgedAt: Date.now() - 30_000 } }
      : t.title === 'First planned' ? { ...t, note: 'Keys for retries. Plan after the accept.', spec: spec() }
      : t.title === 'Second planned' ? { ...t, spec: spec({ hash: 'fedcba9876543210', accepted: { hash: 'fedcba9876543210', at: Date.now() - 30_000, via: 'chat', quote: 'tak', messageAt: Date.now() - 40_000 } }) }
      : t,
    );
    app.demo.useState(state);
    await tasks.open('tasks', { load: 'report' });
    await tasks.assertCardPart(tid(3), 'state', 'w-idle: Idle · report to read');
    await tasks.assertCardPart(tid(7), 'state', 'To do · spec to accept');
    await tasks.openDetail(tid(4));
    await expect(app.page.locator('#task-detail .task-outcome'), 'a task without a report has none').toHaveCount(0);
    await tasks.closeDetail();
    await tasks.openDetail(tid(3));
    await tasks.assertFold(tid(3), 'outcome', { open: true, summary: /^Report from w-idle · .* · Not acknowledged$/, button: true });
    await expect(app.page.locator('#task-detail .task-outcome-parts dt'), 'the parts filled, with the person named from the settings').toHaveText(['Changed', 'Tests', 'For Ada to decide']);
    await expect(app.page.locator('#task-detail [data-part="changed"] dd')).toHaveText('Parser in <b>src/outcome.ts</b> and the card');
    await tasks.closeDetail();
    await tasks.openDetail(tid(10));
    await tasks.assertFold(tid(10), 'outcome', { open: false, summary: / · Acknowledged (just now|\d+ (s|min) ago)$/, button: false });
    await expect(app.page.locator('#task-detail .task-outcome summary time').last()).toHaveAttribute('datetime', /^\d{4}-\d\d-\d\dT/);
    await tasks.closeDetail();
    await tasks.openDetail(tid(9));
    await expect(app.page.locator('#task-detail .task-spec'), 'a task without a spec has none').toHaveCount(0);
    await tasks.closeDetail();
    await tasks.openDetail(tid(7));
    await tasks.assertFold(tid(7), 'spec', { open: true, summary: /^Spec · Not accepted$/, button: true });
    await expect(app.page.locator('#task-detail .task-spec dt')).toHaveText(['Problem', 'Discovery', 'Solution', 'Requirements']);
    await expect(app.page.locator('#task-detail [data-part="requirements"] li')).toHaveText(['One charge per key.', 'Keys live a day.', 'A test fails without the check.']);
    await expect(app.page.locator('#task-detail [data-part="problem"] dd')).toHaveText('Retries <img src=x onerror="window.pwned=1"> charge twice.');
    await tasks.assertDetailPart('note', 'Keys for retries. Plan after the accept.');
    await tasks.assertDetailActions(['Drop', 'In progress', 'Done', 'More actions for First planned', 'Edit First planned', 'Move First planned up', 'Move First planned down']); // no Start before the accept
    await expect(app.page.locator('#task-detail img, #task-detail b'), 'no markup made of a text').toHaveCount(0);
    await tasks.closeDetail();
    await tasks.openDetail(tid(8));
    await tasks.assertFold(tid(8), 'spec', { open: false, summary: /^Spec · Accepted in the chat (just now|\d+ (s|min) ago)$/, button: false });
    await expect(app.page.locator('#task-detail .task-spec .task-by')).toHaveText('Your reply: tak');
    await tasks.closeDetail();
    await expect(app.page.locator('#task-board'), 'a time is drawn as one, never as an object').not.toContainText('[object');
    await expect(app.page.locator('#task-board img, #task-board b'), 'no markup made of a text').toHaveCount(0);
    expect(await app.page.evaluate(() => (window as any).pwned ?? null), 'nothing ran').toBeNull();
  });
});

test.describe('the task board on a phone', () => {
  test.use({ viewport: { width: 320, height: 640 }, hasTouch: true });

  test('shows the details as a sheet with Close in sight, reorders To do with a finger (scrolling at the edge) but never moves a tile to another column, and moves it with Move to', async ({ app }) => {
    const tasks = boardActions(app);
    const state = board();
    // A long To do, so the page scrolls while a tile is held at the bottom of the screen.
    state.tasks.items = [...state.tasks.items, ...Array.from({ length: 14 }, (_, i) => ({ ...boardTask(30 + i, `More planned ${i + 1}`, 'next'), session: null, steps: null }))];
    // One repo, so two chips (All, api), as the one-state page has: they fit beside New task at 320 px.
    state.tasks.items = state.tasks.items.map((t) => ({ ...t, repo: { name: 'api', path: '/work/api' } }));
    state.tasks.unplanned = [];
    app.demo.useState(state);
    await tasks.open();
    // Up to 900 px the chips keep their own width, so New task stays on their row; a chip basis wider than the screen would send it below.
    await expect(app.page.locator('#task-repos button')).toHaveText(['All', 'api']);
    const bar = await app.page.locator('#task-repos, #task-new').evaluateAll((els) => els.map((e) => [Math.round(e.getBoundingClientRect().top + e.getBoundingClientRect().height / 2), e.id]));
    expect(bar.map(([, id]) => id).sort(), 'both are in the bar').toEqual(['task-new', 'task-repos']);
    expect(new Set(bar.map(([y]) => y)).size, 'New task on the chips’ row (same centre line)').toBe(1);

    // The details are a sheet as wide as the screen, at its bottom, from the same width down as the phone's one-column
    // board (900 px); at 901 px they are not. (A middle panel the terminal dock narrows is one column at any window
    // width, by its own container rule; the details lie over the whole window, so the window's width decides.)
    for (const [width, height, phone] of [[900, 700, true], [901, 700, false], [320, 640, true]] as const) {
      await app.page.setViewportSize({ width, height });
      const columns = () => app.page.locator('#task-board .task-column').evaluateAll((cs) => new Set(cs.map((c) => c.getBoundingClientRect().left)).size);
      if (phone) await expect.poll(columns, `${width} px: one column`).toBe(1);
      await tasks.openDetail(tid(7));
      await app.page.locator('#task-detail').evaluate((d) => Promise.all(d.getAnimations().map((a) => a.finished)));
      const sheet = (await app.page.locator('#task-detail').boundingBox())!;
      const geometry = [Math.round(sheet.width), Math.round(sheet.y + sheet.height)];
      if (phone) expect(geometry, `${width} px: a sheet`).toEqual([width, height]);
      else expect(geometry[0], `${width} px: no sheet`).toBeLessThan(width);
      await expect(app.page.locator('#task-detail').getByRole('button', { name: 'Close', exact: true })).toBeInViewport();
      if (width !== 320) await tasks.closeDetail();
    }
    expect(await app.page.locator('#task-detail footer button').evaluateAll((bs) => Math.min(...bs.filter((b) => b.checkVisibility()).map((b) => b.getBoundingClientRect().height)))).toBeGreaterThanOrEqual(44);
    // Move to Done asks for the release, then sends Done.
    await tasks.moveTo('Done');
    await tasks.assertDetailQuestion('Mark t7 done? Done is your acceptance of the work.');
    await expect(app.page.locator('#task-detail').getByRole('textbox', { name: 'Released in (optional)' })).toBeFocused();
    await tasks.fillRelease('1.9.0');
    await tasks.answerInDetail('Mark done');
    await tasks.assertDetail(null);
    expect(await app.demo.sent('tasks.done')).toEqual([{ action: 'tasks.done', body: { id: tid(7), release: '1.9.0' } }]);

    // A finger: Third planned above Second; dragged down past To do, it stays in To do, last.
    // The widths above left the page scrolled: Second planned back in the middle of the screen, clear of the bars.
    await tasks.card(tid(8)).evaluate((el) => el.scrollIntoView({ block: 'center' }));
    const second = (await tasks.card(tid(8)).boundingBox())!;
    await tasks.touchDrag(tid(9), { x: second.x + second.width / 2, y: second.y + 6 });
    expect(await app.demo.sent('tasks.move'), 'under First planned').toEqual([{ action: 'tasks.move', body: { id: tid(9), after: tid(7) } }]);
    // A screen tall enough to hold the whole one-column board, so the finger really ends over Done.
    await app.page.setViewportSize({ width: 320, height: 3000 });
    const done = (await tasks.zone('Done').boundingBox())!;
    await tasks.touchDrag(tid(8), { x: done.x + done.width / 2, y: done.y + done.height / 2 });
    expect(await app.demo.sent('tasks.done'), 'no tile reaches another column').toHaveLength(1);
    await tasks.assertDetail(null); // nor does Done ask for it
    await tasks.assertStatus(/^Second planned: /); // it landed in To do (the demo answers every move)
    await app.page.setViewportSize({ width: 320, height: 640 });
    // Held at the bottom edge, the page scrolls under it.
    const top = await tasks.zone('To do').evaluate((z) => z.getBoundingClientRect().top);
    await tasks.touchDrag(tid(8), { x: 160, y: 636 });
    expect(await tasks.zone('To do').evaluate((z) => z.getBoundingClientRect().top), 'the page scrolled while the tile was held at the edge').toBeLessThan(top);
  });
});

// The board on the real server: a task store and repos in its home (one hidden).
const TASK_REPOS = ['payments-api', 'storefront', 'cli-tools'];
const tasksHome = (tasks: Task[], extra: (home: string) => Record<string, string> = () => ({})) => ({
  of: (home: string) => ({
    '.config/bulbboard/worklist.json': `${JSON.stringify({ nextId: 20, tasks })}\n`,
    '.config/bulbboard/hidden.json': JSON.stringify({ repos: [`${home}/code/cli-tools`] }),
    ...Object.fromEntries(TASK_REPOS.flatMap((r) => [[`code/${r}/.git/HEAD`, 'ref: refs/heads/main\n'], [`code/${r}/.git/config`, '[core]\n\trepositoryformatversion = 0\n']])),
    ...extra(home),
  }),
});
/** The tasks on disk, by title. */
const savedTasks = (server: RealServer): Record<string, Task> => Object.fromEntries(storeOf<{ tasks: Task[] }>(server, 'worklist.json').tasks.map((t) => [t.title, t]));
/** The tasks in the state the server serves, by title. */
const servedTasks = async (server: RealServer): Promise<Record<string, Task>> => Object.fromEntries(((await stateOf(server)).tasks.items as Task[]).map((t) => [t.title, t]));
/**
 * Waits until the server's repo scan lists these repos, then has the page read the state: the form's repo choices come
 * from it, and a scan that a loaded Mac finishes late would leave them empty when the form opens.
 */
const repoScanned = async (app: Parameters<typeof pollNow>[0], server: RealServer, ...names: string[]) => {
  await expect.poll(async () => (await stateOf(server)).repos.map((r: { name: string }) => r.name), 'the repo scan').toEqual(expect.arrayContaining(names));
  await pollNow(app);
};
const toDoOrder = (all: Record<string, Task>) => Object.values(all).filter((t) => t.state === 'next').sort((a, b) => a.order - b.order).map((t) => t.title);

ownServerTest.describe('New task and Edit, on the real server', () => {
  ownServerTest.use({
    viewport: { width: 1440, height: 1000 },
    homeFiles: tasksHome([boardTask(1, 'Busy worker', 'in-progress', { worker: 'w-busy' }), boardTask(2, 'First planned', 'next'), boardTask(3, 'Second planned', 'next', { note: 'With a note.' })]),
  });

  ownServerTest('New task: a form with a required title and the server’s repos, Escape and Cancel send nothing, and Add task saves it first in To do: the status, the store, the state and the board', async ({ app, server }) => {
    const tasks = boardActions(app);
    await tasks.open();
    await repoScanned(app, server, 'payments-api', 'storefront');
    await tasks.openNewTask();
    await tasks.assertForm('New task');
    await tasks.assertFormTitleFocused();
    await expect(app.page.getByRole('button', { name: 'New task', exact: true })).toHaveAttribute('aria-expanded', 'true');
    await tasks.assertRepoChoices(['No repo', 'payments-api', 'storefront']); // not the hidden one
    await tasks.pressKey('Escape');
    await tasks.assertForm(null);
    await tasks.assertFocusOnNewTask();
    await tasks.openNewTask();
    await tasks.pressInForm('Cancel');
    await tasks.assertForm(null);
    await tasks.openNewTask();
    await tasks.pressInForm('Add task');
    await tasks.assertTitleMissing();
    expect(Object.keys(savedTasks(server)), 'nothing was added').toEqual(['Busy worker', 'First planned', 'Second planned']);

    await tasks.fillTaskForm({ title: 'Rate limit the login endpoint', note: 'Five tries a minute.', repo: 'payments-api', first: true });
    const added = await tasks.pressInFormAnswered('Add task', 'tasks.new');
    expect([added.status, added.sent]).toEqual([200, { title: 'Rate limit the login endpoint', note: 'Five tries a minute.', repo: `${server.home}/code/payments-api`, next: true }]);
    const saved = savedTasks(server)['Rate limit the login endpoint'];
    expect(saved, 'in the store: to do, with its note and repo').toMatchObject({ state: 'next', note: 'Five tries a minute.', repo: { name: 'payments-api', path: `${server.home}/code/payments-api` } });
    expect(toDoOrder(savedTasks(server)), 'first in To do in the store').toEqual(['Rate limit the login endpoint', 'First planned', 'Second planned']);
    expect((await servedTasks(server))['Rate limit the login endpoint']?.state, 'in the state').toBe('next');
    await tasks.assertForm(null);
    await tasks.assertFocusOnNewTask();
    await tasks.assertTitles('To do', ['Rate limit the login endpoint', 'First planned', 'Second planned']);
    await tasks.assertStatus(new RegExp(`^Added ${saved!.id}: Rate limit the login endpoint`));
  });

  ownServerTest('Edit, in a task’s details: the title and note of a To do or In progress task, Escape and Cancel send nothing, a draft outlives a new reading, and the server’s own words refuse what does not fit: the status, the store, the state and the tile', async ({ app, server }) => {
    const tasks = boardActions(app);
    await tasks.open();
    // A To do task, by keyboard: its form, focus on the title, the two fields only, and their limits.
    await tasks.openDetail(tid(3), 'Enter');
    await tasks.pressKeyOn('Edit Second planned', 'Enter');
    const form = tasks.editForm('Second planned');
    await expect(form.getByRole('textbox', { name: 'Title' })).toBeFocused();
    await expect(form.getByRole('textbox', { name: 'Title' })).toHaveValue('Second planned');
    await expect(form.getByRole('textbox', { name: 'Title' })).toHaveAttribute('maxlength', '120');
    await expect(form.getByRole('textbox', { name: 'Note' })).toHaveValue('With a note.');
    await expect(form.getByRole('textbox', { name: 'Note' })).toHaveAttribute('maxlength', '240');
    await expect(form.locator('label'), 'only a title and a note').toHaveCount(2);
    await tasks.fillEdit('Second planned', { title: 'Second planned, renamed', note: 'A new note.' });
    const edited = await tasks.pressInEditAnswered('Second planned', 'Save', 'tasks.edit');
    expect([edited.status, edited.sent]).toEqual([200, { id: tid(3), title: 'Second planned, renamed', note: 'A new note.' }]);
    expect(savedTasks(server)['Second planned, renamed'], 'in the store').toMatchObject({ id: tid(3), note: 'A new note.' });
    expect((await servedTasks(server))['Second planned, renamed']?.note, 'in the state').toBe('A new note.');
    await expect(form).toHaveCount(0);
    await tasks.assertDetail('t3 Second planned, renamed');
    await tasks.assertFocus('More actions for Second planned, renamed'); // the ⋯ that held Edit
    await tasks.assertStatus(new RegExp(`^${tid(3)} is changed: Second planned, renamed`));
    await tasks.closeDetail();
    await tasks.assertTitles('To do', ['First planned', 'Second planned, renamed']);
    await tasks.assertCardPart(tid(3), 'note', 'A new note.');

    // In progress too; Escape and Cancel leave the form (not the details), and a cancelled draft is not kept.
    await tasks.openDetail(tid(1));
    await tasks.press('Edit Busy worker');
    await tasks.fillEdit('Busy worker', { title: 'Never sent' });
    await tasks.pressKey('Escape');
    await expect(tasks.editForm('Busy worker')).toHaveCount(0);
    await tasks.assertDetail('t1 Busy worker');
    await tasks.assertFocus('More actions for Busy worker');
    await tasks.press('Edit Busy worker');
    await expect(tasks.editForm('Busy worker').getByRole('textbox', { name: 'Title' })).toHaveValue('Busy worker');
    await tasks.pressInEdit('Busy worker', 'Cancel');
    await expect(tasks.editForm('Busy worker')).toHaveCount(0);
    expect(savedTasks(server)['Busy worker'], 'Escape and Cancel changed nothing').toBeDefined();
    await tasks.closeDetail();

    // A draft outlives a new reading of the state; what does not fit is refused in the server's words, the form kept.
    await tasks.openDetail(tid(2));
    await tasks.press('Edit First planned');
    await tasks.fillEdit('First planned', { title: 'Typed but not saved' });
    await pollNow(app);
    await expect(tasks.editForm('First planned').getByRole('textbox', { name: 'Title' })).toHaveValue('Typed but not saved');
    for (const [fields, says] of [
      [{ title: 'x'.repeat(121) }, 'A title is at most 120 characters; put the rest in --note.'],
      [{ title: 'Fine', note: 'n'.repeat(241) }, 'A note is at most 240 characters (241 given): two short sentences. Put the rest in --details, which only the orchestrator reads.'],
      [{ title: '   ', note: '' }, 'Give the task a title.'],
    ] as const) {
      // Past the field's own maxlength, as a script can set it: only the server's limit stands.
      await tasks.editForm('First planned').evaluate((f, v) => {
        for (const [name, value] of Object.entries(v)) {
          const field = (f as HTMLFormElement).elements.namedItem(name) as HTMLInputElement;
          field.value = value as string;
          field.dispatchEvent(new Event('input', { bubbles: true }));
        }
      }, fields as Record<string, string>);
      const refused = await tasks.pressInEditAnswered('First planned', 'Save', 'tasks.edit');
      expect(refused.status, says).toBe(400);
      await tasks.assertCardRefusal(tid(2), says);
      await expect(tasks.editForm('First planned'), 'the form stays open').toHaveCount(1);
    }
    expect(savedTasks(server)['First planned'], 'nothing refused was saved').toMatchObject({ id: tid(2), note: '' });
  });
});

ownServerTest.describe('Up and Down, proposals and Clear finished, on the real server', () => {
  ownServerTest.use({
    viewport: { width: 1440, height: 1000 },
    homeFiles: tasksHome([
      boardTask(1, 'First planned', 'next'),
      boardTask(2, 'Second planned', 'next'),
      boardTask(3, 'Third planned', 'next'),
      boardTask(4, 'Retry the upload', 'proposed', { addedBy: { kind: 'session', sessionId: 'w5-conv', name: 'w5' } }),
      boardTask(5, 'From a shell', 'proposed', { addedBy: { kind: 'cli' } }),
      boardTask(6, 'Shipped today', 'done', { finishedAt: Date.now() }),
      boardTask(7, 'Shipped long ago', 'done', { finishedAt: Date.now() - 9 * DAY }),
    ]),
  });

  ownServerTest('reorders To do with Up and Down in the details (Enter and Space, an end button doing nothing); accepts a proposal and drops one after a yes; and clears what finished more than a week ago once confirmed: the status, the store, the state and the board', async ({ app, server }) => {
    const tasks = boardActions(app);
    const requests: string[] = [];
    app.page.on('request', (r) => void (r.url().includes('/api/actions/tasks.') && requests.push(new URL(r.url()).pathname)));
    await tasks.open();
    await tasks.openDetail(tid(1));
    await tasks.pressKeyOn('Move First planned up', 'Enter');
    await tasks.closeDetail();
    await tasks.assertTitles('To do', ['First planned', 'Second planned', 'Third planned']);
    expect(requests, 'an end button sends nothing').toEqual([]);

    await tasks.openDetail(tid(2));
    const up = await tasks.pressKeyOnAnswered('Move Second planned up', 'Enter', 'tasks.move');
    expect([up.status, up.sent]).toEqual([200, { id: tid(2), before: tid(1) }]);
    expect(toDoOrder(savedTasks(server)), 'in the store').toEqual(['Second planned', 'First planned', 'Third planned']);
    await tasks.assertTitles('To do', ['Second planned', 'First planned', 'Third planned']);
    await tasks.assertFocus('More actions for Second planned'); // the ⋯ again, so the next press can move it again
    await tasks.closeDetail();
    await tasks.clearStatus();
    await tasks.openDetail(tid(1));
    const down = await tasks.pressKeyOnAnswered('Move First planned down', ' ', 'tasks.move');
    expect([down.status, down.sent], 'Space presses it too, and Down goes after the task below').toEqual([200, { id: tid(1), after: tid(3) }]);
    expect(toDoOrder(savedTasks(server))).toEqual(['Second planned', 'Third planned', 'First planned']);
    expect(toDoOrder(await servedTasks(server)), 'in the state').toEqual(['Second planned', 'Third planned', 'First planned']);
    await tasks.assertStatus(/.+/);
    await tasks.closeDetail();

    // Proposals: Accept puts one in To do and closes the details; Drop asks first.
    await tasks.openDetail(tid(4));
    const accepted = await tasks.pressAnswered('Accept Retry the upload into To do', 'tasks.accept');
    expect([accepted.status, accepted.sent]).toEqual([200, { id: tid(4) }]);
    await tasks.assertDetail(null);
    await tasks.assertOpenerFocused(tid(4));
    await tasks.openDetail(tid(5));
    await tasks.press('Drop From a shell');
    await tasks.assertDetailQuestion('Drop t5? It goes to Done as dropped and stays there until Clear finished; it does not come back.');
    await tasks.assertFocus('Cancel');
    await tasks.pressKey('Escape'); // takes the question away, not the details
    await tasks.assertDetailQuestion(null);
    await tasks.assertFocus('Drop From a shell');
    // Also with the focus out of the question (on Close): Escape takes the question, the details stay.
    await tasks.press('Drop From a shell');
    await app.page.locator('#task-detail').getByRole('button', { name: 'Close', exact: true }).focus();
    await tasks.pressKey('Escape');
    await tasks.assertDetailQuestion(null);
    await tasks.assertDetail('t5 From a shell');
    expect(savedTasks(server)['From a shell']!.state, 'asking dropped nothing').toBe('proposed');
    await tasks.press('Drop From a shell');
    const dropped = await tasks.answerInDetailAnswered('Drop task', 'tasks.drop');
    expect([dropped.status, dropped.sent]).toEqual([200, { id: tid(5) }]);
    await tasks.assertDetail(null);
    expect([savedTasks(server)['Retry the upload']!.state, savedTasks(server)['From a shell']!.state], 'in the store').toEqual(['next', 'dropped']);
    await expect(app.page.locator('#task-board').getByRole('list', { name: 'Proposed', exact: true })).toHaveCount(0);
    await expect.poll(() => app.page.getByRole('list', { name: 'To do' }).locator('.task-open').allTextContents()).toContainEqual(expect.stringMatching(/Retry the upload$/));

    // Clear finished: asks first, Cancel gives the focus back, and only then is it sent.
    await tasks.pressKeyOn('Clear finished older than a week', 'Enter');
    await tasks.assertQuestion('Remove 1 finished task older than a week from the list? Done and dropped tasks go; nothing else is touched.');
    await expect(app.page.locator('#task-board .confirm').getByRole('button', { name: 'Cancel' }), 'focus starts on Cancel').toBeFocused();
    await tasks.pressKey('Enter');
    await tasks.assertQuestion(null);
    await tasks.assertFocus('Clear finished older than a week');
    expect(savedTasks(server)['Shipped long ago'], 'Cancel cleared nothing').toBeDefined();
    await tasks.pressKey('Enter');
    const cleared = await tasks.answerQuestionAnswered('Remove them', 'tasks.clearFinished');
    expect([cleared.status, cleared.sent]).toEqual([200, {}]);
    expect(Object.keys(savedTasks(server)), 'gone from the store').not.toContain('Shipped long ago');
    expect(savedTasks(server)['Shipped today'], 'the recent one kept').toBeDefined();
    expect(Object.keys(await servedTasks(server)), 'and from the state').not.toContain('Shipped long ago');
    await tasks.assertHasButton('Clear finished older than a week', false);
  });
});

// Drag and drop (docs/task-board.md): what each drop does is the CLI's own action, a refusal is said in its words and
// sends nothing; the keyboard, the mouse and Move to each reach the same place.
ownServerTest.describe('drag and drop and Move to, on the real server', () => {
  ownServerTest.use({
    viewport: { width: 1440, height: 1000 },
    homeFiles: tasksHome([
      boardTask(1, 'First planned', 'next'),
      boardTask(2, 'Second planned', 'next'),
      boardTask(3, 'Third planned', 'next'),
      boardTask(4, 'Retry the upload', 'proposed', { addedBy: { kind: 'session', sessionId: 'w5-conv', name: 'w5' } }),
      boardTask(5, 'Busy worker', 'in-progress', { worker: 'w-busy' }),
      boardTask(6, 'Shipped today', 'done', { finishedAt: Date.now() }),
    ]),
  });

  ownServerTest('drags with the keyboard: picks a tile up by its grip, moves it, drops it, puts it back and is refused, each said in the status line; a drop on Done asks for the release: the status, the store, the state and the board', async ({ app, server }) => {
    const tasks = boardActions(app);
    const requests: string[] = [];
    app.page.on('request', (r) => void (r.url().includes('/api/actions/tasks.') && requests.push(new URL(r.url()).pathname)));
    await tasks.open();

    // Pick up, two places up (the marker shows where), drop: tasks move before the first.
    await tasks.keyboardDrag(tid(3), [' ']);
    await tasks.assertStatus('Picked up t3 Third planned: 3 of 3 in To do. Up and Down move it, Left and Right change the column, Space drops it, Escape puts it back.');
    await expect(tasks.card(tid(3))).toHaveAttribute('data-drag', 'grabbed');
    await tasks.pressKey('ArrowUp');
    await tasks.assertStatus('t3 Third planned: 2 of 3 in To do.');
    await tasks.assertMarker('To do', ['First planned', '|', 'Second planned']);
    await tasks.pressKey('ArrowUp');
    await tasks.assertStatus('t3 Third planned: 1 of 3 in To do.');
    const moved = await tasks.pressKeyAnswered(' ', 'tasks.move');
    expect([moved.status, moved.sent]).toEqual([200, { id: tid(3), before: tid(1) }]);
    expect(toDoOrder(savedTasks(server)), 'in the store').toEqual(['Third planned', 'First planned', 'Second planned']);
    expect(toDoOrder(await servedTasks(server)), 'in the state').toEqual(['Third planned', 'First planned', 'Second planned']);
    await tasks.assertTitles('To do', ['Third planned', 'First planned', 'Second planned']);
    await tasks.assertStatus(/^Third planned: t3 is now 1 of 3 in To do\.$/);
    await expect(app.page.locator(`[data-key="task:${tid(3)}:grip"]`), 'the focus stays on its grip').toBeFocused();
    await tasks.assertDropState(null);

    // Escape puts it back: nothing sent, nothing marked.
    const before = requests.length;
    await tasks.keyboardDrag(tid(1), [' ', 'ArrowDown', 'Escape']);
    await tasks.assertStatus('t1 First planned: put back where it was.');
    await tasks.assertDropState(null);
    await expect(app.page.locator('.board-marker, [data-drag]')).toHaveCount(0);

    // Refused: over In progress the zone says so, and a drop there says why in the CLI's words; the same for Proposed.
    await tasks.keyboardDrag(tid(2), [' ', 'ArrowRight']);
    await tasks.assertDropState('In progress', 'refused');
    await tasks.assertStatus('t2 Second planned: cannot move to In progress.');
    await tasks.pressKey(' ');
    await tasks.assertStatus('t2 cannot move to In progress. Name the worker session: tasks start <id> --worker <name>. Start in its details picks the session.');
    await tasks.keyboardDrag(tid(2), [' ', 'ArrowLeft']);
    await tasks.assertDropState('Proposed', 'refused');
    await tasks.pressKey('Enter');
    await tasks.assertStatus('t2 cannot move to Proposed. Only tasks in To do can be moved, and only among each other.');
    expect(requests.length, 'nothing refused or put back was sent').toBe(before);
    expect(savedTasks(server)['Second planned']!.state).toBe('next');

    // On Done: the details open and ask for the release, focus in it; Mark done sends it.
    await tasks.keyboardDrag(tid(1), [' ', 'ArrowRight', 'ArrowRight']);
    await tasks.assertDropState('Done', 'valid');
    await tasks.pressKey(' ');
    await tasks.assertDetail('t1 First planned');
    await tasks.assertDetailQuestion('Mark t1 done? Done is your acceptance of the work.');
    await expect(app.page.getByRole('textbox', { name: 'Released in (optional)' })).toBeFocused();
    await tasks.pressKey('2');
    await app.page.keyboard.type('.0.0');
    const done = await tasks.answerInDetailAnswered('Mark done', 'tasks.done');
    expect([done.status, done.sent]).toEqual([200, { id: tid(1), release: '2.0.0' }]);
    expect(savedTasks(server)['First planned'], 'in the store').toMatchObject({ state: 'done', release: '2.0.0' });
    expect((await servedTasks(server))['First planned']?.state, 'in the state').toBe('done');
    await tasks.assertDetail(null);
    await tasks.assertTitles('Done', ['First planned', 'Shipped today']);
    await tasks.assertOpenerFocused(tid(1));
    await tasks.assertStatus(/^First planned: t1 is done, released in 2\.0\.0\.$/);
  });

  ownServerTest('drags with the mouse: reorders To do, accepts a proposal into it where it lands, and on Done asks first (Cancel sends nothing); a refused drop sends nothing and opens nothing; Move to does the same with one press', async ({ app, server }) => {
    const tasks = boardActions(app);
    const requests: string[] = [];
    app.page.on('request', (r) => void (r.url().includes('/api/actions/tasks.') && requests.push(new URL(r.url()).pathname)));
    await tasks.open();

    // Third onto the top half of First: it lands above it.
    const moved = await tasks.mouseDragAnswered(tid(3), tasks.card(tid(1)), 'tasks.move');
    expect([moved.status, moved.sent]).toEqual([200, { id: tid(3), before: tid(1) }]);
    expect(toDoOrder(savedTasks(server)), 'in the store').toEqual(['Third planned', 'First planned', 'Second planned']);
    await tasks.assertTitles('To do', ['Third planned', 'First planned', 'Second planned']);
    await tasks.assertDetail(null); // the press that ended the drag opened nothing

    // A proposal onto the top half of Second: accepted, under First.
    const accepted = await tasks.mouseDragAnswered(tid(4), tasks.card(tid(2)), 'tasks.accept');
    expect([accepted.status, accepted.sent]).toEqual([200, { id: tid(4), after: tid(1) }]);
    expect(toDoOrder(savedTasks(server)), 'accepted where it landed').toEqual(['Third planned', 'First planned', 'Retry the upload', 'Second planned']);
    await tasks.assertTitles('To do', ['Third planned', 'First planned', 'Retry the upload', 'Second planned']);

    // Held over In progress: refused there, in words; let go, nothing is sent and nothing opens.
    const before = requests.length;
    await tasks.mouseDrag(tid(2), tasks.zone('In progress'), { release: false });
    await tasks.assertDropState('In progress', 'refused');
    await expect(tasks.card(tid(2))).toHaveAttribute('data-drag', 'lifted');
    await tasks.mouseUp();
    await tasks.assertStatus('t2 cannot move to In progress. Name the worker session: tasks start <id> --worker <name>. Start in its details picks the session.');
    await tasks.assertDetail(null);
    // The running task on Done: asked first; Cancel sends nothing and leaves it running.
    await tasks.mouseDrag(tid(5), tasks.zone('Done'));
    await tasks.assertDetailQuestion('Mark t5 done? Done is your acceptance of the work.');
    await tasks.answerInDetail('Cancel');
    await tasks.assertDetailQuestion(null);
    await tasks.closeDetail();
    expect(requests.length, 'nothing refused or cancelled was sent').toBe(before);
    expect(savedTasks(server)['Busy worker']!.state).toBe('in-progress');

    // Move to, one press: refused in the CLI's words in the details' own status line only (the page under the modal is
    // inert), and #task-status says nothing of it; Done after the release, without one.
    await tasks.openDetail(tid(2));
    const boardSaid = await tasks.boardSaid();
    await tasks.moveTo('In progress');
    await tasks.assertDetailRefusal('t2 cannot move to In progress. Name the worker session: tasks start <id> --worker <name>. Start in its details picks the session.');
    await tasks.assertBoardSaidNothing(boardSaid);
    expect(requests.length).toBe(before);
    await tasks.moveTo('Done');
    await tasks.assertDetailQuestion('Mark t2 done? Done is your acceptance of the work.');
    const done = await tasks.answerInDetailAnswered('Mark done', 'tasks.done');
    expect([done.status, done.sent]).toEqual([200, { id: tid(2) }]);
    expect(savedTasks(server)['Second planned']!.state, 'in the store').toBe('done');
    await tasks.assertTitles('Done', ['Second planned', 'Shipped today']);
    await tasks.assertOpenerFocused(tid(2));
  });
});

// The rest of the table (docs/task-board.md) on the page: a proposal, a running task and a task whose spec waits, each
// dropped or moved where the table refuses it, then a running task carried to Done with its release.
ownServerTest.describe('the other moves of the table, on the real server', () => {
  ownServerTest.use({
    viewport: { width: 1440, height: 1000 },
    homeFiles: tasksHome([
      boardTask(1, 'First planned', 'next'),
      boardTask(2, 'Spec waits', 'next', { spec: { problem: 'Retries charge twice.', discovery: ['No key is kept.'], solution: 'Keep a key per request.', requirements: ['One charge per key.', 'Keys live a day.'], at: Date.now() - 60_000, by: 'orchestrator', accepted: null } as unknown as Task['spec'] }),
      boardTask(4, 'Retry the upload', 'proposed', { addedBy: { kind: 'session', sessionId: 'w5-conv', name: 'w5' } }),
      boardTask(5, 'Busy worker', 'in-progress', { worker: 'w-busy' }),
    ]),
  });

  ownServerTest('refuses a proposal to In progress or Done, a running task back to To do and a task whose spec waits to In progress, by mouse, keyboard and Move to, sending nothing; and carries a running task to Done with its release: the status, the store, the state and the board', async ({ app, server }) => {
    const tasks = boardActions(app);
    const requests: string[] = [];
    app.page.on('request', (r) => void (r.url().includes('/api/actions/tasks.') && requests.push(new URL(r.url()).pathname)));
    await tasks.open();
    const states = () => Object.fromEntries(Object.entries(savedTasks(server)).map(([title, t]) => [title, t.state]));
    const stored = states();
    /** The zone each tile stays in. */
    const where = { 'Spec waits': 'To do', 'Retry the upload': 'Proposed', 'Busy worker': 'In progress' } as const;

    const rows: Array<[id: string, title: keyof typeof where, how: 'mouse' | 'keyboard' | 'move to', to: string, says: string]> = [
      [tid(4), 'Retry the upload', 'mouse', 'In progress', 't4 cannot move to In progress. t4 is a proposal; accept it first: tasks accept t4. Accept in its details.'],
      [tid(4), 'Retry the upload', 'move to', 'Done', 't4 cannot move to Done. t4 is a proposal: accept it (tasks accept t4) or drop it. Accept or Drop in its details.'],
      [tid(5), 'Busy worker', 'keyboard', 'To do', 't5 cannot move to To do. Only tasks in To do can be moved, and only among each other.'],
      [tid(5), 'Busy worker', 'move to', 'To do', 't5 cannot move to To do. Only tasks in To do can be moved, and only among each other.'],
      [tid(2), 'Spec waits', 'mouse', 'In progress', 't2 cannot move to In progress. t2 has a spec that is not accepted yet. Only the person accepts it: Accept on the page, or their reply in the chat (tasks spec-accept t2 --quote "<their reply>"). Nothing starts before.'],
      [tid(2), 'Spec waits', 'move to', 'In progress', 't2 cannot move to In progress. t2 has a spec that is not accepted yet. Only the person accepts it: Accept on the page, or their reply in the chat (tasks spec-accept t2 --quote "<their reply>"). Nothing starts before.'],
    ];
    for (const [id, title, how, to, says] of rows) {
      await ownServerTest.step(`${title} to ${to} by ${how}`, async () => {
        if (how === 'mouse') {
          await tasks.mouseDrag(id, tasks.zone(to));
          await tasks.assertStatus(says);
          await tasks.assertDetail(null); // a refused drop opens nothing
        } else if (how === 'keyboard') {
          await tasks.keyboardDrag(id, [' ', 'ArrowLeft']);
          await tasks.assertDropState(to, 'refused');
          await tasks.pressKey(' ');
          await tasks.assertStatus(says);
        } else {
          await tasks.openDetail(id);
          const boardSaid = await tasks.boardSaid();
          await tasks.moveTo(to);
          await tasks.assertDetailRefusal(says); // said once, in the details: the page under them is inert
          await tasks.assertBoardSaidNothing(boardSaid);
          await tasks.closeDetail();
        }
        expect(requests, 'nothing refused was sent').toEqual([]);
        expect(states(), 'the store unchanged').toEqual(stored);
        await expect(tasks.card(id).locator('xpath=ancestor::*[@data-drop-zone][1]'), 'the tile where it was').toHaveAttribute('data-drop-name', where[title]);
      });
    }

    // In progress onto Done, by the keyboard: the details ask for the release, Mark done sends it.
    await tasks.keyboardDrag(tid(5), [' ', 'ArrowRight']);
    await tasks.assertDropState('Done', 'valid');
    await tasks.pressKey(' ');
    await tasks.assertDetailQuestion('Mark t5 done? Done is your acceptance of the work.');
    await tasks.fillRelease('3.1.0');
    const done = await tasks.answerInDetailAnswered('Mark done', 'tasks.done');
    expect([done.status, done.sent]).toEqual([200, { id: tid(5), release: '3.1.0' }]);
    expect(savedTasks(server)['Busy worker'], 'in the store').toMatchObject({ state: 'done', release: '3.1.0' });
    expect((await servedTasks(server))['Busy worker']?.state, 'in the state').toBe('done');
    await tasks.assertDetail(null);
    await tasks.assertTitles('Done', ['Busy worker']);
    await tasks.assertStatus(/^Busy worker: t5 is done, released in 3\.1\.0\.$/);
  });
});

ownServerTest.describe('a report, a spec and a session no task has, on the real server', () => {
  const REPORT_AT = Date.now() - 60_000;
  ownServerTest.use({
    viewport: { width: 1440, height: 1000 },
    homeFiles: tasksHome(
      [
        boardTask(1, 'Idle worker', 'in-progress', { worker: 'w-idle', outcome: { state: 'reported', at: REPORT_AT, sessionId: 'w-idle-conv', acknowledgedAt: null, changed: 'The parser', tests: '812 passed, 0 failed.', notDone: '', decide: '' } }),
        boardTask(2, 'First planned', 'next', { spec: { problem: 'Retries charge twice.', discovery: ['No key is kept.'], solution: 'Keep a key per request.', requirements: ['One charge per key.', 'Keys live a day.'], at: Date.now() - 60_000, by: 'orchestrator', accepted: null } as unknown as Task['spec'] }),
      ],
      (home) => ({
        'code/data-pipeline/.git/HEAD': 'ref: refs/heads/main\n',
        'code/data-pipeline/.git/config': '[core]\n\trepositoryformatversion = 0\n',
        'agents.json': JSON.stringify([{ pid: 104, kind: 'background', startedAt: Date.now() - 3_600_000, status: 'busy', state: 'working', cwd: `${home}/code/data-pipeline`, id: 'dd0000d1', sessionId: 'w-backfill', name: 'data-pipeline-3' }]),
        [`.claude/projects/${`${home}/code/data-pipeline`.replace(/[^A-Za-z0-9]/g, '-')}/w-backfill.jsonl`]: `${JSON.stringify({ type: 'user', message: { role: 'user', content: 'Backfill October for the events table' } })}\n`,
      }),
    ),
  });

  ownServerTest('Acknowledge sends the report the details show and Accept the spec its version, each folding its part; Start picks a running session with no task: the status, the store, the state and the board', async ({ app, server }) => {
    const tasks = boardActions(app);
    await tasks.open();
    await tasks.openDetail(tid(1));
    await tasks.assertFold(tid(1), 'outcome', { open: true, summary: /Not acknowledged$/, button: true });
    const acked = await tasks.pressOnCardAnswered(tid(1), 'Acknowledge the report of Idle worker', 'tasks.ack');
    expect([acked.status, acked.sent]).toEqual([200, { id: tid(1), at: REPORT_AT }]);
    expect(savedTasks(server)['Idle worker']!.outcome, 'in the store').toMatchObject({ state: 'acknowledged' });
    expect((await servedTasks(server))['Idle worker']!.outcome?.state, 'in the state').toBe('acknowledged');
    await tasks.assertFold(tid(1), 'outcome', { open: false, summary: / · Acknowledged (just now|\d+ (s|min) ago)$/, button: false });
    await tasks.closeDetail();

    const hash = (await servedTasks(server))['First planned']!.spec!.hash;
    await tasks.openDetail(tid(2));
    await tasks.assertFold(tid(2), 'spec', { open: true, summary: /^Spec · Not accepted$/, button: true });
    await tasks.assertHasButton('Start', false); // nothing starts before the accept
    const specAccepted = await tasks.pressOnCardAnswered(tid(2), 'Accept the spec of First planned', 'tasks.specAccept');
    expect([specAccepted.status, specAccepted.sent], 'the version the details show').toEqual([200, { id: tid(2), hash }]);
    expect(savedTasks(server)['First planned']!.spec!.accepted, 'in the store').toMatchObject({ hash, via: 'page' });
    await tasks.assertFold(tid(2), 'spec', { open: false, summary: /^Spec · Accepted/, button: false });

    // Start, now allowed: it asks which running session takes it, those with no task.
    await tasks.press('Start');
    await tasks.assertDetailQuestion('Start t2 with a session that runs and has no task?');
    await expect(app.page.getByRole('combobox', { name: 'Session' }).locator('option')).toHaveText(['data-pipeline-3']);
    const started = await tasks.answerInDetailAnswered('Start', 'tasks.start');
    expect([started.status, started.sent]).toEqual([200, { id: tid(2), worker: 'data-pipeline-3' }]);
    expect(savedTasks(server)['First planned'], 'in the store').toMatchObject({ state: 'in-progress', worker: 'data-pipeline-3' });
    await tasks.assertDetail(null);
    // Its session works (data-pipeline-3), the other worker is idle: Working stands before Quiet.
    await tasks.assertTitles('In progress', ['First planned', 'Idle worker']);
    await expect.poll(async () => (await stateOf(server)).tasks.unplanned.length, 'the session has its task').toBe(0);
  });

  ownServerTest('keeps a session no task has off the board: the state lists it for Start, the board, its counts and its repo filter do not', async ({ app, server }) => {
    const tasks = boardActions(app);
    await tasks.open();
    await repoScanned(app, server, 'data-pipeline');
    await expect.poll(async () => (await stateOf(server)).tasks.unplanned.map((u: { name: string }) => u.name), 'the server knows the session, for Start').toEqual(['data-pipeline-3']);
    await tasks.assertCards('In progress', [`${tid(1)} Idle worker`]);
    await expect(app.page.locator('#task-board')).not.toContainText('data-pipeline-3');
    await tasks.assertCounts(/^1 in progress · /);
    await expect(app.page.locator('#task-repos button', { hasText: 'data-pipeline' }), 'no chip for a repo only the session is in').toHaveCount(0);
  });
});
