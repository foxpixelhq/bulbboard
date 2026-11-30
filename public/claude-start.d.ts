// Types of claude-start.js for src/sources/claude.ts and the tests, which import it. Not served (the server sends
// plain .js, .css, .svg and .woff2 names) and not copied into the demo (scripts/build-demo.ts).
export const CANNOT_START: string;
export function cannotStart(spawnError: string, advice: string): string;
export function cannotStartShort(error: string | null | undefined): string | null;
