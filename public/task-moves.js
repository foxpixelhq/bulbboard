// @ts-check
// Which column move of the task board is allowed, the action it calls, what it asks first, and the CLI's words
// when it is refused: docs/task-board.md, as one map. Drag, the keyboard and Move to all ask this, so a drop
// never sets a state the store would refuse. No DOM here: the server tests read it too.

/** @typedef {'todo' | 'proposed' | 'progress' | 'done'} TaskColumn */
/** @typedef {{ id: string, state: string, spec?: { hash: string, accepted: { hash: string } | null } | null }} MovableTask */
/**
 * What a move does: the action and whether it asks first, or why not, in the CLI's words: `cli` is the command that
 * says them (tasks move, start, done or drop), `hint` where the page offers the same another way.
 * @typedef {{ ok: true, action: 'tasks.move' | 'tasks.accept' | 'tasks.done', asks: null | 'release' } | { ok: false, why: string, cli: 'tasks.move' | 'tasks.start' | 'tasks.done' | 'tasks.drop', hint?: string }} TaskMove
 */

/** The columns, in the order of the board; Proposed is a group at the top of To do. */
export const TASK_COLUMNS = /** @type {const} */ ([
  ['todo', 'To do'],
  ['proposed', 'Proposed'],
  ['progress', 'In progress'],
  ['done', 'Done'],
]);

/**
 * The column a task is in, by its state.
 * @param {MovableTask} task
 * @returns {TaskColumn}
 */
export function columnOf(task) {
  if (task.state === 'proposed') return 'proposed';
  if (task.state === 'next') return 'todo';
  if (task.state === 'in-progress' || task.state === 'waiting-for-you') return 'progress';
  return 'done';
}

/** How a task's worker lamp (`session`, the lamp the page shows everywhere) ranks in In progress: Calling, Working, then every Quiet look. */
const LAMP_RANK = /** @type {Record<string, number>} */ ({ waiting: 0, busy: 1 });

/**
 * In progress as the board lists it: Calling first, then Working, then Quiet (no session, stopped, idle, on hold, at
 * the limit); inside each group the plan's order, the one To do keeps. A new array; the list given is left as it was.
 * @template {{ order: number, session?: string | null }} T
 * @param {T[]} tasks
 * @returns {T[]}
 */
export function progressOrder(tasks) {
  const rank = (/** @type {T} */ t) => LAMP_RANK[t.session ?? ''] ?? 2;
  return [...tasks].sort((a, b) => rank(a) - rank(b) || a.order - b.order);
}

const ONLY_TODO = 'Only tasks in To do can be moved, and only among each other.';

/** The refusals, each in the words the store says it (src/tasks.ts), so the CLI and the page say the same. */
export const REFUSALS = {
  onlyTodo: () => ONLY_TODO,
  proposalStart: (/** @type {string} */ id) => `${id} is a proposal; accept it first: tasks accept ${id}.`,
  proposalDone: (/** @type {string} */ id) => `${id} is a proposal: accept it (tasks accept ${id}) or drop it.`,
  specNotAccepted: (/** @type {string} */ id) =>
    `${id} has a spec that is not accepted yet. Only the person accepts it: Accept on the page, or their reply in the chat (tasks spec-accept ${id} --quote "<their reply>"). Nothing starts before.`,
  noWorker: () => 'Name the worker session: tasks start <id> --worker <name>.',
  finished: (/** @type {string} */ id, /** @type {string} */ state) => `${id} is already ${state}.`,
};

/** @param {MovableTask} task */
const specWaits = (task) => Boolean(task.spec && !(task.spec.accepted && task.spec.accepted.hash === task.spec.hash));

/** @type {(task: MovableTask) => TaskMove} */
const refuseOnlyTodo = () => ({ ok: false, why: ONLY_TODO, cli: 'tasks.move' });

/** @type {(task: MovableTask) => TaskMove} */
const refuseFinished = (task) => ({ ok: false, why: REFUSALS.finished(task.id, task.state), cli: 'tasks.drop' });

/**
 * The map: from the column a task is in, to the column it is dropped on. docs/task-board.md is the same table.
 * @type {Record<TaskColumn, Record<TaskColumn, (task: MovableTask) => TaskMove>>}
 */
export const TASK_MOVES = {
  todo: {
    todo: () => ({ ok: true, action: 'tasks.move', asks: null }),
    proposed: refuseOnlyTodo,
    progress: (task) =>
      specWaits(task)
        ? { ok: false, why: REFUSALS.specNotAccepted(task.id), cli: 'tasks.start' }
        : { ok: false, why: REFUSALS.noWorker(), cli: 'tasks.start', hint: 'Start in its details picks the session.' },
    done: () => ({ ok: true, action: 'tasks.done', asks: 'release' }),
  },
  proposed: {
    todo: () => ({ ok: true, action: 'tasks.accept', asks: null }),
    proposed: refuseOnlyTodo,
    progress: (task) => ({ ok: false, why: REFUSALS.proposalStart(task.id), cli: 'tasks.start', hint: 'Accept in its details.' }),
    done: (task) => ({ ok: false, why: REFUSALS.proposalDone(task.id), cli: 'tasks.done', hint: 'Accept or Drop in its details.' }),
  },
  progress: {
    todo: refuseOnlyTodo,
    proposed: refuseOnlyTodo,
    progress: refuseOnlyTodo,
    done: () => ({ ok: true, action: 'tasks.done', asks: 'release' }),
  },
  // Nothing reopens a finished task (no store transition): every command that would move it says it is finished.
  done: {
    todo: (task) => refuseFinished(task),
    proposed: (task) => refuseFinished(task),
    progress: (task) => refuseFinished(task),
    done: (task) => refuseFinished(task),
  },
};

/**
 * What dropping `task` on column `to` does.
 * @param {MovableTask} task
 * @param {TaskColumn} to
 * @returns {TaskMove}
 */
export function moveOf(task, to) {
  return TASK_MOVES[columnOf(task)][to](task);
}

/**
 * The body of the action a drop sends, from where it landed: `before` is the task it lands above in To do, or
 * null at the end; `last` is the last task of To do (the one it lands under when it lands at the end).
 * @param {MovableTask} task
 * @param {{ action: string }} move
 * @param {{ before: string | null, after: string | null }} place the tasks of To do above and below where it lands, itself left out
 * @param {string} [release]
 * @returns {Record<string, unknown> | null} null when the drop changes nothing (it lands where it was)
 */
export function moveBody(task, move, place, release = '') {
  if (move.action === 'tasks.done') return release.trim() ? { id: task.id, release: release.trim() } : { id: task.id };
  if (move.action === 'tasks.accept') return place.after ? { id: task.id, after: place.after } : place.before ? { id: task.id, next: true } : { id: task.id };
  if (place.after) return { id: task.id, after: place.after };
  if (place.before) return { id: task.id, before: place.before };
  return null;
}
