// @ts-check
// Which column move of the Roadmap is allowed, the action it calls and the CLI's words when it is refused:
// docs/task-board.md ("The Roadmap: moves between columns"), as one map. Drag, the keyboard and Move to all ask this,
// so a drop never sets what the store would refuse. Same shape as public/task-moves.js, which Tasks uses. No DOM
// here: the server tests read it too.

/** @typedef {'ideas' | 'later' | 'next-up' | 'plan'} IdeaZone */
/** @typedef {{ id: string, column: string, plannedAt: number | null, taskId: string | null }} MovableIdea */
/**
 * What a move does: the action, or why not in the CLI's words (`cli` is the command that says them).
 * @typedef {{ ok: true, action: 'ideas.move' | 'ideas.plan' } | { ok: false, why: string, cli: 'ideas.move' | 'ideas.plan' }} IdeaMove
 */

/** The zones, left to right: the three columns an idea waits in, and the plan it leaves them for. */
export const IDEA_ZONES = /** @type {const} */ ([
  ['ideas', 'Ideas'],
  ['later', 'Later'],
  ['next-up', 'Next up'],
  ['plan', 'Plan'],
]);

/**
 * The zone an idea is in: its column, or the plan once it was moved there.
 * @param {MovableIdea} idea
 * @returns {IdeaZone}
 */
export function zoneOf(idea) {
  return idea.plannedAt !== null ? 'plan' : /** @type {IdeaZone} */ (idea.column);
}

/** The words of the store (src/ideas.ts) for an idea that is on the plan already, so the CLI and the page say the same. */
export const onPlan = (/** @type {MovableIdea} */ idea) => `${idea.id} is already on the plan as ${idea.taskId}.`;

/**
 * The map: from the zone an idea is in, to the zone it is dropped on. An idea in a column goes to any column (its own
 * included: it changes its place there) or to the plan; one on the plan stays there. docs/task-board.md is the same table.
 * @type {Record<IdeaZone, Record<IdeaZone, (idea: MovableIdea) => IdeaMove>>}
 */
export const IDEA_MOVES = (() => {
  /** @type {(idea: MovableIdea) => IdeaMove} */
  const place = () => ({ ok: true, action: 'ideas.move' });
  /** @type {(idea: MovableIdea) => IdeaMove} */
  const plan = () => ({ ok: true, action: 'ideas.plan' });
  /** @type {(cli: 'ideas.move' | 'ideas.plan') => (idea: MovableIdea) => IdeaMove} */
  const refuse = (cli) => (idea) => ({ ok: false, why: onPlan(idea), cli });
  const open = { ideas: place, later: place, 'next-up': place, plan };
  return {
    ideas: open,
    later: open,
    'next-up': open,
    plan: { ideas: refuse('ideas.move'), later: refuse('ideas.move'), 'next-up': refuse('ideas.move'), plan: refuse('ideas.plan') },
  };
})();

/**
 * What dropping `idea` on zone `to` does.
 * @param {MovableIdea} idea
 * @param {IdeaZone} to
 * @returns {IdeaMove}
 */
export function moveOf(idea, to) {
  return IDEA_MOVES[zoneOf(idea)][to](idea);
}

/**
 * The body of the action a drop sends: `place` holds the ideas of the zone above and below where it landed (itself left
 * out); in an empty column it goes last there (`to`), as Move to does.
 * @param {MovableIdea} idea
 * @param {IdeaZone} to
 * @param {{ action: string }} move
 * @param {{ before: string | null, after: string | null }} [place]
 * @returns {Record<string, unknown>}
 */
export function moveBody(idea, to, move, place = { before: null, after: null }) {
  if (move.action === 'ideas.plan') return { id: idea.id };
  if (place.after) return { id: idea.id, after: place.after };
  if (place.before) return { id: idea.id, before: place.before };
  return { id: idea.id, to };
}
