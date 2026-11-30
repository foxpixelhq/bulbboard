// @ts-check
// The exchange on the status screen (status.js), drawn as a metro map over the world, the same drawing as the
// map behind the bulbboard.com hero (the site's map is the better one, and the app shows it
// exactly as the landing page does). The largest capitals (capitals.js) are its stations, where they are on a
// line drawing of the continents (map.js, world.js), and a few slim lines in one quiet tone join them,
// metro-style: every stretch level, upright or at 45 degrees, its bends rounded. All the lines meet in one
// station, the exchange (HUB); a station that two lines share is an interchange. The stations are open rings
// with no names: a name on the map is not part of the picture.
//
// A call: the caller's route to the exchange lights rose and its station rings, a light runs along it to the
// exchange and on along the callee's route, which lights gold, and both stations end gold before the lines go
// back to their quiet tone. Two calls at most are in flight, one starts every EVERY_MS. The calls come from a
// seeded random, so a seed gives the same calls every time (the screenshots: the frozen clock gives the seed).
// With reduced motion the map holds still: its lines and stations, and one call connected (LOOK.still), with
// no travelling light.
//
// What moves is the compositor's: a handful of elements that already sit in the page change opacity or
// transform alone (Web Animations, one set per call), and nothing is laid out while they play. No
// requestAnimationFrame, no timer while the page is hidden or the exchange is stopped (the status screen is
// closed, or shows something else).
//
// Everything the picture is made of that is a number (LOOK: the widths, tones, sizes, the steps of a call)
// lives in this file, and mapData() carries it, so the bulbboard.com site, which draws its background from
// mapData(), reads it from the same place and the two cannot drift (test/world-parity.test.ts pins both to
// the site's values). styles.css gives the colours, as tokens of the palette, and reads the numbers as the
// custom properties lookVars() makes.
//
// So this file and the three it imports (capitals.js, map.js, world.js) are plain modules with nothing of the
// app's: a site page imports this one and takes mapData() to draw the map its own way.

import { CAPITALS } from './capitals.js';
import { MAP_HEIGHT, MAP_WIDTH, project } from './map.js';
import { LAND } from './world.js';

/** The station every line runs to, where calls are patched through. */
export const HUB = 'Warsaw';
/** One call, from the first ring to the line gone dark (LOOK.call.steps times its steps as shares of it). */
export const CALL_MS = 4800;
/** A new call this often: two calls at most are in flight at once. */
export const EVERY_MS = 3600;
/** The radius of a bend, in map units. */
export const BEND = 7;
/** When the caller's light leaves its station and reaches the exchange, as shares of a call. */
export const RUN_OUT = /** @type {const} */ ([0.06, 0.36]);
/** When the light leaves the exchange and reaches the callee. */
export const RUN_IN = /** @type {const} */ ([0.4, 0.7]);

/** The steps of a call, each an offset (a share of the call) and the element's opacity there. */
const fade = (/** @type {Array<[number, number]>} */ ...steps) => steps.map(([offset, opacity]) => /** @type {const} */ ([Math.round(offset * 1e4) / 1e4, opacity]));

const [O0, O1] = RUN_OUT;
const [I0, I1] = RUN_IN;

/**
 * What the picture is made of, in numbers; the colours are tokens in styles.css. Map units unless it says
 * otherwise (cqw is a share of the map's width, so the drawing grows and shrinks with it; px is a screen pixel).
 * The bulbboard.com hero draws this same set, taken from mapData().look.
 */
