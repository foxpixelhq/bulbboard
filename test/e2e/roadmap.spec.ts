// The Roadmap (was roadmap-page, 12 tests): the ideas for later, in the columns Ideas, Later and Next up and the Plan, on the
// board Tasks has (the same tile, details, drag, Show all and repo filter: public/board.js). What the page draws from a state
// (the columns, each tile, the Plan, the link back on a task, text from anyone drawn as text, the repo filter, the rail, the
// palette and the phone) runs on the demo build. New idea, the drag by keyboard and mouse, Move to in the details and the move to the
// plan run on the real server, from an ideas store and a task store in its home: the status, `ideas.json`, `worklist.json`,
// the state and the page, a refusal in the server's own words.
import { roadmapActions } from './actions/roadmap.ts';
import { boardActions } from './actions/tasks.ts';
import { MAC_USER_AGENT, demoTest, expect, ownServerTest } from './fixtures.ts';
import type { RealServer } from './fixtures.ts';
import { assertCurrentInRail, assertShownViews, openPage, pressInPalette, pressPaletteKey, reloadPage, searchPalette } from './global.ts';
import { stateOf, storeOf } from './server.ts';
import { type DemoState, demoState } from '../../src/demo.ts';
import type { Idea } from '../../src/ideas.ts';
import { MAX_TASKS, type Task } from '../../src/tasks.ts';

const DAY = 24 * 60 * 60_000;
const idea = (id: string, title: string, column: Idea['column'], extra: Partial<Idea> = {}): Idea => ({
  id, title, note: '', kind: 'feature', column, order: 0, repo: null, addedBy: 'page', addedAt: Date.now() - 3 * DAY, movedAt: null, plannedAt: null, taskId: null, ...extra,
});

/** A Roadmap with something in every column, a business idea, one with a repo and a note, and one already planned. */
function roadmapState(): DemoState {
  const state = demoState(Date.now());
  const repo = { name: 'storefront', path: state.repos.find((r) => r.name === 'storefront')?.path ?? '/code/storefront' };
  state.ideas = { items: ideas(repo) };
  return state;
}
const ideas = (repo: Idea['repo']): Idea[] =>
  [
    idea('i1', 'Team plan with a shared board', 'ideas', { kind: 'business', note: 'Per seat, billed monthly.' }),
    idea('i2', 'Export the plan as markdown', 'ideas', { repo }),
    idea('i3', 'Light theme for the Mac app', 'later'),
    idea('i4', 'Partnership with a terminal vendor', 'later', { kind: 'business', addedBy: 'orchestrator' }),
    idea('i5', 'Windows support through WSL', 'next-up'),
    idea('i6', 'Already in the plan', 'next-up', { plannedAt: Date.now() - DAY, taskId: 't5' }),
  ].map((i, n) => ({ ...i, order: n + 1 }));

