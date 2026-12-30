// What every state and view is held to: the layout rules and axe (rules.ts), the number of rows the
// fixture has, and a screenshot. Shared by states.spec.ts and failures.spec.ts.

import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { type Locator, type Page, type TestInfo, expect } from '@playwright/test';
import type { AgentMatrixResult } from '../../src/agentMatrix.ts';
import type { DashboardState } from '../../src/state.ts';
// @ts-expect-error: plain JavaScript served to the page, without types.
import { needsBand, noticeNeeds } from '../../public/needs.js';
import { baselineProblem } from './baseline.ts';
import { NOW } from './fixtures.ts';
import { offPage, settle, type View, type Width, WIDTHS } from './harness.ts';
import { type AxeProblem, type Problem, axeProblems, axeReport, layoutProblems, report } from './rules.ts';

/** Where a copy of every screenshot goes for a person or a reviewer to look at (BULBBOARD_SHOTS=<folder>). */
const SHOTS = process.env.BULBBOARD_SHOTS ?? '';

/** The region each view shows, by its accessible name. `board` is Repos since 0.18; #/board still opens it. */
const VIEW_REGION: Record<View, { role: 'region' | 'complementary'; name: string }> = {
  board: { role: 'region', name: 'Repos' },
  tasks: { role: 'region', name: 'Tasks' },
  roadmap: { role: 'region', name: 'Roadmap' },
  decisions: { role: 'region', name: 'Decisions' },
  inbox: { role: 'region', name: 'Inbox' },
  notes: { role: 'region', name: 'Agent notes' },
  activity: { role: 'region', name: 'Activity' },
  health: { role: 'region', name: 'Health' },
  terminal: { role: 'complementary', name: 'Terminals' },
  agents: { role: 'region', name: 'Agents' },
  team: { role: 'region', name: 'Team' },
};

/**
 * Opens `view` the way a person does: its link in the views bar (the rail, the toolbar, or the bottom bar
 * on a phone, where Repos is Now and what does not fit is under More).
 */
export async function showView(page: Page, view: View): Promise<void> {
  const phone = (page.viewportSize()?.width ?? 0) <= 760;
  const label = { board: phone ? 'Now' : 'Repos', tasks: 'Tasks', roadmap: 'Roadmap', decisions: 'Decisions', inbox: 'Inbox', notes: 'Agent notes', activity: 'Activity', health: 'Health', terminal: 'Terminal', agents: 'Agents', team: 'Team' }[view];
  const nav = page.getByRole('navigation', { name: 'Views' });
  const link = nav.getByRole('link', { name: new RegExp(`^${label}\\b`) });
  if (phone && !(await link.isVisible())) await nav.getByRole('button', { name: /^More\b/ }).click();
  await link.click();
  await expect(page.getByRole(VIEW_REGION[view].role, { name: VIEW_REGION[view].name, exact: true })).toBeVisible();
  await settle(page);
}

/**
 * Layout problems Bulbboard knowingly has for now, each with the finding that tracks it. A known
 * problem is matched by its rule, element and where it shows; anything else fails.
 */
export interface Known {
  rule: Problem['rule'];
  element: RegExp;
  /** Where it shows: states, widths; all when left out. */
  states?: string[];
  widths?: Width[];
  why: string;
}

export const KNOWN_LAYOUT: Known[] = [];

const knownLayout = (p: Problem, state: string, width: Width) =>
  KNOWN_LAYOUT.some((k) => k.rule === p.rule && k.element.test(p.element) && (!k.states || k.states.includes(state)) && (!k.widths || k.widths.includes(width)));

