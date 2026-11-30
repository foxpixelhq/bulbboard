// The exchange of the status screen without a browser: the capitals it draws (public/capitals.js), the
// metro map they make (public/exchange.js: where each station is, how the lines between them run, the
// way from each to the exchange), the map behind it (public/map.js, public/world.js), and who calls
// whom. What it draws, and that it pauses and stops, is in test/e2e/status-screen.spec.ts.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
// @ts-expect-error: plain JavaScript served to the page, without types.
import { CAPITALS as capitals } from '../public/capitals.js';
// @ts-expect-error: plain JavaScript served to the page, without types.
import * as exchange from '../public/exchange.js';
// @ts-expect-error: plain JavaScript served to the page, without types.
import * as map from '../public/map.js';
// @ts-expect-error: plain JavaScript served to the page, without types.
import { LAND } from '../public/world.js';

type Point = [number, number];
interface Capital {
  city: string;
  country: string;
  lon: number;
  lat: number;
  metro: number;
  shift?: [number, number];
}
interface Line {
  name: string;
  colour: string;
  stops: Array<[string, ('s' | 'd')?, Point[]?]>;
}
interface Network {
  stations: Map<string, { capital: Capital; at: Point; lines: string[] }>;
  stretches: Array<{ line: string; from: string; to: string; points: Point[] }>;
}
type Call = { caller: number; callee: number };
const CAPITALS = capitals as readonly Capital[];
interface MapData {
  width: number;
  height: number;
  land: string;
  hub: string;
  lines: Array<{ name: string; colour: string; paths: string[] }>;
  stations: Array<{ city: string; x: number; y: number; lines: string[]; hub: boolean; interchange: boolean }>;
  look: unknown;
}
const { HUB, BEND, LINES, LOOK, lookVars, mulberry32, calls, network, routeToHub, octilinear, travel, roundedPath, mapData } = exchange as {
  mapData: () => MapData;
  LOOK: { lines: { minPx: number; widthCq: number } };
  lookVars: () => Record<string, string>;
  HUB: string;
  BEND: number;
  LINES: readonly Line[];
  mulberry32: (seed: number) => () => number;
  calls: (count: number, random: () => number) => { nextCall(busy: ReadonlySet<number>): Call | null };
  network: () => Network;
  routeToHub: (net: Network, city: string) => Point[];
  octilinear: (a: Point, b: Point, via: 's' | 'd') => Point[];
  travel: (points: Point[]) => Array<{ at: Point; share: number }>;
  roundedPath: (points: Point[]) => string;
};
const { MAP_WIDTH, MAP_HEIGHT, BOUNDS, project } = map as {
  MAP_WIDTH: number;
  MAP_HEIGHT: number;
  BOUNDS: { west: number; east: number; south: number; north: number };
  project: (lon: number, lat: number) => Point;
};
/** Russia's land in the map's units (scripts/russia-outline.ts, from Natural Earth's public-domain countries). */
const russia = JSON.parse(readFileSync(new URL('./fixtures/russia-outline.json', import.meta.url), 'utf8')) as { source: string; rings: Point[][] };
const css = readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');
/** The colour tokens live in their own file (public/palette.css), not in styles.css. */
const palette = readFileSync(new URL('../public/palette.css', import.meta.url), 'utf8');

/** The runs of a polyline, as [dx, dy]. */
const runs = (points: Point[]) => points.slice(1).map((p, i): Point => [p[0] - points[i]![0], p[1] - points[i]![1]]);
/** A run's angle in degrees, 0 to 360. */
const angle = ([dx, dy]: Point) => (((Math.atan2(dy, dx) * 180) / Math.PI) % 360 + 360) % 360;
const octilinearRun = (run: Point) => Math.abs(angle(run) / 45 - Math.round(angle(run) / 45)) < 1e-9;

