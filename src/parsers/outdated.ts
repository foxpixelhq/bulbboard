import { ParseError, isRecord, str } from './errors.ts';

const COMMAND = 'npm outdated --json';

/** Size of the step from current to latest. "not-installed" means node_modules has no copy. */
export type Bump = 'major' | 'minor' | 'patch' | 'other' | 'not-installed';

export interface OutdatedPackage {
  name: string;
  current: string | null;
  wanted: string | null;
  latest: string | null;
  /** The package.json that depends on it (differs per workspace). */
  dependent: string | null;
  bump: Bump;
}

/** npm ran but reported an error of its own, for example no network. */
export class NpmError extends Error {
  readonly code: string | null;

  constructor(message: string, code: string | null) {
    super(message);
    this.name = 'NpmError';
    this.code = code;
  }
}

const ORDER: Record<Bump, number> = { major: 0, minor: 1, patch: 2, other: 3, 'not-installed': 4 };

export function parseNpmOutdated(stdout: string): OutdatedPackage[] {
  if (stdout.trim() === '') return [];
  let raw: unknown;
  try {
    raw = JSON.parse(stdout);
  } catch {
    throw new ParseError(COMMAND, 'output is not JSON');
  }
  if (!isRecord(raw)) throw new ParseError(COMMAND, 'expected a JSON object');

  const error = raw.error;
  if (isRecord(error) && ('summary' in error || 'code' in error) && !('latest' in error)) {
    throw new NpmError(str(error.summary) ?? 'npm reported an error', str(error.code));
  }

  const packages: OutdatedPackage[] = [];
  for (const [name, value] of Object.entries(raw)) {
    // In a workspace npm prints an array: one entry per dependent package.json.
    for (const entry of Array.isArray(value) ? value : [value]) {
      if (!isRecord(entry)) continue;
      const current = str(entry.current);
      const latest = str(entry.latest);
      packages.push({
        name,
        current,
        wanted: str(entry.wanted),
        latest,
        dependent: str(entry.dependent),
        bump: bumpOf(current, latest),
      });
    }
  }
  return packages.sort((a, b) => ORDER[a.bump] - ORDER[b.bump] || a.name.localeCompare(b.name));
}

const VERSION = /^v?(\d+)\.(\d+)\.(\d+)/;

export function bumpOf(current: string | null, latest: string | null): Bump {
  if (current === null) return 'not-installed';
  const from = VERSION.exec(current);
  const to = latest === null ? null : VERSION.exec(latest);
  if (!from || !to) return 'other';
  const labels = ['major', 'minor', 'patch'] as const;
  for (let i = 0; i < labels.length; i++) {
    const a = Number(from[i + 1]);
    const b = Number(to[i + 1]);
    if (b > a) return labels[i]!;
    if (b < a) return 'other';
  }
  return 'other';
}
