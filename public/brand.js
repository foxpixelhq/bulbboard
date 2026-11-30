// @ts-check
// The product's names for the page, as src/brand.ts has them (test/brand.test.ts holds them equal).

/** The name in use. */
export const CLI = 'bulbboard';
/** Where the GitHub links point (src/brand.ts REPO_URL; the brand test holds them equal). */
export const REPO_URL = 'https://github.com/foxpixelhq/bulbboard';

/** The Mac app's script message handler (mac/Bulbboard.swift). */
export const APP_HANDLER = `${CLI}App`;
/** The function on window the Mac app calls with an intent. */
export const APP_INTENT = `${CLI}Intent`;
