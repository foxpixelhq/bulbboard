// What the server runs and what is on disk (src/build.ts), on real git: a clone that starts on one
// commit and then moves on while the server keeps running the first. Your git settings are left out,
// and nothing leaves the scratch folder.
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type BuildView, BuildWatch } from '../src/build.ts';
import { type Runner, run } from '../src/run.ts';
import type { PackageChecker } from '../src/sources/packages.ts';
import { type StateInputs, buildState, staleBuild } from '../src/state.ts';
import type { UpdatePhase, UpdateView } from '../src/updates.ts';

const GIT_ENV = {
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
};

const CHANGELOG = `# Changelog

## [Unreleased]

### Added

- A bar that says when the files on disk are newer than the server.

### Fixed

- The version button counts commits since the release.

## [0.2.0] - 2026-11-11

### Added

- Updates from the page.
`;

describe('what runs and what is on disk', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'bulbboard-build-'));
  after(() => rm(dir, { recursive: true, force: true }));
  let n = 0;

  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: { ...process.env, ...GIT_ENV }, encoding: 'utf8' }).trim();
  const pkg = (root: string, version: string) => writeFileSync(path.join(root, 'package.json'), `${JSON.stringify({ name: 'bulbboard', version }, null, 2)}\n`);
  /** A commit that changes a file, so each one is new. */
  const commit = (root: string, message = `Change ${++n}`) => {
    writeFileSync(path.join(root, 'notes.txt'), `${message}\n`);
    git(root, 'add', '.');
    git(root, 'commit', '--quiet', '-m', message);
    return git(root, 'rev-parse', 'HEAD');
  };
  /** A clone at 0.2.0, tagged v0.2.0, with `extra` commits on top. */
  const clone = (name: string, extra: number) => {
    const root = path.join(dir, name);
    git(dir, 'init', '--quiet', '--initial-branch=main', root);
    pkg(root, '0.2.0');
    writeFileSync(path.join(root, 'CHANGELOG.md'), CHANGELOG);
    commit(root, 'Release 0.2.0');
    git(root, 'tag', '-a', 'v0.2.0', '-m', 'v0.2.0');
    for (let i = 0; i < extra; i++) commit(root);
    return root;
  };

  /** Every git command the watch runs, so a test can see that a check with nothing new runs none. */
  const watch = (root: string, now: { value: number }) => {
    const calls: string[] = [];
    const runner: Runner = (command, args, options) => {
      calls.push([command, ...args].join(' '));
      return run(command, args, { ...options, env: { ...options.env, ...GIT_ENV } });
    };
    return { calls, watch: new BuildWatch({ root, run: runner, now: () => now.value }) };
  };

  it('starts with the disk the same as what runs, and counts the commits since the release', async () => {
    const root = clone('same', 3);
    const head = git(root, 'rev-parse', 'HEAD');
    const now = { value: 1_800_000_000_000 };
    const { watch: w } = watch(root, now);
    await w.start();
    try {
      const view = w.view();
      assert.deepEqual(view.running, { version: '0.2.0', commit: head, ahead: 3, label: '0.2.0 + 3 commits' });
      assert.deepEqual(view.disk, view.running);
      assert.equal(view.staleSince, null);
      assert.equal(view.newer, null);
      assert.equal(view.changedAt, null, 'nothing changed since the start');
      assert.deepEqual(view.unreleased, {
        version: 'Unreleased',
        date: null,
        groups: [
          { name: 'Added', items: ['A bar that says when the files on disk are newer than the server.'] },
          { name: 'Fixed', items: ['The version button counts commits since the release.'] },
        ],
      });
    } finally {
      w.stop();
    }
  });

  it('says the disk is newer once a commit lands on top of the one it runs, and since when', async () => {
    const root = clone('pulled', 1);
    const started = git(root, 'rev-parse', 'HEAD');
    const now = { value: 1_800_000_000_000 };
    const { watch: w } = watch(root, now);
    await w.start();
    try {
      now.value += 60_000;
      const pulled = commit(root);
      await w.check();
      const view = w.view();
      assert.deepEqual(view.running, { version: '0.2.0', commit: started, ahead: 1, label: '0.2.0 + 1 commit' }, 'what runs stays what it started on');
      assert.deepEqual(view.disk, { version: '0.2.0', commit: pulled, ahead: 2, label: '0.2.0 + 2 commits' });
      assert.equal(view.staleSince, now.value);
      assert.equal(view.newer, true);
      assert.equal(view.changedAt, now.value);

      // Later checks keep the time it was first seen; the time of the last change moves with a second change only.
      const first = now.value;
      now.value += 30_000;
      commit(root);
      await w.check();
      assert.equal(w.view().staleSince, first);
      assert.equal(w.view().changedAt, now.value, 'a second change 30 s later: the quiet minute starts again');
      now.value += 60_000;
      await w.check();
      assert.equal(w.view().changedAt, now.value - 60_000, 'a look that finds nothing new keeps it');
    } finally {
      w.stop();
    }
  });

  it('runs no git while nothing on disk changed', async () => {
    const root = clone('quiet', 0);
    const now = { value: 1_800_000_000_000 };
    const { watch: w, calls } = watch(root, now);
    await w.start();
    try {
      const before = calls.length;
      await w.check();
      await w.check();
      assert.deepEqual(calls.slice(before), [], 'a check with nothing new only looks at file times');
      assert.equal(w.view().staleSince, null);
    } finally {
      w.stop();
    }
  });

  it('says the disk differs, not that it is newer, for another branch, and nothing once it is back', async () => {
    const root = clone('branch', 2);
    const now = { value: 1_800_000_000_000 };
    const { watch: w } = watch(root, now);
    await w.start();
    try {
      git(root, 'switch', '--quiet', '-c', 'older', 'v0.2.0');
      await w.check();
      assert.equal(w.view().newer, false);
      assert.notEqual(w.view().staleSince, null);

      git(root, 'switch', '--quiet', 'main');
      await w.check();
      assert.equal(w.view().staleSince, null, 'the disk is what runs again');
      assert.equal(w.view().newer, null);
    } finally {
      w.stop();
    }
  });

  it('notices a new version in package.json, also without a commit', async () => {
    const root = clone('bumped', 0);
    const now = { value: 1_800_000_000_000 };
    const { watch: w } = watch(root, now);
    await w.start();
    try {
      pkg(root, '0.3.0');
      await w.check();
      assert.equal(w.view().disk.version, '0.3.0');
      assert.equal(w.view().running.version, '0.2.0');
      assert.notEqual(w.view().staleSince, null);
    } finally {
      w.stop();
    }
  });

  it('outside a git clone: the version only, and no count', async () => {
    const root = path.join(dir, 'unpacked');
    execFileSync('mkdir', ['-p', root]);
    pkg(root, '0.2.0');
    const now = { value: 1_800_000_000_000 };
    const { watch: w } = watch(root, now);
    await w.start();
    try {
      assert.deepEqual(w.view().running, { version: '0.2.0', commit: null, ahead: null, label: '0.2.0' });
      assert.equal(w.view().unreleased, null, 'no changelog there');
      await w.check();
      assert.equal(w.view().staleSince, null);

      // npm or brew in place, with no git: package.json's version says which is later.
      const cases: Array<[string, boolean | null]> = [
        ['0.3.0', true],
        ['0.1.9', false],
        ['0.2.0', null],
      ];
      for (const [version, newer] of cases) {
        pkg(root, version);
        now.value += 60_000;
        await w.check();
        assert.equal(w.view().newer, newer, version);
        assert.equal(w.view().staleSince === null, version === '0.2.0', `${version}: differs from what runs`);
      }
    } finally {
      w.stop();
    }
  });
});