describe('the capitals', () => {
  it('are the largest of the world, about two dozen, and Warsaw', () => {
    assert.ok(CAPITALS.length >= 20 && CAPITALS.length <= 32, `${CAPITALS.length} capitals`);
    assert.ok(CAPITALS.some((c) => c.city === 'Warsaw' && c.country === 'Poland'), 'Warsaw');
    // From about five million up, but for those chosen on purpose.
    for (const c of CAPITALS) if (!['Warsaw', 'Canberra', 'Astana', 'Kyiv'].includes(c.city)) assert.ok(c.metro >= 5, `${c.city}: ${c.metro} million`);
    for (const big of ['Tokyo', 'New Delhi', 'Dhaka', 'Cairo', 'Beijing', 'Mexico City']) assert.ok(CAPITALS.some((c) => c.city === big), big);
  });

  it('come from every inhabited continent', () => {
    for (const city of ['Tokyo', 'Cairo', 'London', 'Washington, D.C.', 'Buenos Aires', 'Canberra']) assert.ok(CAPITALS.some((c) => c.city === city), city);
  });

  it('each have a name, a country, a place in the world and a size, and no side for a name', () => {
    for (const c of CAPITALS) {
      assert.ok(c.city.length > 0 && c.city === c.city.trim(), `a name: ${JSON.stringify(c.city)}`);
      assert.ok(c.country.length > 0, `${c.city} has its country`);
      assert.ok(Math.abs(c.lat) <= 90 && Math.abs(c.lon) <= 180, `${c.city} is on Earth`);
      assert.ok(c.metro > 0, `${c.city} has people`);
      assert.deepEqual(Object.keys(c).filter((k) => ['side', 'narrow', 'short'].includes(k)), [], `${c.city}: the map writes no names, so nothing says where one goes`);
      // A metro map moves a station a little, never to another place.
      if (c.shift) assert.ok(Math.hypot(...c.shift) <= 10, `${c.city} moved by ${c.shift}`);
    }
    const cities = CAPITALS.map((c) => c.city);
    assert.deepEqual(cities.filter((city, i) => cities.indexOf(city) !== i), [], 'no city twice');
    assert.equal(/exchange-(plate|name|short|long)|data-narrow|data-side|--plate/.test(css), false, 'nor does the page’s style have a rule for a name');
  });

  it('stay a small file the page loads at once', () => {
    assert.ok(statSync(new URL('../public/capitals.js', import.meta.url)).size < 10_000);
  });
});

describe('the eastern line', () => {
  it('has no Moscow: not as a capital, on a line, in the map data', () => {
    const everything = JSON.stringify([CAPITALS, LINES, mapData()]);
    assert.doesNotMatch(everything, /moscow|moskw/i);
    assert.equal(CAPITALS.some((c) => c.country === 'Russia'), false);
  });

  it('runs from Warsaw through Kyiv to Astana, in Kazakhstan where it is, and on to Beijing, Seoul and Tokyo', () => {
    const astana = CAPITALS.find((c) => c.city === 'Astana')!;
    assert.equal(astana.country, 'Kazakhstan');
    assert.ok(Math.abs(astana.lon - 71.43) < 0.1 && Math.abs(astana.lat - 51.13) < 0.1, 'its real coordinates');
    const east = LINES.find((l) => l.stops[0]![0] === HUB && l.stops[1]![0] === 'Kyiv');
    assert.ok(east, 'a line from Warsaw whose first stop is Kyiv');
    assert.deepEqual(east.stops.slice(0, 6).map(([city]) => city), ['Warsaw', 'Kyiv', 'Astana', 'Beijing', 'Seoul', 'Tokyo']);
    const net = network();
    assert.ok(net.stations.get('Astana')!.lines.includes(east.colour));
    assert.equal(net.stretches.some((s) => s.from === 'Astana' && s.to === 'Beijing'), true);
  });
});

/** Points along a drawn line path (M, L and Q of roundedPath), a step of about half a map unit apart. */
function along(d: string): Point[] {
  const out: Point[] = [];
  let at: Point = [0, 0];
  for (const [, cmd, args] of d.matchAll(/([MLQ])([^MLQ]*)/g)) {
    const n = args!.trim().split(' ').map(Number);
    if (cmd === 'M') out.push((at = [n[0]!, n[1]!]));
    else {
      const steps = Math.ceil(Math.hypot(n.at(-2)! - at[0], n.at(-1)! - at[1]) * 2);
      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        out.push(cmd === 'L' ? [at[0] + (n[0]! - at[0]) * t, at[1] + (n[1]! - at[1]) * t] : [(1 - t) ** 2 * at[0] + 2 * (1 - t) * t * n[0]! + t * t * n[2]!, (1 - t) ** 2 * at[1] + 2 * (1 - t) * t * n[1]! + t * t * n[3]!]);
      }
      at = [n.at(-2)!, n.at(-1)!];
    }
  }
  return out;
}
const distance = (p: Point, a: Point, b: Point) => {
  const len2 = (b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2;
  const t = len2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) / len2)) : 0;
  return Math.hypot(p[0] - (a[0] + t * (b[0] - a[0])), p[1] - (a[1] + t * (b[1] - a[1])));
};
/** How far a point is from Russia's land: 0 inside it, else the distance to its nearest border. */
function fromRussia(p: Point): number {
  let nearest = Infinity;
  for (const ring of russia.rings) {
    let inside = false;
    ring.forEach((a, i) => {
      const b = ring[(i + 1) % ring.length]!;
      if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
      nearest = Math.min(nearest, distance(p, a, b));
    });
    if (inside) return 0;
  }
  return nearest;
}

