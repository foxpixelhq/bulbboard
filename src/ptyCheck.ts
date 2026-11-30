import { repairSpawnHelpers } from './ptyHelper.ts';
import { ptyLoadError } from './pty.ts';

/** What the terminals need from node-pty, as the server's Health, `setup` and the selftest report it. */
export interface PtyCheck {
  /** The spawn-helper files this call made executable. */
  changed: string[];
  /** Why terminals cannot work (a sentence with the fix), or null when they can. */
  problem: string | null;
}

/**
 * Makes node-pty's spawn-helper executable (the package ships it without +x and has no install script to
 * fix that), then tries to load node-pty. One function for the server's start, setup and the selftest.
 * Never throws. `dir` is node-pty's folder; left out, the installed one.
 */
export function checkPty(dir?: string | null): PtyCheck {
  const { changed, stuck } = dir === undefined ? repairSpawnHelpers() : repairSpawnHelpers(dir);
  if (stuck.length > 0) {
    const files = stuck.map((s) => s.file).join(' ');
    return {
      changed,
      problem: `Terminals will not work: node-pty's spawn-helper is not executable and cannot be changed (${stuck[0]!.error}). Run: sudo chmod +x ${files} (or install without sudo).`,
    };
  }
  return { changed, problem: ptyLoadError() };
}
