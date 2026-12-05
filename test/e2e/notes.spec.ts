// Agent notes (public/app.js renderNotes, public/notes.js): what the agents keep for themselves, read-only: the guardrails by
// tier with who wrote each, the reviews archive and the findings. Drawing runs on the demo build. Every action a person
// does with a guardrail (approve, make global, take it back, retire) runs on the real server, from a guardrails store it reads
// at start: the status the server answered, `guardrails.json` and `guardrails.md` (the file every session imports),
// the state it serves, and the page.
import { inboxActions } from './actions/inbox.ts';
import { notesActions } from './actions/notes.ts';
import { demoTest, expect, ownServerTest } from './fixtures.ts';
import { answeredWith, assertEmptyView, assertNoEmptyView, sentActions } from './global.ts';
import { checkedUp, stateOf, storeOf, textOf } from './server.ts';
import type { RealServer } from './fixtures.ts';
import { HOUR, finishedGuide, machine, quietInbox } from './states.ts';
import type { Guardrail } from '../../src/guardrails.ts';
import { demoState } from '../../src/demo.ts';

const guardrail = (id: string, extra: Partial<Guardrail> = {}): Guardrail => ({
  id, rule: `Rule ${id}`, mistake: `Mistake ${id}`, repo: null, by: 'Ada', createdAt: Date.now() - HOUR,
  approved: true, retiredAt: null, recurred: 0, promoted: false, proposedGlobal: false, ...extra,
});

demoTest.describe('Agent notes', () => {
  const withTiers = (items: Guardrail[]) => {
    const state = machine([]);
    state.guardrails = { ...state.guardrails, max: 20, items } as typeof state.guardrails;
    return state;
  };

  demoTest('groups the guardrails by tier, says in each one where it applies, and says who promoted one that waits for approval', async ({ app }) => {
    const inbox = notesActions(app);
    app.demo.useState(
      withTiers([
        guardrail('a0000001'),
        guardrail('a0000002', { repo: 'payments-api' }),
        guardrail('a0000003', { repo: 'payments-api', promoted: true }),
        guardrail('a0000004', { repo: 'payments-api', proposedGlobal: true, approved: false }),
        guardrail('a0000009', { repo: 'payments-api', promoted: true, promotedBy: 'the orchestrator', approved: false }),
        guardrail('a0000005', { retiredAt: Date.now() }),
      ]),
    );
    await inbox.open();
    await inbox.assertGuardrailGroups([
      ['Needs your tap', ['Rule a0000004', 'Rule a0000009']],
      ['Every new session starts with these', ['Rule a0000001', 'Rule a0000003']],
      ['Only in one repo: its workers start with these', ['Rule a0000002']],
    ]);
    await inbox.assertRetiredCount(1); // approved once, then retired: in the folded Retired group, in none of those in force
    // Each line says where the guardrail applies and who wrote it, then when.
    await inbox.assertGuardrailRow('Rule a0000001', /^Global · Ada · /);
    await inbox.assertGuardrailRow('Rule a0000002', /^payments-api · Ada · /);
    await inbox.assertGuardrailRow('Rule a0000003', /^Global · Ada · /);
    await inbox.assertGuardrailRow('Rule a0000004', /^Asks for your tap · payments-api · Ada · /);
    await inbox.assertGuardrailRow('Rule a0000009', /^Asks for your tap · Global · Ada · /);
    await inbox.openGuardrail('Rule a0000009');
    await inbox.assertDetailSays(/Written by Ada, .+; made global by the orchestrator/);
    await inbox.assertDetailSays('Promoted to global by the orchestrator. Approving it puts it in every session, not only in payments-api.');
  });
});

/** A guardrails store in the server's home before it starts: the server reads it at start. */
const storeWith = (items: Guardrail[]) => ({ of: () => ({ '.config/bulbboard/guardrails.json': `${JSON.stringify(items)}\n` }) });
const saved = (server: Parameters<typeof storeOf>[0]) => Object.fromEntries(storeOf<Guardrail[]>(server, 'guardrails.json').map((g) => [g.id, g]));
const served = async (server: Parameters<typeof storeOf>[0]) => Object.fromEntries(((await stateOf(server)).guardrails.items as Guardrail[]).map((g) => [g.id, g]));
ownServerTest.describe('guardrails on the real server: approve', () => {
  ownServerTest.use({
    homeFiles: storeWith([
      guardrail('a0000001', { rule: 'Always run the typecheck first' }),
      guardrail('a0000002', { rule: 'Never edit the lockfile by hand', approved: false }),
      guardrail('a0000003', { rule: 'Ask before deleting a branch', approved: false }),
    ]),
  });

  ownServerTest('lists the proposed guardrails under Needs your tap and counts none in the Inbox, and approving each is saved by the server, lowers that list and keeps the approved ones listed in their group', async ({ app, server }) => {
    const inbox = notesActions(app);
    await checkedUp(server); // its result is a need of the Inbox too: count after it
    await inbox.open();
    await inbox.assertGuardrailsWaiting(2);
    const before = await inboxActions(app).inboxCount(); // what the server's own checkup found: a guardrail adds nothing to it
    await inbox.assertGuardrailGroups([
      ['Needs your tap', ['Never edit the lockfile by hand', 'Ask before deleting a branch']],
      ['Every new session starts with these', ['Always run the typecheck first']],
    ]);
    expect(textOf(server, 'guardrails.md'), 'the file every session imports holds the approved rule only').not.toContain('Never edit the lockfile by hand');

    await inbox.openGuardrail('Never edit the lockfile by hand');
    expect(await inbox.pressAnswered('Approve', 'guardrails.approve'), 'the server approved it').toBe(200);
    expect(saved(server).a0000002!.approved, 'in the guardrails file').toBe(true);
    expect(saved(server).a0000003!.approved, 'the other one still waits').toBe(false);
    expect((await served(server)).a0000002!.approved, 'in the state the server serves').toBe(true);
    expect(textOf(server, 'guardrails.md'), 'in the file every session imports').toContain('Never edit the lockfile by hand');
    await inbox.assertGuardrailsWaiting(1);
    expect(await inboxActions(app).inboxCount(),'the rail’s count did not move: a guardrail is no call').toBe(before);
    await inbox.assertGuardrailGroups([
      ['Needs your tap', ['Ask before deleting a branch']],
      ['Every new session starts with these', ['Always run the typecheck first', 'Never edit the lockfile by hand']],
    ]);

    await inbox.openGuardrail('Ask before deleting a branch');
    expect(await inbox.pressAnswered('Approve', 'guardrails.approve')).toBe(200);
    expect(Object.values(saved(server)).every((g) => g.approved), 'all approved in the file').toBe(true);
    await inbox.assertGuardrailsWaiting(0);
    expect(await inboxActions(app).inboxCount(),'the rail’s count still did not move').toBe(before);
    await inbox.assertGuardrailGroups([['Every new session starts with these', ['Always run the typecheck first', 'Never edit the lockfile by hand', 'Ask before deleting a branch']]]);
    // After a reload the server's own record is what the page draws.
    await inbox.reopen();
    await inbox.assertGuardrailsWaiting(0);
    expect(await inboxActions(app).inboxCount()).toBe(before);
  });
});

