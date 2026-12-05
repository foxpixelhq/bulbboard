import { forModule, type Mutation } from './mutation-types.ts';

// The rows that break each assertion of the specs of batch 3 of the page tests' move to Playwright
// (test/e2e/INVENTORY.md): every row changes the product code one assertion checks, and names the one spec that
// must notice it (node scripts/mutation-check.ts --test test/e2e/<spec>.spec.ts). The rows of the old page tests
// that now name a batch-3 spec stay where they were (mutations-decisions.ts, mutations-inbox.ts, mutations-page.ts,
// mutations-more.ts). Ids end in b3-… so `--only b3-` picks this batch's own.
const REPOS = ['test/e2e/repos.spec.ts'];
const DECISIONS = ['test/e2e/decisions.spec.ts'];
const TASKS = ['test/e2e/tasks.spec.ts'];
const TASKS_SERVER = ['test/tasks-server.test.ts'];
const ROADMAP = ['test/e2e/roadmap.spec.ts'];
const IDEAS_SERVER = ['test/ideas-server.test.ts'];
const AGENTS = ['test/e2e/agents.spec.ts'];
const GUIDE = ['test/e2e/guide.spec.ts'];
const AWAKE = ['test/e2e/awake.spec.ts'];
const SETTINGS = ['test/e2e/settings.spec.ts'];
const UPDATES = ['test/e2e/updates.spec.ts'];