export const LOOK = {
  /** Open rings for stations, by radius. */
  ring: { hub: 8.5, interchange: 5.5, station: 4 },
  /** The whole drawing sits behind text, so it is one quiet layer. */
  layer: { opacity: 0.55 },
  /** The land: a thin contour. */
  land: { width: 0.7, opacity: 0.3 },
  /** The lines: slim, one quiet tone. */
  lines: { widthCq: 0.2, minPx: 1, opacity: 0.6 },
  /** The stations' rings. */
  stops: { widthCq: 0.16, minPx: 1, opacity: 0.8 },
  /** The route a call lights: out in rose, back in gold, under the lines; `bleed` is the room round it. */
  route: { width: 3.4, out: 0.34, back: 0.4, bleed: 6 },
  /** The still call of reduced motion: these two stations, each a gold dot, and the exchange a smaller one. */
  still: { cities: ['Washington, D.C.', 'Tokyo'], dot: 5, hub: 4 },
  /** The lamps of a call, in screen pixels: a dot, the light that runs, the ring a call sends out. */
  dot: { size: 10, spark: 26, ringWidth: 1.5 },
  /** The light: its bright centre, its gold, and where it ends, as percentages of its radius. */
  spark: { core: 18, gold: [22, 36], edge: 70 },
  /** The map fades out into the page at its edges: opaque from the first percentage to the second, of the height. */
  fade: [14, 52],
  /** The map is shown whole on a wide screen; on one taller than this aspect ratio it fills it and is sliced. */
  frame: { tall: '5 / 4' },
  /** The colour of the page under the map, as a token, in the dark and the light theme (a station is filled with it). */
  page: { dark: '--terminal-bg', light: '--board-lo' },
  /** A call: how long it lasts, how often one starts, how soon the first, how many are in flight, and its steps. */
  call: {
    ms: CALL_MS,
    everyMs: EVERY_MS,
    firstMs: 900,
    slots: 2,
    steps: {
      routeOut: fade([0, 0], [O0, 0], [O0 + 0.03, 1], [0.86, 1], [1, 0]),
      routeBack: fade([0, 0], [I0, 0], [I0 + 0.04, 1], [0.86, 1], [1, 0]),
      rose: fade([0, 0], [0.04, 1], [0.14, 0.4], [0.24, 1], [0.34, 0.4], [0.44, 1], [0.52, 1], [0.57, 0], [1, 0]),
      /** The ring a call sends out: it grows and fades; `ease` is the easing from that step on. */
      ring: [
        { offset: 0, opacity: 0, scale: 0.8, ease: '' },
        { offset: 0.03, opacity: 0.9, scale: 1, ease: 'ease-out' },
        { offset: 0.3, opacity: 0, scale: 3.2, ease: '' },
        { offset: 1, opacity: 0, scale: 3.2, ease: '' },
      ],
      core: fade([0, 0], [O1 - 0.02, 0], [O1 + 0.01, 1], [0.78, 1], [1, 0]),
      gold: fade([0, 0], [I1 - 0.02, 0], [I1 + 0.02, 1], [0.86, 1], [1, 0]),
      spark: fade([0, 0], [O0 - 0.01, 0], [O0 + 0.01, 1], [I1 - 0.01, 1], [I1 + 0.01, 0], [1, 0]),
    },
  },
};

/**
 * @typedef {import('./capitals.js').Capital} Capital
 * @typedef {[x: number, y: number]} Point
 * @typedef {'s' | 'd'} Via how a stretch between two stations goes: straight first, then the diagonal; or the diagonal first
 * @typedef {{ name: string, colour: string, stops: ReadonlyArray<readonly [city: string, via?: Via, bends?: ReadonlyArray<Point>]> }} Line
 * @typedef {{ line: string, from: string, to: string, points: Point[] }} Stretch
 * @typedef {{ caller: number, callee: number }} Call
 */

/**
 * The lines, each from its first station to its last; `via` says how the stretch to that station bends.
 * `bends` (map units) are points the stretch is drawn through on its way, where a line must go round
 * something the two stations alone would put it across: the eastern line runs south of Russia, over the
 * Black Sea, the Caucasus and the Caspian, into Kazakhstan, and on to Beijing with no Russian
 * land under it (test/exchange.test.ts measures it).
 * `colour` names the line (data-line); every line is drawn in the one tone styles.css gives .metro-line.
 * @type {readonly Line[]}
 */