ownServerTest.describe('guardrails on the real server: tier', () => {
  ownServerTest.use({ homeFiles: storeWith([guardrail('a0000002', { repo: 'payments-api', recurred: 2 })]) });

  ownServerTest('lets the person make a repo guardrail global and take it back, saved by the server each time', async ({ app, server }) => {
    const inbox = notesActions(app);
    await inbox.open();
    await inbox.openGuardrail('Rule a0000002');
    await inbox.assertDetailSays(/Active in payments-api only: its workers start with it/);
    await inbox.assertDetailSays(/Came back 2 times/);
    await inbox.assertDetailButtons(['Make global', 'Retire']);

    expect(await inbox.pressAnswered('Make global', 'guardrails.promote'), 'the server promoted it').toBe(200);
    expect(saved(server).a0000002, 'in the guardrails file: global, by the person').toMatchObject({ promoted: true, promotedBy: 'Ada', approved: true });
    expect((await served(server)).a0000002!.promoted, 'in the state the server serves').toBe(true);
    expect(textOf(server, 'guardrails.md'), 'in the file every session imports').toContain('Rule a0000002');
    await inbox.assertDetailKicker(/^Active in every session/);
    await inbox.assertDetailButtons(['Back to payments-api only', 'Retire']);
    await inbox.assertDetailSays(/Came from payments-api/);
    await inbox.assertGuardrailGroups([['Every new session starts with these', ['Rule a0000002']]]);

    expect(await inbox.pressAnswered('Back to payments-api only', 'guardrails.demote'), 'the server took it back').toBe(200);
    expect(saved(server).a0000002, 'in the guardrails file: only in its repo again').toMatchObject({ promoted: false, promotedBy: null });
    expect((await served(server)).a0000002!.promoted).toBe(false);
    await inbox.assertDetailKicker(/^Active in payments-api only/);
    await inbox.assertGuardrailGroups([['Only in one repo: its workers start with these', ['Rule a0000002']]]);
  });
});

ownServerTest.describe('guardrails on the real server: one the orchestrator made active', () => {
  // Active in its repo on the orchestrator's word alone: never approved, so it is no proposal either.
  const at = Date.now() - 2 * HOUR;
  ownServerTest.use({ homeFiles: storeWith([guardrail('a0000002', { repo: 'payments-api', by: 'the orchestrator', approved: false, autoActive: true, autoActivatedAt: at, createdAt: at - 3 * HOUR })]) });

  ownServerTest('says the orchestrator wrote it and it is not approved by you, and when, and Undo takes it out of the repo’s workers, saved by the server', async ({ app, server }) => {
    const inbox = notesActions(app);
    await inbox.open();
    await inbox.assertGuardrailsWaiting(0);
    await inbox.assertGuardrailGroups([['Only in one repo: its workers start with these', ['Rule a0000002']]]);
    await inbox.openGuardrail('Rule a0000002');
    await inbox.assertDetailKicker(/^Active in payments-api only/);
    await inbox.assertDetailSays(/Written by the orchestrator, 5 h ago/);
    await inbox.assertDetailSays(/Added by the orchestrator, not approved by you, 2 h ago\./);
    await inbox.assertDetailButtons(['Undo', 'Approve', 'Make global', 'Retire']);

    expect(await inbox.pressAnswered('Undo', 'guardrails.undo'), 'the server undid it').toBe(200);
    expect(saved(server).a0000002, 'in the guardrails file: dropped, no longer active').toMatchObject({ approved: false, autoActive: false });
    expect(saved(server).a0000002!.retiredAt, 'retired in the file').not.toBeNull();
    expect((await served(server)).a0000002!.retiredAt, 'in the state the server serves').not.toBeNull();
    await inbox.assertDetailKicker(/^Retired/);
    await inbox.assertRetiredCount(1);
  });
});

