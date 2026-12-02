// What the update tab of a Homebrew or npm install runs. One place, so the terminal that
// runs it and the Update window that shows it cannot disagree.
import path from 'node:path';
import { parseVersion } from './versions.ts';

/** What a Homebrew or npm update runs: the binary, its arguments, the same as one line of text, and the manager's folder, first on PATH. */
export interface UpdateCommand {
  file: string;
  args: string[];
  text: string;
  dir: string;
}

/**
 * The script of a Homebrew update. Homebrew refreshes its taps only every HOMEBREW_AUTO_UPDATE_SECS (24 hours by
 * default) and not at all with HOMEBREW_NO_AUTO_UPDATE, so `brew upgrade` alone can say "already installed" for a
 * version the tap has had for hours: `brew update` first makes brew see the formula the check read. brew is `$0`,
 * an argument, never part of the script's text.
 */
export const BREW_SCRIPT = '"$0" update && "$0" upgrade foxpixelhq/tap/bulbboard';

/**
 * The only place the command of an update tab is made: exactly
 * `brew update && brew upgrade foxpixelhq/tap/bulbboard` (through /bin/sh, with brew's own path as `$0`), or
 * `npm install -g bulbboard@X.Y.Z --no-fund --no-audit` for a version that is a plain X.Y.Z. Null for any other
 * version, so a version that is not one never reaches a command line.
 */
export function updateCommand(spec: { manager: 'brew' | 'npm'; version: string; bin: string }): UpdateCommand | null {
  const version = parseVersion(spec.version) ? spec.version : null;
  if (version === null || !path.isAbsolute(spec.bin)) return null;
  const dir = path.dirname(spec.bin);
  if (spec.manager === 'brew') return { file: '/bin/sh', args: ['-c', BREW_SCRIPT, spec.bin], text: 'brew update && brew upgrade foxpixelhq/tap/bulbboard', dir };
  if (spec.manager === 'npm') {
    return { file: spec.bin, args: ['install', '-g', `bulbboard@${version}`, '--no-fund', '--no-audit'], text: `npm install -g bulbboard@${version} --no-fund --no-audit`, dir };
  }
  return null;
}

/**
 * The line of brew's or npm's own output that says why an update did not happen: the last one that starts with
 * `Error:` or `Warning:` (brew), `npm error` or `npm ERR!` (npm), else the last line with text. npm's closing
 * "A complete log of this run can be found in: …" says nothing about why, so it is not one of them. Terminal escapes
 * and control characters are gone, and it is short: it is quoted on the page. Null when there was no output.
 */
export function managerSaid(output: string): string | null {
  const lines = output
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-_]/g, '')
    .split(/\r\n|\r|\n/)
    .map((line) => line.replace(/[\x00-\x1f\x7f]+/g, ' ').trim())
    .filter((line) => line && !/^npm (?:error|ERR!) A complete log of this run/.test(line));
  const said = lines.findLast((line) => /^(?:Error:|Warning:|npm error\b|npm ERR!)/.test(line)) ?? lines.at(-1) ?? null;
  return said === null ? null : said.length > 200 ? `${said.slice(0, 199)}…` : said;
}