describe('the lines keep out of Russia', () => {
  /** Clear of the border by this much, in map units (a degree of longitude is 3.3). */
  const CLEAR = 3;
  /** Moscow, as the map would draw it, though nothing is drawn there. */
  const moscow = project(37.62, 55.75);
  const drawn = mapData().lines.flatMap((l) => l.paths.map((d) => ({ name: l.name, path: along(d) })));

  it('has Russia’s land from a named source, and it is where Russia is', () => {
    assert.match(russia.source, /Natural Earth.*public domain.*Russia/);
    assert.ok(russia.rings.length > 10);
    assert.equal(fromRussia(moscow), 0, 'Moscow');
    assert.equal(fromRussia(project(20.5, 54.7)), 0, 'Kaliningrad');
    assert.equal(fromRussia(project(49.1, 55.8)), 0, 'Kazan');
    assert.ok(fromRussia(project(34, 45)) > 0, 'Crimea is Ukraine’s in this outline (Natural Earth’s Ukrainian point of view)');
    assert.match(russia.source, /Ukrainian point of view, Crimea not in Russia/);
    assert.equal(fromRussia(project(135.1, 48.5)), 0, 'Khabarovsk');
    for (const [city, lon, lat] of [['Warsaw', 21.01, 52.23], ['Kyiv', 30.52, 50.45], ['Astana', 71.43, 51.13], ['Minsk', 27.56, 53.9], ['Beijing', 116.41, 39.9]] as const) {
      assert.ok(fromRussia(project(lon, lat)) > 0, `${city} is not in Russia`);
    }
  });

  it('is told by the check itself: the eastern line as it ran along one row, over Russia, fails it', () => {
    const old = along(roundedPath([[500, 122], [532, 122], [667, 122], [765, 122], [816, 173]]));
    assert.ok(old.some((p) => fromRussia(p) < CLEAR), 'a line along Warsaw, Kyiv, Astana is in Russia');
    assert.ok(Math.min(...old.map((p) => Math.hypot(p[0] - moscow[0], p[1] - moscow[1]))) < 20, 'and passes within 20 units of Moscow');
  });

  it('no line crosses Russia’s land, on the path as it is drawn, or comes within a margin of its border', () => {
    assert.ok(drawn.length >= 20);
    for (const { name, path } of drawn) {
      const worst = path.reduce((a, b) => (fromRussia(b) < fromRussia(a) ? b : a));
      assert.ok(fromRussia(worst) >= CLEAR, `${name}: ${worst.map((n) => n.toFixed(1))} is ${fromRussia(worst).toFixed(1)} from Russia`);
    }
  });

  it('keeps every line 20 map units from where Moscow would be', () => {
    for (const { name, path } of drawn) {
      const near = Math.min(...path.map((p) => Math.hypot(p[0] - moscow[0], p[1] - moscow[1])));
      assert.ok(near >= 20, `${name} passes ${near.toFixed(1)} from Moscow`);
    }
  });

  it('runs the eastern line from Kyiv down to the Black Sea and on east below the Caucasus, not along Warsaw’s row', () => {
    const net = network();
    const [kyivAstana] = net.stretches.filter((s) => s.from === 'Kyiv' && s.to === 'Astana');
    const ys = kyivAstana!.points.map((p) => p[1]);
    assert.ok(Math.max(...ys) >= 165, 'it goes south as far as the Caucasus and the Caspian');
    assert.ok(kyivAstana!.points.slice(1, -1).every((p) => p[1] >= net.stations.get('Astana')!.at[1]), 'and comes up to Astana from the south');
  });
});

describe('Kyiv', () => {
  it('is a station on a line from Warsaw, in Ukraine, where it is, and on the way east', () => {
    const kyiv = CAPITALS.find((c) => c.city === 'Kyiv')!;
    assert.equal(kyiv.country, 'Ukraine');
    assert.ok(Math.abs(kyiv.lon - 30.52) < 0.1 && Math.abs(kyiv.lat - 50.45) < 0.1, 'its real coordinates');
    const net = network();
    const line = LINES.find((l) => l.stops[0]![0] === HUB && l.stops[1]![0] === 'Kyiv');
    assert.ok(line, 'a line whose first stop after Warsaw is Kyiv');
    assert.ok(net.stations.get('Kyiv')!.lines.includes(line.colour));
    assert.equal(net.stretches.some((s) => s.from === 'Warsaw' && s.to === 'Kyiv'), true);
    assert.equal(routeToHub(net, 'Astana').length >= 2, true);
  });
});

