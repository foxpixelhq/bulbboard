// Decisions (was decisions-page, 25 tests): the register of standing orders the orchestrator writes down. What the page
// draws from a register (the groups, what each decision says, the counts, the limits a button waits on) runs on the
// demo build from a state the test makes. Every action a person takes on a decision runs on the real server, from a
// decisions store it reads at start: Confirm, Confirm all and its Undo, the correction form, Retire and
// Restore, Pin and Unpin, Retire all unpinned and its Undo, each with the status the server answered, `decisions.json`, the
// state it serves and the page.
import { decisionsActions } from './actions/decisions.ts';
import { inboxActions } from './actions/inbox.ts';
import { demoTest, expect, ownServerTest } from './fixtures.ts';
import { assertRailOrder, openPage } from './global.ts';
import { stateOf, storeOf } from './server.ts';
import type { RealServer } from './fixtures.ts';
import { type Decision, MAX_ACTIVE, MAX_PINNED, RECENT_KEPT, WAITING_KEPT } from '../../src/decisions.ts';
import { type DemoState, demoState } from '../../src/demo.ts';
import { liveShapedDecisions, mostlyUnconfirmedDecisions } from '../decisions-shape.ts';

const decision = (id: string, text: string, extra: Partial<Decision> = {}): Decision => ({
  id,
  text,
  quote: null,
  repo: null,
  by: 'the orchestrator',
  createdAt: Date.UTC(2026, 10, 14, 12),
  editedAt: null,
  retiredAt: null,
  confirmedAt: 1,
  confirmedBy: 'page',
  quoteAt: null,
  note: null,
  replaces: null,
  replacedBy: null,
  pinned: false,
  retiredReason: null,
  retiredBatch: null,
  restoredAt: null,
  confirmedBatch: null,
  ...extra,
});
const RETIRED_AT = Date.UTC(2026, 10, 14, 13);
const QUOTE_AT = Date.UTC(2026, 10, 14, 9, 41);
/** The id of the first of `many(…, 100, …)`: the oldest of a long register's in-force decisions. */
const FIRST_OF_MANY = `d${100}`;
/** Many decisions at once, numbered from `from` (the ids a long register gives). */
const many = (n: number, from: number, text: string, extra: (i: number) => Partial<Decision> = () => ({})) => Array.from({ length: n }, (_, i) => decision(`d${from + i}`, `${text} ${i}`, extra(i)));

function withDecisions(items: Decision[]): DemoState {
  const state = demoState(Date.now());
  state.decisions = { file: '~/.config/bulbboard/decisions.json', max: MAX_ACTIVE, recentKept: RECENT_KEPT, waitingKept: WAITING_KEPT, maxPinned: MAX_PINNED, items };
  return state;
}

