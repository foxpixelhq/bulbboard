// Versions, the changelog between two of them, and the updater driven with a fake git, npm and
// launchctl: which tag counts as newer, when an update is refused, and the order of its steps.
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { BuildView } from '../src/build.ts';
import type { Runner, RunResult } from '../src/run.ts';
import { staticFiles } from '../src/server.ts';
import {
  AUTO_RESTART_RECORD,
  FrozenPage,
  type UpdateView,
  Updater,
  buildLabel,
  changesBetween,
  compareVersions,
  inRange,
  lockDiffers,
  onBuildChecked,
  nodeRange,
  parseChangelog,
  parseVersion,
  firstLine,
  hasSecurityGroup,
  redact,
  tagVersion,
} from '../src/updates.ts';
import { insecureTransport } from '../src/gitSafe.ts';
import { BuildWatch } from '../src/build.ts';
import { result, scratch, waitFor } from './helpers.ts';

describe('versions', () => {
  it('reads X.Y.Z only: no pre-releases, no leading zeros, no v', () => {
    assert.deepEqual(parseVersion('0.12.3'), { major: 0, minor: 12, patch: 3 });
    for (const bad of ['1.2', '1.2.3.4', '01.2.3', '1.02.3', '1.2.3-rc.1', '1.2.3+build', 'v1.2.3', ' 1.2.3', '1.2.3 ', '', 'a.b.c']) {
      assert.equal(parseVersion(bad), null, bad);
    }
    assert.deepEqual(tagVersion('v2.0.1'), { major: 2, minor: 0, patch: 1 });
    for (const bad of ['2.0.1', 'v2.0', 'v2.0.1-beta', 'release-2.0.1', 'V2.0.1']) assert.equal(tagVersion(bad), null, bad);
  });

  it('compares numerically, part by part', () => {
    const cmp = (a: string, b: string) => Math.sign(compareVersions(parseVersion(a)!, parseVersion(b)!));
    assert.equal(cmp('0.10.0', '0.9.9'), 1, '10 is more than 9, not less as text');
    assert.equal(cmp('1.0.0', '0.99.99'), 1);
    assert.equal(cmp('0.2.0', '0.2.1'), -1);
    assert.equal(cmp('3.4.5', '3.4.5'), 0);
  });

  it('keeps credentials in a remote URL off the page', () => {
    assert.equal(redact('https://ada:ghp_secret@github.com/a/b.git'), 'https://github.com/a/b.git');
    assert.equal(redact('git@github.com:a/b.git'), 'git@github.com:a/b.git');
  });
});

const CHANGELOG = `# Changelog

Intro prose.

## [Unreleased]

### Added

- Not released yet.

## [0.4.0] - 2026-12-01

### Added

- Beyond the update.

## [0.3.0] - 2026-11-20

### Added

- A wrapped item that goes
  on in the next line.
- \`npm run app\` mentioned.

### Fixed

- A fix.

## [0.2.0] - 2026-11-11

### Changed

- A change.

## [0.1.0] - 2026-10-30

### Added

- The first.

[0.3.0]: https://example.com/compare/v0.2.0...v0.3.0
`;

describe('the changelog', () => {
  it('reads each section with its date, groups and items, wrapped items joined', () => {
    const sections = parseChangelog(CHANGELOG);
    assert.deepEqual(sections.map((s) => [s.version, s.date]), [
      ['Unreleased', null],
      ['0.4.0', '2026-12-01'],
      ['0.3.0', '2026-11-20'],
      ['0.2.0', '2026-11-11'],
      ['0.1.0', '2026-10-30'],
    ]);
    assert.deepEqual(sections[2]!.groups, [
      { name: 'Added', items: ['A wrapped item that goes on in the next line.', '`npm run app` mentioned.'] },
      { name: 'Fixed', items: ['A fix.'] },
    ]);
  });

  it('cuts out what came after the running version, up to the update, newest first', () => {
    assert.deepEqual(changesBetween(CHANGELOG, '0.1.0', '0.3.0').map((s) => s.version), ['0.3.0', '0.2.0']);
    assert.deepEqual(changesBetween(CHANGELOG, '0.2.0', '0.3.0').map((s) => s.version), ['0.3.0']);
    assert.deepEqual(changesBetween(CHANGELOG, '0.3.0', '0.3.0'), [], 'nothing between a version and itself');
    assert.deepEqual(changesBetween(CHANGELOG, 'nonsense', '0.3.0'), []);
  });

  it('has a Security group when any section lists something under it, whatever the case of the name', () => {
    const sec = (name: string, items: string[]) => ({ version: '1.0.0', date: null, groups: [{ name, items }] });
    assert.equal(hasSecurityGroup([sec('Fixed', ['A.']), sec('Security', ['Tighter checks.'])]), true);
    assert.equal(hasSecurityGroup([sec('security', ['An older one.'])]), true);
    assert.equal(hasSecurityGroup(parseChangelog('## [1.0.0] - 2026-11-01\n\n### Security\n\n- A wrapped item that goes\n  on.\n')), true);
  });

  it('has none for an empty Security group, other groups, no sections, or a group that only looks like it', () => {
    const sec = (name: string, items: string[]) => ({ version: '1.0.0', date: null, groups: [{ name, items }] });
    assert.equal(hasSecurityGroup([sec('Security', [])]), false, 'an empty group does not count');
    assert.equal(hasSecurityGroup([sec('Fixed', ['A security thing.'])]), false);
    assert.equal(hasSecurityGroup([sec('Security fixes', ['A.'])]), false);
    assert.equal(hasSecurityGroup([]), false);
  });
});

describe('the lock file', () => {
  const lock = (version: string, ws: string) =>
    JSON.stringify({ name: 'x', version, lockfileVersion: 3, packages: { '': { name: 'x', version }, 'node_modules/ws': { version: ws } } }, null, 2);

  it('needs npm ci only when more than the project version changed', () => {
    assert.equal(lockDiffers(lock('0.2.0', '8.0.0'), lock('0.3.0', '8.0.0')), false, 'every release sets its version');
    assert.equal(lockDiffers(lock('0.2.0', '8.0.0'), lock('0.3.0', '8.1.0')), true);
    assert.equal(lockDiffers('not json', lock('0.3.0', '8.0.0')), true, 'unreadable: run npm ci to be safe');
  });
});

// ---------- a fake clone ----------

const hash = (c: string) => c.repeat(40);

/**
 * What the fake runner saw the updater do wrong. A failed assert inside it alone would not do: the updater
 * catches what its runner throws and shows it as a problem, which a test that expects a problem would pass.
 */
const misuses: string[] = [];
const expect = (ok: boolean, message: string) => {
  if (ok) return;
  misuses.push(message);
  throw new assert.AssertionError({ message });
};
afterEach(() => {
  assert.deepEqual(misuses.splice(0), [], 'the updater ran its commands as it should');
});
const ROOT = '/code/bulbboard';
const PID = 4242;

const pkg = (version: string) => JSON.stringify({ name: 'bulbboard', version }, null, 2);
const lockFor = (version: string, ws = '8.0.0') =>
  JSON.stringify({ name: 'bulbboard', version, lockfileVersion: 3, packages: { '': { version }, 'node_modules/ws': { version: ws } } });

interface Commit {
  parent: string | null;
  files: Record<string, string>;
}

/**
 * A clone with history 1 ← 2 ← 3 ← 4 on origin/main (released as v0.1.0 … v0.4.0 below) and a
 * fork's commit f on top of 3. The fake answers the git, npm and launchctl commands the updater runs
 * and records them, with the update step the page would show at that moment.
 */