/** The layout rules and axe, as soft assertions, so one view's failure still lets the others be checked. */
export async function checkRules(page: Page, where: { state: string; view: string; width: Width }): Promise<{ layout: Problem[]; axe: AxeProblem[] }> {
  // The page at rest: a transition on its way (a control fading out after the pointer left it, as the
  // page scrolled under a still pointer) is not what a person sees, and axe would judge it half shown. The same
  // for a dialog's opening animation (a CSSAnimation, which has an end): axe read the board's heading half faded in.
  // An animation that loops for ever (a lamp's pulse) has no end to wait for, and is not part of this.
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((a) => a instanceof CSSTransition || (a instanceof CSSAnimation && a.effect?.getComputedTiming().iterations !== Infinity))
        .map((a) => a.finished.catch(() => undefined)),
    ),
  );
  const layout = (await layoutProblems(page)).filter((p) => !knownLayout(p, where.state, where.width));
  expect.soft(layout, `layout rules, ${where.state} state, ${where.view} at ${WIDTHS[where.width].width} px:\n${report(layout)}`).toEqual([]);
  const axe = await axeProblems(page);
  expect.soft(axe, `axe, serious and critical, ${where.state} state, ${where.view} at ${WIDTHS[where.width].width} px:\n${axeReport(axe)}`).toEqual([]);
  // The page asks nothing of anyone but Bulbboard: no fonts or anything else from elsewhere.
  expect.soft(offPage(page), 'requests the page made to another origin').toEqual([]);
  return { layout, axe };
}

/**
 * The task board in the Tasks section, against the fixture: a row in each list for every task (an empty
 * list has one row that says so; Done shows the newest five), a lamp for each running task and none for a
 * session no task has (it is not on the board), a grip for each task in To do, and no lists at all when
 * the board is empty. Today is the page's frozen day, in UTC.
 */
async function checkTasks(page: Page, state: DashboardState): Promise<void> {
  const soft = (what: string, actual: number, expected: number) => expect.soft(actual, `${what}: ${expected} in the fixture`).toBe(expected);
  const section = page.getByRole('region', { name: 'Tasks', exact: true });
  const board = section.locator('#task-board');
  const tasks = state.tasks.items;
  if (tasks.length === 0) {
    soft('lists on an empty task board', await board.getByRole('list', { includeHidden: true }).count(), 0);
    expect.soft(await section.locator('.task-counts').isVisible(), 'the counts under an empty board’s heading').toBe(false);
    return;
  }
  const midnight = NOW - (NOW % (24 * 60 * 60_000));
  const finished = tasks.filter((t) => t.state === 'done' || t.state === 'dropped');
  const running = tasks.filter((t) => t.state === 'in-progress' || t.state === 'waiting-for-you');
  const next = tasks.filter((t) => t.state === 'next');
  const today = finished.filter((t) => (t.finishedAt ?? 0) >= midnight);
  const rows = (name: string) => board.getByRole('list', { name, exact: true, includeHidden: true }).locator(':scope > li').count();
  soft('rows in In progress', await rows('In progress'), Math.max(running.length, 1));
  soft('rows in To do', await rows('To do'), Math.max(next.length, 1));
  // The newest five finished, the rest behind Show all.
  soft('rows in Done', await rows('Done'), Math.max(Math.min(finished.length, 5), 1));
  soft('state lamps in In progress', await board.getByRole('list', { name: 'In progress', exact: true }).locator('.lamp').count(), running.length);
  soft('grips in To do', await board.getByRole('list', { name: 'To do', exact: true }).getByRole('button', { name: /^Move t\d+ / }).count(), next.length);
  const counts = [`${running.length} in progress`, `${next.length} to do`, `${today.filter((t) => t.state === 'done').length} done today`].join(' · ');
  expect.soft(await section.locator('.task-counts').textContent(), 'the counts under the section’s heading').toBe(counts);
}

/** The one line of tasks in the orchestrator's band: what is in progress and next, against the fixture. */
function taskLine(state: DashboardState): string {
  const tasks = state.tasks.items;
  if (tasks.length === 0) return 'Tasks: No tasks yet';
  const running = tasks.filter((t) => t.state === 'in-progress' || t.state === 'waiting-for-you').length;
  return `Tasks: ${running} in progress · ${tasks.filter((t) => t.state === 'next').length} to do`;
}

/**
 * Rows on the screen against the fixture, by role and accessible name. `agents` is the agents.matrix
 * answer the page was given (the harness's empty matrix when the fixture has none).
 */