describe('Calls for you leave out what Bulbboard says about itself (the exchange lamp says it)', () => {
  const STALE: BuildView = {
    running: { version: '0.2.0', commit: 'a'.repeat(40), ahead: 3, label: '0.2.0 + 3 commits' },
    disk: { version: '0.2.0', commit: 'b'.repeat(40), ahead: 5, label: '0.2.0 + 5 commits' },
    staleSince: 1_800_000_000_000,
    newer: true,
    changedAt: 1_800_000_000_000,
    unreleased: null,
  };
  const needs = (build: BuildView | null, phase: UpdatePhase | null = null, restartNeeded: string[] = []) => {
    const snap = <T>(data: T) => ({ data, updatedAt: 1, attemptedAt: 1, error: null, running: false });
    const updates = { build, progress: phase && { phase, from: '0.2.0', to: '0.3.0', message: '', undo: '', at: 1 } } as UpdateView;
    return buildState({
      roots: [],
      repos: snap([]),
      hiddenRepos: [],
      sessions: snap({ sessions: [], skipped: 0 }),
      mcp: snap({ servers: [], unparsed: [] }),
      findings: snap(null),
      tokensSource: snap(null),
      packages: { status: () => null, queue: { running: 0, queued: 0 } } as unknown as PackageChecker,
      orchestratorDir: '/home/dev/.config/bulbboard/orchestrator',
      terminals: [],
      fleet: { maxBackground: 4, busy: false },
      limits: { fiveHour: null, sevenDay: null, readAt: null },
      pause: { paused: false, window: null, usedPercent: null, resetsAt: null, resumed: false },
      settings: { values: { pauseAtFiveHour: 90, pauseAtWeek: 90 }, restartNeeded, specs: [{ key: 'port', label: 'Port' }] } as unknown as StateInputs['settings'],
      setup: null,
      checkup: null,
      tokens: null,
      guardrails: { file: '', max: 40, items: [] },
      operator: 'Ada',
      updates,
    } as StateInputs).needsYou;
  };

  it('lists no entry while the disk is newer than what runs: the lamp and its panel offer Restart to update, not Calls for you', () => {
    assert.deepEqual(needs(STALE), []);
    for (const phase of ['saving-tabs', 'switching', 'installing', 'restarting', 'restart-needed'] as const) assert.deepEqual(needs(STALE, phase), [], phase);
    assert.deepEqual(needs(null), []);
  });

  it('still tells the Mac app\'s menu when the disk is newer, and not while an update switches the files', () => {
    const view = (build: BuildView | null, phase: UpdatePhase | null) => ({ build, progress: phase && { phase } }) as UpdateView;
    assert.equal(staleBuild(view(STALE, null)), STALE);
    assert.equal(staleBuild(view(STALE, 'restarting')), null);
    assert.equal(staleBuild(view(STALE, 'restart-needed')), STALE, 'a restart left to you is still a restart to offer');
  });

  it('lists no entry for a setting that applies after a restart: the panel offers the restart, with a button', () => {
    assert.deepEqual(needs(null, null, ['port']), []);
  });
});
