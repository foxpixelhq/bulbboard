// Writes test/fixtures/russia-outline.json, Russia's land in the map's units, for the test that no line of the
// exchange crosses it (test/exchange.test.ts). The land layer (public/world.js) is one outline of all the land
// and has no borders, so the country comes from Natural Earth's 1:10m admin-0 countries in the Ukrainian
// point of view (public domain, https://www.naturalearthdata.com/about/terms-of-use/), the one in which
// Crimea is part of Ukraine and so not in this outline (there is no 1:50m file of that view). Run it again
// only when the map's projection or bounds change (public/map.js):
//
//   curl -L -o ne_10m_admin_0_countries_ukr.geojson \
//     https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_admin_0_countries_ukr.geojson
//   node scripts/russia-outline.ts ne_10m_admin_0_countries_ukr.geojson
//
// Each outer ring of the country is projected with the map's projection, cut to the map and simplified like the
// land (world-outline.ts) but finer, TOLERANCE 0.4 of a map unit, since a border is what the test measures
// against; coordinates are kept to a tenth of a unit.
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
// @ts-expect-error: plain JavaScript served to the page, without types.
import * as map from '../public/map.js';
import { clip, simplifyRing } from './world-outline.ts';

type Point = [number, number];
const { project, MAP_WIDTH, MAP_HEIGHT } = map as { project: (lon: number, lat: number) => Point; MAP_WIDTH: number; MAP_HEIGHT: number };

const TOLERANCE = 0.4;
const MARGIN = 6;

if (import.meta.main) {
  const [file] = process.argv.slice(2);
  if (!file) throw new Error('Usage: node scripts/russia-outline.ts <ne_10m_admin_0_countries_ukr.geojson>');
  const geo = JSON.parse(readFileSync(file, 'utf8')) as { features: Array<{ properties: { ADMIN: string }; geometry: { type: string; coordinates: unknown } }> };
  const russia = geo.features.find((f) => f.properties.ADMIN === 'Russia');
  if (!russia) throw new Error('No Russia in the file');
  const polygons = (russia.geometry.type === 'Polygon' ? [russia.geometry.coordinates] : russia.geometry.coordinates) as Array<Array<Array<[number, number]>>>;
  const rings: number[][][] = [];
  for (const [outer] of polygons) {
    if (!outer) continue;
    const cut = clip(outer.slice(0, -1).map(([lon, lat]) => project(lon, lat)), -MARGIN, -MARGIN, MAP_WIDTH + MARGIN, MAP_HEIGHT + MARGIN);
    if (cut.length < 3) continue;
    const simple = simplifyRing(cut, TOLERANCE);
    if (simple.length >= 3) rings.push(simple.map(([x, y]) => [Math.round(x * 10) / 10, Math.round(y * 10) / 10]));
  }
  const out = path.join(import.meta.dirname, '..', 'test', 'fixtures', 'russia-outline.json');
  const json = {
    source: 'Natural Earth 1:10m admin-0 countries, Ukrainian point of view, Crimea not in Russia (public domain, https://www.naturalearthdata.com), feature ADMIN = Russia',
    made: 'by scripts/russia-outline.ts: projected with public/map.js, cut to the map, simplified to 0.4 of a map unit',
    rings,
  };
  writeFileSync(out, '{\n  "source": ' + JSON.stringify(json.source) + ',\n  "made": ' + JSON.stringify(json.made) + ',\n  "rings": [\n' + rings.map((r) => '    ' + JSON.stringify(r)).join(',\n') + '\n  ]\n}\n');
  console.log(`${path.relative(process.cwd(), out)}: ${rings.length} rings, ${rings.reduce((n, r) => n + r.length, 0)} points`);
}