export async function checkCounts(page: Page, state: DashboardState, view: View, agents?: AgentMatrixResult): Promise<void> {
  const soft = (what: string, actual: number, expected: number) => expect.soft(actual, `${what}: ${expected} in the fixture`).toBe(expected);
  // A clone whose git files are only in iCloud and that has no session sits in one note, not a lamp.
  const inCloud = (r: DashboardState['repos'][number]) => r.cloud.git && r.sessions.length === 0;
  const shown = state.repos.filter((r) => !r.hidden && !inCloud(r));
  /** Rows of a list itself, not of lists inside its rows. */
  const rowsOf = (name: string) => page.getByRole('list', { name, exact: true }).locator(':scope > li').count();

  // On every view but the phone's terminal: one lamp per repo shown on the board.
  if (view !== 'terminal') {
    // Outside Repos the board is folded to one row (syncOverview, public/app.js), so it is hidden but drawn: counted all the same.
    const board = page.getByRole('region', { name: /^Every repo at a glance/, includeHidden: true });
    // A jack's name is the repo and its word ("storefront working"), then what its sessions say.
    const lamps = await board.getByRole('button', { name: /^.+ (working|calling|idle|on hold|plan limit|stopped|no session)(\.|$)/, includeHidden: true }).count();
    soft('repo lamps on the board', lamps, shown.length);
    // Above the board, the orchestrator in a section of its own: one lamp and one button, whatever its state.
    const orchestrator = page.getByRole('region', { name: 'Orchestrator', exact: true });
    soft('lamps on the orchestrator’s line', await orchestrator.locator('#orchestrator-line .lamp').count(), 1);
    soft('buttons on the orchestrator’s line', await orchestrator.getByRole('button', { name: /^(Open|Wake|Start) orchestrator$/ }).count(), 1);
    // The task board is in Tasks; the band keeps one line of it, a link there.
    expect.soft(await orchestrator.getByRole('link', { name: /^Tasks: / }).textContent(), 'the tasks on the orchestrator’s line').toBe(taskLine(state));
    soft('task lists in the orchestrator’s band', await orchestrator.getByRole('list', { includeHidden: true }).count(), 0);
  }

  if (view === 'tasks') await checkTasks(page, state);

  if (view === 'decisions') {
    const items = state.decisions.items;
    soft('decisions to decide', await rowsOf('Open questions'), items.filter((d) => d.retiredAt === null && !d.confirmedAt).length);
    soft('decisions in force', await rowsOf('In force'), items.filter((d) => d.retiredAt === null && d.confirmedAt).length);
    soft('decisions with a Confirm button', await page.getByRole('button', { name: 'Confirm', exact: true }).count(), items.filter((d) => d.retiredAt === null && !d.confirmedAt).length);
  }

  if (view === 'board') {
    soft('lists of Calls for you on Repos (the Inbox has them)', await page.getByRole('list', { name: 'Calls for you now', exact: true }).count(), 0);
    // Every repo shown has its row, then one row for the iCloud clones and one for the hidden repos.
    const rows = shown.length + Number(state.repos.some((r) => !r.hidden && inCloud(r))) + Number(state.repos.some((r) => r.hidden));
    soft('rows in Repos', await rowsOf('Repos'), Math.max(rows, 1));
  }

  if (view === 'inbox') {
    const calls = state.needsYou.filter((n) => n.kind === 'waiting' && n.weight === 'blocking').length;
    // The Inbox has no tabs: findings, guardrails and reviews are in Agent notes.
    soft('tabs in the Inbox', await page.getByRole('tablist', { name: 'What to show' }).count(), 0);
    // The Inbox lists the questions that wait for you, the sessions that call, each one row (no findings, guardrails or
    // reviews): the badge counts every call, so every call is under it, the one the call slot on top holds too.
    const items = await page.locator('#inbox-list').getByRole('list').getByRole('button').count();
    soft('rows in the To decide queue', items, calls);
    // Needs you, at the Inbox's top: the blockers the state weighs as such, a call left to To decide.
    const blocking = needsBand(state.needsYou);
    // Plus one line while decisions wait for your Confirm (the Decisions view holds them).
    const rows = blocking.length + (state.decisions.items.some((d) => d.retiredAt === null && !d.confirmedAt) ? 1 : 0);
    // Hidden rows count too: with nothing blocking, the section is hidden and its list has no row.
    soft('rows in Needs you', await page.getByRole('list', { name: 'Needs you', exact: true, includeHidden: true }).locator(':scope > li').count(), rows);
    soft('Needs you shown', await page.getByRole('region', { name: 'Needs you', exact: true }).count(), rows ? 1 : 0);
    // Under it, quieter: the notices (cleanup kept, a queued start, an old claude, a review that rejects something).
    const notices = noticeNeeds(state.needsYou);
    soft('rows in For your information', await page.getByRole('list', { name: 'For your information', exact: true, includeHidden: true }).locator(':scope > li').count(), notices.length);
    soft('For your information shown', await page.getByRole('region', { name: 'For your information', exact: true }).count(), notices.length ? 1 : 0);
  }

  if (view === 'notes') {
    // Agent notes opens on Waiting for you; every other note is behind a tab, whose count says how many it holds (a security
    // finding is only counted, never listed, in the view of every repo). The tiles of the first tab are what waits.
    const reviews = state.reviews?.items ?? [];
    const analysis = (r: { kind?: string }) => r.kind === 'analysis' || r.kind === 'legal';
    const proposed = state.guardrails.items.filter((l) => !l.approved && !(l as { autoActive?: boolean }).autoActive && l.retiredAt === null);
    const mustOpen = reviews.filter((r) => !analysis(r) && r.seenAt === null && r.status === 'done' && (r.result?.must ?? 0) > 0);
    const open = (state.findings?.items ?? []).filter((f) => ['new', 'proposed', 'accepted'].includes(f.status)).length + (state.findings?.kept ?? []).reduce((sum, k) => sum + k.count, 0);
    const inForce = state.guardrails.items.filter((l) => (l.approved || (l as { autoActive?: boolean }).autoActive === true) && l.retiredAt === null).length;
    const expected: Array<[string, number]> = [['Waiting for you', proposed.length + mustOpen.length], ['Findings', open], ['Guardrails', inForce], ['Reviews', reviews.filter((r) => !analysis(r)).length], ['Analyses', reviews.filter(analysis).length]];
    if (await page.getByRole('tab', { name: /^Waiting for you/ }).count()) {
      for (const [name, count] of expected) {
        // Waiting for you shows no count while nothing waits (a count of zeros leaves with the empty view).
        const shown = page.getByRole('tab', { name: new RegExp(`^${name}`) }).locator('.tab-count');
        soft(`${name}: its tab's count in Agent notes`, (await shown.count()) ? Number(await shown.first().textContent()) : 0, count);
      }
      soft('tiles of what waits in Agent notes', await page.locator('#notes-list .tile').count(), proposed.length + mustOpen.length);
    }
  }

  if (view === 'activity') {
    // The sessions are in Repos, the buttons for them in Health: Activity has no table.
    soft('tables in Activity', await page.locator('#view-activity table').count(), 0);
    const byRepo = state.tokensByRepo;
    soft('bars in Tokens per repo', await page.getByRole('list', { name: 'New tokens per repo' }).locator(':scope > li').count(), byRepo ? byRepo.repos.length + Object.values(byRepo.outside).filter((n) => n > 0).length : 0);
    // No token counted yet: one empty panel, no chart of empty days and no Tokens per repo.
    const counted = (state.tokens ?? []).some((d) => d.input + d.output > 0);
    soft('days in Tokens per day', await page.getByRole('group', { name: 'New tokens per day' }).getByRole('button').count(), counted ? (state.tokens?.length ?? 0) : 0);
    soft('Tokens per repo shown', await page.getByRole('heading', { name: 'Tokens per repo' }).count(), counted ? 1 : 0);
  }

  if (view === 'health') {
    const servers = state.mcp ?? [];
    // One tile per server, in its group, open or closed (none with no server: a line says none is configured).
    soft('tiles in MCP servers', await page.locator('#mcp .tile').count(), servers.length);
    expect.soft(await tilesOutOfLine(page), 'tiles line up (docs/design-system.md)').toEqual([]);
  }

  if (view === 'agents' && agents) {
    // As it opens: the Agents tab, everything defined as a tile (public/agents.js, groupRows); the names no
    // file defines are not tiles but one folded list, counted in its heading.
    const section = page.getByRole('region', { name: 'Agents', exact: true });
    await expect(section.getByText('Reading transcripts…')).toHaveCount(0);
    const defined = agents.agents.rows.filter((r) => r.sources.length > 0).length;
    const names = agents.agents.rows.filter((r) => r.sources.length === 0).length;
    soft('tiles in Agents', await section.locator('.agent-tile').count(), defined);
    soft('Agents tile fronts that are buttons', await section.locator('.agent-tile button.agent-front').count(), defined);
    soft('names without a definition in Agents', names === 0 ? 0 : Number.parseInt((await section.locator('.agent-group[data-group=unknown] .matrix-count').textContent()) ?? '0', 10), names);
  }

  if (view === 'terminal' || (view === 'board' && (page.viewportSize()?.width ?? 0) > 760)) {
    soft('terminal tabs', await page.getByRole('tablist', { name: 'Open terminals' }).getByRole('tab').count(), state.terminals.length);
  }

  await checkEmptyView(page, state, view, agents);
}