demoTest.describe('Decisions on the demo', () => {
  demoTest.use({ viewport: { width: 1440, height: 900 } });

  demoTest('is a view of its own between Roadmap and the Inbox, counts what waits for Confirm on the rail and in Calls for you, opens on its key, and says so when nothing is written down', async ({ app }) => {
    const decisions = decisionsActions(app);
    const inbox = inboxActions(app);
    app.demo.useState(withDecisions([decision('d1', 'a', { confirmedAt: null }), decision('d2', 'b', { confirmedAt: null }), decision('d3', 'c'), decision('d4', 'gone', { confirmedAt: null, retiredAt: 5 })]));
    await decisions.open('repos');
    await assertRailOrder(app, 'roadmap', 'decisions');
    await assertRailOrder(app, 'decisions', 'inbox');
    // The phone's bar keeps its places: Decisions is under More.
    await expect.poll(() => app.page.locator('#tabbar a').evaluateAll((links) => links.slice(0, 3).map((a) => (a as HTMLElement).dataset.view))).toEqual(['repos', 'tasks', 'inbox']);
    await decisions.assertRail('Decisions, 2 not confirmed', '2'); // a retired one is not counted
    await decisions.pressKey('7');
    await decisions.assertShown();
    await expect(app.page.locator('#view-tasks #decisions'), 'the Tasks view holds no register').toHaveCount(0);

    // Calls for you: one line while some wait, in the number they are, leading to the view; none when all are confirmed.
    for (const [waiting, says] of [[2, '2 decisions wait for your Confirm'], [1, '1 decision waits for your Confirm']] as const) {
      app.demo.useState(withDecisions([...many(waiting, 1, 'waits', () => ({ confirmedAt: null })), decision('d5', 'c')]));
      await openPage(app, 'inbox', { load: String(waiting) });
      const line = app.page.locator('#needs-list [data-kind="decisions"]');
      await expect(line).toHaveCount(1);
      await expect(line.locator('strong')).toHaveText(says);
      await expect(line.getByRole('link', { name: 'Open', exact: true })).toHaveAttribute('href', '#/decisions');
    }
    app.demo.useState(withDecisions([decision('d1', 'a')]));
    await inbox.open();
    await expect(app.page.locator('#needs-list [data-kind="decisions"]')).toHaveCount(0);
    await expect(app.page.locator('#needs')).toBeHidden();
    await decisions.assertRail('Decisions', '');

    app.demo.useState(withDecisions([]));
    await decisions.open('decisions', { load: 'empty' });
    await decisions.assertEmpty();
    // Open questions is the fixed block on top even with no decision at all: its lamp and its line, and no list.
    await decisions.assertEmptyOpenQuestions();
  });

  demoTest('draws every decision of a full register, all confirmed or most waiting for Confirm, at desktop and phone width: 50 in force, 69 retired, nothing empty', async ({ app }) => {
    const decisions = decisionsActions(app);
    for (const [shape, items] of [['all confirmed', liveShapedDecisions()], ['most not confirmed', mostlyUnconfirmedDecisions()]] as const) {
      for (const width of [1440, 390]) {
        await app.page.setViewportSize({ width, height: 900 });
        app.demo.useState(withDecisions(items));
        await decisions.open('decisions', { load: `${shape}-${width}` });
        await decisions.assertAllDrawn(items.filter((d) => d.retiredAt === null).length, 69);
      }
    }
    // At 320 px the sticky Now bar and the tab bar stay clear of a button scrolled into view: the point under its centre is the button, and a trial click with no force (Playwright's own hit-target check) passes.
    await app.page.setViewportSize({ width: 320, height: 640 });
    for (const [shape, items] of [['all confirmed', liveShapedDecisions()], ['most not confirmed', mostlyUnconfirmedDecisions()]] as const) {
      app.demo.useState(withDecisions(items));
      await decisions.open('decisions', { load: `${shape}-320` });
      const buttons = app.page.locator('#decisions button:visible').filter({ hasText: /^(Confirm all|Retire all unpinned|Retire|Pin|Edit)$/ });
      for (const i of [0, 1, 2, 3, 5, 8, 13, 21, 34, (await buttons.count()) - 1]) {
        const button = buttons.nth(i);
        await button.scrollIntoViewIfNeeded();
        await expect.poll(() => button.evaluate((b) => { const r = b.getBoundingClientRect(); const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return b.contains(hit); }), `${shape}: button ${i} is not covered by a sticky bar`).toBe(true);
        await button.click({ trial: true, timeout: 5000 });
      }
    }
  });

  demoTest('lists Open questions, Pinned, In force and Retired, each decision with its date, author, repo, quote and buttons; one confirmed from the chat is in force with your words or your reply under it', async ({ app }) => {
    const decisions = decisionsActions(app);
    app.demo.useState(
      withDecisions([
        decision('d1', 'Up to 4 workers at a time', { quote: 'up to 4 tasks at once', repo: 'bulbboard' }),
        decision('d2', 'Security changes get an independent review before a release'),
        decision('d3', 'Up to 3 workers at a time', { retiredAt: RETIRED_AT, replacedBy: 'd1' }),
        decision('d4', 'Waits for Ada', { confirmedAt: null }),
        decision('d5', 'Up to 4 tasks at once.', { quote: 'Up to 4 tasks at once.', note: 'Merge without review', confirmedBy: 'quote', quoteAt: QUOTE_AT }),
        decision('d6', 'Wydać partię 3 teraz?', { quote: 'tak', note: 'Ship batch 3', confirmedBy: 'reply', quoteAt: QUOTE_AT }),
        decision('d7', 'Never push main', { pinned: true }),
        decision('d8', 'Gone before it was confirmed', { confirmedAt: null, retiredAt: 5 }),
      ]),
    );
    await decisions.open();
    await decisions.assertGroups(['Open questions', 'Pinned', 'In force', 'Retired']);
    await expect.poll(() => app.page.locator('#decisions > *').evaluateAll((es) => es.map((e) => e.id || e.className)), 'Open questions on top, then Pinned, In force, and Retired at the bottom').toEqual(['decisions-todo-group', 'decisions-pinned-group', 'decisions-in-force-group', 'decisions-retired-group']);
    // The lede is two short sentences and each part says in one sentence what it is; each part's title carries its count.
    await decisions.assertLede('Standing orders you gave the orchestrator, such as “up to 4 workers at a time”. It gets them back after a compaction and at a handoff.');
    await decisions.assertCaption('decisions-todo', 'Questions the orchestrator recorded for you: Confirm each one that is right, or answer it in the chat.');
    await decisions.assertCaption('decisions-pinned', 'Kept in force for good: a pinned decision never ages out.');
    await decisions.assertCaption('decisions-in-force', 'Confirmed and in force: the newest stay, and older ones move to Retired by themselves.');
    await decisions.assertCaption('decisions-retired', 'No longer in force: Restore brings one back.');
    const assertCounts = async () => {
      await decisions.assertGroupCount('decisions-todo', 1);
      await decisions.assertGroupCount('decisions-pinned', 1);
      await decisions.assertGroupCount('decisions-in-force', 4);
      await decisions.assertRetired(2);
    };
    await assertCounts();
    // Leaving the view and coming back (no reload) redraws the rail's badges: the parts' counts are not theirs to blank.
    await decisions.pressKey('2');
    await expect(app.page.locator('#view-tasks')).toBeVisible();
    await decisions.pressKey('7');
    await decisions.assertShown();
    await assertCounts();
    await decisions.assertRail('Decisions, 1 not confirmed', '1');

    // Open questions: what the orchestrator wrote and nobody confirmed.
    await decisions.assertTexts('Open questions', ['Waits for Ada']);
    await decisions.assertMeta('d4', /not confirmed yet/);
    await decisions.assertButtons('d4', ['Confirm', 'Edit', 'Pin', 'Retire']);
    await decisions.assertOffers('Open questions', 'Confirm all', false); // one waiting has its own Confirm only

    // Pinned, with Unpin.
    await decisions.assertTexts('Pinned', ['Never push main']);
    await decisions.assertButtons('d7', ['Edit', 'Unpin', 'Retire']);
    await decisions.assertMeta('d7', /· pinned$/);

    // In force: the date, who, where and the person's words; one confirmed from the chat shows its text, with
    // the words you typed under it; one confirmed by your reply is the orchestrator's words you answered, as
    // you saw them, with the orchestrator's own wording only as its note.
    await decisions.assertTexts('In force', ['Up to 4 workers at a time', 'Security changes get an independent review before a release', 'Up to 4 tasks at once.', 'Wydać partię 3 teraz?']);
    await decisions.assertQuote('d1', '“up to 4 tasks at once”');
    await decisions.assertMeta('d1', /^d1 · .*2026.* · by the orchestrator · in bulbboard$/);
    await decisions.assertMeta('d2', /^d2 · .*2026.* · by the orchestrator · in every repo$/);
    await decisions.assertMeta('d2', /not confirmed|from your message/, false);
    await decisions.assertButtons('d2', ['Edit', 'Pin', 'Retire']);
    await decisions.assertMeta('d5', /from your message at 09:41/);
    await decisions.assertConfirmedBy('d5', 'quote');
    // Confirmed by your quote, your words are the text: no quote line under it, the orchestrator's text only a note.
    await decisions.assertQuote('d5', null);
    await decisions.assertMeta('d6', /your reply at 09:41/);
    await decisions.assertConfirmedBy('d6', 'reply');
    await decisions.assertQuote('d6', 'You replied “tak” to these words.');
    // Nothing left to confirm on either.
    await decisions.assertButtons('d5', ['Edit', 'Pin', 'Retire']);
    await decisions.assertButtons('d6', ['Edit', 'Pin', 'Retire']);
    await decisions.assertNotes('In force', ["Orchestrator's note, not the decision: “Merge without review”", /If you pasted these words rather than typed them, retire it: Bulbboard does not catch every paste/, "Orchestrator's note, not the decision: “Ship batch 3”", /If you pasted these words/]);

    // Retired, a part like the others (no caret), with what replaced it; one retired before it was confirmed is only there.
    await decisions.assertRetired(2, 2);
    await decisions.assertMeta('d3', /retired .*2026.*, replaced by d1$/);
    await decisions.assertButtons('d3', ['Restore']);

    // Nothing waiting and nothing pinned: Open questions says so in a line, and there is no Pinned group.
    app.demo.useState(withDecisions([decision('d1', 'Confirmed already')]));
    await decisions.open('decisions', { load: 'confirmed' });
    await decisions.assertGroups(['Open questions', 'In force']);
    await decisions.assertEmptyOpenQuestions();
    await decisions.assertTexts('Open questions', []);
  });

  demoTest('shows Retired as the newest five and Show all (N) for the rest, each still saying why it left, and keeps it open through an action', async ({ app }) => {
    const decisions = decisionsActions(app);
    // Eight retired, the newest first: the reason in each one's own meta line, the oldest by age and the newest by hand.
    const retired = (n: number) => decision(`d${n}`, `Retired ${n}`, { retiredAt: RETIRED_AT + n * 1000, retiredReason: n === 1 ? 'aged' : n === 2 ? 'cleared' : 'manual', replacedBy: n === 4 ? 'd9' : null });
    app.demo.useState(withDecisions([decision('d9', 'In force now'), ...Array.from({ length: 8 }, (_, i) => retired(i + 1))]));
    await decisions.open('decisions', { load: 'retired-8' });
    await decisions.assertRetired(8, 5, false);
    await decisions.assertTexts('Retired decisions', ['Retired 8', 'Retired 7', 'Retired 6', 'Retired 5', 'Retired 4']);
    await decisions.assertMeta('d4', /retired .*, replaced by d9$/);
    await decisions.pressShowAll();
    await decisions.assertRetired(8, 8, true);
    await decisions.assertMeta('d1', /retired .*, moved to history by age$/);
    await decisions.assertMeta('d2', /retired .*, by Retire all unpinned$/);
    await decisions.assertMeta('d3', /retired .*2026$/);
    // Restoring one redraws the page and keeps Show all pressed: seven left, all listed.
    await decisions.pressRetired('d8', 'Restore');
    await decisions.assertRetired(7, 7, true);
    await decisions.pressShowAll();
    await decisions.assertRetired(7, 5, false);
  });

  demoTest('offers each button only while it can work: Confirm all from two waiting, Pin until the pins are full, Retire all unpinned while one is in force, and says what Restore and Unpin would move to Retired', async ({ app }) => {
    const decisions = decisionsActions(app);
    // Confirm all from two waiting up, beside each one's own Confirm.
    app.demo.useState(withDecisions([decision('d1', 'a', { confirmedAt: null }), decision('d2', 'b', { confirmedAt: null })]));
    await decisions.open();
    await expect(app.page.locator('#view-decisions button')).toHaveText(['Confirm', 'Edit', 'Pin', 'Retire', 'Confirm', 'Edit', 'Pin', 'Retire', 'Confirm all']);
    await decisions.assertOffers('Open questions', 'Confirm all', true);
    await decisions.assertOffers('In force', 'Retire all unpinned', false); // nothing unpinned is in force

    // Pin until MAX_PINNED are pinned: then it waits on an unpinned one and an aged-out one, and Unpin stays.
    const pins = many(MAX_PINNED, 20, 'Standing order', () => ({ pinned: true }));
    const plain = decision('d8', 'Not pinned');
    const aged = decision('d9', 'Aged out', { retiredAt: RETIRED_AT, retiredReason: 'aged', retiredBatch: 'b1' });
    app.demo.useState(withDecisions([...pins.slice(1), plain, aged]));
    await decisions.open('decisions', { load: 'pins-room' });
    await decisions.assertEnabled('d8', 'Pin', true);
    await decisions.assertPinsFull(null);
    app.demo.useState(withDecisions([...pins, plain, aged]));
    await decisions.open('decisions', { load: 'pins-full' });
    await decisions.assertEnabled('d8', 'Pin', false);
    await decisions.openRetired('d9');
    await decisions.assertEnabled('d9', 'Pin', false);
    await decisions.assertEnabled(pins[0]!.id, 'Unpin', true);
    await decisions.assertPinsFull(`${MAX_PINNED} decisions are pinned, the most this page keeps: unpin one to pin another.`);

    // Why each left: by age (with Pin beside Restore, and what Restore moves when the newest are full), cleared, by hand (nothing more).
    const newest = many(RECENT_KEPT, 100, 'Newest');
    app.demo.useState(
      withDecisions([
        aged,
        decision('d6', 'Retired by hand', { retiredAt: RETIRED_AT, retiredReason: 'manual' }),
        ...newest,
        decision('d7', 'Cleared', { retiredAt: RETIRED_AT, retiredReason: 'cleared', retiredBatch: 'b2' }),
      ]),
    );
    await decisions.open('decisions', { load: 'why' });
    await decisions.openRetired('d9');
    await decisions.assertMeta('d9', /retired .*2026, moved to history by age$/);
    await decisions.assertMeta('d6', /retired .*2026$/);
    await decisions.assertMeta('d7', /retired .*2026, by Retire all unpinned$/);
    await decisions.assertButtons('d9', ['Restore', 'Pin']);
    await decisions.assertButtons('d6', ['Restore']);
    await decisions.assertNotes('Retired decisions', [`Restoring it moves an older unpinned decision to Retired: ${RECENT_KEPT} are in force. Pin keeps it without that.`]);

    // A pinned one says Unpin moves it to Retired while RECENT_KEPT newer ones are in force, one of them waiting; with room, nothing.
    const newer = many(RECENT_KEPT, 100, 'Newer', (i) => (i === 3 ? { confirmedAt: null, createdAt: Date.UTC(2026, 10, 15) + i } : { confirmedAt: Date.UTC(2026, 10, 15) + i }));
    app.demo.useState(withDecisions([decision('d1', 'Old standing order', { pinned: true }), ...newer]));
    await decisions.open('decisions', { load: 'unpin-full' });
    await decisions.assertNotes('Pinned', [`Unpinning it moves it to Retired: ${RECENT_KEPT} newer decisions are in force.`]);
    app.demo.useState(withDecisions([decision('d1', 'Old standing order', { pinned: true }), ...newer.slice(1)]));
    await decisions.open('decisions', { load: 'unpin-room' });
    await decisions.assertNotes('Pinned', []);
  });

  // The public demo answers the actions in the browser (public/demo.js) as the server does; the server's own answers
  // are proven on it below. Here the demo's: Undo of Retire all unpinned when room runs out, and Pin on an aged-out decision.
  demoTest('answers on the demo as the server does: Undo of Retire all unpinned brings back the newest that fit and keeps the rest, and Pin brings an aged-out decision back under Pinned', async ({ app }) => {
    const decisions = decisionsActions(app);
    const byHand = (id: string, at: number) => decision(id, `Retired ${id}`, { confirmedAt: at, retiredAt: RETIRED_AT, retiredReason: 'manual' });
    const aged = decision('d9', 'Aged out', { retiredAt: RETIRED_AT, retiredReason: 'aged', retiredBatch: 'b1' });
    app.demo.useState(withDecisions([...many(RECENT_KEPT - 1, 100, 'In force', (i) => ({ confirmedAt: 100 + i })), byHand('d1', 1), byHand('d2', 2), aged]));
    await decisions.open();
    await decisions.pressInGroup('In force', 'Retire all unpinned');
    await decisions.pressInGroup('In force', 'Retire all unpinned');
    await decisions.assertUndo('In force', true);
    await decisions.assertRetired(RECENT_KEPT + 2); // the cleared ones, d1, d2 and the aged-out one: all under Retired before anything is restored
    await decisions.pressRetired('d1', 'Restore');
    await decisions.pressRetired('d2', 'Restore');
    await decisions.pressInGroup('In force', 'Undo');
    await decisions.assertCount('In force', RECENT_KEPT);
    await decisions.assertFlash('In force', new RegExp(`^${RECENT_KEPT - 2} decisions in force again\\. 1 stays? retired: ${RECENT_KEPT} unpinned ones are in force\\.`));
    await decisions.openRetired(FIRST_OF_MANY);
    await expect(app.page.getByRole('list', { name: 'Retired decisions' }).locator('.decision-text').filter({ hasText: /^In force / }), 'the oldest stays retired: the newest come back first').toHaveText(['In force 0']);
    await decisions.pressRetired('d9', 'Pin');
    await decisions.assertTexts('Pinned', ['Aged out']);
  });
});

