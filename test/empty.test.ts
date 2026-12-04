// The empty views' drawings (public/empty.js, docs/design-system.md, Empty view) without a browser: each canvas is
// its ink plus 14 px of air above and below, measured from the drawing itself; the ink starts 19 px into the
// canvas, where the line's text starts; every line runs level, upright or at 45 degrees; one lit lamp each.
// Where each view shows its empty view, in both themes, is test/visual/states.spec.ts (the empty state).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error: plain JavaScript served to the page, without types.
import { ART_WIDTH, EMPTY, canvasOf, inkRows } from '../public/empty.js';

type Point = [number, number];
type Mark =
  | { t: 'line'; pts: Point[]; dots?: boolean }
  | { t: 'loop'; d: string; ys: [number, number] }
  | { t: 'stop'; x: number; y: number; r?: number }
  | { t: 'socket'; x: number; y: number }
  | { t: 'board'; x: number; y: number; w: number; h: number }
  | { t: 'trunk'; routes: Point[][] }
  | { t: 'lamp'; x: number; y: number; state: 'busy' | 'quiet' };

/** The ink of each drawing as the accepted mockups measured it, top and bottom. */
const INK: Array<[string, number, number]> = [
  ['tasks', 29, 117],
  ['inbox', 17, 115],
  ['notes', 15, 111],
  ['roadmap', 25, 119],
  ['decisions', 17, 115],
  ['activity', 29, 115],
  ['repos', 13, 119],
  ['agents', 31, 101],
  ['skills', 31, 101],
  ['team', 9, 111],
];

/** How far a mark's ink reaches left and right of its geometry (the stroke widths of styles.css, Empty view). */
function columns(m: Mark): number[] {
  switch (m.t) {
    case 'line':
      return m.pts.flatMap(([x]) => [x - (m.dots ? 1 : 0.75), x + (m.dots ? 1 : 0.75)]);
    case 'loop':
      // The circle line of Decisions: from its left end to its right end.
      return [29, 237];
    case 'trunk':
      return m.routes.flat().flatMap(([x]) => [x - 3, x + 3]);
    case 'stop':
      return [m.x - (m.r ?? 4) - 0.75, m.x + (m.r ?? 4) + 0.75];
    case 'socket':
      return [m.x - 6.5, m.x + 6.5];
    case 'board':
      return [m.x - 0.5, m.x + m.w + 0.5];
    case 'lamp':
      return [m.x - 11, m.x + 11];
  }
}

describe('the empty views’ drawings', () => {
  it('has a drawing and a line for every view that can be empty, and no other', () => {
    assert.deepEqual(Object.keys(EMPTY).sort(), INK.map(([view]) => view).sort());
  });

  for (const [view, top, bottom] of INK) {
    it(`${view}: its canvas is its ink plus 14 px above and below, inside ${ART_WIDTH} px, its ink 19 px in`, () => {
      const marks: Mark[] = EMPTY[view].marks;
      assert.deepEqual(inkRows(marks), [top, bottom], 'the ink, measured from the marks');
      assert.deepEqual(canvasOf(marks), { y0: top - 14, height: bottom - top + 28 }, 'the canvas: the ink and 14 px of air above and below (docs/design-system.md, Empty view)');
      const xs = marks.flatMap(columns);
      assert.equal(Math.floor(Math.min(...xs)), 19, 'the ink starts 19 px in, where the line’s text starts (styles.css: margin-left -19px)');
      assert.ok(Math.max(...xs) <= ART_WIDTH, `the ink ends inside the ${ART_WIDTH} px canvas`);
      assert.equal(marks.filter((m) => m.t === 'lamp' && m.state === 'busy').length, 1, 'one lit lamp: Bulbboard, running');
      assert.equal(marks.at(-1)?.t, 'lamp', 'the lamps are drawn last, on top');
      for (const m of marks.filter((x): x is Extract<Mark, { t: 'line' }> => x.t === 'line')) {
        for (let i = 1; i < m.pts.length; i++) {
          const [[ax, ay], [bx, by]] = [m.pts[i - 1]!, m.pts[i]!];
          const level = ay === by || ax === bx || Math.abs(bx - ax) === Math.abs(by - ay);
          assert.ok(level, `a line runs level, upright or at 45 degrees: ${ax},${ay} to ${bx},${by}`);
        }
      }
      assert.match(EMPTY[view].line, /^[A-Z][^.]*\.( [A-Z][^.]*\.)?$/, 'its line: a sentence or two, each ending in a full stop');
    });
  }
});