/**
 * The empty view each view shows while it has nothing in it yet (public/empty.js, docs/design-system.md), against
 * the fixture: `null` where the view never has one, else whether the fixture leaves it empty.
 */
function emptyViewOf(state: DashboardState, view: View, agents?: AgentMatrixResult): { name: string; empty: boolean } | null {
  const f = state.findings;
  switch (view) {
    case 'board':
      return { name: 'repos', empty: state.repos.length === 0 };
    case 'tasks':
      return { name: 'tasks', empty: state.tasks.items.length === 0 };
    case 'roadmap':
      return { name: 'roadmap', empty: (state.ideas?.items ?? []).length === 0 };
    case 'decisions':
      return { name: 'decisions', empty: state.decisions.items.length === 0 };
    case 'inbox':
      return { name: 'inbox', empty: state.needsYou.length === 0 && !state.decisions.items.some((d) => d.retiredAt === null && !d.confirmedAt) };
    case 'notes':
      return { name: 'notes', empty: (f?.items ?? []).length === 0 && (f?.kept ?? []).length === 0 && (f?.closed ?? 0) === 0 && state.guardrails.items.length === 0 && (state.reviews?.items ?? []).length === 0 };
    case 'activity':
      return { name: 'activity', empty: !(state.tokens ?? []).some((d) => d.input + d.output > 0) };
    case 'agents':
      return agents ? { name: 'agents', empty: agents.agents.rows.length === 0 } : null;
    case 'team':
      return { name: 'team', empty: true };
    default:
      return null;
  }
}