export const LINES = [
  {
    name: 'Atlantic',
    colour: 'blue',
    stops: [['Warsaw'], ['London', 's'], ['Washington, D.C.', 's'], ['Mexico City', 'd'], ['Bogotá', 'd'], ['Lima', 's'], ['Santiago', 's'], ['Buenos Aires', 's']],
  },
  { name: 'Gulf of Guinea', colour: 'rose', stops: [['Warsaw'], ['Paris', 'd'], ['Madrid', 's'], ['Abidjan', 's'], ['Kinshasa', 'd'], ['Luanda', 's']] },
  { name: 'Nile', colour: 'purple', stops: [['Warsaw'], ['Istanbul', 'd'], ['Cairo', 's'], ['Khartoum', 's'], ['Addis Ababa', 'd'], ['Nairobi', 's'], ['Kinshasa', 'd']] },
  {
    name: 'Silk Road',
    colour: 'gold',
    stops: [
      ['Warsaw'],
      ['Kyiv', 's'],
      // Down past Odessa, west of Crimea, then east over the Black Sea to Georgia, along the Caucasus's south
      // side and over the Caspian, and north-east across Kazakhstan.
      ['Astana', 's', [[532, 152], [542, 162], [556, 162], [568, 174], [603, 174], [655, 122]]],
      // South-east first, over Central Asia, so the line does not run along Russia's southern border.
      ['Beijing', 'd'],
      ['Seoul', 's'],
      ['Tokyo', 'd'],
      ['Manila', 'd'],
    ],
  },
  {
    name: 'Monsoon',
    colour: 'green',
    stops: [['Warsaw'], ['Tehran', 'd'], ['New Delhi', 's'], ['Dhaka', 'd'], ['Bangkok', 'd'], ['Kuala Lumpur', 's'], ['Jakarta', 'd'], ['Canberra', 'd']],
  },
  { name: 'Arabian', colour: 'teal', stops: [['Cairo'], ['Riyadh', 'd'], ['New Delhi', 's']] },
];

/**
 * A random number generator from a seed: the same seed, the same numbers.
 * @param {number} seed
 */