describe('Istanbul', () => {
  it('is a station on the Nile line between Warsaw and Cairo, and no data calls it a capital', () => {
    const istanbul = CAPITALS.find((c) => c.city === 'Istanbul')!;
    assert.equal(istanbul.country, 'Turkey');
    assert.equal(CAPITALS.some((c) => c.city === 'Ankara'), false, 'Ankara is not on the map');
    const nile = LINES.find((l) => l.name === 'Nile')!;
    const stops = nile.stops.map(([city]) => city);
    assert.deepEqual(stops.slice(0, 3), ['Warsaw', 'Istanbul', 'Cairo']);
    const net = network();
    assert.ok(net.stations.get('Istanbul')!.lines.includes(nile.colour));
    assert.deepEqual(routeToHub(net, 'Istanbul')[0], net.stations.get('Istanbul')!.at);
    const station = mapData().stations.find((s) => s.city === 'Istanbul')!;
    assert.deepEqual(Object.keys(station).filter((k) => /capital/i.test(k)), [], 'no field says it is a capital');
  });
});

describe('the map', () => {
  it('puts every capital inside it, clear of its edges', () => {
    const net = network();
    for (const [city, { at, capital }] of net.stations) {
      assert.ok(capital.lon > BOUNDS.west && capital.lon < BOUNDS.east && capital.lat > BOUNDS.south && capital.lat < BOUNDS.north, `${city} is in the map's part of the world`);
      const [x, y] = at;
      assert.ok(x >= 0.05 * MAP_WIDTH && x <= 0.95 * MAP_WIDTH && y >= 0.05 * MAP_HEIGHT && y <= 0.95 * MAP_HEIGHT, `${city} at ${x}, ${y}`);
    }
  });

  it('has Warsaw on the meridian down its middle, and its corners where the bounds are', () => {
    assert.equal(Math.round(project(21.01, 52.23)[0]), MAP_WIDTH / 2);
    assert.deepEqual(project(BOUNDS.west, BOUNDS.north).map(Math.round), [0, 0]);
    assert.deepEqual(project(BOUNDS.east, BOUNDS.south).map(Math.round), [MAP_WIDTH, MAP_HEIGHT]);
  });

  it('draws the land as one small path, inside the map but for the margin it is cut at', () => {
    assert.ok(statSync(new URL('../public/world.js', import.meta.url)).size < 30_000, 'under 30 KB');
    assert.match(LAND, /^M[\d -]+l[\d -]+z/);
    let [x, y] = [0, 0];
    let start: Point = [0, 0];
    for (const [, cmd, args] of (LAND as string).matchAll(/([Mmlz])([^Mmlz]*)/g)) {
      // A closed ring leaves the pen where it started; the next ring moves from there.
      if (cmd === 'z') [x, y] = start;
      const nums = (args!.match(/-?\d+/g) ?? []).map(Number);
      for (let i = 0; i < nums.length; i += 2) {
        if (cmd === 'M') [x, y] = [nums[i]!, nums[i + 1]!];
        else [x, y] = [x + nums[i]!, y + nums[i + 1]!];
        if (i === 0 && (cmd === 'M' || cmd === 'm')) start = [x, y];
        assert.ok(x >= -10 && x <= MAP_WIDTH + 10 && y >= -10 && y <= MAP_HEIGHT + 10, `a point of the land at ${x}, ${y}`);
      }
    }
  });

  it('is as wide for its height in the CSS as in map.js: the CSS reads it from lookVars(), which takes it from map.js', () => {
    assert.match(css, /\.exchange-stage \{[^}]*aspect-ratio: var\(--map-aspect\);/);
    const vars = lookVars();
    assert.equal(vars['--map-aspect'], `${MAP_WIDTH} / ${MAP_HEIGHT}`);
    assert.equal(Number(vars['--map-ratio']), MAP_WIDTH / MAP_HEIGHT);
  });
});