/**
 * An empty view where the fixture leaves the view empty and none where it does not: its drawing (an SVG and the
 * lit lamp over it, hidden from assistive technology, the art's left edge 19 px into the gutter) and its one line.
 */
async function checkEmptyView(page: Page, state: DashboardState, view: View, agents?: AgentMatrixResult): Promise<void> {
  const expected = emptyViewOf(state, view, agents);
  if (!expected) return;
  const region = page.getByRole(VIEW_REGION[view].role, { name: VIEW_REGION[view].name, exact: true });
  const empty = region.locator(`.empty-view[data-empty="${expected.name}"]`);
  expect.soft(await empty.count(), `${view}: the empty view, ${expected.empty ? 'the fixture leaves it empty' : 'the fixture fills it'}`).toBe(expected.empty ? 1 : 0);
  if (!expected.empty) return;
  // Its block is one the page names as a holder (styles.css, Empty view: the rule that stretches it names no other).
  expect.soft(await empty.evaluate((ev) => getComputedStyle(ev.parentElement!).display), `${view}: the empty view's block is a holder, a flex column`).toBe('flex');
  const art = empty.locator('.empty-art');
  expect.soft(await art.getAttribute('aria-hidden'), `${view}: the drawing is hidden from assistive technology`).toBe('true');
  expect.soft(await art.locator('svg').count(), `${view}: the drawing`).toBe(1);
  expect.soft(await art.locator('.lamp[data-state="busy"]').count(), `${view}: the one lit lamp`).toBe(1);
  expect.soft((await empty.locator('.empty-line').textContent())?.trim() ?? '', `${view}: the line under the drawing`).not.toBe('');
  // Centred in the middle of the view (styles.css, Empty view): the ink and the line on the block's middle across, and the whole
  // in the middle of the block's free height down.
  const off = await emptyOffMiddle(empty);
  expect.soft(off.across, `${view}: the drawing's ink and its line are centred across (off by ${off.across} px)`).toBeLessThanOrEqual(1.5);
  expect.soft(off.down, `${view}: the drawing and its line stand in the middle of the free height (off by ${off.down} px)`).toBeLessThanOrEqual(2);
  // The block grows only as far as the window leaves under what stands above it: the page never scrolls for an empty view. A phone,
  // whose header takes most of the screen, keeps a fixed block (styles.css, Empty view).
  const past = await empty.evaluate((ev) => (innerWidth <= 760 ? 0 : Math.round(ev.parentElement!.getBoundingClientRect().bottom + scrollY - innerHeight)));
  expect.soft(past, `${view}: the empty view's block ends inside the window (past it by ${past} px)`).toBeLessThanOrEqual(0);
}

