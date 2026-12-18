// @ts-check
// The empty view (docs/design-system.md, Empty view): what a view shows while it has nothing in it yet, a drawing
// and one line instead of texts such as "Nothing planned.".
//
// The drawings are one family, the quiet exchange: each is a small piece of the exchange map (exchange.js) at rest.
// - One lit lamp, the page's own `.lamp` at normal size, Working: Bulbboard itself, running. Team adds Quiet lamps,
//   the team's exchanges, not lit for you. No Calling lamp: nothing in an empty view needs the person.
// - Lines in one quiet tone (--ink-faint), level, upright or at 45 degrees, bends rounded as the map's (BEND).
//   Solid is what is there; dotted is where things will come. Stations are open rings (4 and 5.5, as the map's).
// - No text in the picture and no motion. Every colour is a token (styles.css, Empty view), so both themes follow.
// Drawn on a 264-wide grid, 1:1, the same at every width; each canvas is cut to its ink with AIR above and below it,
// so every drawing stands as far from what is above it and from its line.

import { h, lamp } from './dom.js';
import { BEND, roundedPath } from './exchange.js';

/** The width of every drawing, in CSS pixels (it fits a 320 px phone with the view's gutters). */
export const ART_WIDTH = 264;

/** The air above and below the ink of every drawing: the one spacing rule of the family. */
export const AIR = 14;

/**
 * A mark of a drawing. `line`: a route through points (`dots`: still to come); `loop`: a closed path with the rows
 * and the columns its ink spans; `stop`: a station's open ring; `socket`: a hole of the lamp board; `board`: the lamp board itself;
 * `trunk`: double lines between exchanges; `lamp`: the page's lamp, its face centred on the point.
 * @typedef {{ t: 'line', pts: Array<[number, number]>, dots?: boolean }
 *   | { t: 'loop', d: string, ys: [number, number], xs: [number, number] }
 *   | { t: 'stop', x: number, y: number, r?: number }
 *   | { t: 'socket', x: number, y: number }
 *   | { t: 'board', x: number, y: number, w: number, h: number }
 *   | { t: 'trunk', routes: Array<Array<[number, number]>> }
 *   | { t: 'lamp', x: number, y: number, state: 'busy' | 'quiet' }} Mark
 */

/** @param {Array<[number, number]>} pts @returns {Mark} */
const solid = (pts) => ({ t: 'line', pts });
/** @param {Array<[number, number]>} pts @returns {Mark} */
const dotted = (pts) => ({ t: 'line', pts, dots: true });
/** @param {number} x @param {number} y @param {number} [r] @returns {Mark} */
const stop = (x, y, r = 4) => ({ t: 'stop', x, y, r });
/** @param {number} x @param {number} y @returns {Mark} */
const lit = (x, y) => ({ t: 'lamp', x, y, state: 'busy' });
/** @param {number} x @param {number} y @returns {Mark} */
const unlit = (x, y) => ({ t: 'lamp', x, y, state: 'quiet' });

/** Activity's days: seven, a week, as the token chart counts them. */
const DAYS = [72, 100, 128, 156, 184, 212, 240];

/**
 * Each view's drawing and its line: what is not there yet, and how it comes (about 12 words). The order of the marks
 * is the order they are drawn: lines, then stations, then the lamps on top.
 * @type {Record<string, { line: string, marks: Mark[] }>}
 */