demoTest.describe('the Roadmap on the demo', () => {
  demoTest.use({ viewport: { width: 1440, height: 900 }, userAgent: MAC_USER_AGENT });

  demoTest('draws Ideas, Later, Next up and the Plan with the counts, each tile with its kind in words, repo, note and edge and a grip, what moved to the plan as a tile with no grip that says its task, the newest five with Show all, the link back on its task, and words when there is nothing', async ({ app }) => {
    const roadmap = roadmapActions(app);
    app.demo.useState(roadmapState());
    await roadmap.open();
    await assertShownViews(app, ['view-roadmap']);
    await expect(app.page.getByRole('heading', { level: 2, name: 'Roadmap' })).toBeVisible();
    await expect.poll(() => app.page.locator('#view-roadmap > *').evaluateAll((es) => es.map((e) => e.id || e.className).join(' '))).toBe('view-head task-bar idea-form idea-board idea-status');
    await roadmap.assertCounts('2 ideas · 2 later · 1 next up · 1 planned');
    await roadmap.assertColumns(['Ideas', 'Later', 'Next up', 'Plan'], ['ideas', 'later', 'next-up', 'plan']);
    // At 1440 px with the terminal dock open, as Tasks has three columns: Ideas, Later and Next up share one row, left to
    // right, and the Plan is a row of its own below them, as wide as the three.
    await expect(app.page.locator('#dock'), 'the dock is open').toBeVisible();
    const rows = await app.page.locator('#idea-board .task-column').evaluateAll((cs) => cs.map((c) => c.getBoundingClientRect().toJSON()));
    expect(new Set(rows.slice(0, 3).map((r) => Math.round(r.top))).size, 'three columns share one row').toBe(1);
    expect(rows[1]!.left > rows[0]!.left && rows[2]!.left > rows[1]!.left, 'left to right').toBe(true);
    expect(rows[3]!.top, 'the Plan is below them').toBeGreaterThan(Math.max(...rows.slice(0, 3).map((r) => r.bottom)) - 1);
    expect([Math.round(rows[3]!.left), Math.round(rows[3]!.right)], 'as wide as the three').toEqual([Math.round(rows[0]!.left), Math.round(rows[2]!.right)]);
    await roadmap.assertTitles('Ideas', ['Team plan with a shared board', 'Export the plan as markdown']);
    await roadmap.assertTitles('Later', ['Light theme for the Mac app', 'Partnership with a terminal vendor']);
    await roadmap.assertTitles('Next up', ['Windows support through WSL']); // a planned idea left its column
    await roadmap.assertTitles('Plan', ['Already in the plan']);
    await expect(app.page.locator('#idea-board .task-column .task')).toHaveCount(6);

    // A tile says what it is in words; a business idea also has its own edge, not by colour alone. The board's own tile and grip.
    await roadmap.assertTilePart('i1', 'kind', 'Business');
    await roadmap.assertTilePart('i2', 'kind', 'Feature');
    await roadmap.assertTilePart('i2', 'repo', 'Repo: storefront');
    await roadmap.assertTilePart('i1', 'repo', null);
    await roadmap.assertTilePart('i1', 'note', 'Per seat, billed monthly.');
    await roadmap.assertButtonNames('Ideas', ['i1 Team plan with a shared board', 'Move i1 Team plan with a shared board', 'i2 Export the plan as markdown', 'Move i2 Export the plan as markdown']);
    await expect(app.page.locator('#idea-board .task-open:not([aria-haspopup="dialog"])')).toHaveCount(0);
    await expect(app.page.locator('#idea-board .board-grip:not([aria-describedby="idea-drag-help"])'), 'every grip says how to drag it').toHaveCount(0);
    const edge = (id: string) => app.page.locator(`[data-idea="${id}"]`).evaluate((e) => ({ colour: getComputedStyle(e).borderLeftColor, width: getComputedStyle(e).borderLeftWidth }));
    expect((await edge('i1')).colour, 'a business idea and a feature differ at the edge too').not.toBe((await edge('i2')).colour);
    expect((await edge('i1')).width, 'the Tasks tile').toBe('3px');

    // The Plan: the task an idea became, nothing to drag, nothing to press but its title.
    await roadmap.assertTilePart('i6', 'by', /^Planned as t5 · /);
    await roadmap.assertGrip('i6', false);
    await roadmap.assertGrip('i1', true);
    await roadmap.assertButtonNames('Plan', ['i6 Already in the plan']);
    await roadmap.assertShowAll(null);

    // More than five on the Plan: the newest five and Show all with the count, which the counts agree with.
    const many = roadmapState();
    many.ideas = { items: Array.from({ length: 7 }, (_, n) => idea(`i${n + 1}`, `Planned ${n + 1}`, 'ideas', { order: n + 1, plannedAt: Date.now() - (n + 1) * DAY, taskId: `t${n + 1}` })) };
    app.demo.useState(many);
    await roadmap.open('roadmap', { load: 'many' });
    await roadmap.assertCounts('0 ideas · 0 later · 0 next up · 7 planned');
    await roadmap.assertTitles('Plan', ['Planned 1', 'Planned 2', 'Planned 3', 'Planned 4', 'Planned 5']);
    await roadmap.assertShowAll('Show all (7)');
    await app.page.locator('[data-key="idea-show-all"]').click();
    await roadmap.assertTitles('Plan', ['Planned 1', 'Planned 2', 'Planned 3', 'Planned 4', 'Planned 5', 'Planned 6', 'Planned 7']);
    await roadmap.assertShowAll('Show the newest 5');

    // The link back, on the task an idea became.
    const state = roadmapState();
    const made = state.tasks.items.find((t) => t.state === 'next')!;
    made.idea = 'i6';
    const other = state.tasks.items.find((t) => t.state === 'next' && t.id !== made.id)!;
    app.demo.useState(state);
    const board = boardActions(app);
    await board.open('tasks', { load: 'link' });
    await board.openDetail(made.id);
    await expect(app.page.locator('#task-detail .task-idea')).toHaveText('From idea i6');
    await board.closeDetail();
    await board.openDetail(other.id);
    await expect(app.page.locator('#task-detail'), 'a task no idea made has no link').not.toContainText('From idea');
    await board.closeDetail();

    // Nothing yet: words, no columns, no counts, and the lede says what does not belong here.
    const empty = roadmapState();
    empty.ideas = { items: [] };
    app.demo.useState(empty);
    await roadmap.open('roadmap', { load: 'empty' });
    await expect(app.page.locator('#idea-board')).toHaveText(
      'No ideas yet. Add one with New idea, or the orchestrator writes down a feature or business idea you voice for later (pricing, Team, marketing, partnerships, platforms). Bugs, tech debt, missing tests and what a session notices are not ideas: they go to the Inbox and to Tasks.',
    );
    await expect(app.page.locator('#idea-board').getByRole('list')).toHaveCount(0);
    await roadmap.assertCounts(null);
    await expect(app.page.locator('#view-roadmap .idea-lede')).toHaveText(/Bugs, tech debt and what a session notices go to the Inbox and to Tasks, not here\./);
  });

  demoTest('shows an idea’s details in the board’s dialog: kind and repo, note, who added it and when it moved, and Move to every other zone; one on the plan says which task it became and has no Move to', async ({ app }) => {
    const roadmap = roadmapActions(app);
    const state = roadmapState();
    state.ideas.items[1] = { ...state.ideas.items[1]!, movedAt: Date.now() - DAY };
    app.demo.useState(state);
    await roadmap.open();
    const details: Array<[string, string, string[], RegExp | string]> = [
      ['i1', 'i1 Team plan with a shared board', ['Later', 'Next up', 'Plan'], /^Added by you · .*$/],
      ['i3', 'i3 Light theme for the Mac app', ['Ideas', 'Next up', 'Plan'], /^Added by you · /],
      ['i4', 'i4 Partnership with a terminal vendor', ['Ideas', 'Next up', 'Plan'], /^Added by the orchestrator · /],
      ['i2', 'i2 Export the plan as markdown', ['Later', 'Next up', 'Plan'], /^Added by you · .* · moved /],
      ['i6', 'i6 Already in the plan', [], /^Added by you · /],
    ];
    for (const [id, name, zones, by] of details) {
      await roadmap.openDetail(id);
      await roadmap.assertDetail(name);
      await roadmap.assertDetailActions(zones);
      await roadmap.assertDetailPart('by', by);
      await roadmap.closeDetail();
      await roadmap.assertOpenerFocused(id);
    }
    await roadmap.openDetail('i1');
    await roadmap.assertDetailPart('note', 'Per seat, billed monthly.');
    await expect(app.page.locator('#task-detail .orch-board-facts'), 'no repo, no line of facts: the kind is in the state line').toHaveCount(0);
    await expect(app.page.locator('#task-detail .board-detail-state')).toHaveText('Business');
    await roadmap.closeDetail();
    await roadmap.openDetail('i2');
    await expect(app.page.locator('#task-detail .orch-board-facts')).toHaveText('Repo: storefront');
    await roadmap.assertDetailPart('note', null);
    await roadmap.closeDetail();
    await roadmap.openDetail('i6');
    await expect(app.page.locator('#task-detail footer')).toHaveText('On the plan as t5: Tasks has it.');
  });

  demoTest('draws markup in a title, a note and a repo name as plain text: no element is made of it, nothing runs, and the button names and the words after a move read it as text', async ({ app }) => {
    const roadmap = roadmapActions(app);
    const state = roadmapState();
    const title = '<img src=x onerror="window.__pwn=1">Pricing"><script>window.__pwn=2</script>'.slice(0, 120);
    const note = '</p><svg onload="window.__pwn=3"><a href="javascript:window.__pwn=4">click</a>';
    state.ideas.items[0] = { ...state.ideas.items[0]!, title, note, repo: { name: '<b>evil</b>', path: '/code/<b>evil</b>' } };
    state.ideas.items[5] = { ...state.ideas.items[5]!, title: '<u onclick="window.__pwn=5">planned</u>' };
    app.demo.useState(state);
    await roadmap.open();
    await roadmap.assertTilePart('i1', 'title', `i1 ${title}`);
    await roadmap.assertTilePart('i1', 'note', note);
    await roadmap.assertTilePart('i1', 'repo', 'Repo: <b>evil</b>');
    await roadmap.assertTilePart('i6', 'title', 'i6 <u onclick="window.__pwn=5">planned</u>');
    await expect(app.page.locator('#idea-board').locator('img, script, svg, b, u, a'), 'no element made from the text').toHaveCount(0);
    expect(await app.page.locator('[data-idea="i1"] *').evaluateAll((es) => es.map((e) => e.tagName.toLowerCase()).filter((t) => !['p', 'span', 'div', 'button', 'ul', 'li'].includes(t))), 'a tile has only the page’s own elements').toEqual([]);
    await roadmap.assertButtonNames('Ideas', [`i1 ${title}`, `Move i1 ${title}`, 'i2 Export the plan as markdown', 'Move i2 Export the plan as markdown']);
    // Drag it to Later from the keyboard, and read its details: the same words, as text.
    await roadmap.keyboardDrag('i1', [' ', 'ArrowRight']);
    await roadmap.assertStatus(`i1 ${title}: 3 of 3 in Later.`);
    await roadmap.pressKey(' ');
    await expect.poll(() => app.demo.sent('ideas.move')).toHaveLength(1);
    await roadmap.openDetail('i1');
    await expect(app.page.locator('#task-detail img, #task-detail script, #task-detail svg, #task-detail b, #task-detail a'), 'the details read it as text too').toHaveCount(0);
    await roadmap.moveTo('Next up');
    await expect(app.page.locator('#idea-status *, #idea-board img, #idea-board script, #task-detail img, #task-detail script'), 'the words said after the move are text too').toHaveCount(0);
    expect(await app.page.evaluate(() => typeof (window as any).__pwn), 'nothing ran').toBe('undefined');
  });

  demoTest('has a repo filter like Tasks’: All, a chip per repo, No repo; it shows only the tiles of the repo chosen with the counts and Show all of what shows, says in words that it is on, keeps its choice over a reload apart from Tasks’, and comes back to All when its repo has no idea left', async ({ app }) => {
    const roadmap = roadmapActions(app);
    const tasks = boardActions(app);
    const state = roadmapState();
    const repoOf = (name: string) => ({ name, path: state.repos.find((r) => r.name === name)?.path ?? `/code/${name}` });
    const items = ideas(repoOf('storefront'));
    items[3] = { ...items[3]!, repo: repoOf('payments-api') }; // i4
    items[4] = { ...items[4]!, repo: repoOf('storefront') }; // i5
    items[5] = { ...items[5]!, repo: repoOf('payments-api') }; // i6, on the plan
    state.ideas = { items };
    app.demo.useState(state);
    await roadmap.open();
    await roadmap.assertFilter(['All', 'payments-api', 'storefront', 'No repo'], 'All');
    await roadmap.assertFilterOn(null);
    await expect(app.page.locator('#idea-repos')).toHaveAttribute('data-filtered', 'false');

    // One repo: its tiles only, the counts and the Plan agree, and the filter says it is on.
    await roadmap.chooseRepo('storefront');
    await roadmap.assertFilter(['All', 'payments-api', 'storefront', 'No repo'], 'storefront');
    await roadmap.assertFilterOn('Only storefront');
    await expect(app.page.locator('#idea-repos')).toHaveAttribute('data-filtered', 'true');
    await roadmap.assertTitles('Ideas', ['Export the plan as markdown']);
    await roadmap.assertTitles('Later', []);
    await roadmap.assertTitles('Next up', ['Windows support through WSL']);
    await roadmap.assertTitles('Plan', []);
    await roadmap.assertCounts('1 idea · 0 later · 1 next up');
    await expect(app.page.locator('#idea-board .task-column .task')).toHaveCount(2);

    // The ones in no repo; the other board is its own: Tasks still shows all of its tasks.
    await roadmap.chooseRepo('No repo');
    await roadmap.assertFilterOn('Only no repo');
    await roadmap.assertTitles('Ideas', ['Team plan with a shared board']);
    await roadmap.assertTitles('Later', ['Light theme for the Mac app']);
    await roadmap.assertCounts('1 idea · 1 later · 0 next up');
    await tasks.open('tasks', { load: 'other-board' });
    await expect(app.page.getByRole('group', { name: 'Show the tasks of' }).getByRole('button', { name: 'All', exact: true })).toHaveAttribute('aria-pressed', 'true');

    // A reload keeps the choice, for the Roadmap alone; it is still on, in words.
    await roadmap.open('roadmap', { load: 'again' });
    await reloadPage(app);
    await roadmap.assertFilter(['All', 'payments-api', 'storefront', 'No repo'], 'No repo');
    await roadmap.assertFilterOn('Only no repo');
    await roadmap.assertTitles('Ideas', ['Team plan with a shared board']);
    await roadmap.assertCounts('1 idea · 1 later · 0 next up');
    expect(await app.page.evaluate(() => [localStorage.getItem('bulbboard-idea-repo'), localStorage.getItem('bulbboard-task-repo')])).toEqual(['none', null]);

    // The repo chosen has no idea left: the board shows all again, and the chip says so.
    await roadmap.chooseRepo('payments-api');
    await roadmap.assertTitles('Plan', ['Already in the plan']);
    await roadmap.assertTitles('Later', ['Partnership with a terminal vendor']);
    await roadmap.assertCounts('0 ideas · 1 later · 0 next up · 1 planned');
    const gone = roadmapState();
    gone.ideas = { items: items.filter((i) => i.repo?.name !== 'payments-api') };
    app.demo.useState(gone);
    await roadmap.open('roadmap', { load: 'gone' });
    await reloadPage(app);
    await roadmap.assertFilter(['All', 'storefront', 'No repo'], 'All');
    await roadmap.assertFilterOn(null);
    await roadmap.assertCounts('2 ideas · 1 later · 1 next up');
    // The same for No repo, once no idea is in none: all of them show again.
    await roadmap.chooseRepo('No repo');
    const allInRepos = roadmapState();
    allInRepos.ideas = { items: items.map((i) => ({ ...i, repo: i.repo ?? repoOf('storefront') })) };
    app.demo.useState(allInRepos);
    await roadmap.open('roadmap', { load: 'none-gone' });
    await roadmap.assertFilter(['All', 'payments-api', 'storefront'], 'All');
    await roadmap.assertFilterOn(null);
    await roadmap.assertCounts('2 ideas · 2 later · 1 next up · 1 planned');
    await roadmap.chooseRepo('All');
    await expect.poll(() => app.page.evaluate(() => localStorage.getItem('bulbboard-idea-repo'))).toBe('all');
  });

  demoTest('is in the rail after Tasks with key 8, under More on a phone, and in the palette with New idea…, which opens the form; on a phone the columns stack in order and fit', async ({ app }) => {
    const roadmap = roadmapActions(app);
    app.demo.useState(roadmapState());
    await openPage(app, 'repos');
    await expect.poll(() => app.page.locator('#views a').evaluateAll((as) => as.map((a) => (a as HTMLElement).dataset.view))).toEqual(['repos', 'tasks', 'roadmap', 'decisions', 'inbox', 'notes', 'activity', 'health', 'team', 'agents']);
    const link = app.page.getByRole('navigation', { name: 'Views' }).getByRole('link', { name: /^Roadmap/ });
    await expect(link).toHaveAttribute('aria-keyshortcuts', '8');
    await expect(link).toHaveAttribute('title', 'Roadmap (8)');
    await app.page.keyboard.press('8');
    await assertShownViews(app, ['view-roadmap']);
    await assertCurrentInRail(app, 'roadmap');
    await expect(app.page.locator('#more-menu a[data-view="roadmap"]'), 'the phone’s bar keeps it under More').toHaveCount(1);

    await pressPaletteKey(app);
    await searchPalette(app, 'roadmap');
    await expect(app.page.locator('#palette-list [data-id="section:roadmap"]')).toHaveCount(1);
    await searchPalette(app, 'new idea');
    await expect(app.page.locator('#palette-list [data-id="idea-new"]')).toHaveCount(1);
    await pressInPalette(app, 'Enter');
    await roadmap.assertTitleFocused();
    await expect(app.page).toHaveURL(/#\/roadmap$/);

    // A phone: one column, in the same order, nothing sideways, titles and grips as tall as Tasks has them; the form fits too.
    await app.page.setViewportSize({ width: 390, height: 844 });
    await roadmap.open('roadmap', { load: 'phone' });
    expect(await app.page.locator('#idea-board .task-columns').evaluate((e) => getComputedStyle(e).gridTemplateColumns.split(' ').length)).toBe(1);
    const tops = await app.page.locator('#idea-board .task-column').evaluateAll((cs) => cs.map((c) => c.getBoundingClientRect().top));
    expect(tops, 'Ideas above Later above Next up above the Plan').toEqual([...tops].sort((a, b) => a - b));
    expect(await app.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways scroll').toBe(true);
    expect(await app.page.locator('#idea-board .task').evaluateAll((ts) => ts.every((t) => t.getBoundingClientRect().right <= innerWidth)), 'every tile inside the screen').toBe(true);
    const heights = await app.page.locator('#idea-board .task-open, #idea-board .board-grip').evaluateAll((bs) => bs.map((b) => Math.round(b.getBoundingClientRect().height)));
    expect(heights.length > 0 && heights.every((h) => h >= 24), `buttons are ${heights.join(', ')} px high`).toBe(true);
    await roadmap.openNewIdea();
    expect(await app.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'the form fits too').toBe(true);
  });
});

demoTest.describe('the Roadmap on a phone', () => {
  // A screen tall enough to hold the whole one-column board, so a finger really ends over the column it is aimed at.
  demoTest.use({ viewport: { width: 320, height: 3000 }, hasTouch: true });

  demoTest('reorders a column with a finger, by the idea’s grip, and never moves an idea to another column that way', async ({ app }) => {
    const roadmap = roadmapActions(app);
    app.demo.useState(roadmapState());
    await roadmap.open();
    expect(await app.page.locator('#idea-board .task-column').evaluateAll((cs) => new Set(cs.map((c) => c.getBoundingClientRect().left)).size), 'one column').toBe(1);
    // A finger: Partnership above Light theme, in Later.
    const first = (await roadmap.tile('i3').boundingBox())!;
    await roadmap.touchDrag('i4', { x: first.x + first.width / 2, y: first.y + 6 });
    expect(await app.demo.sent('ideas.move'), 'above Light theme').toEqual([{ action: 'ideas.move', body: { id: 'i4', before: 'i3' } }]);
    // Dragged down into Next up and the Plan, it stays in Later, last: a finger reorders only.
    const nextUp = (await roadmap.zone('Next up').boundingBox())!;
    await roadmap.touchDrag('i3', { x: nextUp.x + nextUp.width / 2, y: nextUp.y + nextUp.height / 2 });
    expect((await app.demo.sent('ideas.move')).map((s) => s.body), 'no idea reaches another column').toEqual([{ id: 'i4', before: 'i3' }, { id: 'i3', after: 'i4' }]);
    const plan = (await roadmap.zone('Plan').boundingBox())!;
    await roadmap.touchDrag('i3', { x: plan.x + plan.width / 2, y: plan.y + plan.height / 2 });
    expect(await app.demo.sent('ideas.plan'), 'nor the Plan').toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------------
// On the real server: an ideas store, a repo, and a task store one short of the most tasks there may be, so the first
// move to the plan is taken and the second is refused in the server's words.
// ---------------------------------------------------------------------------------------------------------

const doneTask = (n: number): Task => ({
  id: `t${n}`, title: `Shipped ${n}`, note: '', state: 'done', order: n, worker: null, sessionId: null, repo: null, model: null, effort: null, branch: null, release: null,
  addedAt: Date.now() - 3 * DAY, startedAt: null, finishedAt: Date.now() - 2 * DAY, addedBy: null, changes: [],
});
const roadmapHome = {
  of: (home: string) => ({
    '.config/bulbboard/ideas.json': `${JSON.stringify({ nextId: 7, ideas: ideas({ name: 'storefront', path: `${home}/code/storefront` }) })}\n`,
    '.config/bulbboard/worklist.json': `${JSON.stringify({ nextId: MAX_TASKS, tasks: Array.from({ length: MAX_TASKS - 1 }, (_, i) => doneTask(i + 1)) })}\n`,
    'code/storefront/.git/HEAD': 'ref: refs/heads/main\n',
    'code/storefront/.git/config': '[core]\n\trepositoryformatversion = 0\n',
  }),
};
/** The ideas on disk, by title. */
const savedIdeas = (server: RealServer): Record<string, Idea> => Object.fromEntries(storeOf<{ ideas: Idea[] }>(server, 'ideas.json').ideas.map((i) => [i.title, i]));
const columnOrder = (all: Record<string, Idea>, column: Idea['column']) => Object.values(all).filter((i) => i.column === column && i.plannedAt === null).sort((a, b) => a.order - b.order).map((i) => i.title);
/** The ideas the server serves, by title. */
const servedIdeas = async (server: RealServer): Promise<Record<string, Idea>> => Object.fromEntries(((await stateOf(server)).ideas.items as Idea[]).map((i) => [i.title, i]));

ownServerTest.describe('the Roadmap on the real server', () => {
  // Tall enough for the Plan, a row below the three columns, to be in view for a mouse drag.
  ownServerTest.use({ viewport: { width: 1440, height: 1400 }, homeFiles: roadmapHome });

  ownServerTest('New idea: the title focused, a required title, Escape and Cancel send nothing, Add idea saves it with its kind, repo and note, and a refusal stays under the form in the server’s words: the status, the store, the state and the board', async ({ app, server }) => {
    const roadmap = roadmapActions(app);
    await roadmap.open();
    await roadmap.assertFormOpen(false);
    await roadmap.openNewIdea();
    await roadmap.assertTitleFocused();
    await roadmap.assertNewIdeaExpanded(true);
    await roadmap.assertFormFields(['Title', 'Kind', 'Repo', 'Note'], ['Feature', 'Business']);
    await expect(app.page.locator('#idea-form')).toContainText('Not a bug or tech debt: those go to Tasks.');
    await roadmap.pressInForm('Add idea');
    await roadmap.assertTitleMissing();

    await roadmap.fillIdea({ title: 'half written' });
    await roadmap.pressKey('Escape');
    await roadmap.assertFormOpen(false);
    await roadmap.assertFocusOnNewIdea();
    await roadmap.openNewIdea();
    await roadmap.assertFormTitle(''); // an empty form again
    await roadmap.pressInForm('Cancel');
    await roadmap.assertFormOpen(false);
    expect(Object.keys(savedIdeas(server)), 'nothing was added').toHaveLength(6);

    // Refused in the server's words: the form stays, with what was typed.
    await roadmap.openNewIdea();
    await roadmap.forceTitle('x'.repeat(121));
    const refused = await roadmap.pressInFormAnswered('Add idea', 'ideas.add');
    expect(refused.status).toBe(400);
    await roadmap.assertFormRefusal('A title is at most 120 characters; put the rest in --note.');
    await roadmap.assertFormOpen(true);
    await roadmap.assertFormTitle('x'.repeat(121));
    expect(Object.keys(savedIdeas(server)), 'nothing refused was saved').toHaveLength(6);

    await roadmap.fillIdea({ title: 'Volume pricing', kind: 'Business', repo: 'storefront', note: 'Tiers by seats.' });
    const added = await roadmap.pressInFormAnswered('Add idea', 'ideas.add');
    expect([added.status, added.sent]).toEqual([200, { title: 'Volume pricing', note: 'Tiers by seats.', kind: 'business', repo: `${server.home}/code/storefront` }]);
    expect(savedIdeas(server)['Volume pricing'], 'in the store').toMatchObject({ kind: 'business', note: 'Tiers by seats.', column: 'ideas', addedBy: 'page', repo: { name: 'storefront' } });
    expect(((await stateOf(server)).ideas.items as Idea[]).map((i) => i.title), 'in the state').toContain('Volume pricing');
    await roadmap.assertFormOpen(false);
    await roadmap.assertFocusOnNewIdea();
    await roadmap.assertStatus(/\S/);
    await expect.poll(async () => (await app.page.getByRole('list', { name: 'Ideas', exact: true }).locator('.task-open').allTextContents()).some((t) => t.endsWith('Volume pricing'))).toBe(true);
  });

  ownServerTest('drags with the keyboard: picks a tile up by its grip, moves it in its column and to another, drops it, puts it back and carries it to the Plan, each said in the status line; the Plan refuses it in the server’s words when the plan is full: the status, both stores, the state and the board', async ({ app, server }) => {
    const roadmap = roadmapActions(app);
    const requests: string[] = [];
    app.page.on('request', (r) => void (r.url().includes('/api/actions/ideas.') && requests.push(new URL(r.url()).pathname)));
    await roadmap.open();

    // Pick up, one place up (the marker shows where), drop: ideas move before the first of Later.
    await roadmap.keyboardDrag('i4', [' ']);
    await roadmap.assertStatus('Picked up i4 Partnership with a terminal vendor: 2 of 2 in Later. Up and Down move it, Left and Right change the column, Space drops it, Escape puts it back.');
    await expect(roadmap.tile('i4')).toHaveAttribute('data-drag', 'grabbed');
    await roadmap.pressKey('ArrowUp');
    await roadmap.assertStatus('i4 Partnership with a terminal vendor: 1 of 2 in Later.');
    await roadmap.assertMarker('Later', ['|', 'Light theme for the Mac app']);
    const up = await roadmap.pressKeyAnswered(' ', 'ideas.move');
    expect([up.status, up.sent]).toEqual([200, { id: 'i4', before: 'i3' }]);
    expect(columnOrder(savedIdeas(server), 'later'), 'in the store').toEqual(['Partnership with a terminal vendor', 'Light theme for the Mac app']);
    expect(Object.values(await servedIdeas(server)).filter((i) => i.column === 'later').sort((a, b) => a.order - b.order).map((i) => i.title), 'in the state').toEqual(['Partnership with a terminal vendor', 'Light theme for the Mac app']);
    await roadmap.assertTitles('Later', ['Partnership with a terminal vendor', 'Light theme for the Mac app']);
    await roadmap.assertStatus('Partnership with a terminal vendor: i4 is in Later.');
    await roadmap.assertGripFocused('i4');
    await roadmap.assertDropState(null);

    // Escape puts it back: nothing sent, nothing marked.
    const before = requests.length;
    await roadmap.keyboardDrag('i1', [' ', 'ArrowDown', 'Escape']);
    await roadmap.assertStatus('i1 Team plan with a shared board: put back where it was.');
    await expect(app.page.locator('.board-marker, [data-drag]')).toHaveCount(0);
    expect(requests.length, 'nothing put back was sent').toBe(before);

    // To another column: the zone says it may land, and it lands last, after the idea that was last there.
    await roadmap.keyboardDrag('i2', [' ', 'ArrowRight', 'ArrowRight']);
    await roadmap.assertDropState('Next up', 'valid');
    await roadmap.assertStatus('i2 Export the plan as markdown: 2 of 2 in Next up.');
    const across = await roadmap.pressKeyAnswered('Enter', 'ideas.move');
    expect([across.status, across.sent]).toEqual([200, { id: 'i2', after: 'i5' }]);
    expect(savedIdeas(server)['Export the plan as markdown']!.column, 'in the store').toBe('next-up');
    await roadmap.assertTitles('Next up', ['Windows support through WSL', 'Export the plan as markdown']);
    await roadmap.assertTitles('Ideas', ['Team plan with a shared board']);

    // To the Plan: a task is made of it last in To do, and it is in the Plan with its task; focus stays on its title.
    await roadmap.keyboardDrag('i5', [' ', 'ArrowRight']);
    await roadmap.assertDropState('Plan', 'valid');
    await roadmap.assertStatus('i5 Windows support through WSL: over Plan.');
    const planned = await roadmap.pressKeyAnswered(' ', 'ideas.plan');
    expect([planned.status, planned.sent]).toEqual([200, { id: 'i5' }]);
    const taskId = savedIdeas(server)['Windows support through WSL']!.taskId;
    expect(taskId, 'the idea names its task in the store').toMatch(/^t\d+$/);
    const task = storeOf<{ tasks: Task[] }>(server, 'worklist.json').tasks.find((t) => t.id === taskId);
    expect(task, 'the task store holds it, from the idea').toMatchObject({ title: 'Windows support through WSL', idea: 'i5', state: 'next' });
    expect((await servedIdeas(server))['Windows support through WSL'], 'in the state').toMatchObject({ taskId, column: 'next-up' });
    await roadmap.assertTitles('Next up', ['Export the plan as markdown']);
    await roadmap.assertTitles('Plan', ['Windows support through WSL', 'Already in the plan']);
    await roadmap.assertCounts('1 idea · 2 later · 1 next up · 2 planned');
    await roadmap.assertOpenerFocused('i5');
    await roadmap.assertStatus(new RegExp(`^Windows support through WSL: i5 is on the plan as ${taskId}: \\d+ of \\d+ in To do\\.$`));
    await roadmap.assertGrip('i5', false);
    await expect.poll(async () => ((await stateOf(server)).tasks.items as Task[]).filter((t) => t.state === 'next').map((t) => t.title)).toEqual(['Windows support through WSL']);

    // The plan is full now: the Plan refuses, in the server's words, said in the status line; it stays an idea, where it was.
    await roadmap.keyboardDrag('i1', [' ', 'ArrowRight', 'ArrowRight', 'ArrowRight']);
    await roadmap.assertDropState('Plan', 'valid');
    const full = await roadmap.pressKeyAnswered(' ', 'ideas.plan');
    expect([full.status, full.sent]).toEqual([400, { id: 'i1' }]);
    await roadmap.assertStatus(`There are already ${MAX_TASKS} tasks. Clear the finished ones first.`);
    expect(savedIdeas(server)['Team plan with a shared board'], 'still an idea in the store').toMatchObject({ plannedAt: null, taskId: null, column: 'ideas' });
    await roadmap.assertTitles('Ideas', ['Team plan with a shared board']);
  });

  ownServerTest('drags with the mouse: reorders a column, moves an idea to another column and into an empty one, and to the Plan, which makes a task of it in To do on Tasks; an idea on the Plan cannot be picked up; the repo filter moves what it shows only', async ({ app, server }) => {
    const roadmap = roadmapActions(app);
    const tasks = boardActions(app);
    const requests: string[] = [];
    app.page.on('request', (r) => void (r.url().includes('/api/actions/ideas.') && requests.push(new URL(r.url()).pathname)));
    await roadmap.open();

    // Onto the upper half of a tile in another column: before it.
    const first = await roadmap.mouseDragAnswered('i2', roadmap.tile('i3'), 'ideas.move');
    expect([first.status, first.sent]).toEqual([200, { id: 'i2', before: 'i3' }]);
    expect(columnOrder(savedIdeas(server), 'later'), 'in the store').toEqual(['Export the plan as markdown', 'Light theme for the Mac app', 'Partnership with a terminal vendor']);
    expect(columnOrder(savedIdeas(server), 'ideas')).toEqual(['Team plan with a shared board']);
    await roadmap.assertTitles('Later', ['Export the plan as markdown', 'Light theme for the Mac app', 'Partnership with a terminal vendor']);
    await roadmap.assertStatus(/^Export the plan as markdown: i2 is in Later\.$/);

    // Within its column, onto the upper half of the last tile: between the two others.
    const reorder = await roadmap.mouseDragAnswered('i2', roadmap.tile('i4'), 'ideas.move');
    expect([reorder.status, reorder.sent], 'between the two it lands between: after the upper one').toEqual([200, { id: 'i2', after: 'i3' }]);
    await roadmap.assertTitles('Later', ['Light theme for the Mac app', 'Export the plan as markdown', 'Partnership with a terminal vendor']);

    // To the Plan: an idea becomes a task; the column it left is empty, and an idea dropped on an empty column goes last there.
    // Near the bottom of the Plan: the column the tile left grows by the zone's note while it is held, and the Plan moves down with it.
    const plan = await roadmap.mouseDragAnswered('i5', roadmap.zone('Plan'), 'ideas.plan', { above: false });
    expect([plan.status, plan.sent]).toEqual([200, { id: 'i5' }]);
    await roadmap.assertTitles('Plan', ['Windows support through WSL', 'Already in the plan']);
    await roadmap.assertTitles('Next up', []);
    const empty = await roadmap.mouseDragAnswered('i3', roadmap.zone('Next up'), 'ideas.move');
    expect([empty.status, empty.sent]).toEqual([200, { id: 'i3', to: 'next-up' }]);
    expect(savedIdeas(server)['Light theme for the Mac app']!.column, 'in the store').toBe('next-up');
    await roadmap.assertTitles('Next up', ['Light theme for the Mac app']);

    // An idea on the Plan has no grip and is not picked up by its title: nothing moves, nothing is sent, nothing is marked.
    const sent = requests.length;
    await roadmap.assertGrip('i5', false);
    await roadmap.mouseDrag('i5', roadmap.zone('Later'), { release: false });
    await expect(app.page.locator('.board-marker, [data-drag], [data-drop]')).toHaveCount(0);
    await roadmap.mouseUp();
    expect(requests.length, 'nothing was sent').toBe(sent);
    expect(savedIdeas(server)['Windows support through WSL']).toMatchObject({ plannedAt: expect.any(Number), column: 'next-up' });

    // The task is in To do on Tasks, from the idea.
    const taskId = savedIdeas(server)['Windows support through WSL']!.taskId!;
    await tasks.open();
    await tasks.assertTitles('To do', ['Windows support through WSL']);
    await tasks.openDetail(taskId);
    await expect(app.page.locator('#task-detail .task-idea')).toHaveText('From idea i5');
    await tasks.closeDetail();

    // The filter changes what shows, not what moves: under storefront only i2 shows, and it still moves in its column.
    await roadmap.open();
    await roadmap.chooseRepo('storefront');
    await roadmap.assertTitles('Later', ['Export the plan as markdown']);
    await roadmap.assertTitles('Next up', []);
    const filtered = await roadmap.mouseDragAnswered('i2', roadmap.zone('Next up'), 'ideas.move');
    expect([filtered.status, filtered.sent]).toEqual([200, { id: 'i2', to: 'next-up' }]);
    expect(columnOrder(savedIdeas(server), 'next-up'), 'last in the column, behind the idea the filter hid').toEqual(['Light theme for the Mac app', 'Export the plan as markdown']);
    await roadmap.assertTitles('Next up', ['Export the plan as markdown']);
  });

  ownServerTest('moves an idea with Move to in its details, one press: another column keeps the details open and says it there, the Plan closes them and puts focus on the tile in the Plan, and a full plan refuses in the details, where the idea stays: the status, both stores, the state and the board', async ({ app, server }) => {
    const roadmap = roadmapActions(app);
    await roadmap.open();

    await roadmap.openDetail('i2');
    await roadmap.assertDetail('i2 Export the plan as markdown');
    await roadmap.assertDetailActions(['Later', 'Next up', 'Plan']);
    const later = await roadmap.moveToAnswered('Later', 'ideas.move');
    expect([later.status, later.sent]).toEqual([200, { id: 'i2', to: 'later' }]);
    await roadmap.assertDetail('i2 Export the plan as markdown');
    await roadmap.assertStatus('Export the plan as markdown: i2 is in Later.');
    expect(columnOrder(savedIdeas(server), 'later')[2], 'last in Later, in the store').toBe('Export the plan as markdown');
    await roadmap.assertDetailActions(['Ideas', 'Next up', 'Plan']);
    await roadmap.closeDetail();
    await roadmap.assertOpenerFocused('i2');
    await roadmap.assertTitles('Later', ['Light theme for the Mac app', 'Partnership with a terminal vendor', 'Export the plan as markdown']);

    // To the Plan, from the details: they close, the task is in To do, focus is on the tile where it stands now.
    await roadmap.openDetail('i2');
    const planned = await roadmap.moveToAnswered('Plan', 'ideas.plan');
    expect([planned.status, planned.sent]).toEqual([200, { id: 'i2' }]);
    await roadmap.assertDetail(null);
    const taskId = savedIdeas(server)['Export the plan as markdown']!.taskId;
    expect(storeOf<{ tasks: Task[] }>(server, 'worklist.json').tasks.find((t) => t.id === taskId), 'the task store holds it, from the idea').toMatchObject({ title: 'Export the plan as markdown', idea: 'i2', state: 'next', repo: { name: 'storefront' } });
    await roadmap.assertTitles('Plan', ['Export the plan as markdown', 'Already in the plan']);
    await roadmap.assertTitles('Later', ['Light theme for the Mac app', 'Partnership with a terminal vendor']);
    await roadmap.assertOpenerFocused('i2');
    await roadmap.assertStatus(new RegExp(`^Export the plan as markdown: i2 is on the plan as ${taskId}: \\d+ of \\d+ in To do\\.$`));
    await roadmap.openDetail('i2');
    await expect(app.page.locator('#task-detail footer')).toHaveText(`On the plan as ${taskId}: Tasks has it.`);
    await roadmap.closeDetail();

    // Full: refused in the details' own status line as a refusal, and the idea is where it was.
    await roadmap.openDetail('i1');
    const full = await roadmap.moveToAnswered('Plan', 'ideas.plan');
    expect([full.status, full.sent]).toEqual([400, { id: 'i1' }]);
    await roadmap.assertDetail('i1 Team plan with a shared board');
    await roadmap.assertDetailRefusal(`There are already ${MAX_TASKS} tasks. Clear the finished ones first.`);
    expect(savedIdeas(server)['Team plan with a shared board'], 'still an idea in the store').toMatchObject({ plannedAt: null, taskId: null, column: 'ideas' });
    await roadmap.closeDetail();

    // The filter keeps its choice over a reload on the real server too, and shows only what it says.
    await roadmap.chooseRepo('storefront');
    await roadmap.assertFilterOn('Only storefront');
    await roadmap.assertTitles('Ideas', []);
    await roadmap.assertTitles('Plan', ['Export the plan as markdown']);
    await roadmap.assertCounts('0 ideas · 0 later · 0 next up · 1 planned');
    await reloadPage(app);
    await roadmap.assertFilter(['All', 'storefront', 'No repo'], 'storefront');
    await roadmap.assertTitles('Plan', ['Export the plan as markdown']);
    await roadmap.assertCounts('0 ideas · 0 later · 0 next up · 1 planned');
  });
});