function fakeClone({ current = '0.2.0', nodeVersion = '24.11.0', recordFile = '', build = null as BuildView | null, os = 'darwin' as NodeJS.Platform, checkEnabled = true, changelog = CHANGELOG } = {}) {
  const commits: Record<string, Commit> = {};
  const add = (id: string, parent: string | null, version: string, extra: Record<string, string> = {}) => {
    // Each commit keeps its parent's files and changes the version, src/main.ts and `extra`.
    const before = parent ? commits[hash(parent)]!.files : {};
    commits[hash(id)] = {
      parent: parent && hash(parent),
      files: { ...before, 'package.json': pkg(version), 'package-lock.json': lockFor(version), 'CHANGELOG.md': changelog, 'src/main.ts': `// ${id}`, ...extra },
    };
  };
  add('1', null, '0.1.0');
  add('2', '1', '0.2.0');
  add('3', '2', '0.3.0', { 'mac/Bulbboard.swift': 'changed' });
  add('4', '3', '0.4.0', { 'package-lock.json': lockFor('0.4.0', '9.0.0') });
  add('f', '3', '0.9.0');
  add('b', '2', '0.2.0');

  const clone = {
    head: hash('2'),
    branch: 'main' as string | null,
    originMain: hash('3'),
    dirty: '',
    /** A failed `git status`, and a failed `git diff`: the error text, or null while they work. */
    statusError: null as string | null,
    diffError: null as string | null,
    toplevel: ROOT,
    origin: 'https://ada:token@github.com/foxpixelhq/bulbboard.git',
    tags: [] as Array<{ name: string; commit: string; annotated?: boolean }>,
    fetch: result({}) as RunResult,
    npm: [] as RunResult[],
    loginPid: PID as number | null,
    /** launchctl's exit code: non-zero answers the same text, as one that failed halfway might. */
    launchctlCode: 0,
    cacheFile: path.join(scratch(null, 'updates'), 'updates.json'),
    calls: [] as string[],
    /** What the page shows while each command runs. */
    phases: [] as Array<string | null>,
    updater: null as Updater | null,
    tabsSaved: 0,
    /** Runs while the tabs are saved, between the checks and the first step. */
    onSaveTabs: () => {},
    /** Lines the updater wrote to the server's log. */
    logged: [] as string[],
    /** What a restart now would cut off (src/restartBlockers.ts). */
    blockers: [] as string[],
    /** Who asked restartBlockers, in order: a person's click or the restart by itself. */
    blockersAsked: [] as string[],
    recordFile: recordFile || path.join(scratch(null, 'record'), 'last-update.json'),
    /** What BuildWatch says runs and is on disk; a test moves it as a pull would. */
    build,
    /** The setting "Restart onto a newer build". */
    autoRestart: false,
  };
  clone.tags = [
    { name: 'v0.1.0', commit: hash('1') },
    { name: 'v0.2.0', commit: hash('2'), annotated: true },
    { name: 'v0.3.0', commit: hash('3'), annotated: true },
  ];

  // Like git, a short hash (7 or more digits) names the commit it starts.
  const resolve = (ref: string) =>
    ref === 'HEAD' ? clone.head : ref === 'refs/remotes/origin/main' ? clone.originMain : (ref.length >= 7 && Object.keys(commits).find((k) => k.startsWith(ref))) || ref;
  const isAncestor = (a: string, b: string) => {
    for (let at: string | null = resolve(b); at; at = commits[at]?.parent ?? null) if (at === resolve(a)) return true;
    return false;
  };
  const ok = (stdout = '') => result({ stdout });
  const code = (n: number, stderr = '') => result({ code: n, stderr });

  const git = (args: string[]): RunResult => {
    const [verb, ...rest] = args;
    switch (verb) {
      case 'rev-parse':
        if (rest[0] === '--show-toplevel') return clone.toplevel ? ok(`${clone.toplevel}\n`) : code(128, 'fatal: not a git repository');
        return ok(`${clone.head}\n`);
      case 'remote':
        return ok(`${clone.origin}\n`);
      case 'fetch':
        return clone.fetch;
      case 'for-each-ref':
        expect(rest.at(-1) === 'refs/bulbboard/origin-tags/v*', 'release tags come from the fetched namespace, not refs/tags');
        if (rest[0] === '--points-at') return ok(clone.tags.filter((t) => t.commit === resolve(rest[1]!)).map((t) => t.name).join('\n'));
        return ok(clone.tags.map((t) => (t.annotated ? `${t.name}\t${'9'.repeat(40)}\t${t.commit}` : `${t.name}\t${t.commit}\t`)).join('\n'));
      case 'merge-base':
        return isAncestor(rest[1]!, rest[2]!) ? ok() : code(1);
      case 'show': {
        const [commit, file] = rest[0]!.split(':') as [string, string];
        const text = commits[resolve(commit)]?.files[file];
        return text === undefined ? code(128, `fatal: path '${file}' does not exist`) : ok(text);
      }
      case 'diff': {
        if (clone.diffError) return code(128, clone.diffError);
        const a = commits[resolve(rest[1]!)]!.files;
        const b = commits[resolve(rest[2]!)]!.files;
        return ok([...new Set([...Object.keys(a), ...Object.keys(b)])].filter((f) => a[f] !== b[f]).join('\n'));
      }
      case 'status':
        return clone.statusError ? code(128, clone.statusError) : ok(clone.dirty);
      case 'symbolic-ref':
        return clone.branch ? ok(`${clone.branch}\n`) : code(1);
      case 'merge': {
        const target = rest.at(-1)!;
        if (!isAncestor('HEAD', target)) return code(128, 'fatal: Not possible to fast-forward, aborting.');
        clone.head = target;
        return ok();
      }
      case 'checkout':
        clone.head = rest.at(-1)!;
        clone.branch = null;
        return ok();
      case 'reset':
        clone.head = rest.at(-1)!;
        return ok();
      default:
        return code(1, `fake git: ${args.join(' ')}`);
    }
  };

  const run: Runner = async (command, args, options) => {
    clone.calls.push([command, ...args].join(' '));
    clone.phases.push(clone.updater?.view().progress?.phase ?? null);
    if (command === 'git') {
      expect(options.cwd === ROOT, 'git runs in the clone');
      expect(options.env?.GIT_TERMINAL_PROMPT === '0', 'git never prompts');
      return git(args);
    }
    if (command === 'npm') return clone.npm.shift() ?? ok();
    if (command === 'launchctl') {
      if (clone.loginPid === null) return code(113, 'Could not find service');
      return result({ code: clone.launchctlCode, stdout: `gui/501/com.bulbboard.server = {\n\tstate = running\n\tpid = ${clone.loginPid}\n}\n` });
    }
    return code(1);
  };

  let now = 1_800_000_000_000;
  const updater = new Updater({
    root: ROOT,
    current,
    run,
    cacheFile: clone.cacheFile,
    uid: 501,
    pid: PID,
    os,
    startedAt: now,
    saveTabs: async () => {
      clone.calls.push('save tabs');
      clone.phases.push(updater.view().progress?.phase ?? null);
      clone.tabsSaved++;
      clone.onSaveTabs();
    },
    tabsRestored: () => true,
    detach: (command, args) => {
      clone.calls.push(`detach ${[command, ...args].join(' ')}`);
      clone.phases.push(updater.view().progress?.phase ?? null);
    },
    recordFile: clone.recordFile,
    log: (line) => void clone.logged.push(line),
    freezePage: async () => {
      clone.calls.push('freeze page');
      clone.phases.push(updater.view().progress?.phase ?? null);
    },
    thawPage: () => {
      clone.calls.push('thaw page');
      clone.phases.push(updater.view().progress?.phase ?? null);
    },
    nodeVersion,
    checkEnabled: () => checkEnabled,
    now: () => now,
    restartDelayMs: 0,
    build: () => clone.build,
    restartBlockers: (by) => {
      clone.blockersAsked.push(by);
      return clone.blockers;
    },
    autoRestart: () => clone.autoRestart,
  });
  clone.updater = updater;
  const tick = (ms: number) => {
    now += ms;
  };
  return { clone, updater, tick, add };
}

const fetches = (calls: string[]) => calls.filter((c) => c.startsWith('git fetch')).length;
const latestOf = (v: UpdateView) => v.latest && { version: v.latest.version, tag: v.latest.tag, commit: v.latest.commit };

describe('"Check for updates" off, for a clone', () => {
  it('stops the automatic git fetch; Check now fetches once and a local check never does', async () => {
    const { clone, updater, tick } = fakeClone({ checkEnabled: false });
    await updater.check('auto');
    tick(7 * 3_600_000);
    await updater.check('auto');
    assert.equal(fetches(clone.calls), 0, 'no fetch on its own');
    await updater.check('local');
    assert.equal(fetches(clone.calls), 0, 'a local check reads what is here');
    await updater.check('manual');
    assert.equal(fetches(clone.calls), 1, 'Check now fetches');
    assert.equal(updater.view().latest?.version, '0.3.0');
  });

  it('on (the default) fetches on its own', async () => {
    const { clone, updater } = fakeClone();
    await updater.check('auto');
    assert.equal(fetches(clone.calls), 1);
  });
});