ownServerTest.describe('guardrails on the real server: one approved by your words in the chat', () => {
  // The orchestrator relayed the person's words: approved, global at once, nothing on the page to click for it.
  const at = Date.now() - 2 * HOUR;
  ownServerTest.use({ homeFiles: storeWith([guardrail('a0000003', { by: 'the orchestrator', approved: true, quote: 'Never push on a Friday.', quoteAt: at, createdAt: at })]) });

  ownServerTest('shows the words and when they were typed, and asks for no approval', async ({ app }) => {
    const inbox = notesActions(app);
    await inbox.open();
    await inbox.assertGuardrailsWaiting(0);
    await inbox.openGuardrail('Rule a0000003');
    await inbox.assertDetailKicker(/^Active in every session/);
    await inbox.assertDetailSays('Approved by your words in the chat, typed 2 h ago: “Never push on a Friday.”');
    await inbox.assertDetailButtons(['Retire']);
  });
});

ownServerTest.describe('guardrails on the real server: the cap', () => {
  // Twenty global guardrails (the cap), the oldest first, and one for a repo.
  const globals = Array.from({ length: 20 }, (_, i) => guardrail(`b${String(i).padStart(7, '0')}`, { createdAt: Date.now() - (30 - i) * HOUR }));
  ownServerTest.use({ homeFiles: storeWith([...globals, guardrail('a0000002', { repo: 'payments-api' })]) });

  ownServerTest('proposes the weakest guardrail to retire when global is full, retires nothing by itself, and a retire is saved by the server', async ({ app, server }) => {
    const inbox = notesActions(app);
    await inbox.open();
    await inbox.openGuardrail('Rule a0000002');
    await inbox.assertDetailSays('Global is full (20 of 20). To make this one global, retire “Rule b0000000” first.');
    await inbox.assertGuardrailCount(21);
    await inbox.assertDetailButtons(['Retire “Rule b0000000”', 'Retire']);
    expect(Object.values(saved(server)).filter((g) => g.retiredAt !== null), 'nothing was retired by showing it').toEqual([]);

    expect(await inbox.pressAnswered(/^Retire “/, 'guardrails.retire'), 'the server retired it').toBe(200);
    expect(Object.values(saved(server)).filter((g) => g.retiredAt !== null).map((g) => g.id), 'only the suggested one, in the guardrails file').toEqual(['b0000000']);
    expect(Object.values(await served(server)).filter((g) => g.retiredAt !== null).map((g) => g.id), 'in the state the server serves').toEqual(['b0000000']);
    expect(textOf(server, 'guardrails.md'), 'gone from the file every session imports').not.toContain('Rule b0000000');
    await inbox.assertDetailButtons(['Make global', 'Retire']);
    await inbox.assertRetiredCount(1);
  });
});
demoTest.describe('Reviews: the Start a review form', () => {
  demoTest('draws its choices like its text fields in the light and the dark theme and fits a 375 px phone, and sends what the form says to reviews.start: a change in a repo, a path, a task and a spec on the one default seat, a follow-up, a plan to analyse with the challenge round only when off; and warns about cost from the seats it would start', async ({ app }) => {
    // Two tests' journeys in one (merged within this spec): two tests' time.
    demoTest.setTimeout(demoTest.info().timeout * 2);
    const inbox = notesActions(app);
    // First how it looks: its choices drawn like its text fields in both themes, and the form fits a 375 px phone.
    const size = app.page.viewportSize()!;
    for (const theme of ['light', 'dark'] as const) {
      for (const width of [1440, 375]) {
        await app.page.setViewportSize({ width, height: 900 });
        await inbox.open({ theme });
        await inbox.openReviewForm();
        await expect(inbox.field('Model')).toBeVisible();
        await inbox.assertFormLooksAndFits(theme, width);
        await app.page.goto('about:blank');
      }
    }
    await app.page.setViewportSize(size);

    const start = async () => {
      await app.page.goto('about:blank'); // a new page: the form is drawn from nothing
      await inbox.open({ theme: 'dark' });
      await inbox.openReviewForm();
      await expect(inbox.field('Model')).toBeVisible();
    };
    await start();
    const repo = await inbox.field('Repo').inputValue();
    expect(repo, 'the first repo is chosen').toMatch(/^\/Users\/ada\//);
    await expect(inbox.field('Reviewers'), 'one reviewer by default').toHaveValue('1');
    await expect(inbox.field('Model'), 'on Sonnet by default').toHaveValue('sonnet');

    // A change in a repo: three opus seats are warned about; the demo answers that no review started.
    await inbox.chooseField('Model', 'opus');
    await inbox.chooseField('Reviewers', '3');
    await inbox.assertFormSays(/Cost: 3 seats on opus/);
    await inbox.typeField('Branch, commit or range', ' feature/login ');
    await inbox.typeField('Focus (optional)', 'auth, sessions');
    await inbox.pressForm('Start review');
    await expect(app.page.locator('#notes-detail form .flash')).toContainText(/no review started/);
    // And a path: no repo for it.
    await inbox.chooseField('What to review', 'path');
    await expect(inbox.field('Repo')).toHaveCount(0);
    await inbox.typeField('Path', '~/Documents/essay.md');
    await inbox.pressForm('Start review');
    const common = { preset: 'auto', seats: 3, depth: 'medium', model: 'opus', context: 'none', focus: 'auth, sessions' };
    await expect.poll(() => sentActions(app)).toEqual([
      { action: 'reviews.start', body: { ...common, repo, ref: 'feature/login' } },
      { action: 'reviews.start', body: { ...common, path: '~/Documents/essay.md' } },
    ]);

    // A task and a spec file: the default seat needs no council, so a form left on Auto sends neither a preset nor seats, and warns of no cost.
    await start();
    await inbox.chooseField('Reviewers', '8');
    await inbox.chooseField('Model', 'opus');
    await inbox.typeField('Task (optional)', ' t12 ');
    await inbox.typeField('Spec file (optional)', ' ~/plans/login.md ');
    await inbox.assertFormSays(/A large council/, false);
    await inbox.pressForm('Start review');
    await expect.poll(() => sentActions(app)).toEqual([{ action: 'reviews.start', body: { depth: 'medium', model: 'opus', context: 'none', focus: '', repo, ref: null, task: 't12', spec: '~/plans/login.md' } }]);

    // A finished review is the earlier round of a follow-up, and none by default.
    await start();
    const options = await inbox.field('Follow-up of (optional)').locator('option').evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value));
    expect(options[0], 'a first round unless one is chosen').toBe('');
    const earlier = options.find((o) => o.endsWith('-fix-idempotency-keys'))!;
    expect(earlier, `the finished council is offered: ${options.join(', ')}`).toBeTruthy();
    await inbox.chooseField('Follow-up of (optional)', earlier);
    await inbox.pressForm('Start review');
    await expect.poll(async () => (await sentActions(app)).map((a) => a.body.after)).toEqual([earlier]);

    // Cost, from the seats it would start: each role's own model and the depth count.
    await start();
    await inbox.chooseField('Preset', 'publish');
    await inbox.chooseField('Model', 'role');
    await inbox.chooseField('Reviewers', '5');
    await inbox.assertFormSays(/3 seats on opus.*very roughly 25% of yours at medium depth, with the challenge round/);
    await inbox.chooseField('Depth', 'max');
    await inbox.assertFormSays(/3 seats on opus.*very roughly 63% of yours at max depth/);
    await inbox.chooseField('Model', 'sonnet');
    await inbox.assertFormSays(/A large council/, false); // five sonnet seats need no warning
    // A fable seat weighs about 2.5 opus seats, as on the server: two of them are warned about.
    await inbox.chooseField('Depth', 'medium');
    await inbox.chooseField('Model', 'fable');
    await inbox.chooseField('Reviewers', '2');
    await inbox.assertFormSays(/2 seats on fable \(a fable seat costs about 2.5 times an opus one\).*very roughly 42% of yours/);
    // A plan with no 5-hour window: the weekly limit, and no window.
    const ultra = demoState(Date.now());
    ultra.limits = { ...ultra.limits, fiveHour: null, weeklyOnly: true };
    app.demo.useState(ultra);
    await start();
    await inbox.chooseField('Model', 'fable');
    await inbox.chooseField('Reviewers', '2');
    await inbox.assertFormSays(/2 seats on fable.*This plan has only the weekly limit/);
    await inbox.assertFormSays(/use about as much as one measured council of six opus seats uses/);
    await inbox.assertFormSays(/5-hour window/, false);

    // A plan to analyse, with a repo for context, and the challenge round only when it is turned off.
    await start();
    await inbox.chooseField('What to review', 'analysis');
    for (const gone of ['Branch, commit or range', 'Follow-up of (optional)', 'Task (optional)']) await expect(inbox.field(gone), `no ${gone} for an analysis`).toHaveCount(0);
    const context = await inbox.field('Repo for context (optional)').locator('option').nth(1).getAttribute('value');
    await inbox.typeField('Plan, proposal or question', ' Retry webhooks from a queue? ');
    await inbox.chooseField('Repo for context (optional)', context!);
    await inbox.chooseField('Reviewers', '3');
    await expect(inbox.field('Challenge round'), 'on by default').toBeChecked();
    await inbox.pressForm('Start analysis');
    await expect.poll(() => sentActions(app)).toEqual([{ action: 'reviews.start', body: { kind: 'analysis', preset: 'auto', seats: 3, depth: 'medium', model: 'sonnet', context: 'none', focus: '', text: 'Retry webhooks from a queue?', repo: context } }]);

    // A file instead of the text, with the challenge round turned off: only then is it said.
    await start();
    await inbox.chooseField('What to review', 'analysis');
    await inbox.chooseField('Reviewers', '3');
    await inbox.typeField('Or a file', '~/plans/retries.md');
    await inbox.field('Challenge round').uncheck();
    await inbox.pressForm('Start analysis');
    await expect.poll(() => sentActions(app)).toEqual([{ action: 'reviews.start', body: { kind: 'analysis', preset: 'auto', seats: 3, depth: 'medium', model: 'sonnet', context: 'none', focus: '', path: '~/plans/retries.md', challenge: false } }]);
  });
});
demoTest.describe('Reviews read', () => {
  demoTest('shows an analysis with its recommendation and dissent, a council with its challenge round and verified report, and marks a review as read', async ({ app }) => {
    const inbox = notesActions(app);
    await inbox.open();
    await app.page.evaluate(() => document.querySelectorAll('#notes-list details').forEach((d) => ((d as HTMLDetailsElement).open = true)));
    await expect(inbox.reviewItem('webhook-retries.md')).toContainText(/Analysis of webhook-retries\.md/);
    await inbox.reviewItem('webhook-retries.md').click();
    await expect(app.page.locator('#notes-detail pre')).not.toBeEmpty();
    await inbox.assertDetailText(/^Analysis · 3 seats, code/);
    for (const says of [/Proceed with changes \(1 must, 1 should\)/, /Recommendation: Retry failed webhooks from a queue with backoff/, /Dissent: The Infra and CI engineer would wait/, /Challenge round: 1 challenged, 1 revised\./]) await inbox.assertDetailText(says);

    // No count anywhere: a finished review is no call. The one that rejects something is unread, with its button.
    await inbox.reviewItem('fix/idempotency-keys').click();
    await expect(app.page.locator('#notes-detail pre')).toContainText('Verdict: CHANGES');
    await inbox.assertDetailText(/Challenge round: 2 challenged, 1 upheld, 1 dropped\./);
    await inbox.assertDetailText(/Changes required \(1 must, 2 should\)/);
    await inbox.assertDetailText(/Verified: /);
    const id = await app.page.locator('#notes-detail code').first().evaluate((c) => c.textContent!.split('/').at(-2)!);
    expect(id).toMatch(/^\d{4}-\d{2}-\d{2}-fix-idempotency-keys$/);

    await inbox.pressForm('Mark as read');
    await expect(app.page.locator('#notes-detail').getByRole('button', { name: 'Mark as read', exact: true })).toHaveCount(0);
    await expect.poll(() => sentActions(app)).toEqual([{ action: 'reviews.seen', body: { id } }]);
  });
});
// Mark as read, on the real server: review records in its home, each a review that stopped
// without a report (it waits on the person). The status, the record file, the state the server serves and the page.
const review = (id: string, title: string, over: Record<string, unknown> = {}) => JSON.stringify({
  id, title, createdAt: 1_795_000_000_000, target: { kind: 'ref', repo: '/r', mode: 'branch', label: id, base: 'a', head: 'b', baseLabel: 'main', files: 1 },
  preset: 'code', seats: [{ role: 'staff-engineer', name: 'Staff engineer', model: 'sonnet' }], depth: 'medium', context: 'none', lang: 'en', focus: [],
  coordinatorModel: 'sonnet', backend: 'session', session: { name: `review-${id}`, id: `ab00${id.length}` }, status: 'started', error: null, seenAt: null, ...over,
}, null, 2);
const READ_AT = 1_700_000_000_000;
const REVIEWS = { one: '2026-11-10-alpha', two: '2026-11-10-beta', three: '2026-11-10-gamma', read: '2026-11-10-delta' };
const seenAtOf = (server: RealServer, id: string): number | null => storeOf<{ seenAt: number | null }>(server, `reviews/${id}/review.json`).seenAt;
ownServerTest.describe('Reviews marked as read, on the real server', () => {
  ownServerTest.use({
    viewport: { width: 1440, height: 900 },
    homeFiles: {
      of: () => ({
        [`.config/bulbboard/reviews/${REVIEWS.one}/review.json`]: review(REVIEWS.one, 'branch alpha of app'),
        [`.config/bulbboard/reviews/${REVIEWS.two}/review.json`]: review(REVIEWS.two, 'branch beta of app'),
        [`.config/bulbboard/reviews/${REVIEWS.three}/review.json`]: review(REVIEWS.three, 'branch gamma of app'),
        [`.config/bulbboard/reviews/${REVIEWS.read}/review.json`]: review(REVIEWS.read, 'branch delta of app', { seenAt: READ_AT }),
      }),
    },
  });

  ownServerTest('lists every review in the archive and marks one as read, and the others and the one read before are left alone: the status, the record file, the state and the page', async ({ app, server }) => {
    const inbox = notesActions(app);
    await checkedUp(server);
    await expect.poll(async () => (await stateOf(server)).reviews.items.length, 'the server read its reviews').toBe(4);
    const unread = async () => (await stateOf(server)).reviews.items.filter((r: any) => r.seenAt === null).map((r: any) => r.id).sort();
    expect(await unread()).toEqual([REVIEWS.one, REVIEWS.two, REVIEWS.three]);
    await inbox.open();
    // Read or not, each is in the archive, none has a count of its own: a review is no call.
    await expect(app.page.locator('#notes-list .queue-item[data-kind="review"]')).toHaveCount(4);

    await inbox.reviewItem('branch alpha of app').click();
    expect(await answeredWith(app, 'reviews.seen', () => inbox.pressForm('Mark as read')), 'Mark as read answered').toBe(200);
    expect(seenAtOf(server, REVIEWS.one), 'the record holds when').toBeGreaterThan(READ_AT);
    expect([seenAtOf(server, REVIEWS.two), seenAtOf(server, REVIEWS.three)], 'the others are untouched').toEqual([null, null]);
    expect(seenAtOf(server, REVIEWS.read)).toBe(READ_AT);
    await expect.poll(unread, 'the state says so').toEqual([REVIEWS.two, REVIEWS.three]);
    await expect(app.page.locator('#notes-detail').getByRole('button', { name: 'Mark as read', exact: true })).toHaveCount(0);
  });
});