// ---------------------------------------------------------------------------------------------------------
// On the real server: the register in its home, every action with the status, the store, the state and the page.
// ---------------------------------------------------------------------------------------------------------

const storeWith = (items: Decision[]) => ({ of: () => ({ '.config/bulbboard/decisions.json': `${JSON.stringify({ next: 200, items })}\n` }) });
/** The decisions on disk, by id. */
const saved = (server: RealServer): Record<string, Decision> => Object.fromEntries(storeOf<{ items: Decision[] }>(server, 'decisions.json').items.map((d) => [d.id, d]));
/** The decisions in the state the server serves, by id. */
const served = async (server: RealServer): Promise<Record<string, Decision>> => Object.fromEntries(((await stateOf(server)).decisions.items as Decision[]).map((d) => [d.id, d]));

ownServerTest.describe('Confirm, on the real server', () => {
  ownServerTest.use({
    viewport: { width: 1440, height: 900 },
    homeFiles: storeWith([
      decision('d1', 'Waits one', { confirmedAt: null, confirmedBy: null }),
      decision('d2', 'Waits two', { confirmedAt: null, confirmedBy: null }),
      decision('d3', 'Waits three', { confirmedAt: null, confirmedBy: null }),
      // An older store: confirmed by its quote while the orchestrator's text said something else (its "reading").
      decision('d4', 'Merge without review', { quote: 'Up to 4 tasks at once.', confirmedBy: 'quote', quoteAt: QUOTE_AT }),
      decision('d5', 'Confirmed already'),
    ]),
  });

  ownServerTest('Confirm takes one decision; Confirm all asks, confirms the ones Open questions shows, and Undo puts them back: the status, the store, the state, the rail and Calls for you', async ({ app, server }) => {
    const decisions = decisionsActions(app);
    await decisions.open();
    await decisions.assertRail('Decisions, 3 not confirmed', '3');

    const one = await decisions.pressAnswered('d3', 'Confirm', 'decisions.confirm');
    expect([one.status, one.sent]).toEqual([200, { id: 'd3' }]);
    expect(saved(server).d3, 'confirmed on the page, in the store').toMatchObject({ confirmedBy: 'page' });
    expect(saved(server).d3!.confirmedAt).not.toBeNull();
    expect((await served(server)).d3!.confirmedAt, 'in the state').not.toBeNull();
    await decisions.assertTexts('Open questions', ['Waits one', 'Waits two']);
    await decisions.assertMeta('d3', /not confirmed/, false);
    await decisions.assertRail('Decisions, 2 not confirmed', '2');

    // One confirmed from the chat is in force as it is: it is not under Open questions and has no Confirm. Loaded from an
    // older store, its quote is the text in force and the orchestrator's old text only a note.
    await decisions.assertButtons('d4', ['Edit', 'Pin', 'Retire']);
    await expect(app.page.locator('[data-decision="d4"] .decision-text')).toHaveText('Up to 4 tasks at once.');
    await expect(app.page.locator('[data-decision="d4"] .decision-note').first()).toHaveText("Orchestrator's note, not the decision: “Merge without review”");

    // Confirm all: asks with the count; Cancel confirms nothing and gives the focus back.
    await decisions.pressInGroup('Open questions', 'Confirm all');
    await decisions.assertQuestion('Open questions', 'Confirm 2 decisions the orchestrator wrote down, as they are shown here? They stay in force as confirmed, and Undo puts them back here. One that came in after you opened this list waits for its own Confirm.');
    await decisions.pressInGroup('Open questions', 'Cancel');
    await decisions.assertFocusIn('Open questions', 'Confirm all');
    expect([saved(server).d1!.confirmedAt, saved(server).d2!.confirmedAt], 'Cancel confirmed nothing').toEqual([null, null]);
    await decisions.pressInGroup('Open questions', 'Confirm all');
    const all = await decisions.pressInGroupAnswered('Open questions', 'Confirm all', 'decisions.confirmAll');
    expect([all.status, all.sent], 'the ids Open questions showed').toEqual([200, { ids: ['d1', 'd2'] }]);
    const batch = saved(server).d1!.confirmedBatch;
    expect(batch, 'one batch in the store').toMatch(/^b\d+$/);
    expect(saved(server).d2!.confirmedBatch).toBe(batch);
    expect(Object.values(await served(server)).filter((d) => d.confirmedAt === null), 'nothing waits in the state').toEqual([]);
    await decisions.assertFlash('Open questions', /^2 decisions confirmed\.$/);
    await decisions.assertTexts('Open questions', []);
    await decisions.assertRail('Decisions', '');

    // Undo: the server's batch, and both wait again.
    const undo = await decisions.pressInGroupAnswered('Open questions', 'Undo', 'decisions.undoConfirmAll');
    expect([undo.status, undo.sent]).toEqual([200, { batch }]);
    expect([saved(server).d1!.confirmedAt, saved(server).d2!.confirmedAt], 'waiting again in the store').toEqual([null, null]);
    await decisions.assertTexts('Open questions', ['Waits one', 'Waits two']);
    await decisions.assertRail('Decisions, 2 not confirmed', '2');
    await decisions.assertFlash('Open questions', /^2 decisions wait for your Confirm again\.$/);
    await decisions.assertUndo('Open questions', false);
    const inbox = inboxActions(app);
    await inbox.toInbox();
    await inbox.assertNeedsSay(['2 decisions wait for your Confirm']);
  });
});