describe('finding a newer version', () => {
  it('takes the newest vX.Y.Z on origin/main whose package.json agrees, and skips fakes', async () => {
    const { clone, updater } = fakeClone();
    clone.originMain = hash('4');
    clone.tags.push(
      { name: 'v0.9.0', commit: hash('f') }, // a fork's commit: not on origin's main
      { name: 'v0.5.0', commit: hash('4') }, // package.json there says 0.4.0
      { name: 'v1.0', commit: hash('4') },
      { name: 'v1.0.0-rc.1', commit: hash('4'), annotated: true },
      { name: 'v01.0.0', commit: hash('4') },
      { name: 'v0.4.0', commit: hash('4'), annotated: true },
    );
    await updater.check();
    const view = updater.view();
    assert.deepEqual(latestOf(view), { version: '0.4.0', tag: 'v0.4.0', commit: hash('4') }, 'the peeled commit of an annotated tag');
    assert.deepEqual(view.latest!.notes.map((s) => s.version), ['0.4.0', '0.3.0'], 'the changelog from 0.2.0 up to 0.4.0');
    assert.equal(view.latest!.security, 'no', 'no Security group in the sections it carries');
    assert.equal(view.latest!.lockChanged, true, 'ws changed in the lock file');
    assert.equal(view.latest!.macChanged, true, 'mac/ changed on the way');
    assert.equal(view.origin, 'https://github.com/foxpixelhq/bulbboard.git', 'no credentials');
    assert.equal(view.loginItem, true);
    assert.equal(view.problem, null);
  });

  // The clone's mark is what it was before the registry's existed: the sections between the running version and the
  // update list something under Security. Now the server says so (Release.security), and the page only reads that.
  it('marks a clone\'s release security when a section since the running version lists something under Security, as before', async () => {
    const mark = async (changelog: string) => {
      const { clone, updater } = fakeClone({ changelog });
      clone.originMain = hash('4');
      clone.tags.push({ name: 'v0.4.0', commit: hash('4'), annotated: true });
      await updater.check();
      return updater.view().latest!.security;
    };
    const section = (version: string, group: string) => `\n## [${version}] - 2026-11-20\n\n### ${group}\n`;
    assert.equal(await mark(`# Changelog\n${section('0.4.0', 'Fixed')}\n- A.\n${section('0.3.0', 'Security')}\n- Tighter checks.\n`), 'yes', 'in a section it skips over');
    assert.equal(await mark(`# Changelog\n${section('0.4.0', 'Security')}\n- Tighter checks.\n`), 'yes', 'in the release itself');
    assert.equal(await mark(`# Changelog\n${section('0.4.0', 'Fixed')}\n- A.\n${section('0.2.0', 'Security')}\n- Already in what runs.\n`), 'no', 'a fix the running version has');
    assert.equal(await mark(`# Changelog\n${section('0.4.0', 'Fixed')}\n- A.\n${section('0.3.0', 'Security')}\n`), 'no', 'an empty group');
  });

  it('runs npm ci only for real dependency changes, and says nothing of the Mac app when mac/ stayed', async () => {
    const on3 = fakeClone({ current: '0.3.0' });
    on3.clone.head = hash('3');
    on3.clone.originMain = hash('4');
    on3.clone.tags.push({ name: 'v0.4.0', commit: hash('4') });
    await on3.updater.check();
    assert.equal(on3.updater.view().latest!.lockChanged, true);
    assert.equal(on3.updater.view().latest!.macChanged, false);

    const { updater } = fakeClone();
    await updater.check();
    assert.equal(updater.view().latest!.version, '0.3.0');
    assert.equal(updater.view().latest!.lockChanged, false, 'only the version moved in the lock file');
  });

  it('finds nothing above the running version', async () => {
    const { clone, updater } = fakeClone();
    clone.originMain = hash('2');
    await updater.check();
    assert.equal(updater.view().latest, null);
  });

  it('fetches at most every few hours on its own, and Check now at most once a minute', async () => {
    const { clone, updater, tick } = fakeClone();
    await updater.check('local');
    assert.equal(fetches(clone.calls), 0, 'a start reads only the tags it has');
    assert.equal(updater.view().latest?.version, '0.3.0');
    await Promise.all([updater.check('local'), updater.check('manual')]);
    assert.equal(fetches(clone.calls), 1, 'Check now during a local check still fetches');
    tick(10_000);
    await updater.check('manual');
    assert.equal(fetches(clone.calls), 1, 'Check now not again within a minute');
    await updater.check();
    assert.equal(fetches(clone.calls), 1, 'an hourly check uses what was fetched');
    tick(2 * 3_600_000);
    await updater.check();
    assert.equal(fetches(clone.calls), 1, 'not again within six hours');
    await updater.check('manual');
    assert.equal(fetches(clone.calls), 2, 'Check now fetches after a minute');
    tick(6 * 3_600_000);
    await updater.check();
    assert.equal(fetches(clone.calls), 3, 'six hours on, an hourly check fetches');
  });

  it('says calmly when origin cannot be reached, and still shows what it fetched before', async () => {
    const { clone, updater } = fakeClone();
    clone.fetch = result({ code: 128, stderr: "fatal: unable to access 'https://ada:token@github.com/x.git/': Could not resolve host: github.com\n" });
    const answer = await updater.checkNow();
    assert.equal(answer.ok, true, 'not an error');
    assert.match(answer.message, /^Bulbboard 0\.3\.0 is available/, 'the tags it has are still checked');
    const view = updater.view();
    assert.equal(view.fetchProblem, "unable to access 'https://github.com/x.git/': Could not resolve host: github.com");
    assert.equal(view.fetchedAt, null);
    assert.equal(view.problem, null);

    clone.originMain = hash('2');
    assert.match((await updater.checkNow()).message, /^Could not reach origin to check: /);
  });

  it('does not look for updates outside a clone of its own', async () => {
    const { clone, updater } = fakeClone();
    clone.toplevel = '';
    await updater.check();
    assert.match(updater.view().problem!, /does not run from a git clone/);
    assert.equal(fetches(clone.calls), 0);

    clone.toplevel = '/code';
    await updater.check();
    assert.match(updater.view().problem!, /inside another repo \(\/code\)/);
    assert.equal(fetches(clone.calls), 0);
  });
});