export const EMPTY = {
  // The plan line: the exchange writes the plan along To do, In progress and Done; each column hangs below its
  // station, dotted, where the cards will come.
  tasks: {
    line: 'No tasks yet. Add one, or the orchestrator writes its plan here.',
    marks: [solid([[30, 40], [236, 40]]), ...[96, 166, 236].map((x) => dotted([[x, 52], [x, 116]])), ...[96, 166, 236].map((x) => stop(x, 40, 5.5)), lit(30, 40)],
  },
  // Calls come in: four sessions' lines, dotted while nobody calls, meet at a junction and run in to the exchange.
  inbox: {
    line: 'Nothing needs you. Calls and notices land here when they come.',
    marks: [
      dotted([[24, 22], [104, 22], [148, 66]]),
      dotted([[24, 50], [132, 50], [148, 66]]),
      dotted([[24, 82], [132, 82], [148, 66]]),
      dotted([[24, 110], [104, 110], [148, 66]]),
      solid([[148, 66], [230, 66]]),
      ...[22, 50, 82, 110].map((y) => stop(24, y)),
      stop(148, 66, 5.5),
      lit(230, 66),
    ],
  },
  // A page the agents write on: the line runs across like lines of writing; the first is there, the rest to come.
  notes: {
    line: 'No notes yet. Findings, guardrails and reviews from agents show here.',
    marks: [
      solid([[30, 26], [120, 26]]),
      dotted([[120, 26], [236, 26], [236, 66], [48, 66], [48, 106], [236, 106]]),
      stop(120, 26, 5.5),
      stop(180, 66),
      stop(110, 106),
      stop(196, 106),
      lit(30, 26),
    ],
  },
  // Agent notes, Waiting for you with nothing in it while other tabs have notes: the notes' page written to its end,
  // every line solid, every station passed, and Bulbboard's lamp lit at the end of it. No Calling lamp: nothing waits.
  waiting: {
    line: 'Nothing waits for you. Guardrails to approve and reviews with a MUST land here.',
    marks: [
      solid([[24, 26], [236, 26], [236, 66], [48, 66], [48, 106], [222, 106]]),
      stop(24, 26),
      stop(120, 26),
      stop(180, 66),
      stop(110, 106),
      lit(222, 106),
    ],
  },
  // The line under construction: built as far as the first station, planned (dotted) on to the stations of later.
  roadmap: {
    line: 'No ideas yet. New idea keeps one for later, apart from the plan.',
    marks: [solid([[30, 108], [92, 108]]), dotted([[92, 108], [168, 32], [236, 32]]), stop(92, 108, 5.5), stop(168, 32), stop(236, 32, 5.5), lit(30, 108)],
  },
  // The loop the orchestrator comes back round: after a compaction or a handoff it passes its standing orders again.
  // No orders yet, so the loop is dotted and its stations are still to come. A circle line, as a metro draws one.
  decisions: {
    line: 'No decisions yet. Give the orchestrator a standing order in the chat.',
    marks: [
      { t: 'loop', d: 'M30 66 A44 44 0 0 1 74 22 H192 A44 44 0 0 1 192 110 H74 A44 44 0 0 1 30 66 Z', ys: [22, 110], xs: [30, 236] },
      stop(132, 22),
      stop(236, 66, 5.5),
      stop(132, 110),
      lit(30, 66),
    ],
  },
  // The days: the time line is there, one station a day; over each a column, dotted, all of one height, for the
  // tokens still to be counted (no made-up bars).
  activity: {
    line: 'No tokens counted yet. Days and repos fill in as sessions reply.',
    marks: [solid([[30, 104], [240, 104]]), ...DAYS.map((x) => dotted([[x, 96], [x, 30]])), ...DAYS.map((x) => stop(x, 104)), lit(30, 104)],
  },
  // The board with no lamps in it yet: its sockets in rows, wired to the exchange by one line.
  repos: {
    line: 'No repos found yet. Add the folders you clone into.',
    marks: [
      solid([[30, 66], [70, 66]]),
      { t: 'board', x: 70, y: 14, w: 186, h: 104 },
      ...[36, 66, 96].flatMap((y) => [98, 128, 158, 188, 218].map((x) => /** @type {Mark} */ ({ t: 'socket', x, y }))),
      lit(30, 66),
    ],
  },
  // The exchange's own hub: every line meets here, and at their ends the agents and skills it can put a call through to.
  agents: {
    line: 'No agents yet. The ones you add or sessions use show here.',
    marks: [
      dotted([[132, 66], [102, 36], [56, 36]]),
      dotted([[132, 66], [162, 36], [208, 36]]),
      dotted([[132, 66], [102, 96], [56, 96]]),
      dotted([[132, 66], [162, 96], [208, 96]]),
      dotted([[132, 66], [24, 66]]),
      dotted([[132, 66], [240, 66]]),
      ...[[56, 36], [208, 36], [56, 96], [208, 96], [24, 66], [240, 66]].map(([x, y]) => stop(/** @type {number} */ (x), /** @type {number} */ (y))),
      lit(132, 66),
    ],
  },
  // Trunks between exchanges: yours lit, your team's unlit, joined by trunk lines (a double line, the glossary's
  // Trunks); each team exchange has sessions of its own, not lit for you: dotted, to stations still to come.
  team: {
    line: 'Bulbboard Team puts everyone’s sessions and tasks on one board.',
    marks: [
      { t: 'trunk', routes: [[[30, 100], [86, 44], [122, 44]], [[122, 44], [158, 44], [214, 100]], [[30, 100], [214, 100]]] },
      dotted([[122, 44], [122, 14]]),
      dotted([[214, 100], [248, 100]]),
      stop(122, 14),
      stop(248, 100),
      unlit(122, 44),
      unlit(214, 100),
      lit(30, 100),
    ],
  },
};