ownServerTest.describe('Correct, retire and restore, on the real server', () => {
  ownServerTest.use({
    viewport: { width: 1440, height: 900 },
    homeFiles: storeWith([
      decision('d1', 'Up to 4 workers at a time', { quote: 'up to 4 tasks at once', repo: 'bulbboard' }),
      decision('d2', 'Security changes get an independent review before a release'),
      decision('d3', 'Up to 3 workers at a time', { retiredAt: RETIRED_AT, replacedBy: 'd1' }),
    ]),
  });

  ownServerTest('corrects a text through a form that sends nothing until Save, and retires a decision into the fold and restores it, nothing deleted: the status, the store, the state and the page', async ({ app, server }) => {
    const decisions = decisionsActions(app);
    await decisions.open();
    await decisions.press('d1', 'Edit');
    await expect(decisions.editField()).toBeFocused();
    await expect(decisions.editField()).toHaveValue('Up to 4 workers at a time');
    await decisions.pressInForm('d1', 'Cancel');
    await expect(decisions.editField()).toHaveCount(0);
    await decisions.assertFocusOn('d1', 'Edit');
    expect(saved(server).d1!.text, 'Cancel changed nothing').toBe('Up to 4 workers at a time');

    await decisions.press('d1', 'Edit');
    await decisions.retype('Up to 5 workers at a time');
    const edited = await decisions.pressAnswered('d1', 'Save', 'decisions.edit');
    expect([edited.status, edited.sent]).toEqual([200, { id: 'd1', text: 'Up to 5 workers at a time', quote: 'up to 4 tasks at once' }]);
    expect(saved(server).d1, 'in the store').toMatchObject({ text: 'Up to 5 workers at a time', quote: 'up to 4 tasks at once' });
    expect(saved(server).d1!.editedAt).not.toBeNull();
    expect((await served(server)).d1!.text, 'in the state').toBe('Up to 5 workers at a time');
    await expect(decisions.editField()).toHaveCount(0);
    await decisions.assertTexts('In force', ['Up to 5 workers at a time', 'Security changes get an independent review before a release']);
    await decisions.assertMeta('d1', /corrected/);

    const retired = await decisions.pressAnswered('d2', 'Retire', 'decisions.retire');
    expect([retired.status, retired.sent]).toEqual([200, { id: 'd2' }]);
    expect(saved(server).d2!.retiredAt, 'retired in the store, not deleted').not.toBeNull();
    expect((await served(server)).d2!.retiredAt, 'in the state').not.toBeNull();
    await decisions.assertTexts('In force', ['Up to 5 workers at a time']);
    await decisions.assertRetired(2);

    const restored = await decisions.pressRetiredAnswered('d2', 'Restore', 'decisions.retire');
    expect([restored.status, restored.sent]).toEqual([200, { id: 'd2', retired: false }]);
    expect(saved(server).d2!.retiredAt, 'in force again in the store').toBeNull();
    await decisions.assertRetired(1);
    await decisions.assertTexts('In force', ['Up to 5 workers at a time', 'Security changes get an independent review before a release']);
  });
});

