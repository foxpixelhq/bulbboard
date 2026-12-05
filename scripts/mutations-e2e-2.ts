import { forModule, type Mutation } from './mutation-types.ts';

// The rows that break each assertion of the specs of batch 2 of the page tests' move to Playwright
// (test/e2e/INVENTORY.md): every row changes the product code one assertion checks, and names the one spec that
// must notice it (node scripts/mutation-check.ts --test test/e2e/<spec>.spec.ts). The rows of batch 1 are in
// mutations-e2e-1.ts, the pilot's in mutations-page.ts, the exchange lamp's in mutations-exchange.ts. A spec is moved
// only when every row listed for it is killed by it.
const TOUR = ['test/e2e/tour.spec.ts'];
const PALETTE = ['test/e2e/palette.spec.ts'];
const RAIL = ['test/e2e/rail.spec.ts'];
const NOW = ['test/e2e/now.spec.ts'];
const REPOS = ['test/e2e/repos.spec.ts'];
const INBOX = ['test/e2e/inbox.spec.ts'];
const NOTES = ['test/e2e/notes.spec.ts'];
const ACTIVITY = ['test/e2e/activity.spec.ts'];
const DEMO = ['test/build-demo-shots.test.ts'];
const LOAD = ['test/e2e/demo-load.spec.ts'];
const MOTION = ['test/e2e/motion.spec.ts'];

