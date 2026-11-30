// CI (and the local release gate, docs/updates.md) fails here when the version in package.json has no
// section in CHANGELOG.md, the changelog leaves Keep a Changelog's shape (the page reads it to show what
// an update changes), or a released section is no longer what its tag vX.Y.Z has.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { changedReleasedSections } from '../scripts/release.ts';
import { run } from '../src/run.ts';
import { compareVersions, packageVersion, parseChangelog, parseVersion } from '../src/updates.ts';

const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
const GROUPS = ['Added', 'Changed', 'Deprecated', 'Removed', 'Fixed', 'Security'];

describe('CHANGELOG.md', () => {
  const sections = parseChangelog(read('CHANGELOG.md'));
  const released = sections.filter((s) => s.version !== 'Unreleased');

  // Before the first public release nothing is released yet: Unreleased holds the changes, and the release
  // (scripts/release.ts) names it after the version it picks.
  it('has a section with changes for the version in package.json, or Unreleased before the first release', () => {
    const version = packageVersion(read('package.json'));
    assert.ok(version, 'package.json has an X.Y.Z version');
    const section = sections.find((s) => s.version === version) ?? (released.length === 0 ? sections.find((s) => s.version === 'Unreleased') : undefined);
    assert.ok(section, `CHANGELOG.md needs a "## [${version}] - YYYY-MM-DD" section for the version in package.json`);
    assert.ok(section.groups.some((g) => g.items.length > 0), `the ${version} section lists no changes`);
    assert.equal(packageVersion(read('package-lock.json')), version, 'package-lock.json has the same version (npm run release sets both)');
  });

  it('dates every version, newest first, with Unreleased only on top', () => {
    for (const s of released) {
      assert.ok(parseVersion(s.version), `"${s.version}" is not X.Y.Z`);
      assert.match(s.date ?? '', /^\d{4}-\d{2}-\d{2}$/, `${s.version} has a date`);
    }
    for (let i = 1; i < released.length; i++) {
      assert.ok(compareVersions(parseVersion(released[i - 1]!.version)!, parseVersion(released[i]!.version)!) > 0, `${released[i - 1]!.version} comes before ${released[i]!.version}`);
    }
    const unreleased = sections.findIndex((s) => s.version === 'Unreleased');
    assert.ok(unreleased <= 0, 'Unreleased is the first section, or missing');
  });

  it('groups changes as Keep a Changelog does', () => {
    for (const s of sections) {
      for (const g of s.groups) assert.ok(GROUPS.includes(g.name), `${s.version}: "${g.name}" is not one of ${GROUPS.join(', ')}`);
    }
  });

  // A merge without a conflict can put a branch's new entries into a section released while the branch
  // was open. Checked against the tags this clone has: its own, and origin's
  // as the server last fetched them (refs/bulbboard/origin-tags). A clone with no tags (a shallow CI
  // checkout) would have nothing to check and pass: it fails instead, as the released sections exist.
  // Only tags merged into HEAD count: a release made elsewhere while this runs (a tag this branch has not
  // merged yet) must not fail it; the release itself (scripts/release.ts) still checks every tag.
  it('keeps every released section exactly as its tag vX.Y.Z has it', async () => {
    const root = fileURLToPath(new URL('..', import.meta.url));
    const tags = await run('git', ['tag', '--list', '--merged', 'HEAD', 'v*'], { cwd: root, timeoutMs: 30_000 });
    // Before the first public release there is no released section to keep.
    if (released.length > 0) assert.ok(
      tags.stdout.split('\n').some((t) => released.some((s) => t.trim() === `v${s.version}`)),
      `no tag of a released version in this clone, so no released section can be checked (CI: fetch-depth 0): ${tags.stdout.trim() || tags.stderr.trim() || 'none'}`,
    );
    const changed = await changedReleasedSections(root, read('CHANGELOG.md'), run, { mergedIntoHead: true });
    assert.deepEqual(
      changed.map((c) => c.message),
      [],
      'put new entries under [Unreleased]; a released section never changes',
    );
  });
});