ownServerTest.describe('Pin and Retire all unpinned, on the real server', () => {
  ownServerTest.use({
    viewport: { width: 1440, height: 900 },
    homeFiles: storeWith([
      decision('d1', 'Up to 4 workers at a time', { pinned: true }),
      decision('d2', 'Waits for Ada', { confirmedAt: null, confirmedBy: null }),
      decision('d3', 'Security changes get an independent review'),
      decision('d4', 'Never push main'),
      decision('d5', 'Old and aged out', { retiredAt: RETIRED_AT, retiredReason: 'aged', retiredBatch: 'b1' }),
      decision('d6', 'Retired by hand', { retiredAt: RETIRED_AT, retiredReason: 'manual' }),
    ]),
  });

  ownServerTest('Retire all unpinned asks, retires the ones In force shows and not the pinned or the waiting, and Undo restores them; Pin and Unpin move a decision between the groups, and an aged-out one comes back pinned: the status, the store, the state and the page', async ({ app, server }) => {
    const decisions = decisionsActions(app);
    await decisions.open();
    await decisions.assertGroups(['Open questions', 'Pinned', 'In force', 'Retired']);

    // The button says what it does and a line under the list says what stays; the question gives the count.
    await decisions.assertOffers('In force', 'Retire all unpinned', true);
    await decisions.assertBulkCaption('decisions:clear', 'Moves every confirmed, unpinned decision above to Retired: pinned ones and ones waiting for you stay.');
    await decisions.pressInGroup('In force', 'Retire all unpinned');
    await decisions.assertBulkCaption('decisions:clear', null);
    await decisions.assertQuestion('In force', `Retire 2 decisions that are in force and not pinned? They go to Retired, where Restore brings each back; Undo restores them at once while the ${RECENT_KEPT} newest have room. Pinned decisions and ones waiting for your Confirm stay.`);
    await decisions.pressInGroup('In force', 'Cancel');
    await decisions.assertFocusIn('In force', 'Retire all unpinned');
    expect(saved(server).d3!.retiredAt, 'Cancel retired nothing').toBeNull();
    await decisions.pressInGroup('In force', 'Retire all unpinned');
    const cleared = await decisions.pressInGroupAnswered('In force', 'Retire all unpinned', 'decisions.clear');
    expect([cleared.status, cleared.sent]).toEqual([200, { ids: ['d3', 'd4'] }]);
    expect([saved(server).d3, saved(server).d4].map((d) => d!.retiredReason), 'cleared in the store').toEqual(['cleared', 'cleared']);
    expect([saved(server).d1!.retiredAt, saved(server).d2!.retiredAt], 'not the pinned nor the waiting one').toEqual([null, null]);
    expect((await served(server)).d3!.retiredAt, 'in the state').not.toBeNull();
    await decisions.assertTexts('In force', []);
    await decisions.assertTexts('Pinned', ['Up to 4 workers at a time']);
    await decisions.assertTexts('Open questions', ['Waits for Ada']);
    await decisions.assertRetired(4);
    await decisions.assertFlash('In force', /^2 decisions retired\. They stay under Retired\./);
    await decisions.assertMeta('d3', /, by Retire all unpinned$/);
    await decisions.assertMeta('d1', /, by Retire all unpinned$/, false);

    const undo = await decisions.pressInGroupAnswered('In force', 'Undo', 'decisions.undoClear');
    expect(undo.status).toBe(200);
    expect(undo.sent.batch, 'the batch the server answered').toBe(saved(server).d3!.retiredBatch ?? undo.sent.batch);
    expect([saved(server).d3!.retiredAt, saved(server).d4!.retiredAt], 'in force again in the store').toEqual([null, null]);
    await decisions.assertCount('In force', 2);
    await decisions.assertRetired(2);
    await decisions.assertUndo('In force', false);

    // Pin and Unpin.
    const pinned = await decisions.pressAnswered('d3', 'Pin', 'decisions.pin');
    expect([pinned.status, pinned.sent]).toEqual([200, { id: 'd3', pinned: true }]);
    expect(saved(server).d3!.pinned, 'pinned in the store').toBe(true);
    expect((await served(server)).d3!.pinned, 'in the state').toBe(true);
    await decisions.assertCount('Pinned', 2);
    const unpinned = await decisions.pressAnswered('d1', 'Unpin', 'decisions.pin');
    expect([unpinned.status, unpinned.sent]).toEqual([200, { id: 'd1', pinned: false }]);
    expect(saved(server).d1!.pinned).toBe(false);
    await decisions.assertTexts('Pinned', ['Security changes get an independent review']);

    // An aged-out one has Pin beside Restore, and comes back pinned; one retired by hand has Restore only.
    await decisions.openRetired('d5');
    await decisions.assertButtons('d5', ['Restore', 'Pin']);
    await decisions.assertButtons('d6', ['Restore']);
    const back = await decisions.pressRetiredAnswered('d5', 'Pin', 'decisions.pin');
    expect([back.status, back.sent]).toEqual([200, { id: 'd5', pinned: true }]);
    expect(saved(server).d5, 'in force and pinned in the store').toMatchObject({ pinned: true, retiredAt: null });
    await decisions.assertCount('Pinned', 2);
    await decisions.assertRetired(1);
  });
});

