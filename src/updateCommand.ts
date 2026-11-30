// What the update tab of a Homebrew or npm install runs. One place, so the terminal that
// runs it and the Update window that shows it cannot disagree.
import path from 'node:path';
import { parseVersion } from './versions.ts';

/** What a Homebrew or npm update runs: the binary, its arguments, and the same as one line of text. */
export interface UpdateCommand {
  file: string;
  args: string[];
  text: string;
}

/**
 * The only place the command of an update tab is made: exactly
 * `brew upgrade foxpixelhq/tap/bulbboard`, or `npm install -g bulbboard@X.Y.Z --no-fund --no-audit` for a
 * version that is a plain X.Y.Z. Null for any other version, so a version that is not one never reaches a command line.
 */
export function updateCommand(spec: { manager: 'brew' | 'npm'; version: string; bin: string }): UpdateCommand | null {
  const version = parseVersion(spec.version) ? spec.version : null;
  if (version === null || !path.isAbsolute(spec.bin)) return null;
  if (spec.manager === 'brew') return { file: spec.bin, args: ['upgrade', 'foxpixelhq/tap/bulbboard'], text: 'brew upgrade foxpixelhq/tap/bulbboard' };
  if (spec.manager === 'npm') {
    return { file: spec.bin, args: ['install', '-g', `bulbboard@${version}`, '--no-fund', '--no-audit'], text: `npm install -g bulbboard@${version} --no-fund --no-audit` };
  }
  return null;
}

