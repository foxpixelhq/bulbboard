// Versions as the updater reads them: plain X.Y.Z, comparison, Node's `engines` ranges. Pure, so the registry
// check (src/registry.ts), the update tab's command (src/updateCommand.ts) and the updater share one reading.
import { isRecord } from './parsers/errors.ts';

export interface Version {
  major: number;
  minor: number;
  patch: number;
}

/** X.Y.Z, digits only and no leading zeros: no pre-releases, no build metadata. */
const VERSION = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;

export function parseVersion(text: string): Version | null {
  const match = VERSION.exec(text);
  return match ? { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) } : null;
}

/** A release tag is exactly vX.Y.Z. */
export function tagVersion(tag: string): Version | null {
  return tag.startsWith('v') ? parseVersion(tag.slice(1)) : null;
}

export function compareVersions(a: Version, b: Version): number {
  return a.major - b.major || a.minor - b.minor || a.patch - b.patch;
}

export const versionText = (v: Version): string => `${v.major}.${v.minor}.${v.patch}`;

/** The version in a package.json's text, or null. */
export function packageVersion(text: string): string | null {
  try {
    const json: unknown = JSON.parse(text);
    return isRecord(json) && typeof json.version === 'string' && parseVersion(json.version) ? json.version : null;
  } catch {
    return null;
  }
}

/**
 * Whether a Node version is in a package.json `engines` range: comparators (>=, >, <=, <, =), partial
 * versions, ^ and ~, x and *, spaces for "and", || for "or". Null for anything else, so a range
 * Bulbboard cannot read refuses the update instead of passing it.
 */
export function inRange(version: string, range: string): boolean | null {
  const v = parseVersion(version);
  if (!v) return null;
  let any = false;
  for (const set of range.split('||')) {
    let all = true;
    for (const comparator of set.trim().split(/\s+/).filter(Boolean)) {
      const fits = matches(v, comparator);
      if (fits === null) return null;
      all &&= fits;
    }
    any ||= all;
  }
  return any;
}

function matches(v: Version, comparator: string): boolean | null {
  const m = /^(>=|<=|>|<|=|\^|~)?v?(\d+|[xX*])(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?$/.exec(comparator);
  if (!m) return null;
  const op = m[1] ?? '=';
  const [major, minor, patch] = [m[2], m[3], m[4]].map((p) => (p === undefined || /^[xX*]$/.test(p) ? null : Number(p)));
  if (major === null || major === undefined) return op !== '<' && op !== '>';
  const low = { major, minor: minor ?? 0, patch: patch ?? 0 };
  // The first version past a partial one: 24 is 25.0.0, 24.2 is 24.3.0.
  const past = minor == null ? { major: major + 1, minor: 0, patch: 0 } : patch == null ? { major, minor: minor + 1, patch: 0 } : null;
  const from = compareVersions(v, low) >= 0;
  const below = (end: Version) => compareVersions(v, end) < 0;
  switch (op) {
    case '>=':
      return from;
    case '<':
      return !from;
    case '>':
      return past ? !below(past) : compareVersions(v, low) > 0;
    case '<=':
      return past ? below(past) : compareVersions(v, low) <= 0;
    case '~':
      return from && below(minor == null ? { major: major + 1, minor: 0, patch: 0 } : { major, minor: minor + 1, patch: 0 });
    case '^':
      if (major > 0 || minor == null) return from && below({ major: major + 1, minor: 0, patch: 0 });
      if (minor > 0 || patch == null) return from && below({ major: 0, minor: minor + 1, patch: 0 });
      return from && below({ major: 0, minor: 0, patch: patch + 1 });
    default:
      return past ? from && below(past) : compareVersions(v, low) === 0;
  }
}

/** The `engines.node` range in a package.json's text; null when there is none. */
export function nodeRange(text: string): string | null {
  try {
    const json: unknown = JSON.parse(text);
    const engines = isRecord(json) && isRecord(json.engines) ? json.engines : null;
    return engines && typeof engines.node === 'string' ? engines.node : null;
  } catch {
    return null;
  }
}

