// A missing screenshot baseline, told in words. The repo keeps baselines for macOS only
// (test/visual/__screenshots__/darwin/); on another OS Playwright would write the first run's pictures
// as the baseline and fail with "A snapshot doesn't exist ... writing actual", which says nothing of
// why. This says why, and what to do, and never lets the run pass for lack of a baseline to compare with.
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';

/** The platforms that have baselines in `root` (test/visual/__screenshots__): the folders in it. */
export function baselinePlatforms(root: string): string[] {
  try {
    return readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
  } catch {
    return [];
  }
}

/**
 * Why a screenshot cannot be compared, or null when it can (or when this run writes it on purpose:
 * `updateSnapshots` is 'all' or 'changed', which is --update-snapshots).
 */
export function baselineProblem(
  file: string,
  { platform, updateSnapshots, root, exists = existsSync, platforms = baselinePlatforms(root) }: { platform: string; updateSnapshots: string; root: string; exists?: (file: string) => boolean; platforms?: string[] },
): string | null {
  if (updateSnapshots === 'all' || updateSnapshots === 'changed' || exists(file)) return null;
  const kept = platforms.length ? platforms.join(', ') : 'none';
  const own = platforms.includes(platform);
  return (
    `No screenshot baseline for ${platform}: ${path.relative(root, file) || file} is missing. ` +
    (own
      ? 'This spec has none on this OS: take it with --update-snapshots for the spec and test, and look at it before committing it.'
      : `The repo keeps baselines for ${kept} only, so on ${platform} the screenshot checks have nothing to compare with. ` +
        'Take a set for this OS with npm run test:visual -- --update-snapshots (docs/testing.md), look at it, and compare against it; ' +
        'the layout rules, row counts and axe still ran.')
  );
}
