// The ⌘K palette on the page, with real key presses (was palette-page.test.ts, 14 tests, and the two Stop tests of the
// orchestrator's line that were in it): ⌘K and the rail's field open it as a combobox in a dialog, Esc closes it and gives
// focus back, a focused terminal keeps ⌘K, the arrows, Home, End, Enter and the mouse work, the groups keep their order
// (a module's group after Actions), a call opens its terminal, names are text, and on a phone it opens full width from the
// toolbar's search button. Stop (a session, the orchestrator) asks for a second Enter and runs on the real server: the
// status it answered, `claude stop` run by the fake claude for that id, the state, and the page. (Its look and axe are in
// test/visual/palette.spec.ts.)
import { demoState } from '../../src/demo.ts';
// @ts-expect-error: plain JavaScript served to the page, without types.
import { SESSION_WORDS } from '../../public/dom.js';
import { MAC_USER_AGENT, demoTest as test, expect, ownServerTest } from './fixtures.ts';
import {
  answeredWith, assertFilterEmpty, assertFirstLineIsACall, assertFocusOn, assertLineMenuIsStop, assertLineWithoutStop, assertLineHint, assertModuleGroup, assertModuleLineRan, assertNameIsText, assertNoStopQuestion,
  assertNothingRanFromAName, assertPaletteFullWidth, assertPaletteGroups, assertPaletteIds, assertPaletteIsACombobox, assertPaletteLabels, assertPaletteNote, assertPaletteOpen, assertSelected, assertSessionLines,
  assertStopQuestion, askStopFromLine, answerStopFromLine, blurFocus, clickPaletteLine, closePaletteWithEscape, collectSessionLines, focusTerminal, openLineMenu, openPage, pressInPalette, pressPaletteKey,
  pressSmallJump, registerNotesModule, reloadPage, searchPalette, unregisterNotesModule, pressJump,
} from './global.ts';
import { HOUR } from './states.ts';
import { liveSessions, stopped } from './server.ts';

// The page names its palette key ⌘K on a Mac (public/app.js PALETTE_KEY); these are the keys of the Mac app's people.
test.use({ userAgent: MAC_USER_AGENT, viewport: { width: 1440, height: 900 } });

test('opens on ⌘K or the rail’s field as a combobox in a modal dialog, Esc and ⌘K close it and give focus back, a focused terminal keeps ⌘K, and on a phone it opens full width from the toolbar’s search button', async ({ app }) => {
  await openPage(app);
  await app.page.locator('#filter').focus();
  await pressPaletteKey(app);
  await assertPaletteIsACombobox(app);
  await pressInPalette(app, 'Escape');
  await assertPaletteOpen(app, false);
  await assertFocusOn(app, 'filter'); // focus back in the field it came from
  await assertFilterEmpty(app); // nothing typed there

  await pressJump(app); // the rail's field opens it too
  await pressPaletteKey(app); // and ⌘K again closes it
  await assertPaletteOpen(app, false);
  await assertFocusOn(app, 'jump');

  // A terminal that has focus keeps ⌘K; outside it the palette opens.
  await focusTerminal(app);
  await pressPaletteKey(app);
  await assertPaletteOpen(app, false);
  await blurFocus(app);
  await pressPaletteKey(app);
  await assertPaletteOpen(app, true);
  await closePaletteWithEscape(app);

  // On a phone: no rail field, the toolbar's search button opens it, full width; Esc gives the focus back to it.
  await app.page.setViewportSize({ width: 390, height: 844 });
  await reloadPage(app);
  await pressSmallJump(app);
  await assertPaletteFullWidth(app, 390);
  await pressInPalette(app, 'Escape');
  await assertFocusOn(app, 'jump-small');
});