export const E2E_BATCH_3: Mutation[] = [
  // ---- the guardrail form, on the real server ----
  ...forModule('src/actions/guardrails.ts', ['test/e2e/notes.spec.ts'], [
    ['b3-add-unapproved', 'a guardrail added on the page waits for approval', 'approved: caller.fromPage, global:', 'approved: false, global:'],
    ['b3-add-repo-name', 'a repo picked by its path is saved by its path', '          repo = found.name;\n', '          repo = found.path;\n'],
  ]),

  // ---- repos.spec.ts: Restart of a session that outlived a logout, on the real server ----------------------
  ...forModule('src/outlived.ts', REPOS, [
    ['b3-orphan', 'a session whose pty host lost the daemon, from before the login, is not orphaned', "return proc.startedAt < loginAt || oldService ? { why: 'orphaned' } : null;", 'return null;'],
    ['b3-orphan-none', 'no session outlives a logout', 'if (session.pid === null) return null;\n  const proc = procs.get(session.pid);\n  if (!proc || !CLAUDE.test(proc.command)) return null;\n  const host', 'return null;\n  const proc = procs.get(session.pid);\n  if (!proc || !CLAUDE.test(proc.command)) return null;\n  const host'],
    ['b3-ps-args', 'ps lists no parent pid', "export const PS_ARGS = ['-axww', '-o', 'pid=,ppid=,uid=,lstart=,command='];", "export const PS_ARGS = ['-axww', '-o', 'pid=,uid=,lstart=,command='];"],
  ]),
  ...forModule('src/control.ts', REPOS, [
    ['b3-restart-no-stop', 'Restart resumes without stopping the old session', '      const stopped = await this.#stopOutlived(session, label);\n      if (stopped) return stopped;\n', ''],
    ['b3-restart-new-conversation', 'Restart starts a new conversation', "      if (stopped) return stopped;\n      return this.#background(['--bg', '--resume', session.sessionId, ...keepName(session)", "      if (stopped) return stopped;\n      return this.#background(['--bg', ...keepName(session)"],
    ['b3-restart-refused', 'Restart refuses a session that outlived a logout', '    if (!outlived) {\n', '    if (true) {\n'],
  ]),

  // ---- decisions.spec.ts: the actions on the real server -----------------------------------------------
  ...forModule('src/actions/decisions.ts', DECISIONS, [
    ['b3-pin-always', 'Unpin pins the decision again', 'const pinned = body.pinned !== false;', 'const pinned = true;'],
    ['b3-clear-none', 'Clear unpinned clears nothing', 'const done = await decisions.clearUnpinned(body.ids);', 'const done = await decisions.clearUnpinned([]);'],
    ['b3-undo-left-said', 'a partial Undo does not say how many stay retired', "const left = done.left > 0 ? ` ${done.left} stay", "const left = false ? ` ${done.left} stay"],
  ]),

  // ---- tasks.spec.ts: the board on the real server -------------------------------------------------------
  ...forModule('public/app.js', TASKS, [
    ['b3-task-new-first', 'New task adds at the end of To do', 'repo: f.repo || null, next: f.next, ...moduleValues(f.modules) };', 'repo: f.repo || null, ...moduleValues(f.modules) };'],
    ['b3-task-ack-at', 'Acknowledge sends no time of the report', "act('tasks.ack', { id: task.id, at: o.at }, key)", "act('tasks.ack', { id: task.id }, key)"],
    ['b3-task-spec-hash', 'Accept the spec sends no version', "act('tasks.specAccept', { id: task.id, hash: spec.hash }, key)", "act('tasks.specAccept', { id: task.id }, key)"],
    ['b3-task-down-before', 'Down sends the task before the one below', "act('tasks.move', { id: task.id, [up ? 'before' : 'after']: target.id }, key)", "act('tasks.move', { id: task.id, before: target.id }, key)"],
    ['b3-task-edit-note', 'Save drops the note typed in the form', "act('tasks.edit', { id: task.id, title: draft.title, note: draft.note }, key)", "act('tasks.edit', { id: task.id, title: draft.title }, key)"],
    ['b3-report-heading-time', 'a report heading says when it was sent as [object HTMLTimeElement]', "      `Report from ${task.worker ?? `session ${o.sessionId.slice(0, 8)}`} · `,\n      time(o.at),\n", "      `Report from ${task.worker ?? `session ${o.sessionId.slice(0, 8)}`} · ${time(o.at)}`,\n"],
  ]),
  ...forModule('src/actions/tasks.ts', TASKS, [
    ['b3-new-not-next', 'tasks.new puts a new task last whatever the page asked', "position: body.next === true ? { next: true } : undefined,", 'position: undefined,'],
    ['b3-adopt-no-session', 'Add to plan makes a planned task, not one of the running session', '        const sessionId = text(body.sessionId);\n', '        const sessionId = null;\n'],
    ['b3-ack-other-report', 'tasks.ack acknowledges another report than the one the page showed', 'const acked = await tasks.acknowledge(id, body.at);', 'const acked = await tasks.acknowledge(id, body.at + 1);'],
  ]),

  // ---- The kanban board: the board's moves (public/task-moves.js) against the real server, row by row of docs/task-board.md ----
  ...forModule('public/task-moves.js', TASKS_SERVER, [
    ['kanban-moves-todo-done', 'To do onto Done is refused', "    done: () => ({ ok: true, action: 'tasks.done', asks: 'release' }),\n  },\n  proposed: {", '    done: refuseOnlyTodo,\n  },\n  proposed: {'],
    ['kanban-moves-progress-done', 'In progress onto Done is refused', "    progress: refuseOnlyTodo,\n    done: () => ({ ok: true, action: 'tasks.done', asks: 'release' }),", '    progress: refuseOnlyTodo,\n    done: refuseOnlyTodo,'],
    ['kanban-moves-accept', 'a proposal onto To do is refused', "    todo: () => ({ ok: true, action: 'tasks.accept', asks: null }),", '    todo: refuseOnlyTodo,'],
    ['kanban-moves-only-todo-words', 'a refused reorder says other words than tasks move', "const ONLY_TODO = 'Only tasks in To do can be moved, and only among each other.';", "const ONLY_TODO = 'Only tasks in To do move.';"],
    ['kanban-moves-spec-gate', 'a task whose spec waits is refused In progress for want of a worker, not for its spec', 'const specWaits = (task) => Boolean(task.spec && !(task.spec.accepted', 'const specWaits = (task) => false && Boolean(task.spec && !(task.spec.accepted'],
    ['kanban-moves-proposal-words', 'a proposal dragged to In progress says other words than tasks start', 'id} is a proposal; accept it first: tasks accept ${id}.`,', 'id} is a proposal; accept it first.`,'],
    ['kanban-moves-finished-words', 'a finished task says other words than the CLI', "const refuseFinished = (task) => ({ ok: false, why: REFUSALS.finished(task.id, task.state), cli: 'tasks.drop' });", "const refuseFinished = (task) => ({ ok: false, why: `${task.id} is finished.`, cli: 'tasks.drop' });"],
    ['kanban-moves-accept-place', 'a proposal accepted by a drop goes last, not where it landed', "if (move.action === 'tasks.accept') return place.after ? { id: task.id, after: place.after }", "if (move.action === 'tasks.accept') return false ? { id: task.id, after: place.after }"],
    ['kanban-moves-release', 'Done forgets the release it was given', 'return release.trim() ? { id: task.id, release: release.trim() } : { id: task.id };', 'return { id: task.id };'],
  ]),

  // ---- The kanban board: the tile, its details, Done and drag on the page (tasks.spec.ts) ---------------------------------
  ...forModule('public/board.js', TASKS, [
    ['kanban-tile-popup', 'a tile’s title does not say it opens a dialog', "class: 'task-open', 'aria-haspopup': 'dialog', dataset:", "class: 'task-open', dataset:"],
    ['kanban-grip-help', 'a grip does not say how to drag it', "            'aria-describedby': help,\n", ''],
    ['kanban-done-newest', 'Done shows six before Show all', 'export const NEWEST = 5;', 'export const NEWEST = 6;'],
    ['kanban-done-expanded', 'Show all does not say whether it is open', "'aria-expanded': String(expanded), ", ''],
    ['kanban-held-mode', 'a tile held from the keyboard looks lifted by a pointer', "tile.dataset.drag = mode === 'keyboard' ? 'grabbed' : 'lifted';", "tile.dataset.drag = 'lifted';"],
    ['kanban-pickup-words', 'picking a tile up does not say where it is', 'drag.said = `Picked up ${board.label(id)}: ${where()}.${keys}`;', 'drag.said = `Picked up ${board.label(id)}.${keys}`;'],
    ['kanban-position-words', 'a position does not say of how many', 'return `${drag.index + 1} of ${tilesOf(zone).length + 1} in ${name}`;', 'return `${drag.index + 1} in ${name}`;'],
    ['kanban-cancel-said', 'putting a tile back says nothing', '    if (was) board.say(`${board.label(was.id)}: put back where it was.`);', "    if (was) board.say('');"],
    ['kanban-key-index', 'Up moves a held tile down', 'drag.index = Math.max(0, Math.min(count, drag.index + by));', 'drag.index = Math.max(0, Math.min(count, drag.index - by));'],
    ['kanban-key-zone', 'Right moves a held tile to the column before', 'const next = all[at + by];', 'const next = all[at - by];'],
    ['kanban-edge-scroll', 'a tile held at the edge does not scroll the page', '    if (step) {', '    if (false) {'],
    ['kanban-narrow-own-zone', 'a pointer moves a tile to another column on a phone', 'const zone = board.narrow() ? zoneEl(drag.from) :', 'const zone = false ? zoneEl(drag.from) :'],
  ]),
  ...forModule('public/app.js', TASKS, [
    ['kanban-modal', 'the details open beside the board, not over it', "  if (!dialog.open) dialog.showModal();\n  focusByKey(ask === 'done'", "  if (!dialog.open) dialog.show();\n  focusByKey(ask === 'done'"],
    ['kanban-focus-back', 'closing the details leaves the focus nowhere', '  if (opener) return opener.focus();', '  if (opener) return;'],
    ['kanban-focus-fallback', 'the focus is lost when the task is gone', "  focusByKey('task-new');\n  sayTask('That task", "  sayTask('That task"],
    ['kanban-fallback-said', 'a task gone from under its details is not said', "  sayTask('That task is no longer on the board. Focus is on New task.');", ''],
    ['kanban-stale-close', 'a close told late empties the details opened since', "  if ($('task-detail').open) return;\n", ''],
    ['kanban-ask-escape', 'Escape in a question of the details closes them', '  if (!d || (!d.ask && ui.taskEdit?.id !== d.id)) return;', '  if (true) return;'],
    ['kanban-detail-said', 'what happens in the open details is said on the inert board instead', "  if (d && $('task-detail').open) {", '  if (false) {'],
    ['kanban-detail-line', 'the details have no status line of their own', '    taskAsk(task, pending),\n    taskDetailStatus(d),\n', '    taskAsk(task, pending),\n'],
    ['kanban-refusal-tone', 'a refusal is said in the tone of a success', "sayTask(`${task.id} cannot move to ${zoneName(zone)}. ${move.why}${move.hint ? ` ${move.hint}` : ''}`, false);", "sayTask(`${task.id} cannot move to ${zoneName(zone)}. ${move.why}${move.hint ? ` ${move.hint}` : ''}`);"],
    ['kanban-close-then-say', 'an action that closes the details says its result in them, as they empty', "  if (result.ok && closes) closeTaskDetail();\n  sayTask(result.ok ? `${task.title}: ${result.message}` : (result.message ?? 'That did not work.'), result.ok);\n  return result;", "  sayTask(result.ok ? `${task.title}: ${result.message}` : (result.message ?? 'That did not work.'), result.ok);\n  if (result.ok && closes) closeTaskDetail();\n  return result;"],
    ['kanban-refusal-hint', 'a refusal does not say where the page does it', "${move.why}${move.hint ? ` ${move.hint}` : ''}`", '${move.why}`'],
    ['kanban-drop-asks', 'a drop on Done sends Done without asking for the release', "  if (move.asks === 'release') {", '  if (false) {'],
    ['kanban-start-free', 'Start offers no running session', 'const free = (ui.state.tasks?.unplanned ?? []).map((u) => u.name).filter(Boolean);', 'const free = [];'],
    ['kanban-start-gate', 'Start is offered before the spec is accepted', "task.state === 'next' && !specWaits(task) ? button('Start'", "task.state === 'next' ? button('Start'"],
    ['kanban-done-order', 'Done shows the oldest first', ".sort((a, b) => (b.finishedAt ?? 0) - (a.finishedAt ?? 0));\n  return {\n    all: items,", ".sort((a, b) => (a.finishedAt ?? 0) - (b.finishedAt ?? 0));\n  return {\n    all: items,"],
    ['kanban-spec-state', 'a tile whose spec waits says only To do', "return specWaits(task) ? ['warn', 'To do · spec to accept'] : ['off', 'To do'];", "return ['off', 'To do'];"],
    ['kanban-report-state', 'a tile with a report to read does not say so', "const report = task.outcome?.state === 'reported' ? ' · report to read' : '';", "const report = '';"],
    ['kanban-proposed-by', 'a proposal’s tile does not say who proposed it', "task.addedBy ? `Proposed by ${authorWords(task.addedBy)}` : 'Proposed'", "'Proposed'"],
    ['kanban-finished-grip', 'a finished task can be dragged', "const draggable = columnOf(task) !== 'done';\n  return boardTile({", 'const draggable = true;\n  return boardTile({'],
    ['kanban-show-fewer', 'Show all does not fold back', 'ui.tasksShowAll = !ui.tasksShowAll;', 'ui.tasksShowAll = true;'],
  ]),
  ...forModule('public/styles.css', TASKS, [
    ['kanban-note-clamp', 'a tile’s note runs past two lines', '  -webkit-line-clamp: 2;\n  line-clamp: 2;', '  -webkit-line-clamp: 4;\n  line-clamp: 4;'],
    ['kanban-dropped-frame', 'a dropped task is framed as a done one', ".task[data-state='dropped'] {\n  border-style: dashed;", ".task[data-state='dropped'] {\n  border-style: solid;"],
    ['kanban-proposed-boundary', 'Proposed has no boundary of its own', '  border: 1px dashed var(--ink-faint);\n  border-radius: 8px;', '  border: 1px solid var(--ink-faint);\n  border-radius: 8px;'],
    ['kanban-clear-quiet', 'Clear finished is framed as loud as Show all', '.task-column > .task-clear .quiet-button {\n  min-height: 24px;\n  border-color: transparent;', '.task-column > .task-clear .quiet-button {\n  min-height: 24px;'],
    ['kanban-sticky-head', 'the details’ heading scrolls away', '.board-detail-head {\n  position: sticky;', '.board-detail-head {\n  position: static;'],
    ['kanban-sheet-breakpoint', 'the details become a sheet at another width than the one-column board', ' * as wide as it, Close in sight at its top.\n */\n@media (max-width: 900px) {', ' * as wide as it, Close in sight at its top.\n */\n@media (max-width: 760px) {'],
    ['kanban-sheet-width', 'the details on a phone are narrower than the screen', '  .settings.board-detail {\n    width: 100vw;', '  .settings.board-detail {\n    width: 90vw;'],
    ['kanban-sheet-targets', 'the details’ buttons on a phone are too small for a finger', '  .board-detail button {\n    min-height: 44px;', '  .board-detail button {\n    min-height: 30px;'],
    ['kanban-held-dashed', 'a tile held from the keyboard is outlined as a lifted one', ".board-tile[data-drag='grabbed'] {\n  outline-style: dashed;", ".board-tile[data-drag='grabbed'] {\n  outline-style: solid;"],
    ['kanban-refused-ink', 'a refused zone has the ink of one a tile may land on', "[data-drop-zone][data-drop='refused'] {\n  outline-color: var(--bad-ink);", "[data-drop-zone][data-drop='refused'] {\n  outline-color: var(--accent-ink);"],
    ['kanban-refused-mark', 'a refused zone has no mark beside its words', "content: '\\2715\\00a0' attr(data-drop-note);", 'content: attr(data-drop-note);'],
    ['kanban-drop-words', 'the zone under a tile says nothing', '[data-drop-zone][data-drop]::before {\n  content: attr(data-drop-note);', '[data-drop-zone][data-drop]::before {\n  content: none;'],
    ['kanban-reduced-motion', 'a lifted tile moves for a person who prefers less motion', "@media (prefers-reduced-motion: no-preference) {\n  .board-tile[data-drag='lifted'] {\n    transition: box-shadow 120ms ease-out;\n  }\n}", ".board-tile[data-drag='lifted'] {\n  transition: box-shadow 120ms ease-out;\n}"],
    ['kanban-grip-target', 'a grip is smaller than 24 px', '.board-grip {\n  flex: none;\n  width: 24px;', '.board-grip {\n  flex: none;\n  width: 18px;'],
  ]),

  // ---- roadmap.spec.ts: the ideas on the real server, and the board (the tile, drag and details are Tasks', public/board.js) ----
  ...forModule('public/app.js', ROADMAP, [
    ['b3-idea-finger-moves', 'a finger drags an idea to another column on a phone', 'return Boolean(a && b && a.getBoundingClientRect().left === b.getBoundingClientRect().left);', 'return false;'],
    ['b3-idea-counts-planned', 'the counts leave out what moved to the plan', "g.planned.length ? `${g.planned.length} planned` : null", 'null'],
    ['b3-idea-counts-all', 'the column counts count every idea, not the ones the filter shows', "`${list.length} ${ideaZoneName(id).toLowerCase()}`", "`${(ui.state.ideas?.items ?? []).filter((i) => i.column === id && i.plannedAt === null).length} ${ideaZoneName(id).toLowerCase()}`"],
    ['b3-idea-grip-planned', 'an idea on the plan has a grip', "    grip: !planned,\n    help: 'idea-drag-help',", "    grip: true,\n    help: 'idea-drag-help',"],
    ['b3-idea-drag-planned', 'an idea on the plan is picked up by its title', 'dragItem: planned ? null : idea.id', 'dragItem: idea.id'],
    ['b3-idea-show-all', 'the Plan shows every idea, with no Show all', 'expanded: ui.ideasShowAll,', 'expanded: true,'],
    ['b3-idea-plan-zone', 'the Plan is no drop zone', "{ class: 'task-done', dataset: { dropZone: 'plan', dropName: 'Plan' } }", "{ class: 'task-done', dataset: { dropName: 'Plan' } }"],
    ['b3-idea-ordered', 'the columns show no marker where a tile would land', "dataset: { dropZone: id, dropName: name, dropOrdered: '' }", 'dataset: { dropZone: id, dropName: name }'],
    ['b3-idea-plan-closes', 'Move to Plan leaves the details open over an idea that left its column', "    closeTaskDetail();\n    if (grip) focusByKey(`${key}:open`);", '    if (grip) focusByKey(`${key}:open`);'],
    ['b3-idea-plan-focus', 'the focus is lost with the grip after a keyboard drop on the Plan', 'if (grip) focusByKey(`${key}:open`);', 'if (false) focusByKey(`${key}:open`);'],
    ['b3-idea-detail-move-here', 'Move to offers the zone the idea is in', 'IDEA_ZONES.filter(([id]) => id !== here).map(', 'IDEA_ZONES.map('],
    ['b3-idea-detail-planned-moves', 'the details of an idea on the plan offer Move to', "      here === 'plan'\n        ? h('p', { class: 'quiet board-detail-note' }", "      false\n        ? h('p', { class: 'quiet board-detail-note' }"],
    ['b3-idea-say-task', 'what a move says goes to the Tasks status line', "sayTask(text, ok, 'idea-status');", 'sayTask(text, ok);'],
    ['b3-idea-opener-key', 'focus does not go back to an idea’s title when its details close', "(id.startsWith('idea:') ? id : `task:${id}`)", "(false ? id : `task:${id}`)"],
    // The repo filter of both boards.
    ['b3-idea-filter-off', 'the Roadmap shows every idea whatever repo is chosen', "const items = (ui.state.ideas?.items ?? []).filter((i) => inRepo(i, shownIdeaRepo()));", "const items = ui.state.ideas?.items ?? [];"],
    ['b3-idea-filter-redraw', 'the Roadmap’s board is not drawn again when its repo is chosen', "section('ideas', [ui.state.ideas, ui.ideaRepo, ui.ideasShowAll, actionsFor('idea:')], renderRoadmap);", "section('ideas', [ui.state.ideas, ui.ideasShowAll, actionsFor('idea:')], renderRoadmap);"],
    ['b3-idea-filter-key', 'the Roadmap keeps its repo under the key Tasks uses', 'keepRepoChoice(IDEA_REPO_KEY, value);', 'keepRepoChoice(TASK_REPO_KEY, value);'],
    // Text from anyone (the orchestrator writes ideas) drawn as markup: a security case, so each part has its row.
    ['b3-idea-repo-html', 'a repo name is drawn as HTML', "h('span', { class: 'visually-hidden' }, 'Repo: '), repo.name) : null;", "h('span', { class: 'visually-hidden' }, 'Repo: '), Object.assign(h('span'), { innerHTML: repo.name })) : null;"],
    // Where the Roadmap is reached: after Tasks in the rail, on key 8, and New idea… in the palette opens the form.
    ['b3-roadmap-key', 'the Roadmap is on key 9', "own('roadmap', 'Roadmap', '8', 22,", "own('roadmap', 'Roadmap', '9', 22,"],
    ['b3-roadmap-place', 'the Roadmap stands after the Inbox in the rail', "own('roadmap', 'Roadmap', '8', 22,", "own('roadmap', 'Roadmap', '8', 35,"],
    ['b3-palette-idea-form', 'New idea… in the palette opens the Roadmap without its form', "      goView('roadmap');\n      openIdeaForm();\n", "      goView('roadmap');\n"],
  ]),
  // Tasks' own repo filter: its spec notices.
  ...forModule('public/app.js', TASKS, [
    ['b3-task-filter-key', 'Tasks does not keep its repo for the next load', 'keepRepoChoice(TASK_REPO_KEY, value);', ''],
    ['b3-task-filter-off', 'Tasks shows every task whatever repo is chosen', 'return inRepo(item, shownTaskRepo());', 'return true;'],
  ]),
  // The filter of the board, shared with Tasks: the Roadmap's spec notices each part.
  ...forModule('public/board.js', [...TASKS, ...ROADMAP], [
    ['b3-filter-none', 'No repo shows nothing', "(shown === REPO_NONE ? !item.repo : item.repo?.path === shown)", 'item.repo?.path === shown'],
    ['b3-filter-chip-none', 'there is no No repo chip', "none ? chip(REPO_NONE, 'No repo', 'What is in no repo') : null,", 'null,'],
    ['b3-filter-on-words', 'the filter does not say that it is on', "shown === REPO_ALL ? null : h('span', { class: 'board-filter-on' }, `Only ${name}`),", 'null,'],
    ['b3-filter-pressed', 'the chip shown is not pressed', "'aria-pressed': String(shown === value)", "'aria-pressed': 'false'"],
    ['b3-filter-filtered', 'the group does not say it is filtered', 'el.dataset.filtered = String(shown !== REPO_ALL);', "el.dataset.filtered = 'false';"],
    ['b3-filter-gone', 'a repo with no tile left stays chosen and shows nothing', "return repos.some((r) => r.path === chosen) ? chosen : REPO_ALL;", 'return chosen;'],
    ['b3-filter-none-gone', 'No repo stays chosen when no tile is in none', "return none && repos.length > 0 ? REPO_NONE : REPO_ALL;", 'return REPO_NONE;'],
  ]),
  // Text from anyone drawn as markup, in the Roadmap's tile: its own spec notices.
  ...forModule('public/board.js', ROADMAP, [
    ['b3-idea-title-html', 'a tile’s title is drawn as HTML', "h('span', { class: 'task-title-text' }, title),", "Object.assign(h('span', { class: 'task-title-text' }), { innerHTML: title }),"],
    ['b3-idea-note-html', 'a tile’s note is drawn as HTML', "note ? h('p', { class: 'task-note', title: note }, note) : null,", "note ? Object.assign(h('p', { class: 'task-note', title: note }), { innerHTML: note }) : null,"],
  ]),
  // The Roadmap's table of moves: the real server and the page each notice a wrong row.
  ...forModule('public/idea-moves.js', [...IDEAS_SERVER, ...ROADMAP], [
    ['b3-idea-plan-action', 'a move to the Plan sends ideas.move', "const plan = () => ({ ok: true, action: 'ideas.plan' });", "const plan = () => ({ ok: true, action: 'ideas.move' });"],
    ['b3-idea-body-order', 'a drop between two ideas lands before the lower one, not after the upper', "  if (place.after) return { id: idea.id, after: place.after };\n  if (place.before) return { id: idea.id, before: place.before };", "  if (place.before) return { id: idea.id, before: place.before };\n  if (place.after) return { id: idea.id, after: place.after };"],
    ['b3-idea-body-to', 'a drop on an empty column names no column', 'return { id: idea.id, to };', 'return { id: idea.id };'],
    ['b3-idea-plan-row', 'an idea on the plan may go to Later', "plan: { ideas: refuse('ideas.move'), later: refuse('ideas.move'),", "plan: { ideas: refuse('ideas.move'), later: place,"],
    ['b3-idea-onplan-words', 'the refusal does not say it is on the plan already', "`${idea.id} is already on the plan as ${idea.taskId}.`", "`${idea.id} is on the plan as ${idea.taskId}.`"],
    ['b3-idea-zone-plan', 'an idea that was planned is in its column', "return idea.plannedAt !== null ? 'plan' : /** @type {IdeaZone} */ (idea.column);", 'return /** @type {IdeaZone} */ (idea.column);'],
  ]),
  ...forModule('src/actions/ideas.ts', ROADMAP, [
    ['b3-add-no-repo', 'ideas.add saves no repo', 'repo = { name: found.repo.name, path: found.repo.path };', 'repo = null;'],
    ['b3-plan-no-idea', 'the task made of an idea does not name it', 'by: who.by, idea: idea.id });', 'by: who.by });'],
    ['b3-move-column-later', 'a move to another column lands in Later', 'const place: IdeaPlace = isColumn(to) ? { to } :', "const place: IdeaPlace = isColumn(to) ? { to: 'later' } :"],
  ]),

  // ---- agents.spec.ts: the matrix on the demo, Delete, Turn off and Hide on the real server ---------------
  ...forModule('public/agents.js', AGENTS, [
    ['b3-used-scope', 'Used in 30 days shows the unused too', "!(usedOnly && row.total === 0)", '!(false && row.total === 0)'],
    ['b3-tab-wrap', 'the arrow keys stop at the last tab', 'ArrowRight: (at + 1) % TABS.length,', 'ArrowRight: Math.min(at + 1, TABS.length - 1),'],
    ['b3-front-reachable', 'the front stays in reach while it faces away', 'front.inert = toBack;', 'front.inert = false;'],
    ['b3-remove-id', 'Delete sends the file, not the id', "act('agents.remove', { id: source.id })", "act('agents.remove', { id: source.id, file: source.file })"],
    ['b3-restore-undo', 'Undo sends no Undo', "act('agents.restore', { undo: done.undo })", "act('agents.restore', {})"],
    ['b3-hide-one-as-list', 'one name is hidden as a list', 'these.length === 1 && at !== undefined ? { kind: tab, name: these[0] }', 'false ? { kind: tab, name: these[0] }'],
    ['b3-unhide-all-named', 'Show all hidden names no kind', "name === null ? { kind: tab } : { kind: tab, name }", "name === null ? {} : { kind: tab, name }"],
    // What a definition file says (a description, a model, tools) drawn as markup: the security case of HOSTILE.
    ['b3-fact-html', 'a fact on a tile’s back is drawn as HTML', "[h('dt', {}, name), h('dd', {}, value)]", "[h('dt', {}, name), typeof value === 'string' ? Object.assign(h('dd'), { innerHTML: value }) : h('dd', {}, value)]"],
    ['b3-empty-tab', 'an empty Skills tab shows the Agents tab’s empty view', 'fill(parts.panel, emptyView(model.tab));', "fill(parts.panel, emptyView('agents'));"],
    ['b3-refresh-fail-forgets', 'a failed Refresh drops what was shown', "      const message = err instanceof Error ? err.message : '';\n      model.error =", "      model.result = null;\n      const message = err instanceof Error ? err.message : '';\n      model.error ="],
    ['b3-refresh-fail-unsaid', 'a failed Refresh does not say the tiles are from the last reading', "${model.result ? 'What is shown is from the last time it was read.' : ''}", "${''}"],
  ]),
  ...forModule('src/actions/agents.ts', AGENTS, [
    ['b3-remove-any', 'any caller may delete', "pageOnly: 'delete agents and skills',", ''],
    ['b3-hide-defined', 'a name with a definition is hidden', 'if (withDefinition) return refuse(', 'if (false) return refuse('],
    ['b3-turnoff-no-setting', 'Turn off moves the folder without the setting', 'const saved = await ctx.settings.update({ turnedOffSkills: [...new Set([...before, name])].sort() });', 'const saved = { ok: true as const, message: "" };'],
    ['b3-turnoff-any', 'any caller may turn a built-in skill off', "pageOnly: 'turn off built-in skills',", ''],
  ]),

  // ---- guide.spec.ts: the first steps --------------------------------------------------------------------
  ...forModule('public/app.js', GUIDE, [
    ['b3-planned-pickable', 'a planned agent can be picked', 'disabled: !card.supported,', 'disabled: false,'],
    ['b3-continue-stays', 'Continue saves the agent and stays on the step', "act('settings.update', { agent: 'claude' }, 'guide:agent').then((r) => r.ok && go())", "act('settings.update', { agent: 'claude' }, 'guide:agent').then((r) => r.ok && null)"],
    ['b3-env-unlocked', 'a choice an environment variable sets can be changed', "disabled: sources[name] === 'env', onchange: save", 'disabled: false, onchange: save'],
    ['b3-guide-field-key', 'Model saves as the setting of another name', "act('settings.update', { [name]: e.target.value }, `guide:${name}`)", "act('settings.update', { model: e.target.value }, `guide:${name}`)"],
  ]),
  ...forModule('src/actions/guide.ts', GUIDE, [
    ['b3-finish-skipped', 'Open the dashboard writes the guide as skipped', "const status = body.skipped === true ? 'skipped' : 'finished';", "const status = 'skipped';"],
    ['b3-finish-unwritten', 'the guide’s end is not written down', 'ctx.setGuide(await writeGuide(paths.guide, tour ? { status, tour } : { status }));', 'ctx.setGuide(await readGuide(paths.guide));'],
    ['b3-finish-refused', 'the guide’s end is answered as a failure', "return respond({ ok: true, message: status === 'skipped'", "return respond({ ok: false, message: status === 'skipped'"],
  ]),

  // ---- awake.spec.ts: the switch on the real server --------------------------------------------------------
  ...forModule('src/main.ts', AWAKE, [
    ['b3-awake-mode-off', 'the setting does not reach caffeinate', "keepAwake.update(keepAwakeMode(settings.get('keepAwake')), sessions()", "keepAwake.update(keepAwakeMode('off'), sessions()"],
    ['b3-awake-mode-always', 'caffeinate runs whatever the setting', "keepAwake.update(keepAwakeMode(settings.get('keepAwake')), sessions()", "keepAwake.update(keepAwakeMode('always'), sessions()"],
    ['b3-awake-status', 'the state says caffeinate never runs', '    keepAwake: keepAwake.status(),\n', '    keepAwake: { ...keepAwake.status(), running: false },\n'],
  ]),

  // ---- settings.spec.ts: the Bulbboard app group and what the Mac app asks ----------------------------------
  ...forModule('public/macapp.js', SETTINGS, [
    ['b3-quit-not-sent', 'the Quit choice is not sent to the app', "const answer = await askApp({ kind: 'quit', value: select.value });", 'const answer = { ok: true };'],
    ['b3-login-item-not-told', 'Start at login does not tell the app', "const note = server.ok ? loginItemNote(await askApp({ kind: 'loginItem', on }), on) : null;", 'const note = null;'],
    ['b3-offer-always', 'the app’s login item is offered when the app opens at login already', "if (!startAtLogin?.on || !['notRegistered', 'notFound'].includes(prefs?.loginItem)) return;", 'if (!startAtLogin?.on) return;'],
    ['b3-app-param-kept', 'the app’s intent stays in the address', "    url.searchParams.delete('app');\n", ''],
    ['b3-intent-session', 'an intent to open a session opens nothing', "    handlers?.act('terminals.open', { kind: 'attach', id: intent.id }, 'app:open');\n  }\n}", '  }\n}'],
  ]),
  ...forModule('public/brand.js', SETTINGS, [
    ['b3-handler-name', 'the app is not reached by its handler’s name', 'export const APP_HANDLER = `${CLI}App`;', 'export const APP_HANDLER = `${CLI}Handler`;'],
    ['b3-intent-name', 'the app cannot ask the page by its intent function’s name', 'export const APP_INTENT = `${CLI}Intent`;', 'export const APP_INTENT = `${CLI}Request`;'],
    ['b3-page-name', 'the page goes by another name than the app it talks to', "export const CLI = 'bulbboard';", "export const CLI = 'bulbboards';"],
  ]),
  ...forModule('src/install.ts', SETTINGS, [
    ['b3-login-off-kept', 'Start at login off leaves the LaunchAgent', '    const problem = await login.disable();\n', '    const problem = null;\n'],
    ['b3-login-on-not-written', 'Start at login on writes nothing', '  const problem = await login.enable(target);\n', '  const problem = null;\n'],
    ['b3-login-off-refused', 'Start at login off is refused while it is on', "    if (!login.status().on) return { ok: true, message: 'Bulbboard already does not start at login.' };\n", "    if (login.status().on) return { ok: false, code: 'failed', message: 'No.' };\n"],
  ]),

  // ---- updates.spec.ts: what the update rows of the old test did not hold ----------------------------------
  ...forModule('public/updates.js', UPDATES, [
    ['b3-rebuild-row-failed', 'a failed build says nothing of why', '    note: failed,\n    noteKey: \'app:failed\',', '    note: null,\n    noteKey: \'app:failed\','],
    ['b3-rebuild-row-built', 'a rebuilt app still says it is older', "title: built ? 'The Bulbboard app was rebuilt' :", "title: false ? 'The Bulbboard app was rebuilt' :"],
    ['b3-rebuild-building', 'Building… can be pressed twice', 'disabled: building || local.pending !== null },', 'disabled: local.pending !== null },'],
  ]),
];
