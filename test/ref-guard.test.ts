// A worker moves no branch but its own (src/refGuard.ts): which git commands move which branch, the decision on
// them, and the worker's shell hook on a real repo with a linked worktree, where its own branch comes from
// Bulbboard's record of the session, else from the worktree Claude Code names as its folder.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { localBranches } from '../src/gitTree.ts';
import { appPaths } from '../src/paths.ts';
import { type RefFacts, type RefTargets, refDecision, refTargets } from '../src/refGuard.ts';
import { outwardHookOutput } from '../src/workerSettings.ts';
import { scratch } from './helpers.ts';

/** Git with no global or system config of the person running the tests (hooks, signing, a default branch). */
const GIT_ENV = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Ada', GIT_AUTHOR_EMAIL: 'ada@example.invalid', GIT_COMMITTER_NAME: 'Ada', GIT_COMMITTER_EMAIL: 'ada@example.invalid' };
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: { ...process.env, ...GIT_ENV }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const words = (text: string) => text.split(' ').filter((w) => w !== '').map((w) => ({ text: w, dynamic: w.startsWith('$') }));

describe('which branches a git command moves', () => {
  it('names the branch checked out, the branches it names, or what it cannot tell; null for one that moves none', () => {
    const cur = (named: string[] = []): RefTargets => ({ current: true, named, unknown: null });
    const named = (...names: string[]): RefTargets => ({ current: false, named: names, unknown: null });
    const rows: Array<[verb: string, args: string, targets: RefTargets | null | 'unknown']> = [
      ['reset', '--hard HEAD~1', cur()],
      ['commit', '-m x', cur()],
      ['cherry-pick', 'abc123', cur()],
      ['revert', 'abc123', cur()],
      ['am', 'x.patch', cur()],
      ['rebase', 'main', cur()],
      ['rebase', '--onto main a', cur()],
      ['rebase', 'main other', named('other')],
      ['rebase', '--continue', cur()],
      ['rebase', '--update-refs main', 'unknown'],
      ['branch', '-f other HEAD', named('other')],
      ['branch', '--force other', named('other')],
      ['branch', '-D a b', named('a', 'b')],
      ['branch', '-D -- main', named('main')],
      ['branch', '--delete a', named('a')],
      ['branch', '-M renamed', cur(['renamed'])],
      ['branch', '-m old new', named('old', 'new')],
      ['branch', '-C copy', named('copy')],
      ['branch', 'new-one', null],
      ['branch', '-u origin/x', null],
      ['branch', '--list', null],
      ['checkout', '-B other', named('other')],
      ['checkout', '-Bother', named('other')],
      ['checkout', '-b fresh', null],
      ['checkout', 'other', null],
      ['switch', '-C other', named('other')],
      ['switch', '--force-create=other', named('other')],
      ['switch', 'other', null],
      ['worktree', 'add -B other ../x', named('other')],
      ['worktree', 'add -b fresh ../x', null],
      ['update-ref', 'refs/heads/main HEAD', named('main')],
      ['update-ref', '-d refs/heads/main', named('main')],
      ['update-ref', 'HEAD abc', cur()],
      ['update-ref', 'refs/tags/v1 HEAD', null],
      ['update-ref', '--stdin', 'unknown'],
      ['symbolic-ref', 'refs/heads/main refs/heads/x', named('main')],
      ['symbolic-ref', 'HEAD', null],
      ['fetch', '. t1:main', named('main')],
      ['fetch', 'origin +main:refs/heads/main', named('main')],
      ['fetch', 'origin main:refs/remotes/origin/main', null],
      ['fetch', 'origin', null],
      ['filter-branch', '--msg-filter cat', 'unknown'],
      ['replay', '--onto main a..b', 'unknown'],
      ['branch', '-f $B HEAD', 'unknown'],
      ['status', '', null],
      ['tag', 'v1', null],
      ['stash', '', null],
    ];
    const wrong = rows.flatMap(([verb, args, want]) => {
      const got = refTargets(verb, words(args));
      const ok = want === 'unknown' ? got?.unknown != null : JSON.stringify(got) === JSON.stringify(want);
      return ok ? [] : [`git ${verb} ${args}: ${JSON.stringify(got)}`];
    });
    assert.deepEqual(wrong, []);
  });
});