export function mulberry32(seed) {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Where a capital's station is on the map, in whole map units.
 * @param {Capital} capital
 * @returns {Point}
 */
export function place({ lon, lat, shift = [0, 0] }) {
  const [x, y] = project(lon, lat);
  return [Math.round(x) + shift[0], Math.round(y) + shift[1]];
}

/**
 * The stretch from `a` to `b` as a metro map draws it: a straight run and a diagonal one, in the order
 * `via` says; one run alone when the two are level, upright or on a diagonal already.
 * @param {Point} a
 * @param {Point} b
 * @param {Via} via
 * @returns {Point[]}
 */
export function octilinear(a, b, via) {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const d = Math.min(Math.abs(dx), Math.abs(dy));
  if (d === 0 || Math.abs(dx) === Math.abs(dy)) return [a, b];
  const [ox, oy] = [Math.sign(dx) * d, Math.sign(dy) * d];
  /** @type {Point} */
  const bend = via === 'd' ? [a[0] + ox, a[1] + oy] : [b[0] - ox, b[1] - oy];
  return [a, bend, b];
}

/**
 * The stretch from `a` to `b` through the `bends` in order, each leg as octilinear() draws it.
 * @param {Point} a
 * @param {ReadonlyArray<Point>} bends
 * @param {Point} b
 * @param {Via} via
 * @returns {Point[]}
 */
function through(a, bends, b, via) {
  const stops = [a, ...bends, b];
  return stops.slice(1).reduce((path, to, i) => [...path, ...octilinear(/** @type {Point} */ (stops[i]), to, via).slice(1)], [a]);
}

/** A polyline without the points that do not bend it. @param {Point[]} points */
function straighten(points) {
  return points.filter((p, i) => {
    if (i === 0 || i === points.length - 1) return true;
    const [a, b] = [/** @type {Point} */ (points[i - 1]), /** @type {Point} */ (points[i + 1])];
    const same = (p[0] === a[0] && p[1] === a[1]) || (p[0] - a[0]) * (b[1] - p[1]) === (p[1] - a[1]) * (b[0] - p[0]);
    return !same;
  });
}

/**
 * The map: every station (where it is, its lines) and every stretch between two stations of a line.
 * @param {readonly Capital[]} [capitals]
 * @param {readonly Line[]} [lines]
 */
export function network(capitals = CAPITALS, lines = LINES) {
  /** @type {Map<string, { capital: Capital, at: Point, lines: string[] }>} */
  const stations = new Map();
  for (const capital of capitals) stations.set(capital.city, { capital, at: place(capital), lines: [] });
  /** @type {Stretch[]} */
  const stretches = [];
  for (const line of lines) {
    line.stops.forEach(([city, via = 's', bends = []], i) => {
      const station = stations.get(city);
      if (!station) throw new Error(`The ${line.name} line stops at ${city}, which is not a capital on the map`);
      if (!station.lines.includes(line.colour)) station.lines.push(line.colour);
      const before = line.stops[i - 1];
      if (!before) return;
      const from = /** @type {{ at: Point }} */ (stations.get(before[0]));
      stretches.push({ line: line.colour, from: before[0], to: city, points: through(from.at, bends, station.at, via) });
    });
  }
  return { stations, stretches };
}

/**
 * The way from `city` to the hub along the lines, the shortest by length, as one polyline.
 * @param {ReturnType<typeof network>} net
 * @param {string} city
 * @param {string} [hub]
 * @returns {Point[]}
 */
export function routeToHub(net, city, hub = HUB) {
  const length = (/** @type {Point[]} */ pts) => pts.slice(1).reduce((sum, p, i) => sum + Math.hypot(p[0] - /** @type {Point} */ (pts[i])[0], p[1] - /** @type {Point} */ (pts[i])[1]), 0);
  /** @type {Map<string, { dist: number, points: Point[] }>} */
  const best = new Map([[hub, { dist: 0, points: [/** @type {Point} */ (net.stations.get(hub)?.at)] }]]);
  const queue = [hub];
  // Dijkstra over a few dozen stretches: a plain scan for the nearest each time is plenty.
  const done = new Set();
  while (queue.length) {
    queue.sort((a, b) => /** @type {number} */ (best.get(a)?.dist) - /** @type {number} */ (best.get(b)?.dist));
    const at = /** @type {string} */ (queue.shift());
    if (done.has(at)) continue;
    done.add(at);
    const here = /** @type {{ dist: number, points: Point[] }} */ (best.get(at));
    for (const s of net.stretches) {
      if (s.from !== at && s.to !== at) continue;
      const next = s.from === at ? s.to : s.from;
      const pts = s.from === at ? s.points : [...s.points].reverse();
      const dist = here.dist + length(pts);
      if (dist < (best.get(next)?.dist ?? Infinity)) {
        best.set(next, { dist, points: [...here.points, ...pts.slice(1)] });
        queue.push(next);
      }
    }
  }
  const found = best.get(city);
  if (!found) throw new Error(`${city} has no line to ${hub}`);
  return straighten([...found.points].reverse());
}

/**
 * A polyline as an SVG path with its bends rounded (radius `r`, less where a run is too short for it).
 * @param {Point[]} points
 * @param {number} [r]
 */
export function roundedPath(points, r = BEND) {
  const pts = straighten(points);
  const f = (/** @type {number} */ n) => String(Math.round(n * 100) / 100);
  let d = `M${f(pts[0]?.[0] ?? 0)} ${f(pts[0]?.[1] ?? 0)}`;
  for (let i = 1; i < pts.length; i++) {
    const p = /** @type {Point} */ (pts[i]);
    const next = pts[i + 1];
    if (!next) {
      d += `L${f(p[0])} ${f(p[1])}`;
      break;
    }
    const [a, b] = corner(/** @type {Point} */ (pts[i - 1]), p, next, r);
    d += `L${f(a[0])} ${f(a[1])}Q${f(p[0])} ${f(p[1])} ${f(b[0])} ${f(b[1])}`;
  }
  return d;
}

/**
 * Where a rounded bend at `p` (from `a`, on to `b`) leaves the straight runs: `r` from the corner, or
 * less when a run is shorter than two bends.
 * @param {Point} a @param {Point} p @param {Point} b @param {number} r
 * @returns {[Point, Point]}
 */
function corner(a, p, b, r) {
  const into = Math.hypot(p[0] - a[0], p[1] - a[1]);
  const out = Math.hypot(b[0] - p[0], b[1] - p[1]);
  const k = Math.min(r, into / 2, out / 2);
  return [
    [p[0] - ((p[0] - a[0]) / into) * k, p[1] - ((p[1] - a[1]) / into) * k],
    [p[0] + ((b[0] - p[0]) / out) * k, p[1] + ((b[1] - p[1]) / out) * k],
  ];
}

/**
 * The points a light passes through along a route, its bends rounded as the line is drawn, each with
 * how far along it is (0 to 1).
 * @param {Point[]} points
 * @param {number} [r]
 * @returns {Array<{ at: Point, share: number }>}
 */
export function travel(points, r = BEND) {
  const pts = straighten(points);
  /** @type {Point[]} */
  const path = [/** @type {Point} */ (pts[0])];
  for (let i = 1; i < pts.length - 1; i++) {
    const p = /** @type {Point} */ (pts[i]);
    const [a, b] = corner(/** @type {Point} */ (pts[i - 1]), p, /** @type {Point} */ (pts[i + 1]), r);
    // The quadratic bend at its middle: a quarter each of its ends and a half of the corner.
    path.push(a, [(a[0] + b[0]) / 4 + p[0] / 2, (a[1] + b[1]) / 4 + p[1] / 2], b);
  }
  if (pts.length > 1) path.push(/** @type {Point} */ (pts[pts.length - 1]));
  const lengths = path.map((p, i) => (i ? Math.hypot(p[0] - /** @type {Point} */ (path[i - 1])[0], p[1] - /** @type {Point} */ (path[i - 1])[1]) : 0));
  const total = lengths.reduce((a, b) => a + b, 0) || 1;
  let sum = 0;
  return path.map((at, i) => {
    sum += /** @type {number} */ (lengths[i]);
    return { at, share: sum / total };
  });
}

/**
 * Who calls whom, without the DOM: `nextCall(busy)` picks a caller and a callee among the stations not
 * in `busy`, never the same two as the last call when there is another choice.
 * @param {number} count how many stations can call
 * @param {() => number} random
 */
export function calls(count, random) {
  if (count < 3) throw new Error(`An exchange of ${count} has nobody to call`);
  const choose = (/** @type {number[]} */ from) => /** @type {number} */ (from[Math.floor(random() * from.length)]);
  /** @type {Call | null} */
  let last = null;
  return {
    /**
     * @param {ReadonlySet<number>} busy stations in a call
     * @returns {Call | null} null when fewer than two stations are free
     */
    nextCall(busy) {
      const free = Array.from({ length: count }, (_, i) => i).filter((i) => !busy.has(i));
      if (free.length < 2) return null;
      for (let tries = 0; ; tries++) {
        const caller = choose(free);
        const callee = choose(free.filter((i) => i !== caller));
        const again = last && [last.caller, last.callee].includes(caller) && [last.caller, last.callee].includes(callee);
        if (!again || free.length === 2 || tries > 8) return (last = { caller, callee });
      }
    },
  };
}

/**
 * The map as plain data, for a page that draws it its own way (the bulbboard.com site draws it as its
 * background): its size in map units, the land's outline as one SVG path, each line with its stretches
 * as SVG paths (bends rounded), each station where it is, and the look it is drawn in (LOOK). JSON all the way down.
 */
export function mapData() {
  const net = network();
  return {
    width: MAP_WIDTH,
    height: MAP_HEIGHT,
    land: LAND,
    hub: HUB,
    lines: LINES.map(({ name, colour }) => ({
      name,
      colour,
      paths: net.stretches.filter((s) => s.line === colour).map((s) => roundedPath(s.points)),
    })),
    stations: [...net.stations.values()].map(({ capital, at, lines }) => ({
      city: capital.city,
      country: capital.country,
      x: at[0],
      y: at[1],
      lines: [...lines],
      hub: capital.city === HUB,
      interchange: lines.length > 1,
    })),
    look: LOOK,
  };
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

/**
 * An HTML element with its class and its children. This file's own, so it imports nothing of the app's
 * and a site page can import it as it is.
 * @template {keyof HTMLElementTagNameMap} K
 * @param {K} name
 * @param {string} cls
 * @param {...Node} children
 * @returns {HTMLElementTagNameMap[K]}
 */
function tag(name, cls, ...children) {
  const el = document.createElement(name);
  el.className = cls;
  el.append(...children);
  return el;
}

/** A whole-map SVG layer. @param {string} cls @param {...Element} children */
const layer = (cls, ...children) => svg('svg', { class: cls, viewBox: `0 0 ${MAP_WIDTH} ${MAP_HEIGHT}`, focusable: 'false', 'aria-hidden': 'true' }, ...children);

/** A point as a share of the map, as CSS (left, top). @param {Point} p */
const pct = ([x, y]) => ({ left: `${(x / MAP_WIDTH) * 100}%`, top: `${(y / MAP_HEIGHT) * 100}%` });

/** A coordinate to a tenth of a map unit, as mapData() users (the site's world) write it. @param {number} n */
const tenth = (n) => Math.round(n * 10) / 10;

/** A polyline as an SVG path, corner to corner (the points of travel() already run round the bends). @param {ReadonlyArray<{ at: Point }>} pts */
export const routeD = (pts) => 'M' + pts.map(({ at }) => `${tenth(at[0])} ${tenth(at[1])}`).join('L');

/**
 * Where the travelling light is, as shares of a call: waits on the caller, runs to the exchange during
 * RUN_OUT, leaves it when RUN_IN starts and reaches the callee when it ends. `out` is the caller's way to
 * the exchange, `back` the callee's, both as travel() gives them (from the station to the exchange).
 * @param {ReadonlyArray<{ at: Point, share: number }>} out
 * @param {ReadonlyArray<{ at: Point, share: number }>} back
 * @returns {Array<{ offset: number, x: number, y: number }>}
 */
export function callFrames(out, back) {
  const [o0, o1] = RUN_OUT;
  const [i0, i1] = RUN_IN;
  const first = /** @type {{ at: Point }} */ (out[0]).at;
  const last = /** @type {{ at: Point }} */ (back[0]).at;
  return [
    { offset: 0, x: first[0], y: first[1] },
    ...out.map(({ at, share }) => ({ offset: o0 + share * (o1 - o0), x: at[0], y: at[1] })),
    ...[...back].reverse().map(({ at, share }) => ({ offset: i0 + (1 - share) * (i1 - i0), x: at[0], y: at[1] })),
    { offset: 1, x: last[0], y: last[1] },
  ];
}

/**
 * The map's look as CSS custom properties (LOOK): what styles.css, and a site page, read instead of
 * writing the numbers again. `--map-ratio` is the map's width over its height.
 * @returns {Record<string, string>}
 */
export function lookVars() {
  const { layer: l, land, lines, stops, route, dot, spark, fade } = LOOK;
  const cq = (/** @type {{ widthCq: number, minPx: number }} */ s) => `max(${s.minPx}px, ${s.widthCq}cqw)`;
  return {
    '--map-ratio': String(MAP_WIDTH / MAP_HEIGHT),
    '--map-aspect': `${MAP_WIDTH} / ${MAP_HEIGHT}`,
    '--map-layer-opacity': String(l.opacity),
    '--map-land-width': String(land.width),
    '--map-land-opacity': String(land.opacity),
    '--map-line-width': cq(lines),
    '--map-line-opacity': String(lines.opacity),
    '--map-stop-width': cq(stops),
    '--map-stop-opacity': String(stops.opacity),
    '--map-route-width': String(route.width),
    '--map-route-out-opacity': String(route.out),
    '--map-route-back-opacity': String(route.back),
    '--map-dot': `${dot.size}px`,
    '--map-spark': `${dot.spark}px`,
    '--map-ring-width': `${dot.ringWidth}px`,
    '--map-fade-in': `${fade[0]}%`,
    '--map-fade-out': `${fade[1]}%`,
    '--map-spark-fill': `radial-gradient(circle, var(--spark-hi) 0 ${spark.core}%, var(--gold-mark) ${spark.gold[0]}% ${spark.gold[1]}%, transparent ${spark.edge}%)`,
  };
}

/**
 * The map, built into `stage`, and what runs it. `start()` runs calls until `stop()`; it does nothing
 * while the page is hidden, and calls stop as it is hidden and start again as it is shown. With reduced
 * motion `start()` shows the still picture (the stage's data-still) instead. `seed` picks the calls.
 * @param {HTMLElement} stage
 * @param {{ seed: number, reducedMotion?: () => boolean }} options
 */
export function createExchange(stage, { seed, reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches }) {
  const net = network();
  const hub = /** @type {{ at: Point }} */ (net.stations.get(HUB));
  const cities = [...net.stations.keys()].filter((city) => city !== HUB);
  const turns = calls(cities.length, mulberry32(seed));
  for (const [name, value] of Object.entries(lookVars())) (stage.parentElement ?? stage).style.setProperty(name, value);
  const { call: timing, ring, route: bleed } = LOOK;

  /** each station's way to the exchange, as the light travels it */
  const routes = cities.map((city) => travel(routeToHub(net, city)));
  const at = (/** @type {number} */ i) => /** @type {Array<{ at: Point, share: number }>} */ (routes[i]);
  const start = (/** @type {number} */ i) => /** @type {{ at: Point }} */ (at(i)[0]).at;

  const rings = [...net.stations.values()].map(({ at: [ax, ay], lines: on, capital }) => {
    const [x, y] = [tenth(ax), tenth(ay)];
    const r = capital.city === HUB ? ring.hub : on.length > 1 ? ring.interchange : ring.station;
    return `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`;
  });
  const base = layer(
    'metro-base',
    svg('path', { class: 'metro-land', d: LAND }),
    svg('path', { class: 'metro-lines', d: net.stretches.map((s) => roundedPath(s.points)).join('') }),
    svg('path', { class: 'metro-stops', d: rings.join('') }),
  );

  // The still call (reduced motion, or motion paused): two stations connected through the exchange.
  const [stillA, stillB] = LOOK.still.cities.map((city) => cities.indexOf(city));
  const dot = (/** @type {Point} */ [cx, cy], /** @type {number} */ r) => svg('circle', { cx: tenth(cx), cy: tenth(cy), r });
  const still = layer(
    'metro-still',
    svg('path', { class: 'route-out', d: routeD(at(/** @type {number} */ (stillA))) }),
    svg('path', { class: 'route-back', d: routeD(at(/** @type {number} */ (stillB))) }),
    dot(start(/** @type {number} */ (stillA)), LOOK.still.dot),
    dot(start(/** @type {number} */ (stillB)), LOOK.still.dot),
    dot(hub.at, LOOK.still.hub),
  );

  /** Two slots, so two calls at most are in flight; each is a few elements that already sit in the page. */
  const slots = Array.from({ length: timing.slots }, () => {
    const el = tag(
      'div',
      'exchange-slot',
      layer('exchange-route', svg('path', { class: 'route-out' })),
      layer('exchange-route', svg('path', { class: 'route-back' })),
      tag('i', 'exchange-core'),
      tag('i', 'exchange-gold'),
      tag('i', 'exchange-gold'),
      tag('i', 'exchange-rose'),
      tag('i', 'exchange-ring'),
      tag('i', 'exchange-spark'),
    );
    const [out, back] = /** @type {SVGSVGElement[]} */ ([...el.querySelectorAll('svg')]);
    const golds = /** @type {HTMLElement[]} */ ([...el.querySelectorAll('.exchange-gold')]);
    const find = (/** @type {string} */ cls) => /** @type {HTMLElement} */ (el.querySelector(cls));
    const core = find('.exchange-core');
    Object.assign(core.style, pct(hub.at));
    return {
      el,
      routes: [out, back],
      dots: { core, a: /** @type {HTMLElement} */ (golds[0]), b: /** @type {HTMLElement} */ (golds[1]), rose: find('.exchange-rose'), ring: find('.exchange-ring'), spark: find('.exchange-spark') },
      /** @type {Animation[]} */
      anims: [],
      /** @type {ReturnType<typeof setTimeout> | null} */
      timer: null,
      /** @type {[number, number] | null} the stations in the call */
      pair: null,
    };
  });
  stage.replaceChildren(base, still, ...slots.map((s) => s.el));

  const local = {
    running: false,
    /** @type {Set<ReturnType<typeof setTimeout>>} */
    timers: new Set(),
    calls: 0,
  };

  /** @param {() => void} fn @param {number} ms */
  function later(fn, ms) {
    const timer = setTimeout(() => {
      local.timers.delete(timer);
      fn();
    }, ms);
    local.timers.add(timer);
    return timer;
  }

  const fade = (/** @type {Element} */ el, /** @type {ReadonlyArray<readonly [number, number]>} */ keys) =>
    el.animate(
      keys.map(([offset, opacity]) => ({ offset, opacity })),
      { duration: timing.ms, easing: 'linear' },
    );

  /** The stations in `slots` that are in a call. */
  const busy = () => new Set(slots.flatMap((s) => s.pair ?? []));

  function free(/** @type {(typeof slots)[number]} */ slot) {
    slot.anims.forEach((a) => a.cancel());
    slot.anims = [];
    slot.pair = null;
    slot.timer = null;
    delete slot.el.dataset.from;
    delete slot.el.dataset.to;
  }

  function call() {
    const slot = slots.find((s) => !s.pair);
    if (!slot) return;
    const next = turns.nextCall(busy());
    if (!next) return;
    local.calls += 1;
    const { caller, callee } = next;
    slot.pair = [caller, callee];
    slot.el.dataset.from = /** @type {string} */ (cities[caller]);
    slot.el.dataset.to = /** @type {string} */ (cities[callee]);
    const { routes: lit, dots } = slot;
    const k = stage.clientWidth / MAP_WIDTH; // map units to pixels
    const put = (/** @type {HTMLElement} */ el, /** @type {Point} */ p) => Object.assign(el.style, pct(p));
    // each lit route gets a layer just big enough for it (a small layer is cheap to composite)
    [caller, callee].forEach((i, n) => {
      const pts = at(i).map((p) => p.at);
      const xs = pts.map((p) => p[0]);
      const ys = pts.map((p) => p[1]);
      const x = Math.min(...xs) - bleed.bleed;
      const y = Math.min(...ys) - bleed.bleed;
      const w = Math.max(...xs) - x + bleed.bleed;
      const h = Math.max(...ys) - y + bleed.bleed;
      const el = /** @type {SVGSVGElement} */ (lit[n]);
      el.setAttribute('viewBox', `${x} ${y} ${w} ${h}`);
      Object.assign(el.style, { left: `${(x / MAP_WIDTH) * 100}%`, top: `${(y / MAP_HEIGHT) * 100}%`, width: `${(w / MAP_WIDTH) * 100}%`, height: `${(h / MAP_HEIGHT) * 100}%` });
      /** @type {SVGPathElement} */ (el.querySelector('path')).setAttribute('d', routeD(at(i)));
    });
    for (const el of [dots.a, dots.rose, dots.ring]) put(el, start(caller));
    put(dots.b, start(callee));
    const st = LOOK.call.steps;
    const spark = callFrames(at(caller), at(callee)).map((f) => ({ offset: f.offset, transform: `translate(${f.x * k}px, ${f.y * k}px)` }));
    slot.anims = [
      fade(/** @type {SVGSVGElement} */ (lit[0]), st.routeOut),
      fade(/** @type {SVGSVGElement} */ (lit[1]), st.routeBack),
      fade(dots.rose, st.rose),
      dots.ring.animate(
        st.ring.map(({ offset, opacity, scale, ease }) => ({ offset, opacity, transform: `scale(${scale})`, ...(ease ? { easing: ease } : {}) })),
        { duration: timing.ms },
      ),
      fade(dots.core, st.core),
      fade(dots.a, st.gold),
      fade(dots.b, st.gold),
      dots.spark.animate(spark, { duration: timing.ms, easing: 'linear' }),
      fade(dots.spark, st.spark),
    ];
    slot.timer = later(() => free(slot), timing.ms);
  }

  function tick() {
    call();
    later(tick, timing.everyMs);
  }

  /** Every call cut short, the map dark. */
  function halt() {
    for (const timer of local.timers) clearTimeout(timer);
    local.timers.clear();
    for (const slot of slots) free(slot);
    delete stage.dataset.still;
  }

  function run() {
    halt();
    if (!local.running || document.hidden) return;
    if (reducedMotion()) stage.dataset.still = '';
    else later(tick, timing.firstMs);
  }

  const onVisibility = () => run();
  document.addEventListener('visibilitychange', onVisibility);

  return {
    /** Calls run (or the still picture shows) until stop(); a second start changes nothing. */
    start() {
      if (local.running) return;
      local.running = true;
      run();
    },
    stop() {
      local.running = false;
      halt();
    },
    /** Draws again after reduced motion changed. */
    refresh() {
      if (local.running) run();
    },
    /** For the tests: whether calls run, how many timers wait, how many calls so far. */
    get running() {
      return local.running;
    },
    get pending() {
      return local.timers.size;
    },
    get calls() {
      return local.calls;
    },
    /** The cities on the map, station by station (the exchange not among them). */
    get cities() {
      return [...cities];
    },
  };
}