test('moves with the arrows, Home and End, runs the selected line with Enter or a click, keeps its groups in order with a module’s after Actions, opens a call’s terminal, draws sessions and tasks as the page does elsewhere, and shows a name as text', async ({ app }) => {
  await openPage(app);
  await searchPalette(app, '');
  const ids = ['need:714ff638-4c1e-4d2a-9b7f-714ff638714f', 'section:repos', 'section:tasks', 'section:roadmap', 'section:decisions', 'section:inbox', 'section:notes', 'section:activity', 'section:health'];
  await assertPaletteIds(app, ids);
  // The first line is a call: Enter opens its terminal through the page's action.
  await assertFirstLineIsACall(app, ids[0]!, 'payments-idempotency asks for your permission');
  await assertSelected(app, ids[0]!);
  await pressInPalette(app, 'ArrowDown');
  await assertSelected(app, 'section:repos');
  await pressInPalette(app, 'ArrowUp');
  await pressInPalette(app, 'ArrowUp');
  await assertSelected(app, 'section:health'); // up from the first goes round to the last (the short list stops at eight sections)
  await pressInPalette(app, 'Home');
  await assertSelected(app, ids[0]!);
  await pressInPalette(app, 'End');
  await assertSelected(app, 'section:health');
  await expect(app.page.getByRole('combobox', { name: 'Jump, ask or run' }), 'focus stays in the field').toBeFocused();

  await searchPalette(app, 'tasks');
  await assertSelected(app, 'section:tasks'); // the best match first
  await pressInPalette(app, 'Enter');
  await assertPaletteOpen(app, false);
  await expect(app.page).toHaveURL(/#\/tasks$/);
  await searchPalette(app, '');
  await clickPaletteLine(app, 'section:inbox'); // a click runs the line
  await assertPaletteOpen(app, false);
  await expect(app.page).toHaveURL(/#\/inbox$/);

  // The groups keep their order, each only with a line: Calls for you, Go to, Actions, then a module's.
  await searchPalette(app, '');
  await assertPaletteGroups(app, ['Calls for you', 'Go to'], 'an empty query: the calls and a short Go to list');
  await searchPalette(app, 'pay');
  await assertPaletteGroups(app, ['Calls for you', 'Go to', 'Actions']);
  const labels = (await app.page.locator('#palette-list .palette-label').allTextContents());
  for (const wanted of ['payments-api', 'payments-idempotency', 'Start a worker in payments-api…', 'Review changes in payments-api…', 'Stop payments-idempotency']) expect(labels, wanted).toContain(wanted);
  await searchPalette(app, 'storefront');
  await assertPaletteGroups(app, ['Go to', 'Actions'], 'no call matches, so no Calls for you');
  await pressInPalette(app, 'Escape');
  await registerNotesModule(app);
  await searchPalette(app, 'pay');
  await assertPaletteGroups(app, ['Calls for you', 'Go to', 'Actions', 'Notes'], 'a module’s group comes after Actions');
  await assertModuleGroup(app);
  await pressInPalette(app, 'End');
  await pressInPalette(app, 'Enter');
  await assertModuleLineRan(app);
  await unregisterNotesModule(app);

  // A call opens its terminal on Enter (an in-app terminal needs a pty and a window: the request is what the page sends).
  await searchPalette(app, '');
  await pressInPalette(app, 'Enter');
  await expect.poll(() => app.demo.sent('terminals.open')).toEqual([{ action: 'terminals.open', body: { kind: 'attach', id: '714ff638' } }]);

  // A session's lamp in one of the three looks with the state in words in its line; a planned task is To do, as the Tasks column says.
  const rows = await collectSessionLines(app, ['pay', 'store', 'data', 'design', 'mobile', 'infra']);
  await pressInPalette(app, 'Escape');
  assertSessionLines(rows, (activity) => SESSION_WORDS[activity]?.label);
  const planned = demoState(Date.now()).tasks.items.find((t) => t.state === 'next')!;
  await searchPalette(app, planned.title.slice(0, 12));
  await assertLineHint(app, `task:${planned.id}`, new RegExp(`^Task ${planned.id} · to do`));
  await pressInPalette(app, 'Escape');

  // A name is text and the match is lit: never markup from the name.
  const hostile = demoState(Date.now());
  hostile.repos[0]!.name = '<img src=x onerror="window.pwned=1">storefront';
  app.demo.useState(hostile);
  await reloadPage(app);
  await searchPalette(app, 'img');
  await assertNameIsText(app, `repo:${hostile.repos[0]!.path}`, '<img src=x onerror="window.pwned=1">storefront', 'img');
  await searchPalette(app, 'storefront'); // the whole tag in one unlit piece, and in the session's line too
  await assertPaletteLabels(app, (await app.page.locator('#palette-list .palette-label').allTextContents()));
  await expect(app.page.locator('#palette-list img')).toHaveCount(0);
  await assertNothingRanFromAName(app);
});

// Stop on the real server. Its fake `claude` lists the sessions in agents.json (the orchestrator, in its own folder, and two
// workers) and takes one off the list when it is stopped, as the real one ends it; it logs the id it was run for.
const ORCH = 'aa000001';
const CHECKOUT = '4d2b0824';
const REVIEW = '4d2b0825';
const session = (home: string, fields: Record<string, unknown>) => ({ pid: 100, kind: 'background', startedAt: Date.now() - 3 * HOUR, status: 'busy', state: 'working', cwd: `${home}/code/storefront`, ...fields });
const agentsAt = (home: string) => [
  session(home, { pid: 101, id: ORCH, sessionId: 'o-conv', name: 'bulbboard-orchestrator', cwd: `${home}/.config/bulbboard/orchestrator` }),
  session(home, { pid: 102, id: CHECKOUT, sessionId: 'w-checkout', name: 'storefront-checkout' }),
  session(home, { pid: 103, id: REVIEW, sessionId: 'w-review', name: 'storefront-review', status: 'idle', state: 'done' }),
];

ownServerTest.describe('Stop, on the real server', () => {
  ownServerTest.use({ userAgent: MAC_USER_AGENT, viewport: { width: 1440, height: 900 }, homeFiles: { of: (home) => ({ 'agents.json': JSON.stringify(agentsAt(home)) }) } });

  ownServerTest('asks for a second Enter before it stops a session or the orchestrator, forgets it on another line, and the server stops it: the status, `claude stop`, the state, and a palette that no longer offers what is stopped', async ({ app, server }) => {
    await openPage(app);
    expect(await liveSessions(server)).toEqual(['bulbboard-orchestrator', 'storefront-checkout', 'storefront-review']);

    // The orchestrator, while it runs: the first Enter asks and says what Stop does; nothing is stopped yet.
    await searchPalette(app, 'stop orch');
    await assertPaletteLabels(app, ['Stop orchestrator']);
    await pressInPalette(app, 'Enter');
    await assertPaletteOpen(app, true); // the first Enter does not stop it
    await assertPaletteNote(app, /^Press Enter again to stop the orchestrator\. The conversation is kept; Wake orchestrator brings it back\..*still run.* the workers keep running without it\./);
    expect(stopped(server), 'asking stopped nothing').toEqual([]);
    expect(await answeredWith(app, 'sessions.stop', () => pressInPalette(app, 'Enter')), 'the server stopped it').toBe(200);
    await assertPaletteOpen(app, false);
    expect(stopped(server), '`claude stop` ran for the orchestrator, once').toEqual([ORCH]);
    await expect.poll(() => liveSessions(server)).toEqual(['storefront-checkout', 'storefront-review']);
    // A stopped orchestrator has no Stop in the palette.
    await searchPalette(app, 'stop orch');
    await assertPaletteLabels(app, []);
    await pressInPalette(app, 'Escape');

    // A session: a second Enter, forgotten on another line, then the server stops that one and no other.
    await searchPalette(app, 'stop storefront');
    await assertPaletteLabels(app, ['Stop storefront-checkout', 'Stop storefront-review']);
    await pressInPalette(app, 'Enter');
    await assertPaletteOpen(app, true);
    await assertPaletteNote(app, 'Press Enter again to stop storefront-checkout');
    await assertLineHint(app, `stop:${CHECKOUT}`, 'Press Enter again to stop storefront-checkout');
    expect(stopped(server)).toEqual([ORCH]);
    await pressInPalette(app, 'ArrowDown');
    await assertPaletteNote(app, ''); // another line forgets it
    await pressInPalette(app, 'ArrowUp');
    await pressInPalette(app, 'Enter');
    await assertPaletteNote(app, 'Press Enter again to stop storefront-checkout');
    expect(await answeredWith(app, 'sessions.stop', () => pressInPalette(app, 'Enter')), 'the server stopped it').toBe(200);
    await assertPaletteOpen(app, false);
    expect(stopped(server)).toEqual([ORCH, CHECKOUT]);
    await expect.poll(() => liveSessions(server)).toEqual(['storefront-review']);
    // The page follows: the palette offers Stop for the one that is left only.
    await searchPalette(app, 'stop storefront');
    await assertPaletteLabels(app, ['Stop storefront-review']);
    await pressInPalette(app, 'Escape');
  });

  ownServerTest('keeps Stop in the ⋯ menu of the orchestrator’s line, behind a question that Cancel and Escape leave, and once confirmed the server stops it and the line offers Start', async ({ app, server }) => {
    await openPage(app);
    await openLineMenu(app);
    await assertLineMenuIsStop(app);
    await askStopFromLine(app);
    await assertStopQuestion(app);
    expect(stopped(server), 'asking is not stopping').toEqual([]);
    await answerStopFromLine(app, 'cancel');
    await assertNoStopQuestion(app);
    await openLineMenu(app);
    await askStopFromLine(app);
    await answerStopFromLine(app, 'escape');
    await assertNoStopQuestion(app);
    expect(stopped(server), 'Cancel and Escape stopped nothing').toEqual([]);

    await openLineMenu(app);
    await askStopFromLine(app);
    expect(await answeredWith(app, 'sessions.stop', () => answerStopFromLine(app, 'confirm')), 'the server stopped it').toBe(200);
    expect(stopped(server)).toEqual([ORCH]);
    // The real `claude stop` takes the session off the list: the orchestrator is not started, the line offers Start.
    await assertLineWithoutStop(app, 'Start');
    await expect.poll(() => liveSessions(server)).toEqual(['storefront-checkout', 'storefront-review']);
  });
});

test('has no Stop on the orchestrator’s line or in the palette while it is stopped or not started, and offers Wake or Start', async ({ app }) => {
  const stopped = demoState(Date.now());
  stopped.orchestrator.session = { ...stopped.orchestrator.session!, live: false };
  app.demo.useState(stopped);
  await openPage(app);
  await assertLineWithoutStop(app, 'Wake');
  await searchPalette(app, 'stop orch');
  await assertPaletteLabels(app, []);
  await pressInPalette(app, 'Escape');
  const none = demoState(Date.now());
  none.orchestrator.session = null;
  app.demo.useState(none);
  await reloadPage(app);
  await assertLineWithoutStop(app, 'Start');
  await searchPalette(app, 'stop orch');
  await assertPaletteLabels(app, []);
});
