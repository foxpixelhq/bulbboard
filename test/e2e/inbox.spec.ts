// The Inbox (was guardrail-count-page 2 tests, module-needs-page 1, and from app-page the calling count and the
// guardrail tiers, 5): what it counts as to decide, and what a person does with a call. What the page counts and draws
// runs on the demo build. Findings, guardrails and reviews are not rows here: they are in Agent notes (notes.spec.ts); only a
// global guardrail that waits for the tap has one quiet line under For your information.
import { inboxActions } from './actions/inbox.ts';
import { boardActions } from './actions/tasks.ts';
import { notesActions } from './actions/notes.ts';
import { demoTest, expect } from './fixtures.ts';
import { assertEmptyView, assertNoEmptyView, assertNowLamps, goTo, pollNow, sentActions } from './global.ts';
import { HOUR, machine, onlyTheOrchestrator, quietInbox, session, weigh } from './states.ts';
import type { Need, SessionView } from '../../src/state.ts';

demoTest.describe('the Inbox', () => {
  demoTest('is its empty view with nothing at all, and lists a module’s call in Needs you with its title, the module name and its link, and counts it once', async ({ app }) => {
    const inbox = inboxActions(app);
    app.demo.useState(quietInbox());
    await inbox.open();
    await inbox.assertNoCalls();
    // Nothing at all: the empty view's line says it, with no lede saying the same, no list and no panel.
    await assertEmptyView(app.page.locator('#view-inbox .inbox'), 'inbox');
    await expect(app.page.locator('#inbox-lede')).toBeHidden();
    await expect(app.page.locator('#inbox-list')).toBeHidden();
    await expect(app.page.locator('#inbox-detail')).toBeHidden();

    const call = { kind: 'module' as const, module: 'notes', moduleName: 'Notes', key: 'full', title: '3 items counted', detail: 'Time to sort them', link: { label: 'Open Notes', url: 'https://example.com/notes' } };
    app.demo.useState(quietInbox([call]));
    await inbox.reopen();
    await inbox.assertModuleCall({ title: '3 items counted', module: 'Notes', detail: 'Time to sort them', link: call.link });
    // Something came: the empty view goes; no session waits, so To decide says so and does not point at a call above.
    await assertNoEmptyView(app.page.locator('#view-inbox'));
    await expect(app.page.locator('#inbox-list')).toHaveText('Nothing to decide right now.');
    await expect(app.page.locator('#inbox-detail')).toBeHidden();
    // Counted once in the Inbox count, and once in the lede, not also as something that blocks work.
    await inbox.assertCounts('Inbox, 1 needs you', 'Needs you: 1 item from a module.');
    // A blocker is not drawn again under For your information.
    await expect(app.page.locator('#notices')).toBeHidden();
  });

  demoTest('counts only the sessions that wait for you now as calling and in the Inbox: findings and guardrails are in Agent notes, never in the Inbox count or its lede', async ({ app }) => {
    const inbox = inboxActions(app);
    const state = machine([session('asks-you', { activity: 'waiting' }), session('fresh-start', { activity: 'waiting', fresh: true })]);
    const waiting = (s: SessionView, fresh: boolean) => ({ kind: 'waiting', sessionId: s.sessionId, id: s.id, name: s.name, where: 'storefront', fresh, asked: !fresh });
    const [asks, fresh] = state.repos[0]!.sessions as [SessionView, SessionView];
    // It has waited five minutes before the state's own time: the row says since when. (The page moves every time by
    // its clock minus generatedAt, so a later Date.now() would come out a few ms short, "waiting 4 min", on a busy Mac.)
    Object.assign(asks, { context: { ...(asks.context ?? { tokens: 1000 }), at: state.generatedAt - 5 * 60_000 } });
    // The state also holds a need for the new findings, one for the guardrails to approve and one for a failed MCP server:
    // the findings and the MCP server have their own place (Agent notes, Health), so the Inbox draws no card for them; the guardrail is one quiet line.
    state.needsYou = weigh([waiting(asks, false), waiting(fresh, true), { kind: 'findings', count: 3 }, { kind: 'guardrails', count: 1 }, { kind: 'mcp', name: 'notes', health: 'failed' }] as unknown as Need[]);
    state.reviews = { ...state.reviews!, items: [] };
    // Two new findings, one proposed, one done; the Inbox counts none of them.
    state.findings = { ...state.findings!, items: state.findings!.items.slice(0, 4).map((f, i) => ({ ...f, status: (['new', 'new', 'proposed', 'done'] as const)[i]! })) };
    // One guardrail to approve; one already approved and one retired (a proposal that was withdrawn) are not.
    const [first, ...more] = state.guardrails.items;
    state.guardrails = { ...state.guardrails, items: [{ ...first!, approved: false, retiredAt: null }, { ...more[0]!, approved: false, retiredAt: Date.now() }, { ...more[1]!, approved: true, retiredAt: null }] };
    app.demo.useState(state);
    await inbox.open();
    await inbox.assertCounts('Inbox, 1 needs you', 'Needs you: 1 session waiting for you.');
    // To decide holds the one question that waits; the open findings and the guardrail to approve are in Agent notes, with no count on its link.
    await expect(app.page.getByRole('navigation', { name: 'Views' }).getByRole('link', { name: 'Agent notes', exact: true })).toBeVisible();
    // The one call is in the call slot and has its own row too, so the badge is never a number with nothing under it:
    // who waits, and its panel with the way to answer.
    await inbox.assertToDecide('asks-you', [asks.sessionId], null);
    await expect(app.page.locator('#inbox-list .queue-item')).toContainText('asks-you asked you a question');
    await expect(app.page.locator('#inbox-list .queue-item')).toContainText(/waiting 5 min/);
    await expect(app.page.locator('#inbox-detail')).toContainText('asks-you asked you a question');
    await expect(app.page.locator('#inbox-detail').getByRole('button', { name: 'Answer in its terminal' })).toBeVisible();
    // The session that waits for its first task is no notice either, nor are the findings and the failed MCP server: only the
    // guardrail that waits for the tap is told of, as one quiet line under For your information (informational: no count, no warn lamp).
    const tap = app.page.getByRole('region', { name: 'For your information', exact: true }).locator('#notices-list .need');
    await expect(tap).toHaveCount(1);
    await expect(tap).toHaveAttribute('data-kind', 'guardrails');
    await expect(tap).toHaveAttribute('data-tone', 'info');
    await expect(tap).toContainText('1 guardrail waits for your tap');
    await expect(tap.locator('.lamp[data-activity="warn"]')).toHaveCount(0);
    await expect(app.page.locator('#needs-list .need[data-kind="guardrails"]')).toHaveCount(0);
    // It leads to the group Needs your tap in Agent notes, on the guardrail that waits.
    await tap.getByRole('button', { name: 'Show', exact: true }).click();
    await expect(app.page.locator('#view-notes')).toBeVisible();
    await notesActions(app).assertGuardrailsWaiting(1);
    await expect(app.page.locator('#notes-list .queue-item[data-kind="guardrail"][aria-current="true"]')).toHaveCount(1);
    await inbox.open();
    // Two wait: the plural. None waits (no need): no line.
    state.needsYou = weigh([waiting(asks, false), { kind: 'guardrails', count: 2 }] as unknown as Need[]);
    app.demo.useState(state);
    await inbox.reopen();
    await expect(app.page.locator('#notices-list .need[data-kind="guardrails"]')).toContainText('2 guardrails wait for your tap');
    state.needsYou = weigh([waiting(asks, false)] as unknown as Need[]);
    app.demo.useState(state);
    await inbox.reopen();
    await expect(app.page.locator('#notices')).toBeHidden();
    state.needsYou = weigh([waiting(asks, false), waiting(fresh, true), { kind: 'findings', count: 3 }, { kind: 'guardrails', count: 1 }, { kind: 'mcp', name: 'notes', health: 'failed' }] as unknown as Need[]);
    app.demo.useState(state);
    await inbox.reopen();
    // The one that waits for its first task is quiet and says idle: it does not call.
    await assertNowLamps(app, ['1 calling (waiting for you)', '1 quiet · 1 idle']);

    // Two calls: the slot holds the oldest, the list has both as rows, and the badge counts both.
    const two = machine([session('asks-you', { activity: 'waiting' }), session('asks-too', { activity: 'waiting' })]);
    const [oldest, other] = two.repos[0]!.sessions as [SessionView, SessionView];
    two.needsYou = weigh([waiting(oldest, false), waiting(other, false)] as unknown as Need[]);
    app.demo.useState(two);
    await inbox.reopen();
    await inbox.assertRailLink('Inbox, 2 need you');
    await inbox.assertToDecide('asks-you', [oldest.sessionId, other.sessionId], null);
  });

  demoTest('tells of a finished review only when it rejects something, quietly under For your information, and keeps every review in the archive of Agent notes, reached from the details of its task', async ({ app }) => {
    const inbox = inboxActions(app);
    // The demo's council review (changes required, one MUST) is unread; the other review passed and is read.
    await inbox.open();
    const notice = app.page.locator('#notices-list .need[data-kind="review-rejected"]');
    await expect(notice).toHaveCount(1);
    await expect(notice).toContainText('A finished review rejects something');
    await expect(notice).toContainText('branch fix/idempotency-keys of payments-api: Changes required, 1 MUST');
    // A notice, not a blocker: quieter, with no warn lamp, not in Needs you.
    await expect(notice).toHaveAttribute('data-tone', 'info');
    // The only card besides the quiet guardrail line: the state's need for the new findings is in Agent notes, not a card here.
    await expect(app.page.locator('#notices-list .need:not([data-kind="guardrails"])')).toHaveCount(1);
    await expect(app.page.getByRole('region', { name: 'For your information', exact: true }).locator('#notices-list .need:not([data-kind="guardrails"])')).toHaveCount(1);
    await expect(notice.locator('.lamp[data-activity="warn"]')).toHaveCount(0);
    await expect(app.page.locator('#needs-list .need[data-kind="review-rejected"]')).toHaveCount(0);
    // Open on the notice shows that review in the archive of Agent notes.
    const open = notice.getByRole('button', { name: 'Open', exact: true });
    await expect(open).toBeVisible();
    await open.click();
    await expect(app.page.locator('#view-notes')).toBeVisible();
    await expect(app.page.locator('#notes-detail')).toContainText('branch fix/idempotency-keys of payments-api');

    // From its task: the task's details list the review, and the link opens it in the archive of Agent notes.
    await goTo(app, 'Tasks');
    await boardActions(app).openDetail('t5');
    const link = app.page.locator('#task-detail [data-detail="reviews"] [data-review]');
    await expect(link).toHaveText('Changes required (1 must, 2 should)');
    await link.click();
    await expect(app.page.locator('#task-detail')).toBeHidden();
    await expect(app.page.locator('#view-notes')).toBeVisible();
    await expect(app.page.locator('#notes-detail')).toContainText('branch fix/idempotency-keys of payments-api');

    // Marked as read, it is no longer told of.
    await app.page.locator('#notes-detail').getByRole('button', { name: 'Mark as read', exact: true }).click();
    await pollNow(app);
    await goTo(app, 'Inbox');
    await expect(notice).toHaveCount(0);
    // Only the demo's guardrail line is left.
    await expect(app.page.locator('#notices-list .need:not([data-kind="guardrails"])')).toHaveCount(0);
  });
});