/**
 * How far an empty view stands off the middle of its block, in px: across, the worst of the drawing's ink (every ring, line and
 * lamp as drawn) and the line's text against the block's content middle; down, the view's box (its drawing and its line) against the
 * middle of the block's free height, which is what the boxes before it leave.
 */
function emptyOffMiddle(empty: Locator): Promise<{ across: number; down: number }> {
  return empty.evaluate((ev) => {
    const parent = ev.parentElement!;
    const box = parent.getBoundingClientRect();
    const pad = getComputedStyle(parent);
    const middle = (box.left + parseFloat(pad.paddingLeft) + box.right - parseFloat(pad.paddingRight)) / 2;
    const midOf = (rects: DOMRect[]) => (Math.min(...rects.map((r) => r.left)) + Math.max(...rects.map((r) => r.right))) / 2;
    const ink = [...ev.querySelectorAll('.empty-art svg :is(path, circle, rect), .empty-art .lamp')].map((e) => e.getBoundingClientRect());
    const text = document.createRange();
    text.selectNodeContents(ev.querySelector('.empty-line')!);
    const across = Math.max(Math.abs(midOf(ink) - middle), Math.abs(midOf([...text.getClientRects()]) - middle));
    let top = box.top + parseFloat(pad.paddingTop);
    for (const sibling of parent.children) {
      if (sibling === ev) break;
      const r = sibling.getBoundingClientRect();
      if (r.height > 0) top = Math.max(top, r.bottom);
    }
    const bottom = box.bottom - parseFloat(pad.paddingBottom);
    const mine = ev.getBoundingClientRect();
    return { across: Math.round(across * 10) / 10, down: Math.round(Math.abs((mine.top + mine.bottom) / 2 - (top + bottom) / 2) * 10) / 10 };
  });
}

/**
 * Tiles line up (docs/design-system.md): in a grid of two columns or more every tile is as tall as the others, and in
 * each row the lamps, the names and the feet stand on one line; in one column each tile takes its own height (the grid's
 * rows are auto). What is out of line, as words; none is right.
 */
export async function tilesOutOfLine(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const off: string[] = [];
    const round = (n: number) => Math.round(n);
    for (const grid of document.querySelectorAll<HTMLElement>('.tiles.even')) {
      if (!grid.checkVisibility()) continue;
      const tiles = [...grid.children].filter((t): t is HTMLElement => t instanceof HTMLElement && t.checkVisibility());
      if (tiles.length === 0) continue;
      const name = `${grid.closest('section[id], [id]')?.id ?? '?'} ${grid.className}`;
      const rows = new Map<number, HTMLElement[]>();
      for (const t of tiles) {
        const top = round(t.getBoundingClientRect().top);
        rows.set(top, [...(rows.get(top) ?? []), t]);
      }
      // The columns the grid lays out, not the tiles it holds: one tile in a grid of three is still a grid of three.
      const columns = getComputedStyle(grid).gridTemplateColumns.split(' ').length;
      if (columns < 2) {
        if (getComputedStyle(grid).gridAutoRows !== 'auto') off.push(`${name}: one column with rows of ${getComputedStyle(grid).gridAutoRows}, not each tile its own height`);
        continue;
      }
      const heights = [...new Set(tiles.map((t) => round(t.getBoundingClientRect().height)))];
      if (heights.length > 1) off.push(`${name}: ${columns} columns, tiles ${heights.join(', ')} px tall`);
      for (const row of rows.values()) {
        for (const [part, edge] of [['.lamp', 'top'], ['strong', 'top'], ['.tile-foot', 'bottom']] as const) {
          const at = [...new Set(row.map((t) => t.querySelector(part)).filter((e): e is Element => e !== null).map((e) => round(e.getBoundingClientRect()[edge])))];
          if (at.length > 1) off.push(`${name}: the ${part} ${edge}s of a row at ${at.join(', ')}`);
        }
      }
    }
    return off;
  });
}