// Findings, on the real server: findings files in its home; the page reads one whole and the closed ones when they are shown.
const LONG = Array.from({ length: 60 }, (_, i) => `Line ${i + 1} of the evidence.`).join(' ');
const finding = (over: Record<string, unknown>) => JSON.stringify({ type: 'bug', repo: 'storefront', place: 'src/cache.ts:9', foundBy: { session: null, task: null }, createdAt: '2026-10-01T09:00:00.000Z', ...over });
ownServerTest.describe('Findings, on the real server', () => {
  ownServerTest.use({
    viewport: { width: 1440, height: 900 },
    homeFiles: {
      of: () => ({
        '.claude/findings/2026-10-30-webhook-signature.json': finding({ title: 'Webhook signature is not checked', evidence: LONG, status: 'new' }),
        '.claude/findings/2026-10-01-old-cache.json': finding({ title: 'Old cache key never expires', evidence: 'set() has no TTL.', status: 'done' }),
        // The repo the findings name, scanned: the server knows it by its path as well as its name.
        'code/storefront/.git/HEAD': 'ref: refs/heads/main\n',
        'code/storefront/.git/config': '[core]\n\trepositoryformatversion = 0\n',
        '.claude/findings/2026-10-31-token-compare.json': finding({ type: 'security', title: 'Session token is compared with ===', evidence: 'timing leak in src/auth.ts:12', status: 'new' }),
        '.claude/findings/2026-10-02-old-sec.json': finding({ type: 'security', title: 'Old debug route had no auth', evidence: 'GET /debug answered without a token', status: 'done' }),
      }),
    },
  });

  ownServerTest('keeps a security finding out of the state, which has only how many are open in its repo, and reads it whole when its repo is chosen: the state, findings.read, the page', async ({ app, server }) => {
    const notes = notesActions(app);
    await expect.poll(async () => (await stateOf(server)).findings !== null, 'the server read its findings').toBe(true);
    // The repo scan is a poll of its own: its path is read below.
    await expect.poll(async () => (await stateOf(server)).repos?.some((r: any) => r.name === 'storefront') ?? false, 'the server listed the repo').toBe(true);
    const state = await stateOf(server);
    expect(state.findings.kept, 'one open security finding, counted for its repo').toEqual([{ repo: 'storefront', count: 1 }]);
    expect(state.findings.items.map((f: any) => f.type), 'no security finding among the open ones').toEqual(['bug']);
    expect(state.findings.closed, 'and the closed one is not counted with the others either').toBe(1);
    const text = JSON.stringify(state);
    for (const word of ['Session token is compared', 'timing leak', 'Old debug route', '/debug']) expect(text.includes(word), `the state does not carry: ${word}`).toBe(false);

    // findings.read for the repo gives both, whole, closed one included; another repo gets none.
    const read = async (repo: string) =>
      (await (await fetch(`${server.origin}/api/actions/findings.read`, { method: 'POST', headers: { Authorization: `Bearer ${server.token()}`, 'content-type': 'application/json', Origin: server.origin }, body: JSON.stringify({ repo }) })).json()) as { findings: Array<{ file: string; evidence: string }> };
    const whole = [
      ['2026-10-02-old-sec.json', 'GET /debug answered without a token'],
      ['2026-10-31-token-compare.json', 'timing leak in src/auth.ts:12'],
    ];
    const repoPath = state.repos.find((r: any) => r.name === 'storefront').path;
    expect((await read('storefront')).findings.map((f) => [f.file, f.evidence]), 'its repo reads them whole, by its name').toEqual(whole);
    expect((await read(repoPath)).findings.map((f) => [f.file, f.evidence]), 'and by its path').toEqual(whole);
    expect((await read('other-repo')).findings, 'another repo reads none').toEqual([]);
    expect((await read('none')).findings, 'no repo reads none: these are in a repo').toEqual([]);

    // The page of every repo says only how many; the title is read when the repo is chosen.
    await notes.open();
    await notes.assertCaption('1 security finding is kept in its repo: choose a repo to read it.');
    await notes.assertPageText('Session token is compared', false);
    const asked = app.page.waitForResponse((r) => new URL(r.url()).pathname === '/api/actions/findings.read' && r.request().postData()?.includes('repo') === true);
    await notes.pickRepo('storefront');
    const answer = await asked;
    expect(answer.status(), 'the page asked for the repo’s security findings').toBe(200);
    // The open ones, then the closed security one in the fold, read with the repo's findings.
    await notes.assertRows('finding', ['Webhook signature is not checked', 'Session token is compared with ===', 'Old debug route had no auth']);
    // Opened, the fold has the closed ones the state only counts too; under every repo the security one is not there.
    await notes.doneGroup().click();
    await notes.assertRows('finding', ['Webhook signature is not checked', 'Session token is compared with ===', 'Old cache key never expires', 'Old debug route had no auth']);
    await notes.pickRepo('All');
    await notes.assertRows('finding', ['Webhook signature is not checked', 'Old cache key never expires']);
    await notes.assertPageText('Session token is compared', false);
    await notes.assertPageText('Old debug route', false);
  });

  ownServerTest('cuts evidence short in the state and reads the whole of it when the finding is shown, and lists the done and dropped findings, which the state only counts, when their group opens: the status of each read, the state and the page', async ({ app, server }) => {
    const inbox = notesActions(app);
    await expect.poll(async () => (await stateOf(server)).findings !== null, 'the server read its findings').toBe(true);
    const state = await stateOf(server);
    expect(state.findings.items.map((f: any) => [f.title, f.evidenceCut, f.evidence.length]), 'the state cuts the evidence short').toEqual([['Webhook signature is not checked', true, 500]]);
    expect(state.findings.closed, 'and only counts the finished one').toBe(1);

    // The only open finding is shown as the Inbox opens, and its whole evidence is read then.
    const read = app.page.waitForResponse((r) => new URL(r.url()).pathname === '/api/actions/findings.read');
    await inbox.open();
    expect((await read).status(), 'the server read the file').toBe(200);
    await inbox.assertEvidence(LONG);

    await expect(inbox.doneGroup()).toHaveText('Done and dropped (1)');
    const closed = app.page.waitForResponse((r) => new URL(r.url()).pathname === '/api/actions/findings.closed');
    await inbox.doneGroup().click();
    expect((await closed).status(), 'read only when the group opens').toBe(200);
    await inbox.findingItem('Old cache key never expires').click();
    await inbox.assertKicker(/· done/);
    await expect(inbox.doneGroup().locator('xpath=..')).toHaveJSProperty('open', true); // the group stays open after a redraw
  });
});