describe('the decision on a branch move', () => {
  it('lets only the own branch move, in its own repo, and refuses when the own or the default branch cannot be told', () => {
    const base: RefFacts = { common: '/r/.git', head: 't1', own: { branch: 't1', common: '/r/.git' }, defaultBranch: 'main', localMains: ['main'], gitProblem: null };
    const cur: RefTargets = { current: true, named: [], unknown: null };
    const rows: Array<[facts: Partial<RefFacts>, targets: RefTargets, refused: RegExp | null]> = [
      [{}, cur, null],
      [{}, { current: false, named: ['t1'], unknown: null }, null],
      [{ head: 'main' }, cur, /branch main, which is not this worker's own branch t1/],
      [{}, { current: false, named: ['other'], unknown: null }, /branch other/],
      [{}, { current: true, named: ['t1', 'main'], unknown: null }, /branch main/],
      [{ head: null }, cur, null],
      [{}, { current: false, named: [], unknown: 'git update-ref --stdin' }, /update-ref --stdin/],
      // Another repo (a scratch repo of its own) is not held; outside a repo there is nothing to move.
      [{ common: '/scratch/.git', head: 'main' }, cur, null],
      // A repo Bulbboard knows is held whole: the worker has no branch of its own there.
      [{ common: '/k/.git', head: 'feature', known: true }, cur, /branch feature in \/k\/\.git, a repo where this worker has no branch of its own/],
      [{ common: '/k/.git', head: 'feature', known: true }, { current: false, named: [], unknown: 'git filter-branch' }, /filter-branch/],
      // Until Bulbboard records its own branch, every move in its repo is refused; a scratch repo stays free.
      [{ own: { branch: null, common: '/r/.git', waiting: true } }, cur, /has not recorded this worker's own branch yet/],
      [{ own: { branch: null, common: '/r/.git', waiting: true }, common: '/scratch/.git' }, cur, null],
      [{ common: null }, cur, null],
      // The repo the session works in now, when its own branch is in another: held, with no branch of the worker's there.
      [{ common: '/b/.git', head: 'main', own: { branch: 't1', common: '/r/.git', others: ['/b/.git'] } }, cur, /no branch of its own/],
      // The default branch by sync-main's rule; unknown refuses, and a moved origin/HEAD cannot make the own branch the default.
      [{ defaultBranch: null, localMains: ['main'] }, cur, null],
      [{ defaultBranch: null, localMains: ['main', 'master'] }, cur, /default branch is unknown/],
      [{ defaultBranch: null, localMains: [] }, cur, /default branch is unknown/],
      [{ defaultBranch: 't1' }, cur, /no branch of its own/],
      [{ own: { branch: 'main', common: '/r/.git' }, head: 'main' }, cur, /no branch of its own/],
      [{ own: { branch: 'Main', common: '/r/.git' }, head: 'Main' }, cur, /no branch of its own/],
      [{ own: { branch: 'maın', common: '/r/.git' }, head: 'maın' }, cur, /no branch of its own/],
      [{ own: { branch: 'T1', common: '/r/.git' }, head: 'T1', defaultBranch: 't1' }, cur, /no branch of its own/],
      [{}, { current: false, named: ['T1'], unknown: null }, /branch T1, which is not this worker's own branch t1/],
      [{ own: { branch: null, common: '/r/.git' } }, cur, /no branch of its own/],
      [{ own: null }, cur, /cannot tell this session's own branch/],
      [{ gitProblem: 'timed out' }, cur, /could not tell the default branch \(timed out\)/],
    ];
    for (const [facts, targets, refused] of rows) {
      const got = refDecision(targets, { ...base, ...facts });
      if (refused === null) assert.equal(got, null, JSON.stringify(facts));
      else assert.match(got ?? '', refused, JSON.stringify(facts));
    }
  });
});

describe("a worker's shell hook on branch moves", () => {
  it('refuses every branch but its own back to the worker, in its own repo only, by the record Bulbboard keeps', (t) => {
    const root = realpathSync(scratch(t, 'ref-guard'));
    const home = path.join(root, 'home');
    const repo = path.join(root, 'repo');
    const wt = path.join(root, 'wt');
    const scratchRepo = path.join(root, 'scratch');
    mkdirSync(repo);
    git(repo, 'init', '-q', '-b', 'main');
    writeFileSync(path.join(repo, 'a.txt'), 'a\n');
    git(repo, 'add', 'a.txt');
    git(repo, 'commit', '-q', '-m', 'a');
    git(repo, 'branch', 'other');
    git(repo, 'worktree', 'add', '-q', '-b', 't1', wt);
    mkdirSync(scratchRepo);
    git(scratchRepo, 'init', '-q', '-b', 'main');
    // The session file Claude Code keeps: its folder is the worktree, which a `cd` in the shell does not move.
    const pid = '4242';
    mkdirSync(path.join(home, '.claude', 'sessions'), { recursive: true });
    writeFileSync(path.join(home, '.claude', 'sessions', `${pid}.json`), JSON.stringify({ pid: 4242, sessionId: 'sess-1', cwd: wt }));
    // Bulbboard's data folder inside the scratch folder: its worker-kinds.json is written below, never the real one.
    const env = { HOME: home, BULBBOARD_HOME: path.join(home, 'bb-data'), CLAUDE_PID: pid };
    assert.ok(appPaths(env).dir.startsWith(root), 'the data folder is a scratch one');
    // Another repo Bulbboard knows, beside the worker's: the server keeps both in known-repos.json.
    const knownRepo = path.join(root, 'known');
    mkdirSync(knownRepo);
    git(knownRepo, 'init', '-q', '-b', 'main');
    writeFileSync(path.join(knownRepo, 'k.txt'), 'k\n');
    git(knownRepo, 'add', 'k.txt');
    git(knownRepo, 'commit', '-q', '-m', 'k');
    const common = realpathSync(path.join(repo, '.git'));
    const kinds = path.join(appPaths(env).dir, 'worker-kinds.json');
    mkdirSync(path.dirname(kinds), { recursive: true });
    const record = (entry: Record<string, unknown>) => writeFileSync(kinds, JSON.stringify([{ id: 'ab000001', sessionId: 'sess-1', kind: 'worker', at: 1, ...entry }]));
    record({ branch: 't1', common, repoAtStart: common, branchesAtStart: ['main', 'other'] });
    writeFileSync(path.join(appPaths(env).dir, 'known-repos.json'), JSON.stringify([common, realpathSync(path.join(knownRepo, '.git'))]));
    const decision = (command: string, cwd = wt) => {
      const out = outwardHookOutput({ tool_name: 'Bash', cwd, session_id: 'sess-1', tool_input: { command } }, 'ask', env);
      return out === '' ? null : (JSON.parse(out) as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } }).hookSpecificOutput;
    };
    const rows: Array<[command: string, cwd: string, answer: 'deny' | null]> = [
      ['git commit -q --allow-empty -m x', wt, null],
      ['git reset --hard HEAD', wt, null],
      ['git checkout -B t1', wt, null],
      ['git update-ref refs/heads/t1 HEAD', wt, null],
      ['git checkout other', wt, null],
      ['git branch -f other HEAD', wt, 'deny'],
      ['git branch -D main', wt, 'deny'],
      ['git update-ref refs/heads/main HEAD', wt, 'deny'],
      [`git -C ${repo} reset --hard HEAD~0`, wt, 'deny'],
      ['git reset --hard', repo, 'deny'],
      ['git checkout -B main', wt, 'deny'],
      ['git switch -C other', wt, 'deny'],
      ['git rebase main other', wt, 'deny'],
      ['git rebase --update-refs main', wt, 'deny'],
      ['git fetch . t1:main', wt, 'deny'],
      ['git update-ref --stdin', wt, 'deny'],
      ['bash -c "git branch -f main t1"', wt, 'deny'],
      ['git -C "$DIR" branch -f main', wt, 'deny'],
      // From a scratch repo, pointed at the worker's repo: the repo cannot be told, so the move is refused.
      [`git --git-dir=${repo}/.git branch -f main`, scratchRepo, 'deny'],
      [`GIT_DIR=${repo}/.git git branch -f main`, scratchRepo, 'deny'],
      [`export GIT_DIR=${repo}/.git; git reset --hard`, scratchRepo, 'deny'],
      ['git branch -D -- main', wt, 'deny'],
      // Another repo Bulbboard knows is held whole, its main and every other branch; a scratch repo of its own is not.
      [`git -C ${knownRepo} commit -q --allow-empty -m x`, wt, 'deny'],
      [`git -C ${knownRepo} branch -f side HEAD`, wt, 'deny'],
      ['git reset --hard', knownRepo, 'deny'],
      [`git -C ${knownRepo} checkout -b mine`, wt, null],
      [`git -C ${scratchRepo} branch -f x HEAD`, wt, null],
      ['git branch -D main', scratchRepo, null],
    ];
    const wrong = rows.flatMap(([command, cwd, want]) => {
      const got = decision(command, cwd);
      return (got?.permissionDecision ?? null) === want ? [] : [`${command} in ${path.basename(cwd)}: ${JSON.stringify(got)}`];
    });
    assert.deepEqual(wrong, []);
    const refused = decision('git branch -f main HEAD')!;
    assert.match(refused.permissionDecisionReason, /^Bulbboard refused this command, and nobody was asked: a move of branch main, which is not this worker's own branch t1\. /);

    // The worktree's HEAD moved to another branch (a checkout that ignores other worktrees): the branch Bulbboard
    // recorded stays its own.
    git(wt, 'checkout', '-q', '--ignore-other-worktrees', 'other');
    assert.match(decision('git commit -q --allow-empty -m x')?.permissionDecisionReason ?? '', /branch other, which is not this worker's own branch t1/);
    git(wt, 'checkout', '-q', 't1');
    assert.equal(decision('git commit -q --allow-empty -m x'), null);
    // Until the record has its own branch, every move is refused, in its own worktree too; with no record at all, too.
    record({ repoAtStart: common, branchesAtStart: ['main', 'other'] });
    assert.match(decision('git commit -q --allow-empty -m x')?.permissionDecisionReason ?? '', /has not recorded this worker's own branch yet/);
    assert.equal(decision('git checkout -b t9'), null, 'making a new branch moves none');
    writeFileSync(kinds, '[]');
    assert.match(decision('git commit -q --allow-empty -m x')?.permissionDecisionReason ?? '', /no branch of its own/);
    // An entry with no start record: the worktree does not decide, so no branch of its own.
    record({});
    assert.match(decision('git commit -q --allow-empty -m x')?.permissionDecisionReason ?? '', /no branch of its own/);
    record({ branch: 't1', common, repoAtStart: common, branchesAtStart: ['main', 'other'] });

    // origin/HEAD moved to the worker's own branch: its own branch is then the default, and nothing moves.
    git(repo, 'update-ref', 'refs/remotes/origin/t1', 'HEAD');
    git(repo, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/t1');
    assert.match(decision('git commit -q --allow-empty -m x')?.permissionDecisionReason ?? '', /no branch of its own/);
    // And when the default branch cannot be told (no origin/HEAD, both main and master), every move is refused.
    git(repo, 'symbolic-ref', '--delete', 'refs/remotes/origin/HEAD');
    git(repo, 'branch', 'master');
    assert.match(decision('git commit -q --allow-empty -m x')?.permissionDecisionReason ?? '', /default branch is unknown/);
    // A command that moves no branch is answered without git, whatever the repo says.
    assert.equal(decision('git status'), null);
    // The branches a start keeps are read from the files, loose and packed alike, as git lists them.
    const listed = () => git(repo, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n').sort();
    assert.deepEqual(localBranches(common), listed());
    git(repo, 'pack-refs', '--all');
    git(repo, 'branch', 'after-pack');
    assert.deepEqual(localBranches(common), listed(), 'packed and loose');
    assert.ok(localBranches(common).includes('other') && localBranches(common).includes('after-pack'));
  });
});