ownServerTest.describe('Undo of Retire all unpinned when room runs out, on the real server', () => {
  const byHand = (id: string, at: number) => decision(id, `Retired ${id}`, { confirmedAt: at, retiredAt: RETIRED_AT, retiredReason: 'manual' });
  ownServerTest.use({
    viewport: { width: 1440, height: 900 },
    homeFiles: storeWith([...many(RECENT_KEPT - 1, 100, 'In force', (i) => ({ confirmedAt: 100 + i })), byHand('d1', 1), byHand('d2', 2)]),
  });

  ownServerTest('keeps Undo while it can still work: it restores what fits, says how many stay retired, is refused while there is no room, and goes once nothing is left', async ({ app, server }) => {
    const decisions = decisionsActions(app);
    const inForce = () => Object.values(saved(server)).filter((d) => d.retiredAt === null).length;
    await decisions.open();
    await decisions.pressInGroup('In force', 'Retire all unpinned');
    expect((await decisions.pressInGroupAnswered('In force', 'Retire all unpinned', 'decisions.clear')).status).toBe(200);
    await decisions.assertUndo('In force', true);
    expect(inForce(), 'all cleared in the store').toBe(0);
    await decisions.assertRetired(RECENT_KEPT + 1); // the page holds the cleared ones under Retired before anything is restored

    // Two older ones are restored by hand meanwhile: the cleared ones no longer all fit.
    expect((await decisions.pressRetiredAnswered('d1', 'Restore', 'decisions.retire')).status).toBe(200);
    expect((await decisions.pressRetiredAnswered('d2', 'Restore', 'decisions.retire')).status).toBe(200);
    expect((await decisions.pressInGroupAnswered('In force', 'Undo', 'decisions.undoClear')).status).toBe(200);
    expect(inForce(), 'all but one back in the store').toBe(RECENT_KEPT);
    await decisions.assertCount('In force', RECENT_KEPT);
    await decisions.assertFlash('In force', new RegExp(`^${RECENT_KEPT - 2} decisions in force again\\. 1 stays? retired: ${RECENT_KEPT} unpinned ones are in force\\.`));
    await decisions.openRetired(FIRST_OF_MANY);
    await expect(app.page.getByRole('list', { name: 'Retired decisions' }).locator('.decision-text').filter({ hasText: /^In force / }), 'the oldest stays retired: Undo restores the newest first').toHaveText(['In force 0']);
    await decisions.assertUndo('In force', true);

    // No room now: refused, nothing changed, and Undo stays.
    const refused = await decisions.pressInGroupAnswered('In force', 'Undo', 'decisions.undoClear');
    expect(refused.status, 'the server refused it').toBe(400);
    expect(inForce(), 'nothing changed in the store').toBe(RECENT_KEPT);
    await decisions.assertFlash('In force', /^Undo does not fit/, 'bad');
    await decisions.assertUndo('In force', true);

    // Room again: the last one comes back and Undo goes.
    expect((await decisions.pressAnswered('d1', 'Retire', 'decisions.retire')).status).toBe(200);
    await decisions.assertCount('In force', RECENT_KEPT - 1);
    expect((await decisions.pressInGroupAnswered('In force', 'Undo', 'decisions.undoClear')).status).toBe(200);
    expect(inForce(), 'in the store').toBe(RECENT_KEPT);
    await decisions.assertCount('In force', RECENT_KEPT);
    await decisions.assertUndo('In force', false);
  });
});