/** The Skills tab of Agents has the Agents drawing and a line of its own. */
EMPTY.skills = { line: 'No skills yet. The ones you add or sessions use show here.', marks: EMPTY.agents?.marks ?? [] };

/** Half the outer size of a lamp: an 18 px face and its 2 px band (the glow is light, not ink). */
const LAMP_HALF = 11;

/**
 * The rows a drawing's ink spans, top and bottom, in its own units: every line's points and every ring, board and
 * lamp with half of what its stroke or band draws outside its geometry (the widths of styles.css, Empty view).
 * @param {Mark[]} marks
 * @returns {[number, number]}
 */
export function inkRows(marks) {
  /** @type {number[]} */
  const ys = [];
  /** @param {number} y @param {number} out */
  const add = (y, out) => ys.push(y - out, y + out);
  for (const m of marks) {
    if (m.t === 'line') for (const [, y] of m.pts) add(y, m.dots ? 1 : 0.75);
    else if (m.t === 'loop') for (const y of m.ys) add(y, 1);
    else if (m.t === 'trunk') for (const route of m.routes) for (const [, y] of route) add(y, 3);
    else if (m.t === 'stop') add(m.y, (m.r ?? 4) + 0.75);
    else if (m.t === 'socket') add(m.y, 6.5);
    else if (m.t === 'board') ys.push(m.y - 0.5, m.y + m.h + 0.5);
    else if (m.t === 'lamp') add(m.y, LAMP_HALF);
  }
  return [Math.floor(Math.min(...ys)), Math.ceil(Math.max(...ys))];
}

/**
 * The columns a drawing's ink spans, left and right, as inkRows measures its rows.
 * @param {Mark[]} marks
 * @returns {[number, number]}
 */
export function inkCols(marks) {
  /** @type {number[]} */
  const xs = [];
  /** @param {number} x @param {number} out */
  const add = (x, out) => xs.push(x - out, x + out);
  for (const m of marks) {
    if (m.t === 'line') for (const [x] of m.pts) add(x, m.dots ? 1 : 0.75);
    else if (m.t === 'loop') for (const x of m.xs) add(x, 1);
    else if (m.t === 'trunk') for (const route of m.routes) for (const [x] of route) add(x, 3);
    else if (m.t === 'stop') add(m.x, (m.r ?? 4) + 0.75);
    else if (m.t === 'socket') add(m.x, 6.5);
    else if (m.t === 'board') xs.push(m.x - 0.5, m.x + m.w + 0.5);
    else if (m.t === 'lamp') add(m.x, LAMP_HALF);
  }
  return [Math.floor(Math.min(...xs)), Math.ceil(Math.max(...xs))];
}

/**
 * Where a drawing's canvas stands in its own units: from AIR above its ink to AIR below it.
 * @param {Mark[]} marks
 */