export const E2E_BATCH_2: Mutation[] = [
  // ---- tour.spec.ts: the guided tour ---------------------------------------------------------------------
  ...forModule('public/tour.js', TOUR, [
    ['tour-right', 'the right arrow steps two at a time', "if (event.key === 'ArrowRight') move(1);", "if (event.key === 'ArrowRight') move(2);"],
    ['tour-left', 'the left arrow steps on, not back', "else if (event.key === 'ArrowLeft') move(-1);", "else if (event.key === 'ArrowLeft') move(1);"],
    ['tour-first-back', 'back on the first step ends the tour', 'if (at < 0) return;', 'if (at < 0) return closeTour();'],
    ['tour-trap', 'Tab at the last button of the card leaves it', 'else if (!event.shiftKey && active === last) first.focus();', 'else if (false) first.focus();'],
    ['tour-done', 'the last step says Next, not Done', "last ? 'Done' : 'Next'", "'Next'"],
    ['tour-back-first', 'Back is on at the first step', 'disabled: at === 0,', 'disabled: false,'],
    ['tour-link', 'the link of the last step goes nowhere', "h('a', { class: 'doc-link', href: FEATURES_URL, target: '_blank', rel: 'noreferrer' }", "h('a', { class: 'doc-link', href: '#', target: '_blank', rel: 'noreferrer' }"],
    ['tour-empty-tasks', 'an empty task board does not say what fills in', 'To do, In progress and Done fill in as work starts.', 'Tasks fill in as work starts.'],
    ['tour-roadmap-target', 'the Roadmap step points at a part that is not on the page', "target: '#idea-board',", "target: '#no-such-part',"],
    ['tour-notes-target', 'the Agent notes step points at a part that is not on the page', "target: '.notes',", "target: '.no-such-part',"],
    ['tour-health-target', 'the Health step points at a part that is not on the page', "target: '#view-health .view-head',", "target: '#view-health .no-such-part',"],
    ['tour-notes-view', 'the Agent notes step stays in the Inbox', "view: 'notes',", "view: 'inbox',"],
    ['tour-roadmap-silent', 'the Roadmap step says nothing', "text: () => 'Feature and business ideas for later, apart from Tasks, on the same tiles, details and drag; drag one onto the Plan to make it a task. Both boards have a repo filter.',", "text: () => '',"],
    ['tour-text-long', 'a step says three sentences, not two', 'For your information, quieter, is what nothing waits on.', 'For your information, quieter, is what nothing waits on. It never counts in the Inbox. It never calls you.'],
    ['tour-roadmap-claims-empty', 'the Roadmap step says it is empty while it has ideas', "(s.ideas?.items?.length ?? 0) > 0 ? null : 'There are no ideas yet.", "(s.ideas?.items?.length ?? 0) < 0 ? null : 'There are no ideas yet."],
    ['tour-notes-claims-empty', 'the Agent notes step says it is empty while it has notes', "(s.reviews?.items?.length ?? 0) > 0 ? null : 'There are no notes yet.", "(s.reviews?.items?.length ?? 0) < 0 ? null : 'There are no notes yet."],
    ['tour-decisions-wording', 'the Decisions step says a decision from your own words waits for Confirm', 'one written down from your own typed words is in force at once;', 'one written down from your own typed words waits for Confirm;'],
    ['tour-roadmap-empty', 'an empty Roadmap does not say what fills it', 'There are no ideas yet. New idea adds one, and the orchestrator writes down the ones you voice for later.', 'Nothing.'],
    ['tour-notes-empty', 'empty Agent notes do not say what fills them', 'There are no notes yet. They list here as agents park findings, write guardrails and ask for reviews.', 'Nothing.'],
    ['tour-notes-no-empty', 'Agent notes never say they are empty, with nothing in them', "empty: (s) => ((s.findings?.items?.length ?? 0) + (s.guardrails?.items?.length ?? 0) + (s.reviews?.items?.length ?? 0) > 0 ? null : ", "empty: (s) => ((s.findings?.items?.length ?? 0) + (s.guardrails?.items?.length ?? 0) + (s.reviews?.items?.length ?? 0) >= 0 ? null : "],
    ['tour-seen-told','a tour that ended is not told to the page', '  void deps.closed();\n', ''],
    ['tour-back-to-start', 'a tour that ended leaves the page in the section it went to', '  if (deps.view() !== startView) deps.showView(startView);\n', ''],
  ]),
  ...forModule('src/demo.ts', ['test/demo.test.ts'], [
    ['demo-roadmap-empty', 'the demo has no ideas, so its Roadmap is empty', '    tasks,\n    ideas,\n', '    tasks,\n'],
    ['demo-roadmap-unplanned', 'the demo has no idea in the Plan', "'next-up', { plannedAt: now - DAY, taskId:", "'next-up', { plannedAt: null, taskId:"],
    ['demo-roadmap-no-task', 'the demo idea in the Plan points at a task that does not exist', "taskId: '", "taskId: 'no-such-task-"],
    ['demo-roadmap-repo', 'a demo idea names a repo the demo does not have', "'next-up', { repo: taskRepo('infra') }", "'next-up', { repo: taskRepo('no-such-repo') }"],
    ['demo-roadmap-column', 'a demo idea is in the wrong column', "'Light theme for the Mac app', 'later'", "'Light theme for the Mac app', 'ideas'"],
  ]),
  ...forModule('public/app.js', TOUR, [
    ['tour-told-once', 'a tour seen on the server is told again', "if (ui.state?.guide.tour !== 'seen') {\n      const { ok } = await sendAction('guide.tour', {});", "if (true) {\n      const { ok } = await sendAction('guide.tour', {});"],
    ['tour-due-start', 'a tour that is due does not start by itself', "if (state.guide.tour === 'due' && state.guide.status !== null && ui.view !== 'setup') startTourOnce(true);", 'if (false) startTourOnce(true);'],
    ['tour-after-settings-guide', 'the setup guide run again from Settings offers the tour', "startTourOnce(result.tour === 'due');", 'startTourOnce(true);'],
    ['tour-once-per-load', 'a tour closed starts again on the next poll that says due', 'if (!due || ui.tourStarted) return;', 'if (!due) return;'],
  ]),
  ...forModule('public/styles.css', TOUR, [
    ['tour-ring-moves', 'the ring jumps from part to part', 'transition: top 0.18s ease, left 0.18s ease, width 0.18s ease, height 0.18s ease;', 'transition: none;'],
    ['tour-ring-reduced', 'the ring moves under reduced motion too', '@media (prefers-reduced-motion: no-preference) {\n  .tour-spot {', '@media all {\n  .tour-spot {'],
  ]),

  // ---- palette.spec.ts: the ⌘K palette ----------------------------------------------------------------
  ...forModule('public/palette.js', PALETTE, [
    ['palette-down-wraps', 'ArrowDown stops at the last line instead of going round', 'return at < 0 ? 0 : (at + 1) % count;', 'return at < 0 ? 0 : Math.min(at + 1, count - 1);'],
    ['palette-up-wraps', 'ArrowUp stops at the first line instead of going round', 'return at <= 0 ? count - 1 : at - 1;', 'return at <= 0 ? 0 : at - 1;'],
    ['palette-end', 'End goes to the first line', "case 'End':\n      return count - 1;", "case 'End':\n      return 0;"],
    ['palette-home', 'Home goes to the last line', "case 'Home':\n      return 0;", "case 'Home':\n      return count - 1;"],
  ]),
  ...forModule('public/app.js', PALETTE, [
    ['palette-confirm-said', 'the first Enter on Stop does not say what a second one does', "h('span', { class: 'palette-hint' }, confirming ? item.confirm : (item.hint ?? '')),", "h('span', { class: 'palette-hint' }, item.hint ?? ''),"],
    ['palette-label-text', 'a hit of the palette is drawn without its marked letters', "highlightParts(item.label, ranges).map((p) => (p.mark ? h('mark', {}, p.text) : p.text))", 'item.label'],
  ]),

  // ---- rail.spec.ts: the navigation by width and the dock ---------------------------------------------
  ...forModule('public/app.js', RAIL, [
    ['dock-min', 'the dock can be dragged narrower than 380 px', 'const DOCK_MIN = 380;', 'const DOCK_MIN = 200;'],
    ['dock-fold-key', '⌘J does not fold the terminals', '    setDockFolded(dockOpen());\n', '    setDockFolded(false);\n'],
    ['dock-full', 'a dock dragged wide never hides the middle panel', 'ui.dock.full = wish > open;', 'ui.dock.full = false;'],
    ['dock-save', 'the dock’s width and fold are not kept for the next load', 'localStorage.setItem(DOCK_KEY, JSON.stringify(ui.dock));', 'void 0;'],
    ['dock-handle-value', 'the dock’s handle says no width', "handle.setAttribute('aria-valuenow', String(shown));", "handle.setAttribute('aria-valuenow', '0');"],
    ['dock-middle-phone', 'a phone hides its middle panel under a wide dock', 'return ui.dock.full && !phone() && dockOpen();', 'return ui.dock.full && dockOpen();'],
    ['dock-named-folded', 'a folded dock is not named as folded', "$('dock').setAttribute('aria-label', shell.dataset.dock === 'open' ? 'Terminals' : 'Terminals, folded');", "$('dock').setAttribute('aria-label', 'Terminals');"],
  ]),

  // ---- now.spec.ts: the orchestrator's line ----------------------------------------------------------
  ...forModule('public/app.js', NOW, [
    ['orch-api-error', 'an orchestrator stopped on an API error says what any stopped session says', "if (orch.live && orch.activity === 'interrupted') return 'API error';", "if (false) return 'API error';"],
    ['orch-limit-reset', 'a plan limit that lifts says when, with no time', 'return reset ? `At the plan limit, resets ${reset.short}` : \'Plan limit has reset, ready to continue\';', "return 'Plan limit has reset, ready to continue';"],
    ['orch-ended-at-limit', 'a turn that ended at a full window that has reset says nothing of the reset', "'Done at the plan limit, which has reset'", "'Done at the plan limit'"],
    ['orch-not-started', 'an orchestrator that was not started says it stopped', "if (!orch) return 'Not started';", "if (!orch) return 'Stopped';"],
  ]),

  // ---- repos.spec.ts: the sessions of a repo and a repo's lamp ----------------------------------------
  ...forModule('public/app.js', REPOS, [
    ['background-note', 'an idle session does not say what still runs in the background', 'Its turn is done; still running in the background: ${session.inBackground}.', 'Its turn is done.'],
    ['where-label', 'the line of where a worker stopped has no label for a screen reader', "h('span', { class: 'visually-hidden' }, 'Where it stopped: ')", "h('span', { class: 'visually-hidden' }, '')"],
    ['takeover-note', 'a session with no reply yet says it can be taken over once idle', "session.context ? 'Take over once idle' : 'Take over after its first reply'", "session.context ? 'Take over after its first reply' : 'Take over once idle'"],
    ['remove-ask', 'Remove does not say a working session is stopped in the middle of its work', "${working ? ' in the middle of its work' : ''}", "${''}"],
    ['takeover-ask', 'Take over does not say what it ends', "'Ends claude in its terminal and continues the same conversation here, in the background.'", "'Continues the conversation here.'"],
  ]),
  ...forModule('public/dom.js', NOW, [
    ['word-api-error', 'a stop on an API error is not worded as one', "interrupted: { look: 'quiet', word: 'API error', label: 'Stopped on an API error' },", "interrupted: { look: 'quiet', word: 'stopped', label: 'Stopped on an API error' },"],
  ]),
  ...forModule('public/dom.js', REPOS, [
    ['word-calling', 'a session that waits for you is called waiting, not calling', "waiting: { look: 'waiting', word: 'calling', label: 'Calling (waiting for you)' },", "waiting: { look: 'waiting', word: 'waiting', label: 'Calling (waiting for you)' },"],
    ['word-on-hold', 'a repo whose session waits on others is not said to be on hold', "others: { look: 'quiet', word: 'on hold', label: 'Waiting on others' },", "others: { look: 'quiet', word: 'idle', label: 'Waiting on others' },"],
    ['word-no-session', 'a repo with no session does not say so', "off: { look: 'quiet', word: 'no session', label: 'No session' },", "off: { look: 'quiet', word: 'none', label: 'No session' },"],
  ]),

  ...forModule('src/actions/repos.ts', REPOS, [
    ['hide-saves', 'Hide answers ok and keeps nothing', 'const hidden = await hiddenRepos.hide(found.repo.path);', "const hidden = { ok: true } as const;"],
    ['show-saves', 'Show answers ok and keeps the repo hidden', "if (!(await hiddenRepos.show(String(body.repo ?? '')))) return refuse('not-found', 'That repo is not hidden.');", "if (false) return refuse('not-found', 'That repo is not hidden.');"],
    ['show-always-refused', 'Show says that the repo is not hidden, even when it was', 'if (!(await hiddenRepos.show(String(body.repo ?? \'\')))) return refuse', 'if (!(await hiddenRepos.show(String(body.repo ?? \'\')) && false)) return refuse'],
  ]),

  // ---- inbox.spec.ts: Calls for you, reply, Continue, reviews, findings -----------------------------
  ...forModule('public/app.js', INBOX, [
    ['need-cleanup-title', 'the first cleanup asks about something else', "title = `Remove ${plural(need.count, 'stopped session')} nobody needs?`;", "title = `Remove ${plural(need.count, 'stopped session')}?`;"],
    ['need-kept-open', 'the reasons the cleanup kept sessions are not behind the one line', "{ class: 'need-why' },", "{ class: 'need-why', open: true },"],
    ['notice-lamp', 'a notice has a warn lamp', "tone === 'info' ? 'idle' : 'warn'", "'warn'"],
    ['notice-tone', 'a notice is drawn like a blocker', "need.weight === 'informational' ? 'info' : parts.tone", 'parts.tone'],
    ['notice-review-open', 'the notice of a rejected review opens nothing', "action = button('Open', () => showReview(need.newest.id), { key });", 'action = null;'],
    ['need-limit-continue', 'a session to continue after a limit does not say what stopped', 'title = `${need.name} stopped at the plan limit`;', 'title = `${need.name} stopped`;'],
    ['need-reply-name', 'the reply field is not named for its session', 'aria-label\': `Your answer to ${need.name}`,', "aria-label': 'Your answer',"],
    ['need-no-full-disk', 'a blocked folder no longer says why Full Disk Access is not the way', 'Bulbboard never suggests Full Disk Access: it lets a program read every file on this Mac, and given to node it covers every Node script you run, not just this folder.', 'Bulbboard suggests a permission.'],
  ]),
  // ---- notes.spec.ts: the findings and reviews of Agent notes ----
  ...forModule('public/app.js', NOTES, [
    ['findings-read', 'a finding’s evidence is read for another file', "body: JSON.stringify({ file: f.file }) })", "body: JSON.stringify({ file: '' }) })"],
    ['reviews-seen-one', 'Mark as read marks another review', "button('Mark as read', () => act('reviews.seen', { id: r.id }, key)", "button('Mark as read', () => act('reviews.seen', { id: '' }, key)"],
    ['reviews-challenge', 'a council’s challenge round is not shown', 'challengeText(r.result) ? h(\'p\', { class: \'quiet\' }, challengeText(r.result)) : null,', 'null,'],
    ['reviews-challenge-words', 'the challenge round does not count what it did', '`Challenge round: ${all.length} challenged, ${by.map(([o, n]) => `${n} ${o}`).join(\', \')}.`', '`Challenge round: ${all.length} challenged.`'],
  ]),

  ...forModule('src/actions/reviews.ts', [...NOTES, 'test/reviews-seen-all.test.ts'], [
    ['seen-undo-keeps', 'Undo leaves the reviews marked as read', 'for (const f of chosen) await writeRecord(paths.reviews, { ...f.record, seenAt: unread ? null : now });', 'for (const f of chosen) await writeRecord(paths.reviews, { ...f.record, seenAt: now });'],
    ['seen-no-undo', 'Mark all as read hands back no Undo', "const undo: Undo | null = !unread && ids.length > 0 ? { action: 'reviews.seen', body: { ids, seen: false } } : null;", 'const undo: Undo | null = null;'],
    ['seen-one-unsaved', 'Mark as read answers ok and writes nothing', 'await writeRecord(paths.reviews, { ...file.record, seenAt: unread ? null : Date.now() });', 'void 0;'],
    ['seen-one-other', 'Mark as read marks another review than the one named', 'const file = files.find((f) => f.record.id === body.id);', 'const file = files[0];'],
    ['seen-other-ids', 'a list marks reviews that were not named', 'if (!wanted.has(f.record.id)) return false;', 'if (false) return false;'],
  ]),

  // ---- activity.spec.ts: the usage card, the queue, the chart ---------------------------------------
  ...forModule('public/app.js', ACTIVITY, [
    ['usage-no-window', 'between windows the 5h meter says nothing of why it is empty', "h('span', { class: 'visually-hidden' }, 'no window open')", "h('span', { class: 'visually-hidden' }, '')"],
    ['usage-paused-line', 'while new work is paused the usage card says nothing', "pause.paused ? h('small', {}, 'New work is paused: sessions cannot start or message sessions.') : null,", 'null,'],
    ['usage-resume', 'while new work is paused there is no Resume anyway', "pause.paused ? button('Resume anyway', () => act('limits.resume', {}, 'usage-resume'), { key: 'usage-resume', quiet: false }) : null,", 'null,'],
    ['queue-heading', 'the start queue does not count what waits', "queue.length ? h('h4', {}, `Waiting to start (${queue.length})`) : null,", "queue.length ? h('h4', {}, 'Waiting to start') : null,"],
    ['lede-of-zeros', 'Activity counts nothing over its empty view', "$('activity-lede').hidden = workers.length === 0 && !fleet.liveBackground && noTokensYet(ui.state.tokens);", "$('activity-lede').hidden = false;"],
    ['tokens-families', 'Fable falls into other in the tokens chart', "const MODEL_FAMILIES = ['opus', 'sonnet', 'haiku', 'fable', 'other'];", "const MODEL_FAMILIES = ['opus', 'sonnet', 'haiku', 'other'];"],
  ]),

  // ---- motion.spec.ts: what moves, and when it stops -----------------------------------------------------
  ...forModule('public/calm.js', MOTION, [
    ['calm-hidden', 'a hidden page does not stop its decorations', "if (document.hidden) root.dataset.calm = 'hidden';", "if (false) root.dataset.calm = 'hidden';"],
    ['calm-focus', 'a window focused again stays calm', "window.addEventListener('focus', update);", 'void 0;'],
    ['calm-shown', 'a page shown again does not tell the page, which does not ask for the state at once', 'if (!document.hidden) onShown?.();', 'void 0;'],
  ]),
  ...forModule('public/styles.css', MOTION, [
    ['motion-calm', 'the lamps keep pulsing on a page nobody looks at', ':root[data-calm] .lamp,\n:root[data-calm] .lamp::before,\n:root[data-calm] .lamp::after {\n  animation: none !important;\n}\n\n:root[data-calm] *,\n:root[data-calm] *::before,\n:root[data-calm] *::after {\n  animation-play-state: paused !important;\n}', '/* the mutation removes the calm rules */'],
    ['motion-reduced', 'a lamp calling keeps pulsing under reduced motion', '@media (prefers-reduced-motion: reduce) {\n  .lamp,\n  .lamp::before,\n  .lamp::after {\n    animation: none !important;', '@media (prefers-reduced-motion: reduce) {\n  .lamp,\n  .lamp::before,\n  .lamp::after {\n    animation: none;'],
    ['motion-call-pulse', 'a lamp calling is not given its pulse', '  box-shadow: var(--glow);\n  animation: var(--lamp-call-pulse);', '  box-shadow: var(--glow);'],
  ]),
  ...forModule('public/app.js', MOTION, [
    ['poll-hidden', 'a hidden page asks the server as often as a shown one', 'document.hidden ? HIDDEN_POLL_MS : POLL_MS', 'POLL_MS'],
  ]),

  // ---- demo-load: the demo page's head and its start (the e2e demo-load.spec.ts checks the load; these are node) ----
  ...forModule('scripts/build-demo.ts', [...DEMO, ...LOAD], [
    ['demo-description', 'the demo page has no description for a search result', '<meta name="description" content="${DESCRIPTION}" />', '<meta name="description" content="" />'],
    ['demo-modules', 'the demo’s own script is left out of the modules the page asks for', "const modules = [...(await modulesOf(dir, 'app.js')), 'demo.js'];", "const modules = [...(await modulesOf(dir, 'app.js'))];"],
    ['demo-start-late', 'a tab that never paints starts the page ten times later', 'setTimeout(start, 1500);', 'setTimeout(start, 15000);'],
    ['demo-first-paint', 'the page waits for another paint than the first contentful one', "list.getEntriesByName('first-contentful-paint').length", "list.getEntriesByName('largest-contentful-paint').length"],
    ['demo-first-frame', 'what is under the loading screen is not kept from painting', "html[data-demo] .status-screen[open][data-kind='starting'] ~ * { visibility: hidden; }", "html[data-demo] .status-screen[open][data-kind='starting'] ~ * { visibility: visible; }"],
  ]),
];