describe('refusing an update', () => {
  /** Applies 0.3.0 and expects a refusal that matches `pattern`, with nothing changed. */
  async function refused(setup: (clone: ReturnType<typeof fakeClone>['clone']) => void, pattern: RegExp, version = '0.3.0') {
    const { clone, updater } = fakeClone();
    setup(clone);
    const head = clone.head;
    const answer = await updater.apply(version);
    assert.equal(answer.ok, false, 'refused');
    assert.match(answer.message, pattern);
    assert.equal(clone.head, head, 'HEAD did not move');
    assert.equal(clone.tabsSaved, 0, 'no step ran');
    assert.ok(!clone.calls.some((c) => /^git (merge|checkout|reset) |^npm|^detach/.test(c)), clone.calls.join('\n'));
    assert.equal(updater.view().progress, null);
  }

  it('with uncommitted changes in the clone', () =>
    refused((c) => (c.dirty = ' M src/main.ts\nM  public/app.js\n'), /^The clone at \/code\/bulbboard has uncommitted changes \(src\/main\.ts, public\/app\.js\)\. Commit or stash them/));

  it('on another branch', () => refused((c) => (c.branch = 'worktree-feature'), /on branch worktree-feature, not main\. Switch it to main/));

  it('detached anywhere but at a release tag', () =>
    refused((c) => {
      c.branch = null;
      c.head = hash('b');
    }, /detached at bbbbbbbbbbbb, not at a release tag/));

  it('detached at a fork’s tag', () =>
    refused((c) => {
      c.branch = null;
      c.head = hash('f');
      c.tags.push({ name: 'v0.9.0', commit: hash('f') });
    }, /not at a release tag/));

  it('when main has commits the release does not have, and the release is not among them', () =>
    refused((c) => (c.head = hash('b')), /main has diverged from v0\.3\.0: v0\.3\.0 is not in its history/));

  it('when main is ahead of the release but has commits origin does not have', () =>
    refused(
      (c) => {
        c.head = hash('4');
        c.originMain = hash('3');
      },
      /main has commits that are not pushed to origin\/main yet\. Push them and release them, or update by hand/,
    ));

  it('when the newest version is not the one the page showed', () =>
    refused((c) => {
      c.originMain = hash('4');
      c.tags.push({ name: 'v0.4.0', commit: hash('4') });
    }, /The newest version is now 0\.4\.0, not 0\.3\.0/));

  it('when there is nothing newer', () => refused((c) => (c.originMain = hash('2')), /0\.2\.0 is the newest version on origin's main/));

  it('when the version is not one', () => refused(() => {}, /Name the version/, '0.3'));

  it('outside a clone of its own', () => refused((c) => (c.toplevel = ''), /does not run from a git clone/));

  it('while an update runs, or once the files are updated and wait for a restart', async () => {
    const { clone, updater } = fakeClone();
    clone.loginPid = null;
    const first = updater.apply('0.3.0');
    const second = await updater.apply('0.3.0');
    assert.equal(second.ok, false);
    assert.match(second.message, /already running/);
    assert.equal((await first).ok, true);
    await updater.settled();
    assert.equal(updater.view().progress?.phase, 'restart-needed');
    const third = await updater.apply('0.3.0');
    assert.match(third.message, /already on 0\.3\.0\. Restart Bulbboard/);
  });
});

describe('main ahead of the latest release, pushed', () => {
  it('moves nothing and restarts on the files on disk', async () => {
    const { clone, updater } = fakeClone();
    clone.head = hash('4'); // v0.3.0 is in its history; the commit after it only touched tests
    clone.originMain = hash('4');
    await updater.check();
    const answer = await updater.apply('0.3.0');
    assert.equal(answer.ok, true);
    await updater.settled();
    assert.ok(!clone.calls.some((c) => /^git (merge|checkout|reset) |^npm/.test(c)), clone.calls.join('\n'));
    assert.equal(clone.head, hash('4'), 'HEAD did not move');
    assert.ok(clone.calls.some((c) => c.startsWith('detach launchctl kickstart')), 'the login item restarts');
    const progress = updater.view().progress!;
    assert.equal(progress.phase, 'restarting');
    assert.equal(progress.restart, true);
    assert.equal(progress.undo, '');
  });

  it('outside the login item it asks for a restart, also without moving anything', async () => {
    const { clone, updater } = fakeClone();
    clone.head = hash('4');
    clone.originMain = hash('4');
    clone.loginPid = null;
    await updater.apply('0.3.0');
    await updater.settled();
    assert.equal(updater.view().progress!.phase, 'restart-needed');
    assert.ok(!clone.calls.some((c) => /^git (merge|checkout|reset) |^npm|^detach/.test(c)));
  });

  it('a dirty tree is still refused', async () => {
    const { clone, updater } = fakeClone();
    clone.head = hash('4');
    clone.originMain = hash('4');
    clone.dirty = ' M src/main.ts\n';
    const answer = await updater.apply('0.3.0');
    assert.equal(answer.ok, false);
    assert.match(answer.message, /uncommitted changes/);
    assert.equal(updater.view().progress, null);
  });
});

describe('updating', () => {
  /** The calls since `from`, each with the step the page showed then; hashes as <digit>. */
  const steps = (clone: ReturnType<typeof fakeClone>['clone'], from: number) =>
    clone.calls.slice(from).map((call, i) => `${clone.phases[from + i]}: ${call.replace(/\b([0-9a-f])\1{39}\b/g, '<$1>')}`);

  it('saves the tabs, fast-forwards main to the checked commit, installs, and restarts the login item', async () => {
    const { clone, updater } = fakeClone();
    clone.originMain = hash('4');
    clone.tags.push({ name: 'v0.4.0', commit: hash('4'), annotated: true });
    await updater.check();
    const from = clone.calls.length;
    const answer = await updater.apply('0.4.0');
    assert.deepEqual(answer, { ok: true, message: 'Updating to 0.4.0.', updating: true });
    await updater.settled();
    // Less the reads that find the release again.
    const run = steps(clone, from).filter((s) => !/: git (rev-parse --show|remote|for-each-ref|show|diff|merge-base --is-ancestor <.> refs)/.test(s));
    assert.deepEqual(run, [
      'null: git status --porcelain --untracked-files=no',
      'null: git rev-parse HEAD',
      'null: git symbolic-ref --quiet --short HEAD',
      'null: git merge-base --is-ancestor HEAD <4>',
      'saving-tabs: save tabs',
      'switching: freeze page',
      'switching: git merge --ff-only --quiet <4>',
      'installing: npm ci',
      'installing: launchctl print gui/501/com.bulbboard.server',
      'restarting: detach launchctl kickstart -k gui/501/com.bulbboard.server',
    ]);
    assert.equal(clone.head, hash('4'));
    assert.equal(clone.branch, 'main', 'still on main');
    const progress = updater.view().progress!;
    assert.equal(progress.phase, 'restarting');
    assert.equal(progress.undo, `git -C '/code/bulbboard' reset --keep ${hash('2')} && (cd '/code/bulbboard' && npm ci)`);
  });

  it('skips npm ci when the lock file has only a new version, and asks for a restart outside the login item', async () => {
    const { clone, updater } = fakeClone();
    clone.loginPid = 1; // the login item runs, but as another process: this one came from npm start
    await updater.apply('0.3.0');
    await updater.settled();
    assert.ok(!clone.calls.includes('npm ci'), 'no npm ci');
    assert.ok(!clone.calls.some((c) => c.startsWith('detach')), 'no restart');
    const progress = updater.view().progress!;
    assert.equal(progress.phase, 'restart-needed');
    assert.match(progress.message, /^The files are on 0\.3\.0\. Restart Bulbboard to run it: press Ctrl\+C where npm start runs/);
    assert.equal(clone.head, hash('3'));
  });

  it('moves a clone detached at a release tag to the next tag', async () => {
    const { clone, updater } = fakeClone();
    clone.branch = null;
    await updater.apply('0.3.0');
    await updater.settled();
    assert.ok(clone.calls.includes(`git checkout --quiet --detach ${hash('3')}`), clone.calls.join('\n'));
    assert.equal(clone.head, hash('3'));
    assert.equal(clone.branch, null);
  });

  it('puts the code back and keeps running the old version when npm ci fails', async () => {
    const { clone, updater } = fakeClone();
    clone.originMain = hash('4');
    clone.tags.push({ name: 'v0.4.0', commit: hash('4') });
    clone.npm = [result({ code: 1, stderr: 'npm error network request failed\n' }), result({})];
    const from = clone.calls.length;
    await updater.apply('0.4.0');
    await updater.settled();
    const run = steps(clone, from).filter((s) => /save tabs|page|git (merge|reset|checkout) |npm|detach/.test(s));
    assert.deepEqual(run, [
      'saving-tabs: save tabs',
      'switching: freeze page',
      'switching: git merge --ff-only --quiet <4>',
      'installing: npm ci',
      'installing: git reset --quiet --keep <2>',
      'installing: thaw page',
      'installing: npm ci',
    ]);
    assert.equal(clone.head, hash('2'), 'back where it was');
    const progress = updater.view().progress!;
    assert.equal(progress.phase, 'failed');
    assert.match(progress.message, /^npm ci exited with code 1: npm error network request failed\. The code and its dependencies are back on 0\.2\.0/);

    // A failed update can be tried again.
    clone.npm = [result({})];
    assert.equal((await updater.apply('0.4.0')).ok, true);
    await updater.settled();
    assert.equal(updater.view().progress!.phase, 'restarting');
  });

  it('says so and changes nothing when main moved since the checks', async () => {
    const { clone, updater } = fakeClone();
    // A merge in another terminal, while the tabs are saved.
    clone.onSaveTabs = () => {
      clone.head = hash('b');
    };
    assert.equal((await updater.apply('0.3.0')).ok, true);
    await updater.settled();
    const progress = updater.view().progress!;
    assert.equal(progress.phase, 'failed');
    assert.match(progress.message, /^git exited with code 128: fatal: Not possible to fast-forward, aborting\. Nothing changed: Bulbboard stays on 0\.2\.0\.$/);
    assert.equal(clone.head, hash('b'));
    assert.ok(!clone.calls.some((c) => c.startsWith('detach') || c === 'npm ci'));
    assert.ok(clone.calls.indexOf('thaw page') > clone.calls.indexOf('freeze page'), 'the page files are live again');
  });
});

describe('restarting on the files on disk', () => {
  /** A pull moved the clone on from 0.2.0 + 3 to 0.2.0 + 5 while the server kept running. */
  const PULLED: BuildView = {
    running: { version: '0.2.0', commit: hash('2'), ahead: 3, label: '0.2.0 + 3 commits' },
    disk: { version: '0.2.0', commit: hash('b'), ahead: 5, label: '0.2.0 + 5 commits' },
    staleSince: 1_800_000_000_000,
    newer: true,
    changedAt: 1_800_000_000_000,
    unreleased: null,
  };
  const since = (clone: ReturnType<typeof fakeClone>['clone'], from: number) => clone.calls.slice(from).map((call, i) => `${clone.phases[from + i]}: ${call}`);

  it('saves the tabs and restarts the login item, with nothing to undo', async () => {
    const { clone, updater } = fakeClone({ build: PULLED });
    const from = clone.calls.length;
    assert.deepEqual(await updater.restart(), { ok: true, message: 'Restarting Bulbboard on 0.2.0 + 5 commits.', updating: true });
    await updater.settled();
    assert.deepEqual(since(clone, from), [
      'saving-tabs: save tabs',
      'saving-tabs: launchctl print gui/501/com.bulbboard.server',
      'restarting: detach launchctl kickstart -k gui/501/com.bulbboard.server',
    ]);
    const progress = updater.view().progress!;
    assert.deepEqual({ ...progress, at: 0 }, { phase: 'restarting', from: '0.2.0 + 3 commits', to: '0.2.0 + 5 commits', message: 'Restarting Bulbboard on 0.2.0 + 5 commits.', undo: '', restart: true, at: 0 });
    assert.equal(clone.head, hash('2'), 'no file changed');
  });

  it('refuses to cut off a terminal that runs something until the click says so, and shows what it would cut off', async () => {
    const { clone, updater } = fakeClone({ build: PULLED });
    clone.blockers = ['the terminal "claude auth login" is still running', 'a session is starting'];
    assert.deepEqual(updater.view().restartCuts, clone.blockers, 'the page reads what a restart would cut off from the view');
    assert.deepEqual([...new Set(clone.blockersAsked)], ['person'], "a person's click does not wait for what only the restart by itself waits for (the Update window)");
    const from = clone.calls.length;
    const refused = await updater.restart();
    assert.deepEqual(refused, { ok: false, code: 'blocked', message: 'A restart now would cut off: the terminal "claude auth login" is still running; a session is starting. Restart anyway, or wait until that is done.' });
    await updater.settled();
    assert.equal(clone.calls.length, from, 'no tabs saved, no restart: nothing happened');
    assert.equal(updater.view().progress, null);

    assert.equal((await updater.restart({ force: false })).ok, false, 'only force goes ahead');
    assert.deepEqual(await updater.restart({ force: true }), { ok: true, message: 'Restarting Bulbboard on 0.2.0 + 5 commits.', updating: true });
    await updater.settled();
    assert.ok(clone.calls.slice(from).some((c) => c.startsWith('detach launchctl kickstart')), 'the forced click restarts the login item');

    // Nothing to cut off: the plain click needs no force.
    const free = fakeClone({ build: PULLED });
    assert.deepEqual(free.updater.view().restartCuts, []);
    assert.equal((await free.updater.restart()).ok, true);
    await free.updater.settled();
  });

  it('asks you to restart it outside the login item', async () => {
    const { clone, updater } = fakeClone({ build: PULLED });
    clone.loginPid = null;
    await updater.restart();
    await updater.settled();
    assert.ok(!clone.calls.some((c) => c.startsWith('detach')), 'no restart');
    const progress = updater.view().progress!;
    assert.equal(progress.phase, 'restart-needed');
    assert.match(progress.message, /^Bulbboard does not run as the login item here, so restart it yourself: press Ctrl\+C where npm start runs/);
  });

  it('waits for an update that runs, and says when one already restarts', async () => {
    const { clone, updater } = fakeClone({ build: PULLED });
    const update = updater.apply('0.3.0');
    assert.match((await updater.restart()).message, /An update is already running/);
    await update;
    await updater.settled();
    assert.equal(updater.view().progress?.phase, 'restarting');
    assert.match((await updater.restart()).message, /already restarting/);
    assert.equal(clone.calls.filter((c) => c.startsWith('detach')).length, 1, 'one restart');
  });
});

describe('the restart onto a newer build on disk, by itself', () => {
  const T = 1_800_000_000_000;
  /** The quiet time the docs promise (docs/updates.md), written out so a change of QUIET_MS shows up here. */
  const MINUTE = 60_000;
  /** A pull brought the clone from 0.2.0 + 3 commits to 0.2.0 + 5 commits; the files last changed at `changedAt`. */
  const pulled = (over: Partial<BuildView> = {}): BuildView => ({
    running: { version: '0.2.0', commit: hash('2'), ahead: 3, label: '0.2.0 + 3 commits' },
    disk: { version: '0.2.0', commit: hash('b'), ahead: 5, label: '0.2.0 + 5 commits' },
    staleSince: T,
    newer: true,
    changedAt: T,
    unreleased: null,
    ...over,
  });
  const restarts = (clone: ReturnType<typeof fakeClone>['clone']) => clone.calls.filter((c) => c.startsWith('detach launchctl kickstart')).length;
  /** A clone with the setting on, running as the login item (its first check found that), a minute after the files last changed. */
  const armed = async (build: BuildView | null = pulled()) => {
    const f = fakeClone({ build });
    f.clone.autoRestart = true;
    await f.updater.check('local');
    f.tick(MINUTE);
    return f;
  };

  it('restarts only onto a later build, as the login item, with the setting on, never onto one that did not start before', async () => {
    // [case, what changes, restarts, armed on the view before (the row says it restarts by itself)]
    const cases: Array<[string, (f: Awaited<ReturnType<typeof armed>>) => unknown, boolean, boolean]> = [
      ['a newer build, quiet for a minute', () => {}, true, true],
      ['a newer version without git (npm or brew in place)', (f) => (f.clone.build = pulled({ running: { version: '0.2.0', commit: null, ahead: null, label: '0.2.0' }, disk: { version: '0.3.0', commit: null, ahead: null, label: '0.3.0' } })), true, true],
      ['another branch (newer false)', (f) => (f.clone.build = pulled({ newer: false })), false, false],
      ['an order nobody can tell (newer null)', (f) => (f.clone.build = pulled({ newer: null })), false, false],
      ['the disk is what runs', (f) => (f.clone.build = pulled({ disk: pulled().running, staleSince: null, newer: null })), false, false],
      ['the setting off', (f) => (f.clone.autoRestart = false), false, false],
      ['not the login item, as the last check found', (f) => ((f.clone.loginPid = null), f.updater.check('local')), false, false],
      ['no longer the login item when it would restart', (f) => (f.clone.loginPid = null), false, true],
      ['the files changed less than a minute ago', (f) => f.tick(-1), false, true],
    ];
    for (const [name, arrange, expected, armedBefore] of cases) {
      const f = await armed();
      await arrange(f);
      assert.equal(f.updater.view().autoRestart.armed, armedBefore, `${name}: armed on the view`);
      await f.updater.restartOntoNewer();
      await f.updater.settled();
      assert.equal(restarts(f.clone), expected ? 1 : 0, name);
      if (!expected) {
        assert.equal(f.updater.view().progress, null, `${name}: nothing under way`);
        continue;
      }
      assert.deepEqual(f.clone.calls.filter((c) => c === 'save tabs' || c.startsWith('detach')), ['save tabs', 'detach launchctl kickstart -k gui/501/com.bulbboard.server'], `${name}: the tabs are saved first`);
      const to = f.clone.build!.disk.label;
      assert.deepEqual({ ...f.updater.view().progress!, at: 0 }, { phase: 'restarting', from: f.clone.build!.running.label, to, message: `The Bulbboard on disk is newer. Restarting on ${to}.`, undo: '', restart: true, at: 0 }, name);
      assert.match(f.clone.logged.join('\n'), new RegExp(`restarts by itself on the newer build on disk, ${to.replaceAll('+', '\\+')}`), `${name}: the log says why and onto what`);
      assert.ok(f.clone.blockersAsked.includes('itself'), `${name}: it asked what only a restart by itself waits for`);
      const record = JSON.parse(readFileSync(path.join(path.dirname(f.clone.recordFile), AUTO_RESTART_RECORD), 'utf8'));
      assert.deepEqual(record, { tried: { version: f.clone.build!.disk.version, commit: f.clone.build!.disk.commit, label: to, at: f.clone.build!.changedAt! + MINUTE }, failed: null, warn: false }, `${name}: the build it went to is on disk before the restart`);
      // Once per server.
      await f.updater.restartOntoNewer();
      await f.updater.settled();
      assert.equal(restarts(f.clone), 1, `${name}: once`);
    }
  });

  it('says on the view whether it comes and what it waits for: the quiet minute, then what a restart would cut off', async () => {
    const f = await armed();
    f.tick(-30_000);
    assert.deepEqual(f.updater.view().autoRestart, { on: true, armed: true, waiting: ['the files on disk changed less than 60 seconds ago'], failed: null, warn: false });
    f.tick(30_000);
    f.clone.blockers = ['the terminal "claude auth login" is still running', 'the Update window is open on the page'];
    await f.updater.restartOntoNewer();
    await f.updater.settled();
    assert.equal(restarts(f.clone), 0, 'it waits while a restart would cut something off');
    assert.deepEqual(f.updater.view().autoRestart.waiting, f.clone.blockers);
    assert.equal(f.updater.view().restartPending, null, "the upgrade's own row stays for the upgrade");
    f.clone.blockers = [];
    await f.updater.restartOntoNewer();
    await f.updater.settled();
    assert.equal(restarts(f.clone), 1, 'and restarts once nothing would be');
    f.updater.stop();

    const off = await armed();
    off.clone.autoRestart = false;
    assert.deepEqual(off.updater.view().autoRestart, { on: false, armed: false, waiting: [], failed: null, warn: false }, "off: today's row");
  });

  it('is not a restart a session can ask for: Check now (the one update action a session may call) and reading the state, on a build it would restart onto, start nothing', async () => {
    const f = await armed();
    assert.equal(f.updater.view().autoRestart.armed, true, 'due: the next look at the disk would restart');
    await f.updater.checkNow();
    f.updater.view();
    await f.updater.settled();
    assert.equal(restarts(f.clone), 0);
    assert.equal(f.updater.view().progress, null, 'nothing under way');
  });

  it('names a build by its version and the commits since its release, in words', () => {
    const cases: Array<[number | null, string]> = [
      [null, '0.96.4'],
      [0, '0.96.4'],
      [1, '0.96.4 + 1 commit'],
      [9, '0.96.4 + 9 commits'],
    ];
    for (const [ahead, label] of cases) assert.equal(buildLabel({ version: '0.96.4', ahead }), label, String(ahead));
  });

  it('two changes under a minute apart: it restarts a minute after the second, not after the first', async () => {
    // A minute after the first change; the second came 30 s after it.
    const f = await armed(pulled({ changedAt: T }));
    f.clone.build = pulled({ changedAt: T + 30_000 });
    await f.updater.restartOntoNewer();
    await f.updater.settled();
    assert.equal(restarts(f.clone), 0, 'not a minute after the first change');
    f.tick(30_000 - 1);
    await f.updater.restartOntoNewer();
    await f.updater.settled();
    assert.equal(restarts(f.clone), 0, 'nor a moment before a minute after the second');
    f.tick(1);
    await f.updater.restartOntoNewer();
    await f.updater.settled();
    assert.equal(restarts(f.clone), 1, 'a minute after the second');
  });

  it('restarts from BuildWatch’s own look at the disk, with nothing else calling it (the wiring main.ts uses)', async (t) => {
    // A real watch on a folder without git: package.json's version is what moves. Its timer is the mock one, its clock the updater's.
    t.mock.timers.enable({ apis: ['setInterval'] });
    const dir = scratch(t, 'watched');
    const manifest = (version: string, seconds: number) => {
      writeFileSync(path.join(dir, 'package.json'), pkg(version));
      utimesSync(path.join(dir, 'package.json'), seconds, seconds);
    };
    manifest('0.2.0', 1_000);
    const f = fakeClone();
    f.clone.autoRestart = true;
    let at = T;
    let looks = 0;
    const handOver = onBuildChecked(() => f.updater);
    const watch = new BuildWatch({ root: dir, run: async () => result({ code: 128 }), now: () => at, onChecked: () => (handOver(), void looks++) });
    Object.defineProperty(f.clone, 'build', { get: () => watch.view() });
    await watch.start();
    t.after(() => watch.stop());
    await f.updater.check('local');
    const lookAgain = async (ms: number) => {
      f.tick(ms);
      at += ms;
      const before = looks;
      t.mock.timers.tick(60_000);
      await waitFor(() => looks > before, 'the watch to look at the disk');
      await f.updater.settled();
    };

    manifest('0.3.0', 2_000);
    await lookAgain(1_000);
    assert.equal(restarts(f.clone), 0, 'it saw the files change a moment ago: not yet');
    assert.equal(f.updater.view().autoRestart.armed, true);
    await lookAgain(MINUTE);
    assert.equal(restarts(f.clone), 1, 'a minute of unchanged files later, its own look restarts onto the build on disk');
  });

  it('remembers a build it did not start on: no restart by itself onto it again, and the next server warns once', async () => {
    const f = await armed();
    await f.updater.restartOntoNewer();
    await f.updater.settled();
    assert.equal(restarts(f.clone), 1);
    const file = path.join(path.dirname(f.clone.recordFile), AUTO_RESTART_RECORD);

    // The new build did not start; the next server that runs is the old one again, with that build still on disk.
    const back = fakeClone({ build: pulled(), recordFile: f.clone.recordFile });
    back.clone.autoRestart = true;
    await back.updater.judgeAutoRestart();
    await back.updater.check('local');
    back.tick(MINUTE);
    const failed = { version: '0.2.0', commit: hash('b'), label: '0.2.0 + 5 commits', at: T + MINUTE };
    assert.deepEqual(back.updater.view().autoRestart, { on: true, armed: false, waiting: [], failed: { ...failed, onDisk: true }, warn: true });
    assert.match(back.clone.logged.join('\n'), /did not start on 0\.2\.0 \+ 5 commits \(b{40}\)/);
    await back.updater.restartOntoNewer();
    await back.updater.settled();
    assert.equal(restarts(back.clone), 0, 'not onto the build that did not start');
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { tried: null, failed, warn: false }, 'kept on disk; only this server warns');

    // A newer commit on top: that one is tried.
    back.clone.build = pulled({ disk: { version: '0.2.0', commit: hash('f'), ahead: 6, label: '0.2.0 + 6 commits' } });
    await back.updater.restartOntoNewer();
    await back.updater.settled();
    assert.equal(restarts(back.clone), 1, 'a later build is tried');

    // The server after that one does not warn again; one that runs the failed build after all forgets it.
    const next = fakeClone({ build: pulled({ running: pulled().disk, disk: pulled().disk, staleSince: null, newer: null }), recordFile: f.clone.recordFile });
    writeFileSync(file, `${JSON.stringify({ tried: null, failed, warn: false })}\n`);
    await next.updater.judgeAutoRestart();
    assert.deepEqual(next.updater.view().autoRestart.failed, null, 'it runs now: it started after all');
    assert.throws(() => readFileSync(file), /ENOENT/, 'nothing left to remember');
  });
});

describe('the Node a release needs', () => {
  it('reads engines ranges the way npm does, and nothing it cannot read', () => {
    const cases: Array<[string, string, boolean | null]> = [
      ['23.6.0', '>=23.6', true],
      ['23.5.9', '>=23.6', false],
      ['24.1.0', '>=24.2', false],
      ['24.2.0', '>=24.2.0', true],
      ['25.0.0', '^24.2.0', false],
      ['24.9.1', '^24.2.0', true],
      ['0.3.5', '^0.3.1', true],
      ['0.4.0', '^0.3.1', false],
      ['24.1.9', '~24.1', true],
      ['24.2.0', '~24.1', false],
      ['22.4.0', '>=20 <23', true],
      ['23.0.0', '>=20 <23', false],
      ['18.2.0', '18 || >=22', true],
      ['20.0.0', '18 || >=22', false],
      ['24.3.0', '>24.2', true],
      ['24.2.9', '>24.2', false],
      ['24.2.9', '<=24.2', true],
      ['24.0.0', '24.x', true],
      ['24.0.0', '*', true],
      ['24.0.0', '', true],
      ['24.0.0', '>=24.0.0-rc.1', null],
      ['24.0.0', 'latest', null],
      ['24.0.0', '24.0.0 - 25.0.0', null],
    ];
    for (const [version, range, expected] of cases) assert.equal(inRange(version, range), expected, `${version} in "${range}"`);
    assert.equal(nodeRange(JSON.stringify({ engines: { node: '>=24.2' } })), '>=24.2');
    assert.equal(nodeRange(JSON.stringify({ name: 'x' })), null);
  });

  it('refuses a release whose engines.node does not fit the Node Bulbboard runs on, before anything changes', async () => {
    const cases: Array<[string, boolean | null, RegExp]> = [
      ['>=99', false, /^Bulbboard 0\.3\.0 needs Node >=99, and this one runs on Node 24\.11\.0\. Update Node and restart Bulbboard, then update\.$/],
      ['>=24 <=lts', null, /cannot tell whether Node 24\.11\.0 fits what 0\.3\.0 asks for \(>=24 <=lts\)/],
    ];
    for (const [range, ok, pattern] of cases) {
      const { clone, updater, add } = fakeClone();
      add('e', '2', '0.3.0', { 'package.json': JSON.stringify({ version: '0.3.0', engines: { node: range } }) });
      clone.tags = [{ name: 'v0.3.0', commit: hash('e') }];
      clone.originMain = hash('e');
      await updater.check();
      assert.deepEqual(updater.view().latest!.node, { range, ok });
      const answer = await updater.apply('0.3.0');
      assert.equal(answer.ok, false);
      assert.match(answer.message, pattern);
      assert.equal(clone.tabsSaved, 0, 'no step ran');
      assert.equal(clone.head, hash('2'));
    }
  });
});

describe('where updates come from', () => {
  it('refuses an origin without authentication, and keeps https, ssh and local paths', async () => {
    for (const url of ['git://github.com/foxpixelhq/bulbboard.git', 'http://example.com/x.git', 'HTTP://example.com/x.git', 'ftp://example.com/x.git']) {
      const { clone, updater } = fakeClone();
      clone.origin = url;
      await updater.check('manual');
      assert.match(updater.view().problem!, /has no authentication/, url);
      assert.equal(updater.view().origin, url, 'the dialog says which origin');
      assert.equal(fetches(clone.calls), 0, `${url}: no fetch`);
      const answer = await updater.apply('0.3.0');
      assert.equal(answer.ok, false);
      assert.match(answer.message, /updates only over https, ssh or a local path/);
    }
    for (const url of ['https://github.com/x/y.git', 'ssh://git@github.com/x/y.git', 'git@github.com:x/y.git', '/srv/git/y.git', 'file:///srv/git/y.git']) {
      assert.equal(insecureTransport(url), null, url);
    }
  });

  it("fetches only origin's main and its release tags, into a namespace of their own, pruned and forced", async () => {
    const { clone, updater } = fakeClone();
    await updater.check('manual');
    assert.deepEqual(clone.calls.filter((c) => c.startsWith('git fetch')), [
      'git fetch --quiet --prune --force --no-tags origin +refs/heads/main:refs/remotes/origin/main +refs/tags/v*:refs/bulbboard/origin-tags/v*',
    ]);
  });
});

describe('the way back', () => {
  it('writes where the update came from to disk and to the log before the files change', async () => {
    const { clone, updater } = fakeClone();
    clone.loginPid = null;
    await updater.apply('0.3.0');
    await updater.settled();
    const record = JSON.parse(readFileSync(clone.recordFile, 'utf8'));
    assert.deepEqual({ ...record, at: 0 }, {
      root: ROOT,
      from: '0.2.0',
      to: '0.3.0',
      fromCommit: hash('2'),
      toCommit: hash('3'),
      mode: 'main',
      undo: `git -C '/code/bulbboard' reset --keep ${hash('2')}`,
      at: 0,
    });
    assert.equal(clone.logged.length, 1);
    assert.match(clone.logged[0]!, /^Updating Bulbboard 0\.2\.0 \(2{40}\) to 0\.3\.0 \(3{40}\)\. To go back: npm run rollback, or git -C/);
  });

  /** The server started on 2 (0.2.0); a merge on the same clone moved main on to 3 while it ran. */
  const startedOn = (commit: string): BuildView => ({
    running: { version: '0.2.0', commit, ahead: 0, label: '0.2.0' },
    disk: { version: '0.3.0', commit: hash('3'), ahead: 0, label: '0.3.0' },
    staleSince: 1_800_000_000_000,
    newer: true,
    changedAt: 1_800_000_000_000,
    unreleased: null,
  });

  it('goes back to the commit the server started on, not to the HEAD a merge moved since', async () => {
    const { clone, updater } = fakeClone({ build: startedOn(hash('2')) });
    clone.head = hash('3');
    clone.loginPid = null;
    await updater.apply('0.3.0');
    await updater.settled();
    const record = JSON.parse(readFileSync(clone.recordFile, 'utf8'));
    assert.equal(record.fromCommit, hash('2'), 'what ran, not the release that was already on disk');
    assert.equal(record.toCommit, hash('3'));
    assert.equal(record.undo, `git -C '/code/bulbboard' reset --keep ${hash('2')}`);
    assert.equal(updater.view().progress?.undo, record.undo);
    assert.match(clone.logged[0]!, /^Updating Bulbboard 0\.2\.0 \(2{40}\) to 0\.3\.0 \(3{40}\)\./);
  });

  it('installs on the way back when the lock file changed since the start, also when not since HEAD', async () => {
    const { clone, updater } = fakeClone({ build: startedOn(hash('2')) });
    clone.head = hash('4');
    clone.originMain = hash('4');
    clone.tags.push({ name: 'v0.4.0', commit: hash('4'), annotated: true });
    clone.loginPid = null;
    await updater.apply('0.4.0');
    await updater.settled();
    assert.ok(!clone.calls.includes('npm ci'), 'HEAD is already the release: nothing to install now');
    assert.equal(updater.view().progress?.undo, `git -C '/code/bulbboard' reset --keep ${hash('2')} && (cd '/code/bulbboard' && npm ci)`);
  });

  it('goes back to HEAD when the commit the server started on is not in its history', async () => {
    const { clone, updater } = fakeClone({ build: startedOn(hash('f')) });
    clone.loginPid = null;
    await updater.apply('0.3.0');
    await updater.settled();
    assert.equal(JSON.parse(readFileSync(clone.recordFile, 'utf8')).fromCommit, hash('2'), 'a fork’s commit is not where main goes back to');
  });

  it('puts the files back where they were before the update when npm ci fails, not to the start', async () => {
    const { clone, updater } = fakeClone({ build: startedOn(hash('2')) });
    clone.head = hash('3');
    clone.originMain = hash('4');
    clone.tags.push({ name: 'v0.4.0', commit: hash('4') });
    clone.npm = [result({ code: 1, stderr: 'npm error network request failed\n' }), result({})];
    await updater.apply('0.4.0');
    await updater.settled();
    assert.ok(clone.calls.includes(`git reset --quiet --keep ${hash('3')}`), clone.calls.join('\n'));
    assert.equal(clone.head, hash('3'), 'the update changed nothing in the end');
    assert.equal(JSON.parse(readFileSync(clone.recordFile, 'utf8')).fromCommit, hash('2'));
  });

  it('changes nothing when the record cannot be written', async () => {
    const blocker = path.join(scratch(null, 'blocked'), 'file');
    writeFileSync(blocker, 'a file, not a folder');
    const { clone, updater } = fakeClone({ recordFile: path.join(blocker, 'last-update.json') });
    await updater.apply('0.3.0');
    await updater.settled();
    const progress = updater.view().progress!;
    assert.equal(progress.phase, 'failed');
    assert.match(progress.message, /^Could not write .*last-update\.json .*Nothing changed: Bulbboard stays on 0\.2\.0\.$/);
    assert.equal(clone.head, hash('2'));
    assert.ok(!clone.calls.includes('freeze page'), 'the page was not frozen');
    assert.ok(!clone.calls.some((c) => c.startsWith('git merge ')), 'git did not move');
  });
});

describe('the page while the files change', () => {
  it('serves the copies it froze, and nothing new, until thawed', async () => {
    const dir = scratch(null, 'frozen');
    const publicDir = path.join(dir, 'public');
    const modulesDir = path.join(dir, 'node_modules');
    mkdirSync(publicDir);
    writeFileSync(path.join(publicDir, 'index.html'), 'old page');
    writeFileSync(path.join(publicDir, 'app.js'), 'old app');
    writeFileSync(path.join(publicDir, 'notes.txt'), 'not served');
    const files = await staticFiles(publicDir, modulesDir);
    assert.ok(files.includes(path.join(publicDir, 'app.js')) && files.includes(path.join(publicDir, 'index.html')));
    assert.ok(!files.includes(path.join(publicDir, 'notes.txt')), 'only what the server sends');
    assert.ok(files.includes(path.join(modulesDir, '@xterm', 'xterm', 'lib', 'xterm.mjs')), 'and the terminal library');

    const page = new FrozenPage(() => staticFiles(publicDir, modulesDir));
    assert.equal(String(await page.read(path.join(publicDir, 'app.js'))), 'old app', 'read from disk while not frozen');
    await page.freeze();
    writeFileSync(path.join(publicDir, 'app.js'), 'new app');
    writeFileSync(path.join(publicDir, 'added.js'), 'new file');
    assert.equal(String(await page.read(path.join(publicDir, 'app.js'))), 'old app');
    assert.equal(await page.read(path.join(publicDir, 'added.js')), null, 'a file of the new version is not served');
    page.thaw();
    assert.equal(String(await page.read(path.join(publicDir, 'app.js'))), 'new app');
  });

  it('pinned at start: keeps the copies of the start whatever the disk does, through an update that freezes and thaws', async () => {
    const dir = scratch(null, 'pinned');
    const publicDir = path.join(dir, 'public');
    mkdirSync(publicDir);
    writeFileSync(path.join(publicDir, 'index.html'), 'old page');
    writeFileSync(path.join(publicDir, 'app.js'), 'old app');
    const page = new FrozenPage(() => staticFiles(publicDir, path.join(dir, 'node_modules')));
    await page.pin();
    assert.equal(page.frozen, true);
    writeFileSync(path.join(publicDir, 'app.js'), 'new app');
    rmSync(path.join(publicDir, 'index.html'));
    assert.equal(String(await page.read(path.join(publicDir, 'app.js'))), 'old app');
    assert.equal(String(await page.read(path.join(publicDir, 'index.html'))), 'old page', 'a file the disk lost is still sent');
    // An update freezes before it moves the files: the disk is already newer, and the copies stay the ones of the start.
    await page.freeze();
    assert.equal(String(await page.read(path.join(publicDir, 'app.js'))), 'old app');
    // A failed update thaws: back to the copies of the start, not to the disk.
    page.thaw();
    assert.equal(page.frozen, true);
    assert.equal(String(await page.read(path.join(publicDir, 'app.js'))), 'old app');
  });
});


describe('what the updater does when git or the cache file go wrong', () => {
  const longText = (n: number) => 'x'.repeat(n);
  it('cuts a long git error at 240 characters', () => {
    assert.equal(firstLine(result({ code: 1, stderr: `fatal: ${longText(500)}\n` })).length, 240);
    assert.equal(firstLine(result({ code: 1, stderr: longText(240) })).length, 240);
  });

  it('trusts a fetch time from the cache file only when it is positive, and cuts a long problem', async () => {
    const zero = fakeClone();
    writeFileSync(zero.clone.cacheFile, JSON.stringify({ triedAt: 0, fetchedAt: 0, problem: null }));
    await zero.updater.load();
    assert.equal(zero.updater.view().fetchTriedAt, null);
    assert.equal(zero.updater.view().fetchedAt, null, 'zero is no time');

    const long = fakeClone();
    writeFileSync(long.clone.cacheFile, JSON.stringify({ triedAt: 5, fetchedAt: 5, problem: longText(500) }));
    await long.updater.load();
    assert.equal(long.updater.view().fetchedAt, 5);
    assert.equal(long.updater.view().fetchProblem, longText(300));
  });

  it('reads the tags it already has when it starts, without fetching', async () => {
    const { clone, updater } = fakeClone();
    updater.start();
    try {
      assert.equal(updater.view().checking, true, 'start began a check');
      await updater.check('local');
      assert.equal(clone.calls.filter((c) => c === 'git rev-parse --show-toplevel').length, 1, 'the one start began, waited for, not a second');
      assert.equal(updater.view().latest?.version, '0.3.0', 'found before the first fetch is due');
      assert.equal(fetches(clone.calls), 0);
    } finally {
      updater.stop();
    }
  });

  it('runs one check at a time: a second call shares the one that runs', async () => {
    const { clone, updater } = fakeClone();
    await Promise.all([updater.check(), updater.check()]);
    assert.equal(clone.calls.filter((c) => c === 'git rev-parse --show-toplevel').length, 1);
    assert.equal(fetches(clone.calls), 1);
  });

  it('says why Check now cannot look for updates', async () => {
    const { clone, updater } = fakeClone();
    clone.toplevel = '';
    const answer = await updater.checkNow();
    assert.equal(answer.ok, true);
    assert.match(answer.message, /^Bulbboard does not run from a git clone/);
    assert.doesNotMatch(answer.message, /newest version/);
  });

  it('lets a refused update go: the next one is judged on its own, not turned away as running', async () => {
    const { clone, updater } = fakeClone();
    clone.dirty = ' M src/main.ts\n';
    assert.match((await updater.apply('0.3.0')).message, /uncommitted changes/);
    assert.match((await updater.apply('0.3.0')).message, /uncommitted changes/, 'refused for the same reason, not "already running"');
    clone.dirty = '';
    assert.equal((await updater.apply('0.3.0')).ok, true);
    await updater.settled();
  });

  it('keeps the time of the last good fetch when a later one fails', async () => {
    const { clone, updater, tick } = fakeClone();
    await updater.check('manual');
    const good = updater.view().fetchedAt;
    assert.equal(good, 1_800_000_000_000);
    tick(120_000);
    clone.fetch = result({ code: 128, stderr: 'fatal: could not read from remote\n' });
    await updater.check('manual');
    assert.equal(updater.view().fetchedAt, good, 'what was fetched stays the last good fetch');
    assert.equal(updater.view().fetchTriedAt, good! + 120_000);
    assert.equal(updater.view().fetchProblem, 'could not read from remote');
  });

  it('does not update from a clone whose origin has no URL', async () => {
    const { clone, updater } = fakeClone();
    clone.origin = '';
    await updater.check('manual');
    assert.match(updater.view().problem!, /no origin remote/);
    assert.equal(updater.view().origin, null);
    assert.equal(fetches(clone.calls), 0);
  });

  it('takes only a full commit hash for a release, not a short one', async () => {
    const { clone, updater } = fakeClone();
    clone.originMain = hash('4');
    // Git would resolve 4444444 to the commit of 0.4.0; the tag listing must say the full hash.
    clone.tags.push({ name: 'v0.4.0', commit: '4444444' });
    await updater.check();
    assert.equal(updater.view().latest?.version, '0.3.0');
  });

  it('asks for the Mac app rebuild when the changed files are unknown, and for a changed build script', async () => {
    const unknown = fakeClone();
    unknown.clone.diffError = 'fatal: bad object';
    await unknown.updater.check();
    assert.equal(unknown.updater.view().latest?.macChanged, true, 'git could not say: show the note');
    assert.equal(unknown.updater.view().latest?.lockChanged, true, 'and run npm ci');

    const script = fakeClone();
    script.add('e', '2', '0.3.0', { 'mac/build-app.sh': 'changed' });
    script.clone.tags = [{ name: 'v0.3.0', commit: hash('e') }];
    script.clone.originMain = hash('e');
    await script.updater.check();
    assert.equal(script.updater.view().latest?.macChanged, true, 'the build script is part of the Mac app');

    const other = fakeClone();
    other.add('e', '2', '0.3.0', { 'scripts/other.sh': 'changed', 'macros.txt': 'changed' });
    other.clone.tags = [{ name: 'v0.3.0', commit: hash('e') }];
    other.clone.originMain = hash('e');
    await other.updater.check();
    assert.equal(other.updater.view().latest?.macChanged, false);
  });

  it('has no login item where the system has none: no launchctl, and the restart is yours', async () => {
    const other = fakeClone({ os: 'win32' });
    await other.updater.check();
    assert.equal(other.updater.view().loginItem, false);
    assert.ok(!other.clone.calls.some((c) => c.startsWith('launchctl')), other.clone.calls.join('\n'));
  });

  it('is the login item only when launchctl succeeded and names this process', async () => {
    const failed = fakeClone();
    failed.clone.launchctlCode = 5;
    await failed.updater.check();
    assert.equal(failed.updater.view().loginItem, false, 'a failed launchctl says nothing, even with a pid in its output');

    const fine = fakeClone();
    await fine.updater.check();
    assert.equal(fine.updater.view().loginItem, true);
  });

  it('names at most four changed files and counts the rest', async () => {
    const six = fakeClone();
    six.clone.dirty = ' M a.ts\n M b.ts\n M c.ts\n M d.ts\n M e.ts\n M f.ts\n';
    const answer = await six.updater.apply('0.3.0');
    assert.match(answer.message, /uncommitted changes \(a\.ts, b\.ts, c\.ts, d\.ts and 2 more\)\. Commit or stash/);

    const four = fakeClone();
    four.clone.dirty = ' M a.ts\n M b.ts\n M c.ts\n M d.ts\n';
    assert.match((await four.updater.apply('0.3.0')).message, /uncommitted changes \(a\.ts, b\.ts, c\.ts, d\.ts\)\. Commit/);
  });

  it('does not take a clone for clean when git status fails', async () => {
    const { clone, updater } = fakeClone();
    clone.statusError = 'fatal: unable to read the index';
    const answer = await updater.apply('0.3.0');
    assert.deepEqual(answer, { ok: false, code: 'failed', message: 'git status did not work: unable to read the index' });
    assert.equal(clone.tabsSaved, 0, 'nothing ran');
    assert.equal(clone.head, hash('2'));
  });
});
