import { chmodSync, existsSync, readdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

/** Where node-pty is installed, or null when it cannot be found. */
function nodePtyDir(): string | null {
  try {
    return path.dirname(createRequire(import.meta.url).resolve('node-pty/package.json'));
  } catch {
    return null;
  }
}

/**
 * node-pty's macOS prebuilds ship spawn-helper without the execute bit, and every pty.spawn then fails
 * with "posix_spawnp failed". The package has no install script (Homebrew and newer npm skip them), so the server, setup and
 * selftest (src/ptyCheck.ts) repair it. Covers the
 * prebuilt helpers and one compiled in place (build/Release). Returns the files it changed; never throws:
 * a helper it cannot change stays as it was, and the terminal's own error says so.
 */
export function ensureSpawnHelpersExecutable(dir: string | null = nodePtyDir()): string[] {
  return repairSpawnHelpers(dir).changed;
}

/** Like ensureSpawnHelpersExecutable, and also the helpers that are still not executable after the try (EPERM: a root-owned install). */
export function repairSpawnHelpers(dir: string | null = nodePtyDir()): { changed: string[]; stuck: { file: string; error: string }[] } {
  if (dir === null) return { changed: [], stuck: [] };
  const candidates: string[] = [path.join(dir, 'build', 'Release', 'spawn-helper')];
  try {
    const prebuilds = path.join(dir, 'prebuilds');
    for (const platform of readdirSync(prebuilds)) candidates.push(path.join(prebuilds, platform, 'spawn-helper'));
  } catch {
    // No prebuilds folder.
  }
  const changed: string[] = [];
  const stuck: { file: string; error: string }[] = [];
  for (const file of candidates) {
    try {
      if (!existsSync(file) || (statSync(file).mode & 0o111) === 0o111) continue;
      chmodSync(file, 0o755);
      changed.push(file);
    } catch (err) {
      // Read-only or root-owned install: not changed, and reported, so Health can say what to run.
      stuck.push({ file, error: (err as NodeJS.ErrnoException).code ?? 'EPERM' });
    }
  }
  return { changed, stuck };
}
