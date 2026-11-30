// Loaded with --import (NODE_OPTIONS) before src/main.ts: a slow disk, as on a Mac under load. While the
// file named by BULBBOARD_TEST_SLOW_RENAMES exists and holds "<file name> <ms>", a rename onto a file
// of that name lands that many ms late. writeAtomically (src/store.ts) writes a temp file and renames it,
// so the file keeps its old content that long. The test writes and removes the marker; nothing else changes.
import { readFileSync } from 'node:fs';
import fsp from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';

const marker = process.env.BULBBOARD_TEST_SLOW_RENAMES;

/** How late a rename onto `to` lands now: 0 without the marker or for another file. */
function lateBy(to: string): number {
  if (!marker) return 0;
  try {
    const [name, ms] = readFileSync(marker, 'utf8').trim().split(/\s+/);
    return name === path.basename(to) ? Number(ms) || 0 : 0;
  } catch {
    return 0;
  }
}

const rename = fsp.rename;
fsp.rename = async (from, to) => {
  const ms = lateBy(String(to));
  if (ms > 0) await new Promise((resolve) => setTimeout(resolve, ms));
  return rename(from, to);
};
// `import { rename } from 'node:fs/promises'` in src/store.ts sees the late one too.
syncBuiltinESMExports();
