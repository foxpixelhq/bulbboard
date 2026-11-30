// Writes public/world.js, the outline of the land behind the exchange on the status screen, from
// Natural Earth's 1:50m land polygons (public domain, https://www.naturalearthdata.com/about/terms-of-use/).
// Run it again only when the map's projection or its bounds change (public/map.js):
//
//   curl -L -o ne_50m_land.geojson \
//     https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_50m_land.geojson
//   node scripts/world-outline.ts ne_50m_land.geojson
//
// Each ring is projected (public/map.js), cut to the map with a margin (so a coast cut at the edge is cut
// outside the picture, not drawn along it), simplified (Douglas-Peucker, under a map unit, about a
// pixel on the largest board: fine enough for a contour drawn as a line, coarse enough to stay small),
// rounded to whole units, and islands too small to see are left out. The result is one SVG path of
// relative moves, under 20 KB. TOLERANCE and MIN_AREA in the environment try other settings.
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
// @ts-expect-error: plain JavaScript served to the page, without types.
import * as map from '../public/map.js';

type Point = [number, number];
const { project, MAP_WIDTH, MAP_HEIGHT } = map as { project: (lon: number, lat: number) => Point; MAP_WIDTH: number; MAP_HEIGHT: number };

/** How far past the map's edge a ring is cut, in map units. */
const MARGIN = 6;
/** Douglas-Peucker tolerance, in map units. */
const TOLERANCE = Number(process.env.TOLERANCE ?? 0.7);
/** Rings smaller than this (square map units, after simplifying) are left out. */
const MIN_AREA = Number(process.env.MIN_AREA ?? 6);

/** A ring cut to one side of an axis-aligned line (Sutherland-Hodgman, one edge). */
function clipEdge(ring: Point[], inside: (p: Point) => boolean, cross: (a: Point, b: Point) => Point): Point[] {
  const out: Point[] = [];
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!;
    const b = ring[(i + 1) % ring.length]!;
    if (inside(a)) {
      out.push(a);
      if (!inside(b)) out.push(cross(a, b));
    } else if (inside(b)) out.push(cross(a, b));
  }
  return out;
}

/** A ring cut to the box [x0, x1] × [y0, y1]. */
export function clip(ring: Point[], x0: number, y0: number, x1: number, y1: number): Point[] {
  const atX = (x: number) => (a: Point, b: Point): Point => [x, a[1] + ((b[1] - a[1]) * (x - a[0])) / (b[0] - a[0])];
  const atY = (y: number) => (a: Point, b: Point): Point => [a[0] + ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]), y];
  let r = clipEdge(ring, (p) => p[0] >= x0, atX(x0));
  r = clipEdge(r, (p) => p[0] <= x1, atX(x1));
  r = clipEdge(r, (p) => p[1] >= y0, atY(y0));
  return clipEdge(r, (p) => p[1] <= y1, atY(y1));
}

/** Douglas-Peucker on an open polyline. */
function simplify(points: Point[], tolerance: number): Point[] {
  if (points.length < 3) return points;
  const [a, b] = [points[0]!, points[points.length - 1]!];
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const len = Math.hypot(dx, dy);
  let far = 0;
  let at = 0;
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i]!;
    const d = len ? Math.abs(dy * (p[0] - a[0]) - dx * (p[1] - a[1])) / len : Math.hypot(p[0] - a[0], p[1] - a[1]);
    if (d > far) [far, at] = [d, i];
  }
  if (far <= tolerance) return [a, b];
  return [...simplify(points.slice(0, at + 1), tolerance).slice(0, -1), ...simplify(points.slice(at), tolerance)];
}

/** A closed ring simplified: split at its farthest point from the first, so both halves keep their ends. */
export function simplifyRing(ring: Point[], tolerance: number): Point[] {
  const first = ring[0]!;
  let at = 0;
  ring.forEach((p, i) => {
    if (Math.hypot(p[0] - first[0], p[1] - first[1]) > Math.hypot(ring[at]![0] - first[0], ring[at]![1] - first[1])) at = i;
  });
  const closed = [...ring, first];
  return [...simplify(closed.slice(0, at + 1), tolerance).slice(0, -1), ...simplify(closed.slice(at), tolerance).slice(0, -1)];
}

const area = (ring: Point[]) => Math.abs(ring.reduce((sum, p, i) => sum + p[0] * ring[(i + 1) % ring.length]![1] - ring[(i + 1) % ring.length]![0] * p[1], 0)) / 2;

/** One SVG path of whole-unit relative moves for the rings. */
export function toPath(rings: Point[][]): string {
  let d = '';
  let at: Point = [0, 0];
  for (const ring of rings) {
    const pts = ring.map(([x, y]): Point => [Math.round(x), Math.round(y)]).filter((p, i, all) => i === 0 || p[0] !== all[i - 1]![0] || p[1] !== all[i - 1]![1]);
    if (pts.length < 3) continue;
    const [x, y] = pts[0]!;
    d += `${d ? 'm' : 'M'}${x - at[0]} ${y - at[1]}`;
    let prev = pts[0]!;
    d += 'l' + pts.slice(1).map((p) => {
      const step = `${p[0] - prev[0]} ${p[1] - prev[1]}`;
      prev = p;
      return step;
    }).join(' ').replace(/ -/g, '-');
    d += 'z';
    at = [x, y];
  }
  return d;
}

if (import.meta.main) {
  const [file] = process.argv.slice(2);
  if (!file) throw new Error('Usage: node scripts/world-outline.ts <ne_50m_land.geojson>');
  const geo = JSON.parse(readFileSync(file, 'utf8')) as { features: Array<{ geometry: { type: string; coordinates: unknown } }> };
  const rings: Point[][] = [];
  for (const { geometry } of geo.features) {
    const polygons = (geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates) as Array<Array<Array<[number, number]>>>;
    // The outer ring of each polygon: at this scale a lake inside the land is not drawn.
    for (const [outer] of polygons) {
      if (!outer) continue;
      const projected = outer.slice(0, -1).map(([lon, lat]) => project(lon, Math.max(-85, Math.min(85, lat))));
      const cut = clip(projected, -MARGIN, -MARGIN, MAP_WIDTH + MARGIN, MAP_HEIGHT + MARGIN);
      if (cut.length < 3) continue;
      const simple = simplifyRing(cut, TOLERANCE);
      if (simple.length >= 3 && area(simple) >= MIN_AREA) rings.push(simple);
    }
  }
  const d = toPath(rings);
  const out = path.join(import.meta.dirname, '..', 'public', 'world.js');
  writeFileSync(
    out,
    `// @ts-check
// The outline of the land behind the exchange on the status screen (exchange.js), one SVG path in the
// map's units (map.js: ${MAP_WIDTH} × ${MAP_HEIGHT}). Made by scripts/world-outline.ts from Natural Earth's
// 1:50m land polygons (https://www.naturalearthdata.com), which are in the public domain; simplified and
// cut to the map. Do not edit by hand: run the script again.

/** The land, ${rings.length} rings. */
export const LAND =
  '${d}';
`,
  );
  console.log(`${path.relative(process.cwd(), out)}: ${rings.length} rings, ${d.length} characters`);
}