demoTest.describe('Agent notes: a quiet, read-only home', () => {
  demoTest.use({ viewport: { width: 1440, height: 900 } });

  demoTest('is its empty view with no note yet, is reached from the rail with no count, lists what the agents keep one line each, and has no button that accepts, clears or marks done for you', async ({ app }) => {
    const notes = notesActions(app);
    // No finding, guardrail or review yet: the empty view leads, with no lede of zeros; under it only the two ways to
    // add one, and no panel until one of them is opened.
    app.demo.useState(quietInbox());
    await notes.open();
    await assertEmptyView(app.page.locator('#view-notes .notes'), 'notes');
    await expect(app.page.locator('#notes-lede')).toBeHidden();
    await expect(app.page.locator('#notes-list .queue-item strong')).toHaveText(['Add a guardrail yourself', 'Start a review']);
    await expect(app.page.locator('#notes-list h4, #notes-list .notes-caption'), 'no heading or caption with nothing under it').toHaveCount(0);
    await expect(app.page.locator('#notes-detail')).toBeHidden();
    // The hidden panel takes its column with it: the list has the width, and no row's subtitle is cut.
    const cut = await app.page.locator('#notes-list .queue-text small').evaluateAll((els) => els.filter((e) => e.scrollWidth > e.clientWidth).map((e) => e.textContent));
    expect(cut, 'every subtitle whole').toEqual([]);
    await notes.openReviewForm();
    await expect(app.page.locator('#notes-detail')).toBeVisible();

    const state = finishedGuide();
    // A proposal the person withdrew asks for nothing: it is not counted as waiting for a tap.
    state.guardrails.items.push({ ...state.guardrails.items[3]!, id: 'e5f6a7b8', rule: 'A withdrawn proposal', approved: false, retiredAt: Date.now() });
    app.demo.useState(state);
    await notes.reopen();
    await assertNoEmptyView(app.page.locator('#view-notes'));
    await expect(app.page.getByRole('navigation', { name: 'Views' }).getByRole('link', { name: 'Agent notes', exact: true })).toBeVisible();
    // The counts are of everything, the security finding too: a count is all a global view says of it.
    await notes.assertLede('3 open findings, 3 guardrails in force, 3 reviews. 1 guardrail asks for your tap.');
    await notes.assertNoDecisionButtons();
    // One line a finding (title and rest side by side), and its panel has the one button that asks the orchestrator to look at it.
    await notes.assertRows('finding', ['Cart badge keeps the old count after the last item is removed', 'Settings form clears every field after one validation error']);
    await notes.assertRowIsOneLine('Cart badge keeps the old count');
    await notes.openNote('Cart badge keeps the old count');
    await notes.assertDetailButtons(['Hand to orchestrator']);
    await notes.assertNoDecisionButtons();
    // The one tap that stays: Approve, on a guardrail that is not in force yet.
    await notes.openNote('Check the feature flag default');
    await notes.assertDetailButtons(['Approve', 'Drop']); // it is global already: nothing to make global
  });

  demoTest('keeps a security finding out of the view of every repo and says only how many it keeps back, while the other findings are listed', async ({ app }) => {
    const notes = notesActions(app);
    app.demo.useState(finishedGuide());
    await notes.open();
    // The demo's security finding is in payments-api: its title is nowhere on the page, only its count, in words.
    await notes.assertPageText('Webhook signature is compared with', false);
    await notes.assertPageText('timing', false);
    await notes.assertCaption('1 security finding is kept in its repo: choose a repo to read it.');
    await notes.assertRows('finding', ['Cart badge keeps the old count after the last item is removed', 'Settings form clears every field after one validation error']);
    // The Inbox and the rest of the page do not carry it either: its title is not in the page's text anywhere.
    await expect(app.page.locator('body')).not.toContainText('Webhook signature is compared with');
  });

  demoTest('filters the notes by repo with the filter of Tasks: a security finding is read only under its own repo, a global guardrail stays in every view, and the choice is kept after a reload', async ({ app }) => {
    const notes = notesActions(app);
    app.demo.useState(finishedGuide());
    await notes.open();
    // Every repo: no security title, a global guardrail and the repos' own ones.
    await notes.assertRepoFilter(['All', 'design-system', 'payments-api', 'storefront', 'No repo'], 'All');
    await notes.assertPageText('Webhook signature is compared with', false);
    await notes.assertListItem('Run the tests and read the output before saying they pass');
    await notes.assertListItem('Add money with the Money helpers');
    await notes.assertListItem('Check the feature flag default');
    await notes.assertReviewCount(3);

    // payments-api: its security finding is listed, with no word about a count kept back; its own guardrail, and the global ones.
    await notes.pickRepo('payments-api');
    await notes.assertRepoFilter(['All', 'design-system', 'payments-api', 'storefront', 'No repo'], 'payments-api');
    await notes.assertRows('finding', ['Webhook signature is compared with ===, not in constant time']);
    await expect(app.page.locator('#notes-list .notes-caption', { hasText: 'security finding' })).toHaveCount(0);
    await notes.assertListItem('Add money with the Money helpers');
    await notes.assertListItem('Run the tests and read the output before saying they pass');
    await notes.assertListItem('Check the feature flag default'); // global (it waits for a tap): in every view
    await notes.assertReviewCount(2); // the two reviews of its branch and its subject; the one of a folder is in no repo

    // storefront: the security title is gone again; its own finding and guardrail show. The choice outlives a reload.
    await notes.pickRepo('storefront');
    await notes.assertRows('finding', ['Cart badge keeps the old count after the last item is removed']);
    await notes.assertPageText('Webhook signature is compared with', false);
    await notes.assertListItem('Check the feature flag default');
    await notes.assertListItem('Add money with the Money helpers', false);
    await notes.assertReviewCount(0);
    await notes.reopen();
    await notes.assertRepoFilter(['All', 'design-system', 'payments-api', 'storefront', 'No repo'], 'storefront');
    await notes.assertRows('finding', ['Cart badge keeps the old count after the last item is removed']);

    // No repo: what is in none (a global guardrail still shows); All brings the first view back.
    await notes.pickRepo('No repo');
    await notes.assertRows('finding', []);
    await notes.assertListItem('Run the tests and read the output before saying they pass');
    await notes.assertReviewCount(1);
    await notes.pickRepo('All');
    await notes.assertPageText('Webhook signature is compared with', false);
    await notes.assertCaption('1 security finding is kept in its repo: choose a repo to read it.');
  });

  demoTest('says who wrote each guardrail and when, where it applies, and how often it came back as the evidence of whether it works', async ({ app }) => {
    const notes = notesActions(app);
    const state = finishedGuide();
    const [first, second, ...rest] = state.guardrails.items;
    state.guardrails.items = [{ ...first!, recurred: 0 }, { ...second!, recurred: 2, repo: 'payments-api', by: 'payments-idempotency' }, ...rest];
    app.demo.useState(state);
    await notes.open();
    // The line of a row: where it applies, who wrote it, how often it came back.
    await expect(app.page.locator('#notes-list .queue-item', { hasText: second!.rule })).toContainText(/payments-api · payments-idempotency · .+ · back 2×/);
    await notes.openNote(second!.rule);
    await notes.assertDetailSays(/Written by payments-idempotency, .+/);
    await notes.assertDetailSays(/Came back 2 times since it was written: sessions keep proposing it, so the rule may need rewording\./);
    await notes.openNote(first!.rule);
    await notes.assertDetailSays(/Written by Ada, .+/);
    await notes.assertDetailSays('Has not come back since it was written.');
  });
});

