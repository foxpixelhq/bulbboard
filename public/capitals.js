// @ts-check
// The capitals on the exchange of the status screen (exchange.js): the stations of its metro map. The
// largest capitals of the world by the population of their metropolitan area, from about five million
// up, on every inhabited continent; a city that would sit on top of a larger neighbour on the map is
// left out (Singapore, beside Kuala Lumpur). Five more by choice: Canberra, so Oceania has its station,
// Warsaw, Bulbboard's home, Astana, where the line east from Warsaw goes (Moscow is not on the map,
// the eastern line), Kyiv (on the line east, close to Warsaw), and Istanbul, a station though
// not a capital: Turkey's is Ankara.
//
// Each: the city in English, its country, where it is (degrees east and north), its metropolitan
// population in millions (rounded, as an order of size: estimates of a metro area differ by source and
// year; it ranks the cities, nothing more). The map writes no names on its stations, so a
// capital has no side for one. A few stations are moved a little (`shift`, in map units: map.js) from where the city is, as a metro map does, so that a
// line between two of them runs straight instead of making a bend too small to see.

/**
 * @typedef {object} Capital
 * @property {string} city
 * @property {string} country
 * @property {number} lon degrees east, where the city is
 * @property {number} lat degrees north
 * @property {number} metro millions of people in its metropolitan area, rounded
 * @property {readonly [dx: number, dy: number]} [shift] how far its station is moved on the map, in map units
 */

/** @type {readonly Capital[]} */
export const CAPITALS = [
  // Asia
  { city: 'Astana', country: 'Kazakhstan', lon: 71.43, lat: 51.13, metro: 1.4, shift: [0, -4] },
  { city: 'Tokyo', country: 'Japan', lon: 139.69, lat: 35.68, metro: 37 },
  { city: 'New Delhi', country: 'India', lon: 77.21, lat: 28.61, metro: 33 },
  { city: 'Dhaka', country: 'Bangladesh', lon: 90.41, lat: 23.81, metro: 23 },
  { city: 'Beijing', country: 'China', lon: 116.41, lat: 39.9, metro: 22 },
  { city: 'Manila', country: 'Philippines', lon: 120.98, lat: 14.6, metro: 15 },
  { city: 'Jakarta', country: 'Indonesia', lon: 106.85, lat: -6.21, metro: 11 },
  { city: 'Bangkok', country: 'Thailand', lon: 100.5, lat: 13.76, metro: 11, shift: [0, -1] },
  { city: 'Seoul', country: 'South Korea', lon: 126.98, lat: 37.57, metro: 10, shift: [0, -9] },
  { city: 'Tehran', country: 'Iran', lon: 51.39, lat: 35.69, metro: 10 },
  { city: 'Kuala Lumpur', country: 'Malaysia', lon: 101.69, lat: 3.14, metro: 9, shift: [-4, 0] },
  { city: 'Riyadh', country: 'Saudi Arabia', lon: 46.68, lat: 24.71, metro: 8 },
  // Africa
  { city: 'Cairo', country: 'Egypt', lon: 31.24, lat: 30.04, metro: 22 },
  { city: 'Kinshasa', country: 'Democratic Republic of the Congo', lon: 15.27, lat: -4.44, metro: 17 },
  { city: 'Luanda', country: 'Angola', lon: 13.23, lat: -8.84, metro: 10, shift: [7, 0] },
  { city: 'Khartoum', country: 'Sudan', lon: 32.56, lat: 15.5, metro: 6, shift: [-4, 0] },
  { city: 'Addis Ababa', country: 'Ethiopia', lon: 38.74, lat: 9.03, metro: 6, shift: [-4, 0] },
  { city: 'Abidjan', country: 'Côte d’Ivoire', lon: -4.01, lat: 5.36, metro: 6, shift: [1, 0] },
  { city: 'Nairobi', country: 'Kenya', lon: 36.82, lat: -1.29, metro: 5, shift: [3, 0] },
  // Europe
  { city: 'Kyiv', country: 'Ukraine', lon: 30.52, lat: 50.45, metro: 3, shift: [0, -7] },
  { city: 'Istanbul', country: 'Turkey', lon: 28.98, lat: 41.01, metro: 16, shift: [8, 0] },
  { city: 'Paris', country: 'France', lon: 2.35, lat: 48.86, metro: 11 },
  { city: 'London', country: 'United Kingdom', lon: -0.13, lat: 51.51, metro: 10, shift: [0, -3] },
  { city: 'Madrid', country: 'Spain', lon: -3.7, lat: 40.42, metro: 7 },
  { city: 'Warsaw', country: 'Poland', lon: 21.01, lat: 52.23, metro: 3 },
  // The Americas
  { city: 'Mexico City', country: 'Mexico', lon: -99.13, lat: 19.43, metro: 22, shift: [3, 0] },
  { city: 'Buenos Aires', country: 'Argentina', lon: -58.38, lat: -34.6, metro: 16, shift: [0, -5] },
  { city: 'Bogotá', country: 'Colombia', lon: -74.07, lat: 4.71, metro: 11, shift: [-6, 0] },
  { city: 'Lima', country: 'Peru', lon: -77.04, lat: -12.05, metro: 11, shift: [4, 0] },
  { city: 'Santiago', country: 'Chile', lon: -70.67, lat: -33.45, metro: 7 },
  { city: 'Washington, D.C.', country: 'United States', lon: -77.04, lat: 38.91, metro: 6 },
  // Oceania
  { city: 'Canberra', country: 'Australia', lon: 149.13, lat: -35.28, metro: 0.5 },
];
