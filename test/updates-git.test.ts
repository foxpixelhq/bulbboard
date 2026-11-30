// The updater on real git: a bare repo as origin, a publisher's clone that releases to it, and the
// clone Bulbboard would run from. Tags on main count; a tag for a fork's commit, a tag whose
// package.json disagrees, and a tag deleted or moved on origin do not. Your git settings are left out,
// launchctl and npm are answered here, and nothing leaves the scratch folder.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { rollback } from '../scripts/rollback.ts';
import { type Runner, run } from '../src/run.ts';
import { Updater } from '../src/updates.ts';
import { result } from './helpers.ts';

const GIT_ENV = {
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
};

describe('updates on real git', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'bulbboard-updates-git-'));
  const origin = path.join(dir, 'origin.git');
  const publisher = path.join(dir, 'publisher');
  const clone = path.join(dir, 'bulbboard');
  const recordFile = path.join(dir, 'config', 'last-update.json');
  const calls: string[] = [];
  let now = 1_800_000_000_000;

  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: { ...process.env, ...GIT_ENV }, encoding: 'utf8' }).trim();
  /** A commit on the publisher's current branch with this version in package.json (or `pkgVersion`). */
  const commit = (version: string, pkgVersion = version) => {
    writeFileSync(path.join(publisher, 'package.json'), `${JSON.stringify({ name: 'bulbboard', version: pkgVersion, engines: { node: '>=20' } }, null, 2)}\n`);
    writeFileSync(path.join(publisher, 'package-lock.json'), `${JSON.stringify({ name: 'bulbboard', version: pkgVersion, lockfileVersion: 3, packages: { '': { version: pkgVersion } } }, null, 2)}\n`);
    const changelog = readFileSync(path.join(publisher, 'CHANGELOG.md'), 'utf8').replace('# Changelog\n', `# Changelog\n\n## [${version}] - 2026-11-20\n\n### Fixed\n\n- Fix in ${version}.\n`);
    writeFileSync(path.join(publisher, 'CHANGELOG.md'), changelog);
    git(publisher, 'add', '.');
    git(publisher, 'commit', '--quiet', '-m', `Release ${version}`);
    return git(publisher, 'rev-parse', 'HEAD');
  };
  const release = (tag: string) => {
    git(publisher, 'tag', '-a', tag, '-m', tag);
    git(publisher, 'push', '--quiet', 'origin', 'main', tag);
  };

  // launchctl finds no login item and npm must not run: the lock files differ only in their version.
  const runner: Runner = async (command, args, options) => {
    calls.push([command, ...args].join(' '));
    if (command === 'launchctl') return result({ code: 113, stderr: 'Could not find service' });
    if (command === 'npm') return result({ code: 1, stderr: 'npm must not run here' });
    return run(command, args, { ...options, env: { ...options.env, ...GIT_ENV } });
  };
  const updater = (current: string) =>
    new Updater({
      root: clone,
      current,
      run: runner,
      cacheFile: path.join(dir, 'config', 'cache', 'updates.json'),
      uid: 501,
      pid: process.pid,
      startedAt: now,
      saveTabs: async () => {},
      tabsRestored: () => true,
      detach: () => assert.fail('no restart outside the login item'),
      recordFile,
      log: () => {},
      freezePage: async () => {},
      thawPage: () => {},
      nodeVersion: '24.11.0',
      now: () => now,
      restartDelayMs: 0,
    });
  /** A Check now, a minute after the last one. */
  const checked = async (u: Updater) => {
    now += 120_000;
    await u.check('manual');
    return u.view();
  };

  let v020 = '';
  let v030 = '';

  before(() => {
    git(dir, 'init', '--quiet', '--bare', '--initial-branch=main', origin);
    git(dir, 'clone', '--quiet', origin, publisher);
    git(publisher, 'switch', '--quiet', '-c', 'main');
    writeFileSync(path.join(publisher, 'CHANGELOG.md'), '# Changelog\n');
    git(publisher, 'add', '.');
    git(publisher, 'commit', '--quiet', '-m', 'Start');
    v020 = commit('0.2.0');
    release('v0.2.0');
    git(dir, 'clone', '--quiet', origin, clone);

    v030 = commit('0.3.0');
    release('v0.3.0');
    // A tag whose package.json says another version, on main.
    commit('0.4.0');
    release('v0.5.0');
    // A fork's commit: only its tag reaches origin, never main.
    git(publisher, 'switch', '--quiet', '-c', 'fork', v030);
    commit('0.9.0');
    git(publisher, 'tag', '-a', 'v0.9.0', '-m', 'fork');
    git(publisher, 'push', '--quiet', 'origin', 'v0.9.0');
    git(publisher, 'switch', '--quiet', 'main');
  });

  after(() => rm(dir, { recursive: true, force: true }));

  it('takes the tag on main whose package.json agrees, and keeps your own tags as they were', async () => {
    const u = updater('0.2.0');
    const view = await checked(u);
    assert.equal(view.problem, null);
    assert.equal(view.fetchProblem, null);
    assert.equal(view.latest?.version, '0.3.0', 'not v0.9.0 (a fork), not v0.5.0 (package.json says 0.4.0)');
    assert.equal(view.latest?.commit, v030, 'the commit of the annotated tag');
    assert.deepEqual(view.latest?.notes.map((s) => s.version), ['0.3.0']);
    assert.equal(view.latest?.lockChanged, false, 'only the version changed in the lock file');
    assert.deepEqual(view.latest?.node, { range: '>=20', ok: true });
    assert.equal(git(clone, 'tag'), 'v0.2.0', 'refs/tags has only what git clone brought');
    assert.match(git(clone, 'for-each-ref', '--format=%(refname)', 'refs/bulbboard/origin-tags'), /origin-tags\/v0\.3\.0/);
  });

  it('follows a tag deleted or moved on origin', async () => {
    const u = updater('0.2.0');
    git(publisher, 'push', '--quiet', 'origin', ':refs/tags/v0.3.0');
    assert.equal((await checked(u)).latest, null, 'a deleted tag is gone after the next fetch');

    // Put back, then moved to a later commit of main that also says 0.3.0 (what a moved tag looks like).
    git(publisher, 'tag', '-d', 'v0.3.0');
    const moved = commit('0.3.0');
    git(publisher, 'tag', '-a', 'v0.3.0', '-m', 'v0.3.0', v030);
    git(publisher, 'push', '--quiet', 'origin', 'main', 'v0.3.0');
    assert.equal((await checked(u)).latest?.commit, v030);
    git(publisher, 'tag', '-f', '-a', 'v0.3.0', '-m', 'moved', moved);
    git(publisher, 'push', '--quiet', '--force', 'origin', 'v0.3.0');
    assert.equal((await checked(u)).latest?.commit, moved, 'the moved tag is followed, not the old commit');
  });

  it('fast-forwards main to the release, records the way back, and npm run rollback goes back', async () => {
    const u = updater('0.2.0');
    const latest = (await checked(u)).latest!;
    assert.equal((await u.apply('0.3.0')).ok, true);
    await u.settled();
    assert.equal(u.view().progress?.phase, 'restart-needed', u.view().progress?.message);
    assert.equal(git(clone, 'rev-parse', 'HEAD'), latest.commit);
    assert.equal(git(clone, 'symbolic-ref', '--short', 'HEAD'), 'main');
    assert.ok(!calls.some((c) => c.startsWith('npm')), 'no npm ci');
    const record = JSON.parse(readFileSync(recordFile, 'utf8'));
    assert.equal(record.fromCommit, v020);

    const back = await rollback({ root: clone, recordFile, run: runner, uid: 501 });
    assert.equal(back.ok, true, back.message);
    assert.match(back.message, /^The clone is back on 0\.2\.0 \(.{12}\)\. Start Bulbboard again/);
    assert.equal(git(clone, 'rev-parse', 'HEAD'), v020);
    assert.equal(git(clone, 'symbolic-ref', '--short', 'HEAD'), 'main');
    assert.deepEqual(await rollback({ root: clone, recordFile, run: runner, uid: 501 }), { ok: false, message: `No update to go back from: ${recordFile} is not there.` });
  });

  it('moves a clone detached at a release tag to the next tag', async () => {
    git(clone, 'checkout', '--quiet', '--detach', v020);
    const u = updater('0.2.0');
    const latest = (await checked(u)).latest!;
    assert.equal((await u.apply('0.3.0')).ok, true);
    await u.settled();
    assert.equal(u.view().progress?.phase, 'restart-needed', u.view().progress?.message);
    assert.equal(git(clone, 'rev-parse', 'HEAD'), latest.commit);
    assert.throws(() => git(clone, 'symbolic-ref', '-q', 'HEAD'), 'still detached');
  });
});