/** The guardrails page shows; the demo's guardrail by its repo and tier is covered above and in the tests of the real server. */
ownServerTest.describe('the guardrail form, on the real server', () => {
  const REPOS = ['storefront', 'payments-api', 'design-system'];
  ownServerTest.use({
    viewport: { width: 1440, height: 900 },
    homeFiles: {
      of: () => ({
        ...Object.fromEntries(REPOS.flatMap((r) => [[`code/${r}/.git/HEAD`, 'ref: refs/heads/main\n'], [`code/${r}/.git/config`, '[core]\n\trepositoryformatversion = 0\n']])),
        ...storeWith([guardrail('0000000a', { rule: 'Rule of 0000000a' })]).of(),
      }),
    },
  });

  ownServerTest('adds a guardrail yourself for one repo or for all of them: the Repo choice lists All repos and every repo the server knows, and the server saves the repo', async ({ app, server }) => {
    const notes = notesActions(app);
    await checkedUp(server);
    await notes.open();
    await notes.openGuardrailForm();
    await expect.poll(() => notes.repoChoices(), 'All repos first, then the repos the server found').toEqual(['All repos', 'design-system', 'payments-api', 'storefront']);

    const forOne = await notes.addGuardrail('Run the tests before saying done', 'Said done with a red test', 'payments-api');
    expect([forOne.status, forOne.sent.repo]).toEqual([200, 'payments-api']);
    const one = Object.values(saved(server)).find((g) => g.rule === 'Run the tests before saying done');
    expect(one, 'in the store: for that repo, approved, by the person').toMatchObject({ repo: 'payments-api', approved: true, by: 'Ada' });
    expect((await served(server))[one!.id], 'in the state').toMatchObject({ repo: 'payments-api', approved: true });
    await notes.assertGroupItems('Only in one repo: its workers start with these', ['Run the tests before saying done']);

    const forAll = await notes.addGuardrail('Another rule for everyone', 'Something went wrong everywhere', 'All repos');
    expect(forAll.status).toBe(200);
    expect(forAll.sent, 'All repos sends no repo').not.toHaveProperty('repo');
    expect(Object.values(saved(server)).find((g) => g.rule === 'Another rule for everyone'), 'in the store: for every repo').toMatchObject({ repo: null, approved: true });
    expect(textOf(server, 'guardrails.md'), 'in the file every new session imports').toContain('Another rule for everyone');
    await notes.assertGroupItems('Every new session starts with these', ['Rule of 0000000a', 'Another rule for everyone']);
  });
});
