// The Agents section (was agents-page, 36 tests): which agents and skills there are, where each comes from and where it
// was used. What the page draws from a matrix (the groups, the tiles and their backs, the tabs and filters, the time of
// a reading, the names from history, text from a definition file drawn as text) runs on the demo build, on a matrix the
// test gives. Delete with Undo, Turn off and Turn on for a skill Bulbboard ships, and Hide and Show for names from
// history run on the real server, from files in its home: the status, the file on disk or the store, and the page; a
// refusal in the server's own words, and nothing moved.
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { agentsActions } from './actions/agents.ts';
import { MAC_USER_AGENT, demoTest, expect, ownServerTest } from './fixtures.ts';
import type { RealServer } from './fixtures.ts';
import { assertShownViews, openPage } from './global.ts';
import { actAsSession, storeOf } from './server.ts';
import { type DemoState, demoState } from '../../src/demo.ts';

/** What a definition file could say to the page. */
const HOSTILE = `<img src=x onerror="window.pwned = 1"><b>bold</b> <script>window.pwned = 2</script>`;
const HOSTILE_NAME = `<script>window.pwned = 3</script>`;

// Today at 12:42 on this Mac's clock: the page names a reading from today by its clock time.
const NOW = new Date().setHours(12, 42, 0, 0);
const cell = (uses: number, available: boolean) => ({ uses, available });
const COLUMNS = [
  { id: 'orchestrator', label: 'Orchestrator', kind: 'orchestrator' },
  { id: '/code/app', label: 'app', kind: 'repo' },
  { id: 'reviews', label: 'Reviews', kind: 'reviews' },
];
const yours = (name: string, n: number) => ({
  id: `${n}`.padStart(16, 'a'), group: 'yours', label: 'user', why: null, file: `~/.claude/agents/${name}.md`, linkTo: null, plugin: null,
  removal: { allowed: true, target: `~/.claude/agents/${name}.md`, what: 'file', note: null },
});
const row = (name: string, o: Record<string, unknown> = {}) => ({
  name, description: `${name} does its job.`, fullDescription: `${name} does its job. Then some more.`, origin: 'user', origins: ['user'], originKind: 'user', group: 'yours', groupWhy: null,
  sources: [yours(name, name.length)], files: [`~/.claude/agents/${name}.md`], model: null, tools: null, total: 0, elsewhere: 0, lastUsed: null,
  cells: [cell(0, true), cell(0, true), cell(0, false)], ...o,
});
const REVIEW_ROLE = { id: 'd'.repeat(16), group: 'review-role', label: 'review role', why: null, file: '~/Code/bulbboard/reviewers/roles/staff-engineer.md', linkTo: null, plugin: null, builtin: { state: 'on', turnOff: { allowed: false, reason: 'Review roles are read from Bulbboard’s package by every review.' } }, removal: { allowed: false, reason: 'This is part of Bulbboard itself.', commands: [] } };
/** A project agent in another repo: deletable, with the note about git the server adds. */
const PROJECT = {
  id: 'e'.repeat(16), group: 'yours', label: 'project storefront', why: null, file: '~/code/storefront/.claude/agents/staff.md', linkTo: null, plugin: null,
  removal: { allowed: true, target: '~/code/storefront/.claude/agents/staff.md', what: 'file', note: 'It lies in the repo storefront. If git tracks it there, the move shows up as a deleted file in that repo; Undo puts it back, or git restore does.' },
};
/** A name from history: no definition, so no source. */
const unknown = (name: string, total: number) => row(name, { origin: 'no definition on disk', origins: ['no definition on disk'], originKind: 'none', group: 'unknown', groupWhy: 'No definition file was found on this Mac for this name. It may be built into Claude Code, or it was removed.', sources: [], files: [], description: '', fullDescription: '', total, lastUsed: NOW - 86_400_000 * 20, cells: [cell(0, false), cell(0, false), cell(total, false)] });
const BUILT_IN = { id: 'b'.repeat(16), group: 'claude-code', label: 'built in', why: null, file: null, linkTo: null, plugin: null, removal: { allowed: false, reason: 'Built into Claude Code; it cannot be deleted.', commands: [] } };
const PLUGIN = {
  id: 'c'.repeat(16), group: 'web', label: 'plugin qa', why: null, file: '~/.claude/plugins/cache/market/qa/1.0.0/agents/scout.md', linkTo: null,
  plugin: { name: 'qa', key: 'qa@market', marketplace: 'market', source: 'https://example.com/market.git', scope: 'user' },
  removal: { allowed: false, reason: 'Part of plugin qa. It goes only with the whole plugin.', commands: ['claude plugin disable qa@market', 'claude plugin uninstall qa@market'] },
};
/** A skill of Bulbboard's package, on, and one turned off. */
const BUILTIN_ON = {
  id: '1'.repeat(16), group: 'bulbboard', label: 'built in', why: null, file: '~/.claude/skills/bulbboard-park-finding/SKILL.md', linkTo: null, plugin: null,
  builtin: { state: 'on', turnOff: { allowed: true, target: '~/.claude/skills/bulbboard-park-finding', note: 'Turning it off moves its folder into the archive. ~/.claude/CLAUDE.md still has the line that asks every session to use it.' } },
  removal: { allowed: false, reason: 'Built in: Bulbboard’s setup installs it, so deleting it would only have setup copy it back. Turn it off instead.', commands: [] },
};
const BUILTIN_OFF = {
  id: '2'.repeat(16), group: 'bulbboard', label: 'built in, turned off', why: null, file: '~/Code/bulbboard/skills/bulbboard-backlog-cleanup/SKILL.md', linkTo: null, plugin: null,
  builtin: { state: 'off', turnOff: { allowed: false, reason: 'It is turned off already.' } },
  removal: { allowed: false, reason: 'It is turned off: sessions do not see it.', commands: [] },
};
const COMMAND_FILE = '~/.claude/commands/team/review.md';
const COMMAND = row('team:review', {
  sources: [{ ...yours('team:review', 41), file: COMMAND_FILE, removal: { allowed: true, target: COMMAND_FILE, what: 'file', command: true, note: 'This is the slash command /team:review: sessions will no longer have it.' } }],
  files: [COMMAND_FILE],
});
/** A small matrix: one used in a repo, one built in used only in reviews, one unused, one that says HTML, a plugin's, built-in skills and a command. */
const matrix = (hidden = { agents: [] as string[], skills: [] as string[] }) => ({
  archive: '~/.config/bulbboard/archive/agents-and-skills',
  agents: {
    kind: 'agents',
    columns: COLUMNS,
    rows: [
      row('in-repo', { total: 3, lastUsed: NOW - 3_600_000, cells: [cell(0, true), cell(3, true), cell(0, false)] }),
      row('only-reviews', { total: 4, originKind: 'built-in', origin: 'built in', origins: ['built in'], group: 'claude-code', sources: [BUILT_IN], files: [], cells: [cell(0, true), cell(0, true), cell(4, true)] }),
      row('unused', {}),
      row('qa:scout', { originKind: 'plugin', origin: 'plugin qa', origins: ['plugin qa'], group: 'web', sources: [PLUGIN] }),
      row('staff-reviewer', { originKind: 'review-role', origin: 'Bulbboard review role', origins: ['Bulbboard review role'], group: 'review-role', sources: [REVIEW_ROLE], cells: [cell(0, true), cell(0, false), cell(0, false)] }),
      row('storefront-staff', { origin: 'project storefront', origins: ['project storefront'], sources: [PROJECT] }),
      unknown('seat-a', 5),
      unknown('seat-b', 2),
      row(HOSTILE_NAME, { total: 1, description: HOSTILE, fullDescription: `${HOSTILE} and more`, sources: [{ ...yours('x', 99), file: '~/<b>x</b>.md' }], model: '<i>opus</i>', tools: '<u>Read</u>', cells: [cell(1, true), cell(0, true), cell(0, false)] }),
    ],
  },
  skills: { kind: 'skills', columns: COLUMNS, rows: [row('a-skill', { total: 2, cells: [cell(2, true), cell(0, true), cell(0, false)] }), row('idle-skill', {}), unknown('old-skill', 1)] },
  hidden,
});
const builtinRows = () => [
  row('bulbboard-park-finding', { group: 'bulbboard', sources: [BUILTIN_ON], files: ['~/.claude/skills/bulbboard-park-finding/SKILL.md'], cells: [cell(0, true), cell(0, true), cell(0, true)] }),
  row('bulbboard-backlog-cleanup', { group: 'bulbboard', sources: [BUILTIN_OFF], files: ['~/Code/bulbboard/skills/bulbboard-backlog-cleanup/SKILL.md'], cells: [cell(0, false), cell(0, false), cell(0, false)] }),
];
/** The demo's state with this matrix for agents.matrix to answer. */
const withMatrix = (result: unknown): DemoState => {
  const state = demoState(Date.now());
  state.demo.agents = result as DemoState['demo']['agents'];
  return state;
};