describe('the metro lines', () => {
  const net = network();

  it('run level, upright or at 45 degrees, every stretch of every line', () => {
    assert.ok(net.stretches.length >= 20);
    for (const { line, from, to, points } of net.stretches) {
      for (const run of runs(points)) {
        assert.ok(Math.hypot(...run) > 0, `${line}: ${from} to ${to} has a run of no length`);
        assert.ok(octilinearRun(run), `${line}: ${from} to ${to} runs at ${angle(run).toFixed(1)} degrees`);
      }
    }
  });

  it('bend only where there is room for a rounded bend', () => {
    for (const { line, from, to, points } of net.stretches) {
      for (const run of runs(points)) assert.ok(Math.hypot(...run) >= BEND, `${line}: ${from} to ${to} has a run of ${Math.hypot(...run).toFixed(1)}`);
    }
  });

  it('octilinear() makes a straight run and a diagonal one, in the order asked', () => {
    assert.deepEqual(octilinear([0, 0], [30, 10], 's'), [[0, 0], [20, 0], [30, 10]]);
    assert.deepEqual(octilinear([0, 0], [30, 10], 'd'), [[0, 0], [10, 10], [30, 10]]);
    assert.deepEqual(octilinear([0, 0], [10, -10], 's'), [[0, 0], [10, -10]]);
    assert.deepEqual(octilinear([0, 0], [0, 25], 'd'), [[0, 0], [0, 25]]);
    for (let i = 0; i < 200; i++) {
      const b: Point = [Math.round(Math.sin(i) * 300), Math.round(Math.cos(i * 1.7) * 200)];
      if (b[0] || b[1]) for (const via of ['s', 'd'] as const) for (const run of runs(octilinear([0, 0], b, via))) assert.ok(octilinearRun(run), `to ${b} via ${via}`);
    }
  });

  it('reach every station, and every station reaches the exchange along them', () => {
    const served = new Set(LINES.flatMap((l) => l.stops.map(([city]) => city)));
    assert.deepEqual(CAPITALS.map((c) => c.city).filter((city) => !served.has(city)), [], 'a station on no line');
    assert.equal(HUB, 'Warsaw');
    for (const city of net.stations.keys()) {
      if (city === HUB) continue;
      const route = routeToHub(net, city);
      assert.deepEqual(route[0], net.stations.get(city)!.at, `${city}'s route starts at it`);
      assert.deepEqual(route.at(-1), net.stations.get(HUB)!.at, `${city}'s route ends at the exchange`);
      for (const run of runs(route)) assert.ok(octilinearRun(run), `${city}'s route runs at ${angle(run)} degrees`);
    }
  });

  it('meet at interchanges: the exchange, where every line but a cross line starts, and stations two lines share', () => {
    const hub = net.stations.get(HUB)!;
    assert.ok(hub.lines.length >= 4, `${hub.lines.length} lines at the exchange`);
    const interchanges = [...net.stations].filter(([city, s]) => city !== HUB && s.lines.length > 1).map(([city]) => city);
    assert.ok(interchanges.length >= 2, `interchanges: ${interchanges}`);
  });

  it('are drawn slim in one quiet tone, a single token of the palette, not a colour a line', () => {
    assert.equal(/\[data-line/.test(css), false, 'no rule gives a line a colour of its own');
    assert.equal(/^\.metro-lines \{[^}]*\bstroke:/m.test(css), false, 'the lines have no stroke of their own');
    const base = css.match(/^\.metro-base \{([^}]*)\}/m);
    assert.ok(base, 'one rule for the whole drawing');
    const stroke = base[1]!.match(/stroke:\s*([^;]+);/);
    assert.ok(stroke, 'which sets the stroke');
    assert.match(stroke[1]!, /^var\(--[a-z-]+\)$/, 'in a token, no colour of its own');
    assert.ok(new RegExp(`^\\s*${stroke[1]!.slice(4, -1)}:`, 'm').test(palette), `${stroke[1]} is defined in palette.css`);
    const { lines } = LOOK;
    assert.ok(lines.minPx <= 1.25 && lines.widthCq <= 0.25, `slim: max(${lines.minPx}px, ${lines.widthCq}cqw)`);
    assert.match(css.match(/^\.metro-lines \{([^}]*)\}/m)![1]!, /stroke-width:\s*var\(--map-line-width\)/, 'and the CSS reads that width');
  });

  it('carry a light through each bend as the line is drawn, from one end to the other', () => {
    const route: Point[] = [[0, 0], [40, 0], [70, 30], [70, 80]];
    const path = travel(route);
    assert.deepEqual(path[0], { at: [0, 0], share: 0 });
    assert.deepEqual(path.at(-1), { at: [70, 80], share: 1 });
    for (let i = 1; i < path.length; i++) assert.ok(path[i]!.share > path[i - 1]!.share, 'onward');
    // The bend at [40, 0] is cut by the radius: the light passes inside the corner, as the line does.
    assert.ok(!path.some(({ at }) => at[0] === 40 && at[1] === 0), 'not through the sharp corner');
    assert.match(roundedPath(route), /^M0 0L\d+(\.\d+)? 0Q40 0 /);
  });
});