export function canvasOf(marks) {
  const [top, bottom] = inkRows(marks);
  return { y0: top - AIR, height: bottom - top + 2 * AIR };
}

const SVG = 'http://www.w3.org/2000/svg';
/**
 * An SVG element with its attributes and children.
 * @param {string} name @param {Record<string, string | number>} [attrs] @param {...Element} children
 */
function svg(name, attrs = {}, ...children) {
  const el = document.createElementNS(SVG, name);
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, String(value));
  el.append(...children);
  return el;
}

/** How many boards were drawn, so each gradient has an id of its own. */
let boards = 0;

/** @param {Array<[number, number]>} pts @param {boolean} [dots] */
const pathOf = (pts, dots = false) => svg('path', { class: dots ? 'art-line art-dots' : 'art-line', d: roundedPath(pts, BEND) });

/**
 * The drawing: an SVG cut to its ink with AIR above and below, and over it the page's lamps at whole pixels (a lamp
 * never stands under a transform), each face centred on its point. Decoration: hidden from assistive technology.
 * @param {string} view a key of EMPTY
 */
export function emptyArt(view) {
  const marks = EMPTY[view]?.marks ?? [];
  const { y0, height } = canvasOf(marks);
  const drawing = svg('svg', { width: ART_WIDTH, height, viewBox: `0 ${y0} ${ART_WIDTH} ${height}`, focusable: 'false' });
  const lamps = [];
  for (const m of marks) {
    if (m.t === 'line') drawing.append(pathOf(m.pts, m.dots));
    else if (m.t === 'loop') drawing.append(svg('path', { class: 'art-line art-dots', d: m.d }));
    else if (m.t === 'trunk') for (const cls of ['art-trunk', 'art-trunk-core']) drawing.append(svg('g', { class: cls }, ...m.routes.map((r) => pathOf(r))));
    else if (m.t === 'stop') drawing.append(svg('circle', { class: 'art-stop', cx: m.x, cy: m.y, r: m.r ?? 4 }));
    else if (m.t === 'socket') drawing.append(svg('circle', { class: 'art-socket', cx: m.x, cy: m.y, r: 6 }));
    else if (m.t === 'board') {
      // The board's own wood, top to bottom, as the board of lamps draws it (--board-hi to --board-lo).
      const id = `empty-board-${++boards}`;
      const stops = ['--board-hi', '--board-lo'].map((token, i) => svg('stop', { offset: i, style: `stop-color: var(${token})` }));
      drawing.append(svg('defs', {}, svg('linearGradient', { id, x1: 0, y1: 0, x2: 0, y2: 1 }, ...stops)));
      drawing.append(svg('rect', { class: 'art-board', x: m.x, y: m.y, width: m.w, height: m.h, rx: 10, fill: `url(#${id})` }));
    }
    else if (m.t === 'lamp') {
      const el = lamp(m.state);
      el.style.left = `${m.x - 9}px`;
      el.style.top = `${m.y - 9 - y0}px`;
      lamps.push(el);
    }
  }
  const art = h('div', { class: 'empty-art', 'aria-hidden': 'true', dataset: { art: view } }, drawing, lamps);
  // How far the canvas moves for its ink's middle to stand on its own middle, in whole pixels (the lamps stay sharp):
  // what a centred empty view uses (styles.css, Empty view).
  const [left, right] = inkCols(marks);
  art.style.setProperty('--ink-shift', `${Math.round(ART_WIDTH / 2 - (left + right) / 2)}px`);
  return art;
}

/**
 * An empty view: the view's drawing and its line, left aligned, with at most one action under the line (only where
 * the next step is outside the view). It replaces the view's content while the view has nothing in it yet.
 * @param {string} view a key of EMPTY
 * @param {{ action?: Node | null }} [options]
 */
export function emptyView(view, { action = null } = {}) {
  return h('div', { class: 'empty-view', dataset: { empty: view } }, emptyArt(view), h('p', { class: 'empty-line' }, EMPTY[view]?.line ?? ''), action);
}
