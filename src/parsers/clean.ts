import { scrub } from '../scrub.ts';

/** Control characters (ESC and the rest of C0 and C1), line and paragraph separators, zero-width and bidi marks. */
const UNSEEN = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;

/**
 * Text an agent or a git file wrote (a subagent's description, a shell command, a branch name), made safe to
 * keep and to show once, where it enters Bulbboard: control characters and line breaks become spaces (a
 * terminal escape or a forged line cannot ride along), secrets are replaced by their marker (src/scrub.ts), and
 * what is left is cut to `max` characters with an ellipsis. Only the first `max * 4` characters are looked at,
 * so a huge value costs no more than a small one. Anything that is not a string is an empty string.
 */
export function cleanText(raw: unknown, max: number): string {
  if (typeof raw !== 'string') return '';
  const flat = raw.slice(0, max * 4).replace(UNSEEN, ' ').replace(/\s+/g, ' ').trim();
  const clean = scrub(flat).text;
  return clean.length <= max ? clean : `${clean.slice(0, max - 1).trimEnd()}…`;
}
