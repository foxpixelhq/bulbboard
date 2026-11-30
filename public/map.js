// @ts-check
// The map behind the exchange on the status screen (exchange.js): where a place on Earth lands on it.
// A Miller cylindrical projection (a Mercator with its poles tamed, so the continents keep their
// familiar shapes without the far north swelling), cut to the part of the world the exchange's capitals
// live in: Alaska's tip to the Pacific edge of Japan and Australia, the south of Patagonia to the
// north of Scandinavia. Warsaw's meridian runs down the middle. The outline of the land in the same
// units is world.js (made by scripts/world-outline.ts with this projection).

/** The part of the world on the map, in degrees. */
export const BOUNDS = /** @type {const} */ ({ west: -130, east: 172, south: -50, north: 75 });

/** The map's width in its own units (the SVG viewBox); its height follows from the projection. */
export const MAP_WIDTH = 1000;

const RAD = Math.PI / 180;
/** Miller's y for a latitude, in radians of the equator. */
const miller = (/** @type {number} */ lat) => 1.25 * Math.log(Math.tan(Math.PI / 4 + 0.4 * lat * RAD));
/** Map units per radian of longitude. */
const SCALE = MAP_WIDTH / ((BOUNDS.east - BOUNDS.west) * RAD);

/** The map's height in its own units. */
export const MAP_HEIGHT = Math.round((miller(BOUNDS.north) - miller(BOUNDS.south)) * SCALE);

/**
 * Where a place lands on the map: x from its left edge, y from its top, in map units (not rounded).
 * @param {number} lon degrees east
 * @param {number} lat degrees north
 * @returns {[x: number, y: number]}
 */
export function project(lon, lat) {
  return [(lon - BOUNDS.west) * RAD * SCALE, (miller(BOUNDS.north) - miller(lat)) * SCALE];
}
