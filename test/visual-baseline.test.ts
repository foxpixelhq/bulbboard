// A missing screenshot baseline on another OS must fail with the reason, not pass and not write one
// silently (test/visual/baseline.ts, used by checkScreenshot in test/visual/check.ts). The repo keeps
// macOS's screenshots only; Linux is simulated here by naming the platform.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { baselinePlatforms, baselineProblem } from './visual/baseline.ts';
import { scratch } from './helpers.ts';

const ROOT = '/repo/test/visual/__screenshots__';
const FILE = `${ROOT}/linux/chromium/typical-board-phone-light.png`;
const never = () => false;

describe('screenshot baselines on another OS', () => {
  it('fail, naming the OS, the missing file, the OS the repo has, and what to run', () => {
    const problem = baselineProblem(FILE, { platform: 'linux', updateSnapshots: 'missing', root: ROOT, exists: never, platforms: ['darwin'] });
    assert.match(problem ?? '', /^No screenshot baseline for linux: linux\/chromium\/typical-board-phone-light\.png is missing\. /);
    assert.match(problem ?? '', /keeps baselines for darwin only, so on linux the screenshot checks have nothing to compare with/);
    assert.match(problem ?? '', /--update-snapshots \(docs\/testing\.md\)/);
  });

  it('fail the same way with no baselines at all, and with the default mode of Playwright ("missing") or "none"', () => {
    for (const updateSnapshots of ['missing', 'none']) {
      assert.match(baselineProblem(FILE, { platform: 'linux', updateSnapshots, root: ROOT, exists: never, platforms: [] }) ?? '', /keeps baselines for none only/);
    }
  });

  it('say so differently when the OS has a set and only this picture is missing', () => {
    const problem = baselineProblem(FILE, { platform: 'linux', updateSnapshots: 'missing', root: ROOT, exists: never, platforms: ['darwin', 'linux'] });
    assert.match(problem ?? '', /^No screenshot baseline for linux: .* This spec has none on this OS: take it with --update-snapshots/);
  });

  it('are fine when the file is there, and when the run is taking them on purpose', () => {
    assert.equal(baselineProblem(FILE, { platform: 'linux', updateSnapshots: 'missing', root: ROOT, exists: () => true, platforms: ['darwin'] }), null);
    for (const updateSnapshots of ['all', 'changed']) {
      assert.equal(baselineProblem(FILE, { platform: 'linux', updateSnapshots, root: ROOT, exists: never, platforms: ['darwin'] }), null, updateSnapshots);
    }
  });

  it('read the platforms from the folders under __screenshots__, none when there is no such folder', () => {
    const root = scratch(null, 'baselines');
    mkdirSync(`${root}/linux/chromium`, { recursive: true });
    mkdirSync(`${root}/darwin`, { recursive: true });
    assert.deepEqual(baselinePlatforms(root), ['darwin', 'linux']);
    assert.deepEqual(baselinePlatforms(`${root}/nowhere`), []);
  });
});