// ---------------------------------------------------------------------------------------------------------
// Calls for you, the reply and Continue (was page.test.ts, 21 tests). Drawing runs on the demo build. A reply
// (sessions.send types into a real `claude attach` terminal) and Continue (limits.continue types into a session)
// are recorded by the demo and the request is what the page sends: each needs Claude Code itself, which the
// real-server harness fakes only as far as `agents`, `stop` and `rm`.
// ---------------------------------------------------------------------------------------------------------

demoTest.describe('Calls for you, each kind a person must act on', () => {
  const ORCHESTRATOR_SAVED = '~/.config/bulbboard/tabs.corrupt-2026-11-11T10-01-00-000Z.json';

  demoTest('says what each call is, what to do and which buttons it has: macOS blocked a folder (never Full Disk Access), tabs restored or lost, Claude Code too old, background sessions off, the first cleanup and what it kept', async ({ app }) => {
    // Six calls in one journey, each drawn and checked in turn: six short tests' time, as on a busy Mac one call took over 5 s.
    demoTest.setTimeout(demoTest.info().timeout * 4);
    const inbox = inboxActions(app);
    const base = onlyTheOrchestrator();
    const folder = `${base.home}/Documents/ada-labs`;
    const setAside = `${base.home}/.config/bulbboard/tabs.corrupt-2026-11-11T10-01-00-000Z.json`;
    const reason = 'The worktree has uncommitted changes. Deleting it would lose them. Nothing was deleted.';
    const rows: Array<{ what: string; needs: Need[]; says: Array<string | RegExp>; never?: Array<string | RegExp>; buttons: string[]; steps?: Array<string | RegExp> }> = [
      {
        what: 'a folder macOS blocked',
        needs: [{
          kind: 'folder-access', folders: [folder], version: '2.1.322',
          sessions: [
            { name: 'ada-labs-b7', id: 'd0a1b2c3', cwd: folder, refusedStart: true, running: true, detail: 'exit 1 before init: Error: EPERM: operation not permitted, uv_cwd' },
            { name: 'pixel-worker', id: '3b9d2f10', cwd: `${base.home}/Documents/pixel`, refusedStart: false, running: true, detail: 'ls: .: Operation not permitted' },
          ],
          probe: { version: '2.1.322', folder, at: Date.now(), ok: false, detail: 'It ended while starting.' },
        }],
        says: [/macOS blocked Claude Code from ~\/Documents/, /usually follows a Claude Code update \(now 2\.1\.322\)/, /ada-labs-b7: could not start in the background, so it still runs in its terminal: exit 1 before init: Error: EPERM/, /pixel-worker: stopped on: ls: \.: Operation not permitted/, /A test session after the update could not start in ~\/Documents\/ada-labs\./, /Bulbboard never suggests Full Disk Access: .*every Node script/],
        buttons: ['Files and Folders', 'Try again'],
        steps: [/^Open /, 'Find claude and switch Documents off, then on again.', /outside Documents, Desktop, Downloads and iCloud Drive, for example in ~\/Developer/, /./], // four steps, in order; none advises Full Disk Access
      },
      { what: 'tabs restored from an older copy', needs: [{ kind: 'tabs-unreadable', savedAt: Date.parse('2026-11-11T09:01:00.000Z'), setAside }], says: [/Tabs restored from the copy saved \S.*?\d:\d\d\b/, ORCHESTRATOR_SAVED], buttons: ['Got it'] },
      { what: 'tabs lost', needs: [{ kind: 'tabs-unreadable', savedAt: null, setAside }], says: [/Tabs from before the restart are lost/, /no readable copy/, ORCHESTRATOR_SAVED], never: [/Tabs restored/], buttons: ['Got it'] },
      { what: 'Claude Code older than the minimum', needs: [{ kind: 'claude-old', version: '2.1.300', minimum: '2.1.314' }], says: [/Claude Code 2\.1\.300 is older than 2\.1\.314/, /keeps running/, /claude update/], never: [/changed something Bulbboard reads/], buttons: [] },
      {
        what: 'background sessions turned off',
        needs: [{ kind: 'agent-view-off', detail: 'disableAgentView is true in ~/.claude/settings.json. Bulbboard lists, starts and wakes sessions only through them. Remove that setting to turn them on again; Bulbboard notices by itself.' }],
        says: [/Background sessions are turned off in Claude Code/, /disableAgentView is true in ~\/\.claude\/settings\.json/, /session list stays empty/],
        buttons: [],
      },
      {
        what: 'the first cleanup, and a session it kept',
        needs: [{ kind: 'cleanup', count: 38, afterDays: 3, keepPerRepo: 10, maxPerRun: 20 }, { kind: 'cleanup-kept', sessions: [{ id: 'f79205e2', name: 'checkout-copy', reason }] }],
        says: [
          /Remove 38 stopped sessions nobody needs\?/,
          // The rate is what the OK agrees to: a run takes only so many.
          /Removed by themselves, up to 20 an hour: stopped sessions with no activity for more than 3 days, or not among the 10 most recently active in their repo\./,
          // What stays and what does not is a promise.
          /Conversations and unsaved work stay; files are kept only within the archive limits\./,
          /1 stopped session kept by the cleanup/,
        ],
        buttons: ['Remove them', 'Settings'],
      },
    ];
    let first = true;
    for (const { what, needs, says, never, buttons, steps } of rows) {
      app.demo.useState(onlyTheOrchestrator({}, needs));
      await (first ? inbox.open() : inbox.reopen());
      first = false;
      await inbox.assertNeedsSay(says, never ?? []);
      await inbox.assertNeedsButtons(buttons);
      if (steps) {
        await inbox.assertNeedSteps(steps);
        await inbox.assertNeedsSay([], [/Full Disk Access(?!: )/]);
        await inbox.assertNoKey('full-disk'); // no control asks for the Full Disk Access pane: given to node, it covers every Node script on the Mac
      }
      expect(what).toBeTruthy();
    }
    // The last row was the cleanup: the session it kept is one line with a count, quieter under For your information, and
    // why removing it would lose work is behind that line until it is opened.
    await expect(app.page.locator('#needs-list .need[data-kind="cleanup-kept"]')).toHaveCount(0);
    await inbox.assertNeedsSay([], [`checkout-copy: ${reason}`]);
    await app.page.locator('#notices-list .need[data-kind="cleanup-kept"] summary').click();
    await inbox.assertNeedsSay([`checkout-copy: ${reason}`]);

    // With one whose commits the default branch holds, the line does not say removing would lose work.
    const merged = { id: 'dddd4444', name: 'site-build', reason: 'Every commit is on main.', onBranch: 'main' };
    app.demo.useState(onlyTheOrchestrator({}, [{ kind: 'cleanup-kept', sessions: [merged] }]));
    await inbox.reopen();
    await expect(app.page.locator('#notices-list .need[data-kind="cleanup-kept"] summary')).toHaveText('Why they were kept');

    // With one more that would lose work, the closed line warns again.
    const lossy = { id: 'eeee5555', name: 'docs-trial', reason: 'Uncommitted changes.' };
    app.demo.useState(onlyTheOrchestrator({}, [{ kind: 'cleanup-kept', sessions: [merged, lossy] }]));
    await inbox.reopen();
    await expect(app.page.locator('#notices-list .need[data-kind="cleanup-kept"] summary')).toHaveText('Why removing would lose work');

    // Deleting from the archive is asked by itself, with how much would go, and only its own button gives the OK.
    app.demo.useState(onlyTheOrchestrator({}, [{ kind: 'archive-prune', folders: 3, bytes: 1.5 * 1024 ** 3 }]));
    await inbox.reopen();
    await inbox.assertNeedsSay([/Delete 3 old archive folders \(1\.5 GB\)\?/, /Over the archive limits in Settings\. Deleted files cannot be restored; from then on this happens by itself\./]);
    await inbox.assertNeedsButtons(['Delete them', 'Settings']);
    await inbox.pressNeed('Delete them');
    // The press carries what the card showed: the OK counts for at most that.
    await expect.poll(() => sentActions(app)).toEqual([{ action: 'cleanup.confirmArchive', body: { folders: 3, bytes: 1.5 * 1024 ** 3 } }]);
  });

  demoTest('offers a reply to a session that asked a question in its reply and sends it, not to one with a dialog open, and sends nothing while the answer is empty', async ({ app }) => {
    const inbox = inboxActions(app);
    const asks = { kind: 'waiting', sessionId: 'aaaa1111-0000-4000-8000-000000000000', id: 'aaaa1111', name: 'terminals-fix', where: 'bulbboard', fresh: false, asked: true } as const;
    const holds = { kind: 'waiting', sessionId: 'bbbb2222-0000-4000-8000-000000000000', id: 'bbbb2222', name: 'payments-idempotency', where: 'payments-api', fresh: false, asked: false } as const;
    // The oldest call is in the call slot and the first row of the Inbox; the others follow, each answered in the panel beside the list.
    const oldest = { kind: 'waiting', sessionId: 'cccc3333-0000-4000-8000-000000000000', id: 'cccc3333', name: 'storefront-checkout', where: 'storefront', fresh: false, asked: false } as const;
    app.demo.useState(onlyTheOrchestrator({}, [oldest, holds, asks]));
    await inbox.open();
    await inbox.selectQueue('payments-idempotency');
    await inbox.assertQueueDetail(/payments-idempotency is waiting for you/, { reply: false, terminal: false }); // text typed into a dialog would answer it

    app.demo.useState(onlyTheOrchestrator({}, [oldest, asks, holds]));
    await inbox.reopen();
    await inbox.selectQueue('terminals-fix');
    await inbox.assertQueueDetail(/terminals-fix asked you a question/, { reply: true, terminal: true }); // it can still be answered in its terminal
    await inbox.pressReply();
    expect(await sentActions(app), 'an empty answer is not sent').toEqual([]);
    await inbox.sendReply('terminals-fix', 'Keep the values; push the branch and open a PR.');
    await inbox.pressReply();
    await expect.poll(() => sentActions(app)).toEqual([{ action: 'sessions.send', body: { id: 'aaaa1111', text: 'Keep the values; push the branch and open a PR.' } }]);

    // A question the orchestrator passed on (ask-person) is shown with the call, in the detail too.
    app.demo.useState(onlyTheOrchestrator({}, [oldest, { ...asks, question: 'Push the tokens branch?' }, holds]));
    await inbox.reopen();
    await inbox.selectQueue('terminals-fix');
    await inbox.assertQueueDetail(/terminals-fix asked you a question/, { reply: true, terminal: true });
    await expect(app.page.locator('article.detail', { hasText: 'terminals-fix' })).toContainText('The orchestrator asks: Push the tokens branch?');
  });

  // 2026-11-24: workers stood on Claude Code's startup dialog (a repo's .mcp.json to approve) while Bulbboard
  // called them stopped. The server now sends such a call with `needs` (test/asked-in-text.test.ts); the page says what it is.
  demoTest('says a session stuck on a startup dialog is, with Claude Code\'s reason and how to reach its terminal, in the Inbox and in the Now strip, and offers no reply', async ({ app }) => {
    const inbox = inboxActions(app);
    const stuck = { kind: 'waiting', sessionId: 'a4b8c2d6-1f3e-4a57-8b90-c2d4e6f80a1b', id: 'a4b8c2d6', name: 'mobile-app-mcp', where: 'mobile-app', fresh: false, asked: false, needs: 'open this session to continue setup' } as const;
    // As the oldest call it is in the call slot, on every view.
    app.demo.useState(onlyTheOrchestrator({}, [stuck]));
    await inbox.open();
    await inbox.assertNowCall('mobile-app-mcp is stuck on a startup dialog', 'open this session to continue setup · mobile-app');
    // Behind an older call it is listed in the Inbox, with the reason and the way to its terminal.
    const older = { kind: 'waiting', sessionId: 'cccc3333-0000-4000-8000-000000000000', id: 'cccc3333', name: 'storefront-checkout', where: 'storefront', fresh: false, asked: false } as const;
    app.demo.useState(onlyTheOrchestrator({}, [older, stuck]));
    await inbox.reopen();
    await inbox.assertQueueLine('mobile-app-mcp is stuck on a startup dialog');
    await inbox.selectQueue('mobile-app-mcp');
    await inbox.assertQueueDetail(/mobile-app-mcp is stuck on a startup dialog/, { reply: false, terminal: true }); // only a person answers that screen
    await inbox.assertQueueDetail(/Claude Code says: open this session to continue setup\. Answer it in its terminal here, or run claude attach a4b8c2d6 in one\./, { reply: false, terminal: true });
  });

  demoTest('says what stopped and when its limit reset for a session to continue after a reset long ago, and Continue sends limits.continue for that session', async ({ app }) => {
    const inbox = inboxActions(app);
    app.demo.useState(onlyTheOrchestrator({}, [{ kind: 'limit-continue', id: 'c4d5e6f7', sessionId: 'c4d5e6f7-0000-4000-8000-000000000000', name: 'Orchestrator', window: 'fiveHour', resetsAt: Date.now() - 20 * HOUR }]));
    await inbox.open();
    await inbox.assertNeedsSay([/Orchestrator stopped at the plan limit/, /The 5-hour limit reset .+, more than 12 hours ago, so Bulbboard did not type "continue" by itself\./]);
    await inbox.pressNeed('Continue');
    await expect.poll(() => sentActions(app)).toEqual([{ action: 'limits.continue', body: { id: 'c4d5e6f7' } }]);
  });
});