demoTest.describe('the Agents section on the demo', () => {
  demoTest.use({ viewport: { width: 1440, height: 900 }, userAgent: MAC_USER_AGENT });

  demoTest('is in the rail with key 6 and no count, asks the server only when shown, again for Refresh and for each opening, never for a tab or a filter, and names the time of a reading by its clock today and with the date on another day', async ({ app }) => {
    const agents = agentsActions(app);
    const asked = async () => (await app.demo.sent('agents.matrix')).length;
    await app.page.clock.install({ time: NOW });
    app.demo.useState(withMatrix(matrix()));
    await openPage(app, 'repos');
    const link = app.page.getByRole('navigation', { name: 'Views' }).getByRole('link', { name: 'Agents', exact: true });
    await expect(link, 'no count or dot in the link').toHaveText('Agents');
    await expect(link).toHaveAttribute('aria-keyshortcuts', '6');
    await expect.poll(() => app.page.locator('#views a').evaluateAll((as) => as.map((a) => (a as HTMLElement).dataset.view).slice(-3))).toEqual(['health', 'team', 'agents']);
    await expect(app.page.locator('#view-agents .agent-grid'), 'nothing drawn while it is not shown').toHaveCount(0);
    await agents.assertAsOf('');
    expect(await asked(), 'not asked while hidden').toBe(0);

    await agents.openFromRail();
    await assertShownViews(app, ['view-agents']);
    await expect(app.page).toHaveURL(/#\/agents$/);
    await agents.assertAsOf(`as of ${await app.page.evaluate((t) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }), NOW)}`);
    expect(await asked()).toBe(1);
    await agents.selectTab('Skills');
    await agents.scope('Used in 30 days');
    await agents.origin('Yours');
    expect(await asked(), 'tabs and filters do not ask').toBe(1);
    await agents.refresh();
    await expect.poll(asked, 'Refresh asks again').toBe(2);
    await app.page.getByRole('navigation', { name: 'Views' }).getByRole('link', { name: /^Repos/ }).click();
    await assertShownViews(app, ['view-repos']);
    await agents.openFromRail();
    await expect.poll(asked, 'opening it again asks again').toBe(3);

    // The page is still open two days later: the same reading is named with its date.
    const later = NOW + 2 * 86_400_000;
    await app.page.clock.setSystemTime(later);
    await agents.selectTab('Agents');
    await agents.assertAsOf(/^as of \D+\d/);
    await expect(app.page.locator('#view-agents .matrix-asof')).not.toHaveText(/^as of \d{1,2}:\d\d\D*$/);
  });

  demoTest('groups the tiles by origin, each front a button with a chip that says where it comes from, and turns a tile over with a click, Enter or Space to its description, file, model, tools and uses per column, with a focus ring and no motion when asked for less', async ({ app }) => {
    const agents = agentsActions(app);
    app.demo.useState(withMatrix(matrix()));
    await agents.open();
    await agents.assertGroups(['yours', 'web', 'review-role', 'claude-code', 'unknown']);
    await agents.assertGroupHeading('yours', /^Yours \d+ agents?$/);
    await agents.assertGroupHeading('review-role', /^Review roles 1 agent$/);
    await agents.assertFrontsAreButtons();
    await agents.assertChip('in-repo', 'Yours · ~/.claude');
    await agents.assertChip('only-reviews', 'Built in · Claude Code');
    await agents.assertChip('qa:scout', 'From the web · qa');
    await agents.assertChip('staff-reviewer', 'Built in · Bulbboard', /review/i);
    await agents.assertOrigins(['true All 9', 'false Yours 4', 'false From the web 1', 'false Bulbboard 0', 'false Review roles 1', 'false Claude Code 1', 'false Unknown 2']);
    await agents.assertFront('only-reviews', 'usage', '4 uses: Reviews 4');

    // A click turns it over; the focus goes to the back, the front is out of reach; the back's head turns it back.
    await agents.flip('only-reviews');
    await agents.assertFlipped('only-reviews', true);
    await agents.assertWhere('only-reviews', ['Reviews 4 uses', 'Available, not used: Orchestrator, app']); // never an invented "Elsewhere"
    await agents.flip('in-repo');
    await agents.assertBack('in-repo', [/in-repo does its job\. Then some more\./, /~\/\.claude\/agents\/in-repo\.md/, /app 3 uses/, /Last used/]);
    await agents.assertFocusOnBack('in-repo');
    await agents.assertFrontInert('in-repo', true);
    await agents.flipBack('in-repo');
    await agents.assertFlipped('in-repo', false);
    await agents.assertFocusOnFront('in-repo');

    // By keyboard: a ring on both sides; Enter turns it over, Space back and over again.
    await agents.flipBack('only-reviews');
    await agents.tabTo('in-repo');
    await agents.assertFocusOnFront('in-repo');
    const ring = () => app.page.evaluate(() => { const s = getComputedStyle(document.activeElement!); return { visible: document.activeElement!.matches(':focus-visible'), style: s.outlineStyle, width: s.outlineWidth }; });
    expect(await ring()).toEqual({ visible: true, style: 'solid', width: '2px' });
    await agents.pressKey('Enter');
    await agents.assertFlipped('in-repo', true);
    await agents.assertFocusOnBack('in-repo');
    expect((await ring()).style, 'the back has a ring too').toBe('solid');
    await agents.pressKey(' ');
    await agents.assertFlipped('in-repo', false);
    await agents.pressKey(' ');
    await agents.assertFlipped('in-repo', true);

    // The turn is animated; with less motion the sides just swap.
    const inner = app.page.locator('.agent-tile[data-name="unused"] .agent-tile-inner');
    await expect(inner).toHaveCSS('transition-duration', '0.45s');
    await app.page.emulateMedia({ reducedMotion: 'reduce' });
    await expect(inner).toHaveCSS('transition-duration', '0s');
    await app.page.locator('.agent-tile[data-name="unused"] .agent-front').click();
    await expect(app.page.locator('.agent-tile[data-name="unused"] .agent-back'), 'the back is there at once').toHaveCSS('visibility', 'visible');
    await expect(app.page.locator('.agent-tile[data-name="unused"] .agent-front')).toHaveCSS('visibility', 'hidden');
  });

  demoTest('has two real tabs that move with the arrow keys, shows every agent at first and leaves out the unused on request, filters by text and by origin with counts of what the other filters leave, and says why nothing is shown', async ({ app }) => {
    const agents = agentsActions(app);
    app.demo.useState(withMatrix(matrix()));
    await agents.open();
    await expect(app.page.getByRole('tablist', { name: 'Agents or skills' })).toBeVisible();
    await agents.assertTabs('Agents', false);
    await agents.focusTab('Agents');
    await agents.pressKey('ArrowRight');
    await agents.assertTabs('Skills', true);
    await agents.assertTiles(['a-skill', 'idle-skill']);
    await agents.pressKey('ArrowRight');
    await agents.assertTabs('Agents', true); // it wraps around
    await agents.pressKey('End');
    await agents.assertTabs('Skills', true);
    await agents.pressKey('Home');
    await agents.assertTabs('Agents', true);
    await agents.pressKey('ArrowLeft');
    await agents.assertTabs('Skills', true);
    await agents.assertScope('Show skills', ['true All 3', 'false Used in 30 days 2']);
    await agents.filter('idle');
    await agents.assertScope('Show skills', ['true All 1', 'false Used in 30 days 0']);
    await agents.filter('');
    await agents.selectTab('Agents');

    // All first, grouped by origin; Used in 30 days leaves out the rest and says how many.
    await agents.assertScope('Show agents', ['true All 9', 'false Used in 30 days 5']);
    await agents.assertTiles(['in-repo', 'unused', 'storefront-staff', HOSTILE_NAME, 'qa:scout', 'staff-reviewer', 'only-reviews']);
    await agents.assertNote('');
    await agents.scope('Used in 30 days');
    await agents.assertScope('Show agents', ['false All 9', 'true Used in 30 days 5']);
    await agents.assertTiles(['in-repo', HOSTILE_NAME, 'only-reviews']);
    await agents.assertNote(/^4 not used in the last 30 days are not shown\. Show all$/);
    await agents.assertOrigins(['true All 5', 'false Yours 2', 'false From the web 0', 'false Bulbboard 0', 'false Review roles 0', 'false Claude Code 1', 'false Unknown 2']);
    await agents.origin('Claude Code');
    await agents.assertTiles(['only-reviews']);
    await agents.origin('From the web');
    await agents.assertEmpty(/^No agents from From the web were used in the last 30 days\.$/);
    await agents.scope('All');
    await agents.assertTiles(['qa:scout']);
    await agents.origin('All');
    await agents.scope('Used in 30 days');
    await agents.showAllFromNote();
    await agents.assertScope('Show agents', ['true All 9', 'false Used in 30 days 5']);

    // By name or description, whatever the case.
    await agents.filter('only-rev');
    await agents.assertTiles(['only-reviews']);
    await agents.filter('UNUSED does');
    await agents.assertTiles(['unused']);
    await agents.filter('zzz');
    await agents.assertTiles([]);
    await agents.assertEmpty(/^No agents match “zzz”\./);
  });

  demoTest('draws what a definition file says as text, never as HTML', async ({ app }) => {
    const agents = agentsActions(app);
    app.demo.useState(withMatrix(matrix()));
    await agents.open();
    await agents.flip(HOSTILE_NAME);
    await agents.assertBack(HOSTILE_NAME, [new RegExp(`${HOSTILE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} and more`), /~\/<b>x<\/b>\.md/, /<i>opus<\/i>/, /<u>Read<\/u>/]);
    await expect(app.page.locator('#view-agents .agent-grid').locator('img, b, i, u, script'), 'no element the file asked for').toHaveCount(0);
    expect(await app.page.evaluate(() => (window as any).pwned), 'nothing ran').toBeUndefined();
  });

  demoTest('is its empty view with nothing yet in either tab, and keeps what it has when a Refresh fails', async ({ app }) => {
    const agents = agentsActions(app);
    app.demo.useState(withMatrix({ agents: { kind: 'agents', columns: COLUMNS, rows: [] }, skills: { kind: 'skills', columns: COLUMNS, rows: [] }, hidden: { agents: [], skills: [] } }));
    await agents.open();
    await agents.assertBare('agents');
    await agents.selectTab('Skills');
    await agents.assertBare('skills');
    await agents.selectTab('Agents');

    app.demo.useState(withMatrix(matrix()));
    await agents.open('agents', { load: 'full' });
    await app.demo.failNext('agents.matrix', 'offline');
    await agents.refresh();
    await expect(app.page.locator('#view-agents .matrix-status')).toHaveText(/offline.*What is shown is from the last time it was read\.$/);
    await expect(app.page.locator('#view-agents .agent-tile').first(), 'the tiles stay').toBeVisible();
  });

  demoTest('says on each front what its back offers, and on each back what can and cannot be done there: Delete for yours, a project agent’s git note, a command’s, the plugin’s commands, nothing for Claude Code’s, a review role’s reason, and Turn off or Turn on for a skill Bulbboard ships, all asked in the page', async ({ app }) => {
    const agents = agentsActions(app);
    const result = matrix();
    result.skills.rows = [...builtinRows(), COMMAND];
    app.demo.useState(withMatrix(result));
    await agents.open();
    await agents.assertFront('in-repo', 'turn', 'Details and delete ↻');
    await agents.assertFront('storefront-staff', 'turn', 'Details and delete ↻');
    for (const name of ['only-reviews', 'qa:scout', 'staff-reviewer']) await agents.assertFront(name, 'turn', 'Details ↻');

    await agents.flip('only-reviews');
    await agents.assertBackButtons('only-reviews', ['only-reviewsFront ↺']); // only the button that turns it back
    await agents.flip('qa:scout');
    await agents.assertBack('qa:scout', [/Part of plugin qa\./, /from marketplace market \(https:\/\/example\.com\/market\.git\)/]);
    await agents.assertCommands('qa:scout', ['claude plugin disable qa@market', 'claude plugin uninstall qa@market']);
    await agents.assertNoButton('qa:scout', 'Delete…');
    await agents.flip('staff-reviewer');
    await agents.assertRemoval('staff-reviewer', 'refused', [/^Cannot be turned off\. Review roles are read from Bulbboard’s package by every review\.$/]);
    await agents.assertNoButton('staff-reviewer', 'Delete…');

    // A project agent: the confirmation says what git will show.
    await agents.flip('storefront-staff');
    await agents.pressOnTile('storefront-staff', 'Delete…');
    await agents.assertRemoval('storefront-staff', 'confirm', [/moves the file ~\/code\/storefront\/\.claude\/agents\/staff\.md into/, /It lies in the repo storefront\. If git tracks it there, the move shows up as a deleted file in that repo; Undo puts it back, or git restore does\./]);
    await agents.pressOnTile('storefront-staff', 'Move to archive');
    await agents.assertRemoval('storefront-staff', 'deleted');
    expect((await app.demo.sent('agents.remove')).map((s) => s.body)).toEqual([{ id: PROJECT.id }]);

    // Skills: a slash command says "command"; a skill Bulbboard ships is turned off or on, never deleted.
    await agents.selectTab('Skills');
    await agents.flip('team:review');
    await agents.pressOnTile('team:review', 'Delete…');
    await agents.assertRemoval('team:review', 'confirm', [/This moves the command file ~\/\.claude\/commands\/team\/review\.md into /, /slash command \/team:review/]);
    await agents.assertChip('bulbboard-park-finding', 'Built in · Bulbboard');
    await agents.assertChip('bulbboard-backlog-cleanup', 'Built in · Bulbboard');
    await agents.assertFront('bulbboard-park-finding', 'turn', 'Details and turn off ↻');
    await agents.assertFront('bulbboard-backlog-cleanup', 'turn', 'Details and turn on ↻');
    await agents.assertFront('bulbboard-park-finding', 'off', null);
    await agents.assertFront('bulbboard-backlog-cleanup', 'off', 'Turned off');
    await agents.assertFront('bulbboard-backlog-cleanup', 'avail', /^Sessions do not see it/);
    await agents.assertMarked('bulbboard-backlog-cleanup', 'off', true);
    await agents.flip('bulbboard-park-finding');
    await agents.assertNoButton('bulbboard-park-finding', 'Delete…');
    let dialogs = 0;
    app.page.on('dialog', (d) => void (dialogs++, d.dismiss()));
    await agents.pressOnTile('bulbboard-park-finding', 'Turn off…');
    await agents.assertRemoval('bulbboard-park-finding', 'confirm', [/Turn off bulbboard-park-finding\? This moves the folder ~\/\.claude\/skills\/bulbboard-park-finding into ~\/\.config\/bulbboard\/archive\/agents-and-skills\/\./, /CLAUDE\.md still has the line/, /Turn on brings it back from Bulbboard’s own copy/]);
    await agents.pressOnTile('bulbboard-park-finding', 'Cancel');
    await agents.assertNoRemoval('bulbboard-park-finding', 'confirm');
    expect(await app.demo.sent('agents.turnOff'), 'nothing was sent').toEqual([]);
    expect(dialogs, 'in the page, no browser dialog').toBe(0);
    await agents.flip('bulbboard-backlog-cleanup');
    await agents.assertRemoval('bulbboard-backlog-cleanup', 'off', [/^Turned off\. Sessions do not see it, and setup, updates and Health leave it out\./]);
    await agents.assertNoButton('bulbboard-backlog-cleanup', 'Delete…');
  });

  demoTest('folds the names from history that no file defines under one sentence, opens them when the origin filter asks for Unknown, and starts from what the server says is hidden, per tab', async ({ app }) => {
    const agents = agentsActions(app);
    app.demo.useState(withMatrix(matrix()));
    await agents.open();
    await agents.assertGroupHeading('unknown', /^Unknown 2 names$/);
    await agents.assertNamesPart('unknown', 'note', /^Names from your session history\. Nothing is defined on this Mac for them, so there is nothing to delete; hide the ones you do not need\.$/);
    await agents.assertNames('unknown', []); // folded away, and no tiles that turn over to nothing
    await expect(app.page.locator('.agent-group[data-group=unknown] .agent-tile')).toHaveCount(0);
    await agents.assertNamesPart('unknown', 'toggle', 'Show 2 names');
    await expect(app.page.locator('.agent-group[data-group=unknown] .agent-group-toggle')).toHaveAttribute('aria-expanded', 'false');
    await agents.pressInNames('unknown', 'Show 2 names');
    await agents.assertNames('unknown', ['seat-a', 'seat-b']); // most used first
    await agents.assertNamesPart('unknown', 'toggle', 'Fold the list');
    await expect(app.page.locator('.agent-group[data-group=unknown] .agent-group-toggle')).toHaveAttribute('aria-expanded', 'true');
    await agents.assertNamesPart('unknown', 'first', /^seat-a5 uses: Reviews 5, last used .+Hide$/);
    await expect(app.page.getByRole('button', { name: 'Hide seat-a', exact: true })).toBeVisible();
    await agents.pressInNames('unknown', 'Fold the list');
    await agents.assertNames('unknown', []);
    await agents.origin('Unknown');
    await agents.assertNames('unknown', ['seat-a', 'seat-b']); // it opens by itself

    app.demo.useState(withMatrix(matrix({ agents: ['seat-b'], skills: [] })));
    await agents.open('agents', { load: 'hidden' });
    await agents.pressInNames('unknown', 'Show 1 name');
    await agents.assertNames('unknown', ['seat-a']);
    await agents.assertHiddenNames('unknown', ['seat-b']);
    await agents.selectTab('Skills');
    await agents.pressInNames('unknown', 'Show 1 name');
    await agents.assertNames('unknown', ['old-skill']); // the skills have their own list
  });
});

// ---------------------------------------------------------------------------------------------------------
// On the real server: an agent of yours in ~/.claude/agents, a skill Bulbboard ships in ~/.claude/skills (its package is
// this checkout), and transcripts that used names no file defines.
// ---------------------------------------------------------------------------------------------------------

const ISO = new Date(Date.now() - 86_400_000).toISOString();
const used = (tool: 'Agent' | 'Skill', name: string) =>
  JSON.stringify({ type: 'assistant', cwd: '/elsewhere', timestamp: ISO, message: { content: [{ type: 'tool_use', name: tool, input: tool === 'Agent' ? { subagent_type: name } : { skill: name } }] } });
const agentsHome = {
  of: () => ({
    '.claude/agents/in-repo.md': '---\nname: in-repo\ndescription: Reviews a diff in this repo.\nmodel: opus\ntools: Read, Grep\n---\nReview it.\n',
    '.claude/skills/bulbboard-park-finding/SKILL.md': '---\nname: bulbboard-park-finding\ndescription: Parks a finding.\n---\nPark it.\n',
    '.claude/projects/-elsewhere/one.jsonl': `${[...Array(5).fill(used('Agent', 'seat-a')), ...Array(2).fill(used('Agent', 'seat-b')), used('Skill', 'old-skill')].join('\n')}\n`,
  }),
};
const inHome = (server: RealServer, file: string) => path.join(server.home, file);
const archived = (server: RealServer): string[] => {
  const dir = path.join(server.appDir, 'archive', 'agents-and-skills');
  return existsSync(dir) ? readdirSync(dir, { recursive: true }).map(String).filter((f) => !f.includes(path.sep) || f.endsWith('.md')) : [];
};
/** Calls an action the way the page does (its own origin and the token), for what the page never offers. */
const actAsPage = async (server: RealServer, action: string, body: Record<string, unknown>) => {
  const res = await fetch(`${server.origin}/api/actions/${action}`, { method: 'POST', headers: { Authorization: `Bearer ${server.token()}`, Origin: server.origin, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as any };
};

ownServerTest.describe('the Agents section on the real server', () => {
  ownServerTest.use({ viewport: { width: 1440, height: 900 }, homeFiles: agentsHome });

  ownServerTest('deletes an agent of yours after an in-page confirmation, keeps its tile with an Undo that moves it back, and refuses what the page does not offer or no longer lists: the status, the file on disk and the tile', async ({ app, server }) => {
    const agents = agentsActions(app);
    const file = inHome(server, '.claude/agents/in-repo.md');
    let dialogs = 0;
    app.page.on('dialog', (d) => void (dialogs++, d.dismiss()));
    await agents.open();
    await agents.assertChip('in-repo', 'Yours · ~/.claude');
    await agents.flip('in-repo');
    await agents.assertBack('in-repo', [/Reviews a diff in this repo\./, /~\/\.claude\/agents\/in-repo\.md/, /opus/, /Read, Grep/]);

    await agents.pressOnTile('in-repo', 'Delete…');
    await agents.assertRemoval('in-repo', 'confirm', [/This moves the file ~\/\.claude\/agents\/in-repo\.md into ~\/\.config\/bulbboard\/archive\/agents-and-skills\/\./], 'Delete in-repo?');
    await agents.assertFocusOnButton('in-repo', 'Move to archive');
    await agents.pressOnTile('in-repo', 'Cancel');
    await agents.assertNoRemoval('in-repo', 'confirm');
    expect(existsSync(file), 'Cancel leaves it be').toBe(true);

    await agents.pressOnTile('in-repo', 'Delete…');
    const moved = await agents.pressOnTileAnswered('in-repo', 'Move to archive', 'agents.remove');
    expect(moved.status).toBe(200);
    expect(Object.keys(moved.sent), 'the id and nothing else').toEqual(['id']);
    expect(existsSync(file), 'gone from ~/.claude/agents').toBe(false);
    expect(archived(server).some((f) => f.endsWith('in-repo.md')), 'in the archive').toBe(true);
    await agents.assertRemoval('in-repo', 'deleted', [/Moved ~\/\.claude\/agents\/in-repo\.md to ~\/\.config\/bulbboard\/archive\/agents-and-skills\/.+\/in-repo\.md\./]);
    await agents.assertMarked('in-repo', 'deleted', true);
    await agents.assertFront('in-repo', 'deleted', 'Moved to the archive');
    await agents.assertFocusOnButton('in-repo', 'Undo');
    await agents.refresh(); // the server no longer lists it; the tile stays, with its Undo, while the page is open
    await agents.assertRemoval('in-repo', 'deleted');

    const back = await agents.pressOnTileAnswered('in-repo', 'Undo', 'agents.restore');
    expect([back.status, Object.keys(back.sent)]).toEqual([200, ['undo']]);
    expect(existsSync(file), 'back in ~/.claude/agents').toBe(true);
    await expect(app.page.locator('.agent-tile[data-name="in-repo"] button[data-focus=delete]')).toBeVisible();
    await agents.assertMarked('in-repo', 'deleted', false);
    await agents.assertFocusOnBack('in-repo');
    expect(dialogs, 'in the page, no browser dialog').toBe(0);

    // A session may not delete, whatever it was told; a review role is part of Bulbboard; a file gone behind the page's back.
    const matrixNow = (await actAsSession(server, 'agents.matrix', {})).body;
    const id = (name: string) => [...matrixNow.agents.rows, ...matrixNow.skills.rows].find((r: any) => r.name === name).sources[0].id;
    const bySession = await actAsSession(server, 'agents.remove', { id: id('in-repo') });
    expect(bySession.status).toBe(403);
    expect(existsSync(file), 'a session moved nothing').toBe(true);
    const role = matrixNow.agents.rows.find((r: any) => r.group === 'review-role');
    await agents.flip(role.name);
    await agents.assertNoButton(role.name, 'Delete…');
    const shipped = await actAsPage(server, 'agents.remove', { id: role.sources[0].id });
    expect(shipped.status).toBe(403);
    expect(shipped.body.message).toMatch(/^This is part of Bulbboard itself/);

    await agents.pressOnTile('in-repo', 'Delete…');
    rmSync(file);
    const stale = await agents.pressOnTileAnswered('in-repo', 'Move to archive', 'agents.remove');
    expect(stale.status).toBe(404);
    await agents.assertTileAlert('in-repo', /^No agent or skill has that id now\. Refresh the page and look again\.$/);
    await agents.assertMarked('in-repo', 'deleted', false);
  });

  ownServerTest('turns off a skill Bulbboard ships and on again, never deletes it, and refuses a session: the status, the folder, the setting and the tile', async ({ app, server }) => {
    const agents = agentsActions(app);
    const folder = inHome(server, '.claude/skills/bulbboard-park-finding');
    const turnedOff = () => storeOf<{ turnedOffSkills?: string[] }>(server, 'settings.json').turnedOffSkills ?? [];
    await agents.open();
    await agents.selectTab('Skills');
    await agents.assertChip('bulbboard-park-finding', 'Built in · Bulbboard');
    await agents.assertFront('bulbboard-park-finding', 'turn', 'Details and turn off ↻');
    const id = (await actAsSession(server, 'agents.matrix', {})).body.skills.rows.find((r: any) => r.name === 'bulbboard-park-finding').sources[0].id;
    const bySession = await actAsSession(server, 'agents.turnOff', { id });
    expect(bySession.status).toBe(403);
    expect(existsSync(folder), 'a session turned nothing off').toBe(true);

    await agents.flip('bulbboard-park-finding');
    await agents.assertNoButton('bulbboard-park-finding', 'Delete…');
    await agents.pressOnTile('bulbboard-park-finding', 'Turn off…');
    await agents.assertRemoval('bulbboard-park-finding', 'confirm', [/Turn off bulbboard-park-finding\? This moves the folder ~\/\.claude\/skills\/bulbboard-park-finding into ~\/\.config\/bulbboard\/archive\/agents-and-skills\/\./]);
    const off = await agents.pressOnTileAnswered('bulbboard-park-finding', 'Turn off', 'agents.turnOff');
    expect([off.status, off.sent]).toEqual([200, { id }]);
    expect(existsSync(folder), 'its folder left ~/.claude/skills').toBe(false);
    expect(archived(server).some((f) => f.includes('bulbboard-park-finding')), 'into the archive').toBe(true);
    expect(turnedOff(), 'the setting names it').toEqual(['bulbboard-park-finding']);
    await agents.assertMarked('bulbboard-park-finding', 'off', true);
    await agents.assertFocusOnBack('bulbboard-park-finding');

    await agents.assertNoButton('bulbboard-park-finding', 'Delete…');
    const on = await agents.pressOnTileAnswered('bulbboard-park-finding', 'Turn on', 'agents.turnOn');
    expect(on.status).toBe(200);
    expect(Object.keys(on.sent)).toEqual(['id']);
    expect(existsSync(path.join(folder, 'SKILL.md')), 'copied back from the package').toBe(true);
    expect(turnedOff()).toEqual([]);
    await agents.assertMarked('bulbboard-park-finding', 'off', false);
  });

  ownServerTest('hides a name from history and shows it again, one, all the filter leaves, per tab, and refuses one that has a definition by now: the status, the store and the list', async ({ app, server }) => {
    const agents = agentsActions(app);
    const hidden = () => storeOf<{ agents?: string[]; skills?: string[] }>(server, 'hidden-agents.json');
    await agents.open();
    await agents.pressInNames('unknown', 'Show 2 names');
    await agents.assertNames('unknown', ['seat-a', 'seat-b']);

    const one = await agents.pressInNamesAnswered('unknown', 'Hide seat-a', 'agents.hide');
    expect([one.status, one.sent]).toEqual([200, { kind: 'agents', name: 'seat-a' }]);
    expect(hidden().agents, 'in the store').toEqual(['seat-a']);
    await agents.assertNames('unknown', ['seat-b']);
    await agents.assertGroupHeading('unknown', /^Unknown 1 name$/);
    await agents.assertNamesPart('unknown', 'hidden', /^1 hidden/);
    await agents.assertHiddenNames('unknown', ['seat-a']);
    await expect(app.page.getByRole('group', { name: 'Show by origin' }).getByRole('button', { name: /^Unknown/ }), 'the origin count leaves it out').toHaveText('Unknown 1');
    const shown = await agents.pressInNamesAnswered('unknown', 'Show seat-a again', 'agents.unhide');
    expect([shown.status, shown.sent]).toEqual([200, { kind: 'agents', name: 'seat-a' }]);
    expect(hidden().agents ?? []).toEqual([]);
    await agents.assertNames('unknown', ['seat-a', 'seat-b']);
    await agents.assertNamesPart('unknown', 'hidden', null);

    // Hide all: only what the filter leaves; Show all hidden brings every one back.
    await agents.filter('seat-b');
    const all = await agents.pressInNamesAnswered('unknown', 'Hide all 1', 'agents.hide');
    expect([all.status, all.sent]).toEqual([200, { kind: 'agents', names: ['seat-b'] }]);
    await agents.filter('');
    await agents.assertNames('unknown', ['seat-a']);
    const every = await agents.pressInNamesAnswered('unknown', 'Show all hidden', 'agents.unhide');
    expect([every.status, every.sent]).toEqual([200, { kind: 'agents' }]);
    await agents.assertNames('unknown', ['seat-a', 'seat-b']);

    // The skills have their own list, and their own kind in the store.
    await agents.selectTab('Skills');
    await agents.pressInNames('unknown', 'Show 1 name');
    const skill = await agents.pressInNamesAnswered('unknown', 'Hide old-skill', 'agents.hide');
    expect([skill.status, skill.sent]).toEqual([200, { kind: 'skills', name: 'old-skill' }]);
    expect(hidden().skills).toEqual(['old-skill']);
    await agents.assertNames('unknown', []);

    // seat-a has a definition by now: refused in the server's words, and it stays.
    await agents.selectTab('Agents');
    mkdirSync(inHome(server, '.claude/agents'), { recursive: true });
    writeFileSync(inHome(server, '.claude/agents/seat-a.md'), '---\nname: seat-a\ndescription: Sits.\n---\n');
    // The server keeps a reading for 10 s and reads again at once after a delete or an Undo: one of each, by the page's rules.
    const gone = await actAsPage(server, 'agents.remove', { id: (await actAsSession(server, 'agents.matrix', {})).body.agents.rows.find((r: any) => r.name === 'in-repo').sources[0].id });
    expect((await actAsPage(server, 'agents.restore', { undo: gone.body.undo })).status).toBe(200);
    const refused = await agents.pressInNamesAnswered('unknown', 'Hide seat-a', 'agents.hide');
    expect(refused.status).toBe(403);
    await agents.assertNamesAlert('unknown', /^seat-a has a definition on this Mac, so it is not hidden from here\.$/);
    await agents.assertNames('unknown', ['seat-a', 'seat-b']);
    expect(hidden().agents ?? [], 'nothing hidden').toEqual([]);
  });
});