/**
 * Which screenshots the repo keeps, small enough for git (under 15 MB): Chromium at 320 px, the whole
 * page (a stress page: its first screen), in both themes; at 1440 px the first screen, Chromium in the dark theme and WebKit in the
 * light one, so each engine and each theme is seen at full width. The stress state at 1440 px, the
 * 768 px width and reduced motion keep none: the layout rules and axe hold them, in every theme and
 * engine, and BULBBOARD_SHOTS still gets a copy of each.
 */
export function keptScreenshot(project: string, state: string, width: Width, scheme: 'light' | 'dark'): 'page' | 'first-screen' | null {
  // A stress page is tens of thousands of pixels tall: its first screen is the one kept.
  if (width === 'phone') return project !== 'chromium' ? null : state === 'stress' ? 'first-screen' : 'page';
  if (width !== 'desktop' || state === 'stress') return null;
  return (project === 'chromium' && scheme === 'dark') || (project === 'webkit' && scheme === 'light') ? 'first-screen' : null;
}

/** The page from the top, `height` tall (its whole height, up to 4000 px, when left out). */
async function asTall(page: Page, height?: number): Promise<() => Promise<void>> {
  const size = page.viewportSize()!;
  // From the top, as a view opens; a view that scrolled the page (a selected row) does not move the picture.
  const whole = await page.evaluate(() => {
    window.scrollTo(0, 0);
    return document.documentElement.scrollHeight;
  });
  const tall = height ?? Math.min(Math.max(whole, size.height), 4000);
  if (tall === size.height) return async () => {};
  // So a fixed bar sits where it does on a screen that tall.
  await page.setViewportSize({ width: size.width, height: tall });
  await settle(page);
  return () => page.setViewportSize(size);
}

/**
 * A tight screenshot of one element against the one in test/visual/__screenshots__, allowed `maxDiffPixels`
 * at most, `mask` painted over: for a drawing whose change is too small for the page's 0.2 %. A metro line rerouted across the
 * status screen's map is about 600 px, and the status screenshots passed with the old route.
 */
export async function checkTightScreenshot(element: Locator, info: TestInfo, name: string, maxDiffPixels: number, mask: Locator[] = []): Promise<void> {
  const missing = baselineProblem(info.snapshotPath(`${name}.png`), { platform: process.platform, updateSnapshots: info.config.updateSnapshots, root: path.join(info.project.testDir, '__screenshots__') });
  if (missing) expect.soft(false, `${info.project.name} ${name}: ${missing}`).toBe(true);
  else await expect.soft(element).toHaveScreenshot(`${name}.png`, { maxDiffPixels, mask });
}

/**
 * A screenshot against the one in test/visual/__screenshots__ when the repo keeps one (`kept`), and a copy
 * of the whole page (a stress page: its first screen) in BULBBOARD_SHOTS when that is set.
 */
export async function checkScreenshot(page: Page, info: TestInfo, name: string, kept: 'page' | 'first-screen' | null, { stress = false, mask = [] }: { stress?: boolean; mask?: Locator[] } = {}): Promise<void> {
  // No baseline for this OS: a failure that says so, not Playwright's write-and-fail, and never a pass.
  const missing = kept ? baselineProblem(info.snapshotPath(`${name}.png`), { platform: process.platform, updateSnapshots: info.config.updateSnapshots, root: path.join(info.project.testDir, '__screenshots__') }) : null;
  if (missing) expect.soft(false, `${info.project.name} ${name}: ${missing}`).toBe(true);
  else if (kept) {
    const back = await asTall(page, kept === 'first-screen' ? page.viewportSize()!.height : undefined);
    try {
      await expect.soft(page).toHaveScreenshot(`${name}.png`, { mask });
    } finally {
      await back();
    }
  }
  if (SHOTS) {
    const back = await asTall(page, stress ? page.viewportSize()!.height : undefined);
    try {
      await mkdir(SHOTS, { recursive: true });
      const file = path.join(SHOTS, `${info.project.name}-${name}.png`);
      await page.screenshot({ path: file, animations: 'disabled', caret: 'hide', style: await readFile(path.join(import.meta.dirname, 'screenshot.css'), 'utf8') });
    } finally {
      await back();
    }
  }
}
