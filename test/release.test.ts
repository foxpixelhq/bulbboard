// npm run release, on a scratch git repo: what it refuses, that it commits the version on a release branch for a
// pull request, and that --tag tags the merged commit where origin's main is, all without pushing. Your git settings
// are left out (no signing, no hooks of yours).
import { before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { changedReleasedSections, release } from '../scripts/release.ts';
import { RELEASE_MARK } from '../src/restartBlockers.ts';
import { type Runner, run } from '../src/run.ts';
import { scratch } from './helpers.ts';

const GIT_ENV = {
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
};
const isolated: Runner = (command, args, options) => run(command, args, { ...options, env: { ...options.env, ...GIT_ENV } });

const CHANGELOG = `# Changelog

## [Unreleased]

### Added

- Something new.

## [0.1.0] - 2026-10-30

### Added

- The first.
`;

describe('npm run release', () => {
  let root = '';
  const git = async (...args: string[]) => {
    const result = await isolated('git', args, { cwd: root, timeoutMs: 30_000 });
    assert.equal(result.code, 0, `git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout.trim();
  };
  const cut = (version: string) => release({ root, version, run: isolated, today: '2026-11-20' });
  const json = async (file: string) => JSON.parse(await readFile(path.join(root, file), 'utf8'));

  // The repo every test starts from, made once: a copy of it is each test's own (five git runs fewer per test).
  let template = '';
  before(async () => {
    template = root = scratch(null, 'release-template');
    await git('init', '--quiet', '--initial-branch=main');
    // No background gc or maintenance after the commit below: a detached git touching .git/objects while the
    // copy of this template is made once failed a run with ENOENT on .git/objects (cp).
    await git('config', 'gc.auto', '0');
    await git('config', 'maintenance.auto', 'false');
    await writeFile(path.join(root, 'package.json'), `${JSON.stringify({ name: 'x', version: '0.1.0', private: true }, null, 2)}\n`);
    await writeFile(path.join(root, 'package-lock.json'), `${JSON.stringify({ name: 'x', version: '0.1.0', lockfileVersion: 3, packages: { '': { name: 'x', version: '0.1.0' } } }, null, 2)}\n`);
    await writeFile(path.join(root, 'CHANGELOG.md'), CHANGELOG);
    await git('add', '.');
    await git('commit', '--quiet', '-m', 'Start');
    root = '';
  });

  beforeEach(async () => {
    if (root) await rm(root, { recursive: true, force: true });
    root = scratch(null, 'release');
    cpSync(template, root, { recursive: true });
  });

  it('turns Unreleased into the version and commits it with package.json and the lock file on a branch for a pull request, with no tag', async () => {
    // While it commits, a server that runs from this clone sees a release under way (src/restartBlockers.ts).
    const marked: boolean[] = [];
    const watching: Runner = (command, args, options) => {
      if (args[0] === 'commit' || args[0] === 'tag') marked.push(existsSync(path.join(root, '.git', RELEASE_MARK)));
      return isolated(command, args, options);
    };
    const main = await git('rev-parse', 'main');
    const result = await release({ root, version: '0.2.0', run: watching, today: '2026-11-20' });
    assert.deepEqual(marked, [true], 'marked while it commits');
    assert.equal(existsSync(path.join(root, '.git', RELEASE_MARK)), false, 'and not after it');
    assert.deepEqual(result, {
      ok: true,
      tag: 'v0.2.0',
      message: [
        'Committed [Release] Bulbboard 0.2.0 (CHANGELOG.md, package.json, package-lock.json) on the new branch release-0.2.0. Nothing was pushed and no tag was made. To publish it, in this order:',
        '  1. the local release gate in docs/release.md, on this commit (if it fails, undo this release as it says there)',
        '  2. git push -u origin release-0.2.0, and a pull request of it into main (main takes no direct push)',
        '  3. once it is merged: git switch main && git pull --ff-only, then npm run release -- 0.2.0 --tag',
      ].join('\n'),
    });
    assert.equal((await json('package.json')).version, '0.2.0');
    const lock = await json('package-lock.json');
    assert.equal(lock.version, '0.2.0');
    assert.equal(lock.packages[''].version, '0.2.0');
    assert.match(await readFile(path.join(root, 'CHANGELOG.md'), 'utf8'), /## \[Unreleased\]\n\n## \[0\.2\.0\] - 2026-11-20\n\n### Added\n\n- Something new\./);
    assert.equal(await git('symbolic-ref', '--short', 'HEAD'), 'release-0.2.0', 'on the release branch');
    assert.equal(await git('log', '-1', '--format=%s%n%n%b'), '[Release] Bulbboard 0.2.0\n\nSigned-off-by: Test <test@example.com>', 'signed off');
    assert.equal(await git('rev-parse', 'HEAD~1'), main, 'one commit on top of main');
    assert.equal(await git('rev-parse', 'main'), main, 'main itself is where it was');
    assert.equal(await git('status', '--porcelain'), '', 'nothing left uncommitted');
    assert.equal(await git('tag'), '', 'no tag: it goes on the merge commit');
    assert.equal(await git('remote'), '', 'no remote, nothing pushed');

    for (const at of ['release-0.2.0', 'main']) {
      await git('switch', '--quiet', at);
      assert.deepEqual(await cut('0.2.0'), { ok: false, message: 'The branch release-0.2.0 already exists. Once its pull request is merged, tag it: npm run release -- 0.2.0 --tag' }, at);
    }
  });

  it("prepares the release branch from a worker's worktree too, only at the commit origin's main is at", async () => {
    const origin = `${root}-origin.git`;
    const tree = (name: string) => `${root}-${name}`;
    const inTree = async (dir: string, ...args: string[]) => {
      const result = await isolated('git', args, { cwd: dir, timeoutMs: 30_000 });
      assert.equal(result.code, 0, `git ${args.join(' ')}: ${result.stderr}`);
      return result.stdout.trim();
    };
    const cutIn = (dir: string) => release({ root: dir, version: '0.2.0', run: isolated, today: '2026-11-20' });
    try {
      // A worker's worktree: a branch of its own at main, while main is the main checkout's.
      await git('worktree', 'add', '--quiet', '-b', 'worktree-release', tree('release'), 'main');
      await git('worktree', 'add', '--quiet', '-b', 'worktree-ahead', tree('ahead'), 'main');
      assert.deepEqual(await cutIn(tree('release')), {
        ok: false,
        message: "This checkout (worktree-release) is not main, so the release is prepared from the commit origin's main is at, and origin's main could not be fetched.",
      });
      assert.equal((await isolated('git', ['init', '--quiet', '--bare', origin], { timeoutMs: 30_000 })).code, 0);
      await git('remote', 'add', 'origin', origin);
      await git('push', '--quiet', 'origin', 'main');
      const main = await git('rev-parse', 'main');

      // A worktree with a commit origin's main does not have would put that commit into the release.
      await writeFile(path.join(tree('ahead'), 'extra.txt'), 'not released\n');
      await inTree(tree('ahead'), 'add', 'extra.txt');
      await inTree(tree('ahead'), 'commit', '--quiet', '-m', 'Extra');
      const ahead = await inTree(tree('ahead'), 'rev-parse', 'HEAD');
      assert.deepEqual(await cutIn(tree('ahead')), {
        ok: false,
        message: `This checkout (worktree-ahead) is at ${ahead.slice(0, 7)} and origin's main at ${main.slice(0, 7)}. Off main, a release is prepared only from origin's main, so its branch holds nothing but the release: git switch --detach origin/main (or a new worktree of it), then run it again.`,
      });
      await writeFile(path.join(tree('release'), 'CHANGELOG.md'), `${CHANGELOG}\n`);
      assert.deepEqual(await cutIn(tree('release')), { ok: false, message: 'This checkout (worktree-release) has uncommitted changes. Commit or stash them first.' });
      await inTree(tree('release'), 'checkout', '--', 'CHANGELOG.md');

      const result = await cutIn(tree('release'));
      assert.equal(result.ok, true, result.message);
      assert.match(result.message, /^Committed \[Release\] Bulbboard 0\.2\.0 \(CHANGELOG\.md, package\.json, package-lock\.json\) on the new branch release-0\.2\.0\./);
      assert.match(result.message, /3\. once it is merged: git fetch origin main && git switch --detach origin\/main, then npm run release -- 0\.2\.0 --tag$/);
      assert.equal(await inTree(tree('release'), 'symbolic-ref', '--short', 'HEAD'), 'release-0.2.0', 'the worktree is on the release branch');
      assert.equal(await inTree(tree('release'), 'rev-parse', 'HEAD~1'), main, "one commit on top of origin's main");
      assert.match(await inTree(tree('release'), 'log', '-1', '--format=%b'), /^Signed-off-by: Test <test@example\.com>$/);
      assert.equal(JSON.parse(await readFile(path.join(tree('release'), 'package.json'), 'utf8')).version, '0.2.0');
      assert.equal(await inTree(tree('release'), 'status', '--porcelain'), '', 'nothing left uncommitted');
      // The main checkout and the worker's own branch are as they were; nothing was pushed or tagged.
      assert.equal(await git('symbolic-ref', '--short', 'HEAD'), 'main');
      assert.equal(await git('rev-parse', 'main'), main);
      assert.equal((await json('package.json')).version, '0.1.0');
      assert.equal(await git('rev-parse', 'worktree-release'), main);
      assert.equal(await git('ls-remote', '--heads', '--tags', 'origin'), `${main}\trefs/heads/main`);
      assert.equal(await git('tag'), '');
    } finally {
      for (const dir of [origin, tree('release'), tree('ahead')]) await rm(dir, { recursive: true, force: true });
    }
  });

  it("tags the merged release commit with --tag, only where origin's main is, and pushes nothing", async () => {
    const origin = `${root}-origin.git`;
    const tag = () => release({ root, version: '0.2.0', run: isolated, today: '2026-11-20', tag: true });
    try {
      // Without origin there is no main of origin's to tag.
      assert.match((await tag()).message, /^v0\.2\.0 goes on the commit origin's main is at, and origin's main could not be fetched\./);
      assert.equal((await isolated('git', ['init', '--quiet', '--bare', origin], { timeoutMs: 30_000 })).code, 0);
      await git('remote', 'add', 'origin', origin);
      await git('push', '--quiet', 'origin', 'main');
      assert.deepEqual(await tag(), { ok: false, message: 'package.json says 0.1.0, not 0.2.0: the release pull request (npm run release -- 0.2.0) is not merged into main yet.' });

      assert.equal((await cut('0.2.0')).ok, true);
      await git('switch', '--quiet', 'main');
      await git('merge', '--quiet', '--no-ff', '-m', 'Merge pull request: release 0.2.0', 'release-0.2.0');
      const merge = await git('rev-parse', 'HEAD');
      assert.match((await tag()).message, /^main is at [0-9a-f]{7} and origin's main at [0-9a-f]{7}\. Merge the release pull request, git pull --ff-only, and tag again\.$/);
      await git('push', '--quiet', 'origin', 'main');

      const result = await tag();
      assert.deepEqual(result, {
        ok: true,
        tag: 'v0.2.0',
        message: [
          `Tagged ${merge.slice(0, 7)}, the commit origin's main is at, as v0.2.0. Nothing was pushed. To publish it:`,
          '  git push origin v0.2.0    (an admin only: the "release tags" ruleset; a tag is never moved, a fix is a new version)',
          "  From then on clones update to it, and package.yml makes the GitHub Release and publishes to npm once CI's full run of the commit passed.",
          '  Then the Homebrew tap, by hand: docs/release.md',
        ].join('\n'),
      });
      assert.equal(await git('rev-parse', 'v0.2.0^{commit}'), merge, 'on the merge commit');
      assert.equal(await git('cat-file', '-t', 'v0.2.0'), 'tag', 'an annotated tag');
      assert.equal(await git('rev-parse', 'HEAD'), merge, 'no new commit');
      assert.equal(await git('ls-remote', '--tags', 'origin'), '', 'nothing pushed');
      assert.deepEqual(await tag(), { ok: false, message: 'The tag v0.2.0 already exists.' });

      // A tag only origin has is a released version as well.
      await git('push', '--quiet', 'origin', 'v0.2.0');
      await git('tag', '-d', 'v0.2.0');
      assert.deepEqual(await tag(), { ok: false, message: 'origin has the tag v0.2.0 already: that version is released. A fix is a new version.' });
    } finally {
      await rm(origin, { recursive: true, force: true });
    }
  });

  // The test count of the last release (scripts/test-counts.ts): the release copies the last whole `npm test` run into
  // test/test-counts.json when that run was on the tree being released (not the commit: a merge or a clone makes another
  // commit of the same files), and says why when it was not.
  for (const [name, then] of [
    ['copies the last whole test run into test/test-counts.json, in the release commit, when it ran on the same tree in another commit', 'same-tree'],
    ['leaves test/test-counts.json as it was, and says why, when the last run was on another tree', 'other-tree'],
  ] as const) {
    it(name, async () => {
      const counts = path.join(root, 'test', 'test-counts.json');
      await mkdir(path.dirname(counts), { recursive: true });
      await writeFile(counts, `${JSON.stringify({ version: '0.1.0', unit: 10, page: 2 })}\n`);
      await git('add', '.');
      await git('commit', '--quiet', '-m', 'Counts');
      await mkdir(path.join(root, '.cache'), { recursive: true });
      await writeFile(path.join(root, '.cache', 'test-counts.json'), JSON.stringify({ tree: await git('rev-parse', 'HEAD^{tree}'), unit: 30, page: 4 }));
      if (then === 'same-tree') {
        await git('commit', '--quiet', '--allow-empty', '-m', 'Merge of the same files');
      } else {
        await writeFile(path.join(root, 'notes.txt'), 'another file\n');
        await git('add', '.');
        await git('commit', '--quiet', '-m', 'Another tree');
      }
      const result = await cut('0.2.0');
      assert.equal(result.ok, true);
      const stored = await json('test/test-counts.json');
      const inCommit = (await git('show', '--name-only', '--format=', 'HEAD')).split('\n');
      if (then === 'same-tree') {
        assert.deepEqual(stored, { version: '0.2.0', unit: 30, page: 4 });
        assert.ok(inCommit.includes('test/test-counts.json'), `in the release commit: ${inCommit.join(', ')}`);
        assert.equal(result.warning, undefined);
      } else {
        assert.deepEqual(stored, { version: '0.1.0', unit: 10, page: 2 }, 'the file is as it was');
        assert.ok(!inCommit.includes('test/test-counts.json'));
        assert.match(result.warning ?? '', /test-counts\.json was not updated: no whole `npm test` run on this tree \([0-9a-f]{7}\) is recorded/);
      }
      assert.equal(await git('status', '--porcelain', '--untracked-files=no'), '', 'nothing left uncommitted');
    });
  }

  describe("bulbboard.lastSecurityFix, which the registry's manifest carries to installs that read no changelog", () => {
    const SECURITY_UNRELEASED = CHANGELOG.replace('- Something new.\n', '- Something new.\n\n### Security\n\n- Tighter checks.\n');
    const writeChangelog = async (text: string) => {
      await writeFile(path.join(root, 'CHANGELOG.md'), text);
      await git('commit', '--quiet', '-am', 'Changelog');
    };
    const writePackage = async (extra: Record<string, unknown>) => {
      await writeFile(path.join(root, 'package.json'), `${JSON.stringify({ ...(await json('package.json')), ...extra }, null, 2)}\n`);
      await git('commit', '--quiet', '-am', 'Package');
    };

    it('is the version being released when its section has a Security group, committed with the release', async () => {
      await writeChangelog(SECURITY_UNRELEASED.replace('- The first.\n', '- The first.\n\n### Security\n\n- An old fix.\n'));
      await writePackage({ bulbboard: { lastSecurityFix: '0.1.0' } });
      const result = await cut('0.2.0');
      assert.equal(result.ok, true, result.message);
      assert.equal((await json('package.json')).bulbboard.lastSecurityFix, '0.2.0', 'the newest, not the older one the file had');
      assert.equal(await git('status', '--porcelain'), '', 'in the release commit, not left over');
      assert.match(await git('show', '--stat', '--format=', 'HEAD'), /package\.json/);
    });

    it('stays the older version when this release has no Security group, with the rest of bulbboard kept', async () => {
      await writePackage({ bulbboard: { claudeCode: '2.1.314', lastSecurityFix: '0.1.0' } });
      const result = await cut('0.2.0');
      assert.equal(result.ok, true, result.message);
      assert.deepEqual((await json('package.json')).bulbboard, { claudeCode: '2.1.314', lastSecurityFix: '0.1.0' });
    });

    it('never goes back to an older version than the one package.json has, whatever the changelog still lists', async () => {
      await writeChangelog(CHANGELOG.replace('- The first.\n', '- The first.\n\n### Security\n\n- An old fix.\n'));
      await writePackage({ bulbboard: { lastSecurityFix: '0.1.5' } });
      const result = await cut('0.2.0');
      assert.equal(result.ok, true, result.message);
      assert.equal((await json('package.json')).bulbboard.lastSecurityFix, '0.1.5');
    });

    it('is never written above the version released: a value package.json has above it is dropped, or replaced by the newest real one', async () => {
      await writePackage({ bulbboard: { claudeCode: '2.1.314', lastSecurityFix: '0.9.0' } });
      const result = await cut('0.2.0');
      assert.equal(result.ok, true, result.message);
      assert.deepEqual((await json('package.json')).bulbboard, { claudeCode: '2.1.314' }, 'no real fix to fall back to: the field goes');
      await git('switch', '--quiet', 'main');
      await git('branch', '--quiet', '-D', 'release-0.2.0');
      await writeChangelog(CHANGELOG.replace('- The first.\n', '- The first.\n\n### Security\n\n- An old fix.\n'));
      await cut('0.2.0');
      assert.equal((await json('package.json')).bulbboard.lastSecurityFix, '0.1.0', 'the newest fix a release up to this one has');
    });

    it('is not written at all when no release has had one', async () => {
      const result = await cut('0.2.0');
      assert.equal(result.ok, true, result.message);
      assert.equal('bulbboard' in (await json('package.json')), false);
    });

    it('leaves the rest of bulbboard alone, and adds no field, when no release has had one', async () => {
      await writePackage({ bulbboard: { claudeCode: '2.1.314' } });
      await cut('0.2.0');
      assert.deepEqual((await json('package.json')).bulbboard, { claudeCode: '2.1.314' });
    });

    it('is the newest earlier section with a Security group when the package.json has none', async () => {
      await writeChangelog(CHANGELOG.replace('- The first.\n', '- The first.\n\n### Security\n\n- An old fix.\n'));
      await cut('0.2.0');
      assert.equal((await json('package.json')).bulbboard.lastSecurityFix, '0.1.0');
    });

    it('is written when the version is already in package.json but the field is missing, and not again when it is right', async () => {
      await writeChangelog(SECURITY_UNRELEASED.replace('## [Unreleased]', '## [0.2.0] - 2026-11-12'));
      await writePackage({ version: '0.2.0' });
      const result = await cut('0.2.0');
      assert.equal(result.ok, true, result.message);
      assert.equal((await json('package.json')).bulbboard.lastSecurityFix, '0.2.0', 'outside the branch that changes the version');
      assert.equal(await git('log', '-1', '--format=%s'), '[Release] Bulbboard 0.2.0');
      assert.equal(await git('status', '--porcelain'), '');
      // Merged: the field is right now, so there is nothing more to commit.
      await git('switch', '--quiet', 'main');
      await git('merge', '--quiet', '--ff-only', 'release-0.2.0');
      await git('branch', '--quiet', '-D', 'release-0.2.0');
      const head = await git('rev-parse', 'HEAD');
      const again = await cut('0.2.0');
      assert.equal(again.ok, false);
      assert.match(again.message, /^package\.json and CHANGELOG\.md already say 0\.2\.0: there is no release commit to make\./, 'nothing left to write');
      assert.equal(await git('rev-parse', 'HEAD'), head);
    });

    it('does not count an empty Security group', async () => {
      await writeChangelog(CHANGELOG.replace('- Something new.\n', '- Something new.\n\n### Security\n\n'));
      const result = await cut('0.2.0');
      assert.equal(result.ok, true, result.message);
      assert.equal('bulbboard' in (await json('package.json')), false);
    });
  });

  it('makes no release commit when package.json and its section already have the version, and says to tag it', async () => {
    await writeFile(path.join(root, 'CHANGELOG.md'), CHANGELOG.replace('## [Unreleased]', '## [0.2.0] - 2026-11-11'));
    const pkg = await json('package.json');
    await writeFile(path.join(root, 'package.json'), `${JSON.stringify({ ...pkg, version: '0.2.0' }, null, 2)}\n`);
    await git('commit', '--quiet', '-am', 'Bump');
    const head = await git('rev-parse', 'HEAD');
    assert.deepEqual(await cut('0.2.0'), {
      ok: false,
      message: "package.json and CHANGELOG.md already say 0.2.0: there is no release commit to make. Once that is on origin's main, tag it: npm run release -- 0.2.0 --tag",
    });
    assert.equal(await git('rev-parse', 'HEAD'), head, 'no new commit');
    assert.equal(await git('symbolic-ref', '--short', 'HEAD'), 'main', 'back on main');
    assert.equal(await git('branch', '--list', 'release-0.2.0'), '', 'no branch left behind');
    assert.equal(await git('tag'), '');
  });

  it('refuses another branch, uncommitted changes, a lower version, a bad one, and no changelog entry', async () => {
    await git('switch', '--quiet', '-c', 'feature');
    assert.deepEqual(await cut('0.2.0'), {
      ok: false,
      message: "This checkout (feature) is not main, so the release is prepared from the commit origin's main is at, and origin's main could not be fetched.",
    });
    await git('switch', '--quiet', 'main');

    await writeFile(path.join(root, 'package.json'), '{"name":"x","version":"0.1.0","changed":true}\n');
    assert.deepEqual(await cut('0.2.0'), { ok: false, message: 'main has uncommitted changes. Commit or stash them first.' });
    await git('checkout', '--quiet', '--', 'package.json');

    assert.deepEqual(await cut('0.0.9'), { ok: false, message: '0.0.9 is lower than the current version 0.1.0.' });
    assert.deepEqual(await cut('0.2'), { ok: false, message: '"0.2" is not a version. Give X.Y.Z, for example 0.3.0.' });

    await writeFile(path.join(root, 'CHANGELOG.md'), CHANGELOG.replace('- Something new.\n', ''));
    await git('commit', '--quiet', '-am', 'Empty Unreleased');
    assert.deepEqual(await cut('0.2.0'), { ok: false, message: 'CHANGELOG.md has no section for 0.2.0 and nothing under Unreleased. Write what changed first.' });
    assert.equal(await git('tag'), '', 'no tag was made');
  });

  // On 2026-11-12 merging a branch made before a release put its new entries into the released [0.7.0]
  // and [0.4.0] instead of under Unreleased, twice, and git saw no conflict.
  it('refuses while a released section is not what its tag has, a tag here or on origin', async () => {
    await git('tag', '-a', 'v0.1.0', '-m', 'Bulbboard 0.1.0');
    const file = path.join(root, 'CHANGELOG.md');
    await writeFile(file, CHANGELOG.replace('- The first.\n', '- The first.\n- Slipped in.\n'));
    await git('commit', '--quiet', '-am', 'Merge a branch');
    const head = await git('rev-parse', 'HEAD');
    const refusal = (tag: string, rev: string) => ({
      ok: false,
      message: [
        'CHANGELOG.md changes a version that is already released (a merge can do that without a conflict):',
        `  - [0.1.0] differs from ${tag} at line 6 of the section. Here: "- Slipped in." At the tag: (end of section).`,
        `A released section stays exactly as its tag has it (git show ${rev}:CHANGELOG.md). Move new entries under [Unreleased], put the section back, commit, and release again.`,
      ].join('\n'),
    });
    assert.deepEqual(await cut('0.2.0'), refusal('tag v0.1.0', 'v0.1.0'));

    // Only origin has the tag: the server's update check keeps origin's tags in refs/bulbboard/origin-tags.
    const tagged = await git('rev-parse', 'v0.1.0^{commit}');
    await git('tag', '-d', 'v0.1.0');
    await git('update-ref', 'refs/bulbboard/origin-tags/v0.1.0', tagged);
    assert.deepEqual(await cut('0.2.0'), refusal("origin's tag v0.1.0", 'refs/bulbboard/origin-tags/v0.1.0'));
    assert.match(await git('show', 'refs/bulbboard/origin-tags/v0.1.0:CHANGELOG.md'), /- The first\.$/, 'the hint reads the released section');
    assert.equal(await git('tag'), '', 'no tag was made');
    assert.equal(await git('rev-parse', 'HEAD'), head, 'nothing was committed');
    assert.equal((await json('package.json')).version, '0.1.0');

    await writeFile(file, CHANGELOG.replace('- Something new.\n', '- Something new.\n- Slipped in.\n'));
    await git('commit', '--quiet', '-am', 'Move the entry under Unreleased');
    const result = await cut('0.2.0');
    assert.equal(result.ok, true, result.message);
  });

  it("fetches origin's release tags first, so a tag only origin has counts too", async () => {
    const origin = `${root}-origin.git`;
    try {
      assert.equal((await isolated('git', ['init', '--quiet', '--bare', origin], { timeoutMs: 30_000 })).code, 0);
      await git('remote', 'add', 'origin', origin);
      await git('tag', '-a', 'v0.1.0', '-m', 'Bulbboard 0.1.0');
      await git('push', '--quiet', 'origin', 'main', 'v0.1.0');
      await git('tag', '-d', 'v0.1.0');
      await writeFile(path.join(root, 'CHANGELOG.md'), CHANGELOG.replace('- The first.\n', '- The first.\n- Slipped in.\n'));
      await git('commit', '--quiet', '-am', 'Merge a branch');
      assert.equal(await git('for-each-ref', 'refs/tags', 'refs/bulbboard'), '', 'before the release the clone knows no tag');

      const result = await cut('0.2.0');
      assert.equal(result.ok, false);
      assert.equal(result.warning, undefined, 'the fetch worked');
      assert.match(result.message, /^CHANGELOG\.md changes a version that is already released/);
      assert.match(result.message, /\n {2}- \[0\.1\.0\] differs from origin's tag v0\.1\.0 at line 6 of the section\./);
      assert.equal(await git('tag'), '', 'your own tags stay as they were');
      assert.equal(await git('rev-parse', 'refs/bulbboard/origin-tags/v0.1.0^{commit}'), await git('rev-parse', 'HEAD~1'));
    } finally {
      await rm(origin, { recursive: true, force: true });
    }
  });

  it('warns when it cannot fetch from origin, and checks against the tags this clone has', async () => {
    await git('remote', 'add', 'origin', path.join(root, 'no-such-origin.git'));
    await git('tag', '-a', 'v0.1.0', '-m', 'Bulbboard 0.1.0');
    const file = path.join(root, 'CHANGELOG.md');
    await writeFile(file, CHANGELOG.replace('- The first.\n', '- The first.\n- Slipped in.\n'));
    await git('commit', '--quiet', '-am', 'Merge a branch');

    const offline = await cut('0.2.0');
    assert.equal(offline.ok, false);
    assert.match(offline.message, /\n {2}- \[0\.1\.0\] differs from tag v0\.1\.0 at line 6 of the section\./);
    assert.match(offline.warning ?? '', /^Could not fetch origin's release tags \(.+\), so CHANGELOG\.md was checked against the tags this clone has\.$/);

    // A transport without authentication is not fetched from at all, as the update check does.
    await git('remote', 'set-url', 'origin', 'http://example.invalid/bulbboard.git');
    const insecure = await cut('0.2.0');
    assert.equal(insecure.ok, false);
    assert.equal(
      insecure.warning,
      'origin is reached over http://, which has no authentication, so its tags were not fetched; CHANGELOG.md was checked against the tags this clone has.',
    );

    await writeFile(file, CHANGELOG);
    await git('commit', '--quiet', '-am', 'Put the section back');
    const made = await cut('0.2.0');
    assert.equal(made.ok, true, made.message);
    assert.match(made.warning ?? '', /^origin is reached over http:\/\//);
  });

  it('compares each released section with its tag, line by line, and nothing else', async () => {
    await git('tag', '-a', 'v0.1.0', '-m', 'Bulbboard 0.1.0');
    // Origin has the same tag: one check, named as the tag here.
    await git('update-ref', 'refs/bulbboard/origin-tags/v0.1.0', await git('rev-parse', 'v0.1.0^{commit}'));
    const check = async (text: string) => (await changedReleasedSections(root, text, isolated)).map((c) => c.message);
    assert.deepEqual(await check(CHANGELOG), []);
    // Unreleased, a version not tagged yet and blank lines after the last section are not released text.
    const grown = CHANGELOG.replace('- Something new.\n', '- Something new.\n- And more.\n\n## [0.2.0] - 2026-11-20\n\n### Fixed\n\n- A fix.\n');
    assert.deepEqual(await check(`${grown}\n\n`), []);

    assert.deepEqual(await check(CHANGELOG.replace('2026-10-30', '2026-10-31')), [
      '[0.1.0] differs from tag v0.1.0 at line 1 of the section. Here: "## [0.1.0] - 2026-10-31" At the tag: "## [0.1.0] - 2026-10-30".',
    ]);
    assert.deepEqual(await check(CHANGELOG.replace('### Added\n\n- The first.', '### Fixed\n\n- The first.')), [
      '[0.1.0] differs from tag v0.1.0 at line 3 of the section. Here: "### Fixed" At the tag: "### Added".',
    ]);
    assert.deepEqual(await check(CHANGELOG.slice(0, CHANGELOG.indexOf('## [0.1.0]'))), ['[0.1.0] is gone from CHANGELOG.md; tag v0.1.0 has it.']);
    // A CHANGELOG.md that keeps only the releases after bulbboard.changelogAfter: the tags up to it are history.
    const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
    await writeFile(path.join(root, 'package.json'), JSON.stringify({ ...pkg, bulbboard: { changelogAfter: '0.1.0' } }));
    assert.deepEqual(await check(CHANGELOG.slice(0, CHANGELOG.indexOf('## [0.1.0]'))), []);
    await writeFile(path.join(root, 'package.json'), JSON.stringify({ ...pkg, bulbboard: { changelogAfter: '0.0.9' } }));
    assert.deepEqual(await check(CHANGELOG.slice(0, CHANGELOG.indexOf('## [0.1.0]'))), ['[0.1.0] is gone from CHANGELOG.md; tag v0.1.0 has it.'], 'only up to it');
  });

  it('can leave out a tag that is not merged into HEAD, as a release made elsewhere while a test runs', async () => {
    await git('tag', '-a', 'v0.1.0', '-m', 'Bulbboard 0.1.0');
    // Another branch released 0.3.0; this one has not merged it, so its changelog has no such section.
    await git('checkout', '--quiet', '-b', 'elsewhere');
    await writeFile(path.join(root, 'CHANGELOG.md'), CHANGELOG.replace('## [0.1.0]', '## [0.3.0] - 2026-11-21\n\n### Added\n\n- Elsewhere.\n\n## [0.1.0]'));
    await git('commit', '--quiet', '-am', 'Release v0.3.0');
    await git('tag', '-a', 'v0.3.0', '-m', 'Bulbboard 0.3.0');
    await git('checkout', '--quiet', 'main');
    const gone = ['[0.3.0] is gone from CHANGELOG.md; tag v0.3.0 has it.'];
    assert.deepEqual((await changedReleasedSections(root, CHANGELOG, isolated)).map((c) => c.message), gone, 'all tags: the release made elsewhere counts');
    assert.deepEqual(await changedReleasedSections(root, CHANGELOG, isolated, { mergedIntoHead: true }), [], 'merged tags only: v0.3.0 is not in HEAD');
    // A merged tag is still checked.
    assert.equal((await changedReleasedSections(root, CHANGELOG.replace('- The first.', '- Changed.'), isolated, { mergedIntoHead: true })).length, 1);
  });

  it('refuses when it cannot read a tag, instead of passing it unchecked', async () => {
    await git('tag', '-a', 'v0.1.0', '-m', 'Bulbboard 0.1.0');
    const stuck: Runner = async (command, args, options) => {
      const result = await isolated(command, args, options);
      return args[0] === 'show' ? { ...result, code: null, stdout: '', timedOut: true } : result;
    };
    assert.deepEqual(await release({ root, version: '0.2.0', run: stuck, today: '2026-11-20' }), {
      ok: false,
      message: 'Could not compare CHANGELOG.md with the release tags: git show did not finish within 30 s.',
    });
    assert.equal(await git('tag'), 'v0.1.0', 'no tag was made');
  });
});