describe('the map as a module of its own, for the site', () => {
  const imports = (file: string) => [...readFileSync(new URL(`../public/${file}`, import.meta.url), 'utf8').matchAll(/^\s*import\b[^;]*?from\s+'([^']+)'/gm)].map((m) => m[1]);

  it('imports nothing of the app: the drawing code only its three data files, they nothing at all', () => {
    assert.deepEqual(imports('exchange.js').sort(), ['./capitals.js', './map.js', './world.js']);
    for (const data of ['capitals.js', 'map.js', 'world.js']) assert.deepEqual(imports(data), [], `${data} imports nothing`);
  });

  it('gives the whole map as plain data: the land, each line’s paths, each station', () => {
    const data = mapData();
    assert.deepEqual(JSON.parse(JSON.stringify(data)), data, 'JSON all the way down');
    assert.deepEqual([data.width, data.height, data.land, data.hub], [MAP_WIDTH, MAP_HEIGHT, LAND, HUB]);
    assert.deepEqual(data.lines.map((l) => l.colour), LINES.map((l) => l.colour));
    for (const line of data.lines) {
      assert.equal(line.paths.length, LINES.find((l) => l.colour === line.colour)!.stops.length - 1, `${line.name}: a path a stretch`);
      for (const d of line.paths) assert.match(d, /^M[\d.]+ [\d.]+(L[\d.]+ [\d.]+(Q[\d.]+ [\d.]+ [\d.]+ [\d.]+)?)+$/);
    }
    assert.deepEqual(data.stations.map((s) => s.city).sort(), CAPITALS.map((c) => c.city).sort());
    const net = network();
    for (const s of data.stations) assert.deepEqual([s.x, s.y], net.stations.get(s.city)!.at, s.city);
    assert.deepEqual(data.stations.filter((s) => s.hub).map((s) => s.city), [HUB]);
    assert.deepEqual(data.look, LOOK, 'the look it is drawn in, for the site');
    for (const s of data.stations) assert.deepEqual(Object.keys(s).sort(), ['city', 'country', 'hub', 'interchange', 'lines', 'x', 'y'], `${s.city}: no name placement`);
  });
});

describe('the calls', () => {
  const count = CAPITALS.length - 1;

  it('call between free stations only, and never the same two twice in a row', () => {
    const turns = calls(count, mulberry32(3));
    let last: Call | null = null;
    for (let i = 0; i < 2000; i++) {
      // Every other call while the last one still holds its two stations.
      const busy: Set<number> = new Set<number>(last && i % 2 ? [last.caller, last.callee] : []);
      const call: Call = turns.nextCall(busy)!;
      assert.ok(call.caller !== call.callee, 'a station does not call itself');
      assert.ok(call.caller >= 0 && call.caller < count && call.callee >= 0 && call.callee < count);
      assert.ok(!busy.has(call.caller) && !busy.has(call.callee), 'a station in a call takes no other');
      if (last) assert.ok(![call.caller, call.callee].every((s) => [last!.caller, last!.callee].includes(s)), 'not the same two again');
      last = call;
    }
    assert.equal(turns.nextCall(new Set(Array.from({ length: count - 1 }, (_, i) => i))), null, 'no call with one free station');
  });

  it('reach every station over a while', () => {
    const turns = calls(count, mulberry32(11));
    const seen = new Set<number>();
    for (let i = 0; i < 500; i++) {
      const { caller, callee } = turns.nextCall(new Set())!;
      seen.add(caller).add(callee);
    }
    assert.equal(seen.size, count);
  });

  it('are the same for the same seed', () => {
    const play = (seed: number) => {
      const turns = calls(count, mulberry32(seed));
      return Array.from({ length: 30 }, () => turns.nextCall(new Set()));
    };
    assert.deepEqual(play(42), play(42));
    assert.notDeepEqual(play(43), play(42));
  });

  it('need someone to call', () => {
    assert.throws(() => calls(2, mulberry32(1)), /has nobody to call/);
  });
});
