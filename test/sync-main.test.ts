// `bulbboard sync-main` (src/syncMain.ts): when a worker may merge the default branch into its own branch
// without asking (decide, a table), what it reads from git and from the session it runs in (real git in
// scratch folders, a made-up ~/.claude/sessions file and worker-kinds.json), and the merge itself: merged,
// stopped at a conflict with the worktree left in the merge, or refused with nothing merged.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type Runner, run as realRun } from '../src/run.ts';
import { SYNC_EXIT, type SyncFacts, decide, gitFacts, sessionFacts, syncMainCli } from '../src/syncMain.ts';
import { scratch } from './helpers.ts';

/** Git with no global or system config of the person running the tests (hooks, signing, a default branch). */
const GIT_ENV = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Ada', GIT_AUTHOR_EMAIL: 'ada@example.invalid', GIT_COMMITTER_NAME: 'Ada', GIT_COMMITTER_EMAIL: 'ada@example.invalid' };
const run: Runner = (command, args, options) => realRun(command, args, { ...options, env: { ...GIT_ENV, ...options.env } });
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: { ...process.env, ...GIT_ENV }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const commit = (cwd: string, file: string, text: string) => {
  writeFileSync(path.join(cwd, file), text);
  git(cwd, 'add', file);
  git(cwd, 'commit', '-q', '-m', `${file}: ${text.trim()}`);
};

const SESSION = 'sess-0001';
/** The claude process of the made-up session: the test runner, which this test process runs under. */
const PID = process.ppid;

/**
 * A clone with origin/HEAD, its main checkout on main and a linked worktree on `work` a commit ahead, and origin's
 * main a commit ahead of the clone's;
 * a made-up home folder beside them with Bulbboard's default data folder (settings, worker-kinds.json) and
 * ~/.claude (sessions/<pid>.json).
 */
function setup(t: { after(fn: () => void): void }, o: { settings?: Record<string, unknown>; kind?: string; sessionCwd?: 'wt' | 'clone' } = {}) {
  const base = realpathSync(scratch(t, 'sync-main'));
  const origin = path.join(base, 'origin');
  mkdirSync(origin);
  git(origin, 'init', '-q', '-b', 'main');
  commit(origin, 'shared.txt', 'one\n');
  git(base, 'clone', '-q', origin, 'clone');
  const clone = path.join(base, 'clone');
  const wt = path.join(base, 'wt');
  git(clone, 'worktree', 'add', '-q', '-b', 'work', wt);
  // Finished work is merged on origin: its main is ahead of the clone's.
  commit(origin, 'main.txt', 'from main\n');
  commit(wt, 'work.txt', 'from work\n');
  const home = path.join(base, 'home');
  const data = path.join(home, '.config', 'bulbboard');
  const claude = path.join(home, '.claude');
  mkdirSync(data, { recursive: true });
  mkdirSync(path.join(claude, 'sessions'), { recursive: true });
  writeFileSync(path.join(data, 'settings.json'), JSON.stringify(o.settings ?? { syncMain: 'on' }));
  writeFileSync(path.join(data, 'worker-kinds.json'), JSON.stringify([{ id: 'job1', sessionId: null, kind: o.kind ?? 'worker', at: 1 }]));
  writeFileSync(path.join(claude, 'sessions', `${PID}.json`), JSON.stringify({ pid: PID, sessionId: SESSION, cwd: o.sessionCwd === 'clone' ? clone : wt, jobId: 'job1', version: '2.1.330' }));
  // GIT_EDITOR as Claude Code sets it in its shells: one of the git variables sync-main lets through.
  const env: Record<string, string> = { CLAUDE_CODE_SESSION_ID: SESSION, CLAUDE_PID: String(PID), GIT_EDITOR: 'true' };
  return { base, origin, clone, wt, home, data, claude, env };
}

/** Runs the command in `cwd` with the made-up home folder, and keeps what it printed. */
async function cli(r: { home: string; env: Record<string, string> }, cwd: string, o: { words?: string[]; env?: Record<string, string>; run?: Runner } = {}) {
  const out: string[] = [];
  const note: string[] = [];
  const code = await syncMainCli(o.words ?? [], { cwd, home: r.home, env: { ...r.env, ...o.env }, run: o.run ?? run, out: (l) => out.push(l), note: (l) => note.push(l) });
  return { code, out: out.join('\n'), note: note.join('\n') };
}

const isAncestor = (cwd: string, ref: string) => {
  try {
    git(cwd, 'merge-base', '--is-ancestor', ref, 'HEAD');
    return true;
  } catch {
    return false;
  }
};

describe('when sync-main may merge (decide)', () => {
  const PASS: SyncFacts = { redirected: [], on: true, sessionProblem: null, kind: 'worker', sessionTop: '/r/wt', top: '/r/wt', linked: true, branch: 'work', defaultBranch: 'main', localMains: ['main'], dirty: false, gitError: null };

  it('passes only for a worker in its own linked worktree, on a branch of its own, clean, with a known default branch', () => {
    assert.deepEqual(decide(PASS, 'Ada'), { ok: true, base: 'main', branch: 'work' });
    assert.deepEqual(decide({ ...PASS, defaultBranch: 'trunk' }, 'Ada'), { ok: true, base: 'trunk', branch: 'work' }, 'the default branch is what origin/HEAD names');
    assert.deepEqual(decide({ ...PASS, defaultBranch: 'trunk', localMains: ['main', 'master'] }, 'Ada'), { ok: true, base: 'trunk', branch: 'work' }, 'origin/HEAD wins over the local branches');
    assert.deepEqual(decide({ ...PASS, defaultBranch: null, localMains: ['main'] }, 'Ada'), { ok: true, base: 'main', branch: 'work' }, 'no origin/HEAD, main the only one');
    assert.deepEqual(decide({ ...PASS, defaultBranch: null, localMains: ['master'] }, 'Ada'), { ok: true, base: 'master', branch: 'work' }, 'no origin/HEAD, master the only one');
    const cases: Array<[string, Partial<SyncFacts>, RegExp]> = [
      ['the switch is off', { on: false }, /merging main without asking is off \(Settings, Sessions Bulbboard starts\)\. Ask Ada before you merge .*git merge asks for permission/],
      ['another data or Claude folder named by the caller', { redirected: ['BULBBOARD_HOME'] }, /^sync-main: nothing was merged: BULBBOARD_HOME is set, and sync-main reads its switch and your session only from Bulbboard's default data folder and ~\/\.claude, and runs git only on the folder's own repo\. Ask Ada before/],
      ['a folder named by the caller, the switch off', { redirected: ['CLAUDE_CONFIG_DIR'], on: false }, /CLAUDE_CONFIG_DIR is set/],
      ['two variables named by the caller', { redirected: ['GIT_DIR', 'GIT_WORK_TREE'] }, /GIT_DIR, GIT_WORK_TREE are set, and/],
      ['a session that cannot be told', { sessionProblem: '~/.claude/sessions/7.json is missing or not JSON', kind: null }, /cannot tell which session runs it: ~\/\.claude\/sessions\/7\.json is missing or not JSON\.$/],
      ['a session that cannot be told, though its kind is known', { sessionProblem: '~/.claude/sessions/7.json has no cwd' }, /cannot tell which session runs it: .*has no cwd/],
      ['a read-only worker', { kind: 'read-only' }, /not a worker Bulbboard started/],
      ['a session started with no brief', { kind: 'none' }, /not a worker Bulbboard started/],
      ['a session Bulbboard does not know', { kind: null }, /not a worker Bulbboard started/],
      ['a git error', { gitError: 'git status: fatal: bad index' }, /git failed: git status: fatal: bad index/],
      ['not in a repo', { top: null }, /not a linked worktree/],
      ["the repo's main checkout", { linked: false }, /not a linked worktree/],
      ["the session's folder is unknown", { sessionTop: null }, /cannot tell this session's working folder/],
      ["another worker's worktree", { top: '/r/other' }, /not your worktree \(\/r\/wt\)/],
      ['a detached HEAD', { branch: null }, /HEAD is detached/],
      ['no origin/HEAD, neither main nor master', { defaultBranch: null, localMains: [] }, /origin\/HEAD is missing and there is no local main or master, so the default branch is unknown/],
      ['no origin/HEAD, both main and master', { defaultBranch: null, localMains: ['main', 'master'] }, /origin\/HEAD is missing and both main and master exist, so the default branch is unknown/],
      ['no origin/HEAD, HEAD on main, the only one', { defaultBranch: null, localMains: ['main'], branch: 'main' }, /HEAD is main, not a branch of your own/],
      ['no origin/HEAD, HEAD on master, the only one', { defaultBranch: null, localMains: ['master'], branch: 'master' }, /HEAD is master, not a branch of your own/],
      ['HEAD on main', { branch: 'main' }, /HEAD is main, not a branch of your own/],
      ['HEAD on master', { branch: 'master', defaultBranch: 'master' }, /HEAD is master/],
      ['HEAD on master, main the default', { branch: 'master' }, /HEAD is master/],
      ['HEAD on main, trunk the default', { branch: 'main', defaultBranch: 'trunk' }, /HEAD is main/],
      ['HEAD on the default branch', { branch: 'trunk', defaultBranch: 'trunk' }, /HEAD is trunk/],
      ['uncommitted changes', { dirty: true }, /uncommitted changes/],
    ];
    for (const [name, change, why] of cases) {
      const d = decide({ ...PASS, ...change }, 'Ada');
      assert.equal(d.ok, false, name);
      if (!d.ok) {
        assert.match(d.why, /^sync-main: nothing was merged: /, name);
        assert.match(d.why, why, name);
      }
    }
  });
});

describe('what sync-main reads', () => {
  it('reads the worktree, branch, default branch and a clean tree from git', async (t) => {
    const r = setup(t);
    const outside = realpathSync(scratch(t, 'sync-main-none'));
    const states: Array<[string, () => string, Partial<SyncFacts>]> = [
      ['a linked worktree on its branch', () => r.wt, { top: r.wt, linked: true, branch: 'work', defaultBranch: 'main', localMains: ['main'], dirty: false, gitError: null }],
      ['a subfolder of it', () => (mkdirSync(path.join(r.wt, 'sub'), { recursive: true }), path.join(r.wt, 'sub')), { top: r.wt, linked: true, branch: 'work' }],
      ['the main checkout', () => r.clone, { top: r.clone, linked: false, branch: 'main' }],
      ['an untracked file only', () => (writeFileSync(path.join(r.wt, 'new.txt'), 'x'), r.wt), { dirty: false }],
      ['a changed tracked file', () => (writeFileSync(path.join(r.wt, 'work.txt'), 'changed\n'), r.wt), { dirty: true }],
      ['a staged change', () => (git(r.wt, 'add', 'work.txt'), r.wt), { dirty: true }],
      ['a detached HEAD', () => (git(r.wt, 'commit', '-q', '-m', 'keep'), git(r.wt, 'checkout', '-q', '--detach'), r.wt), { branch: null, linked: true }],
      ['no origin/HEAD', () => (git(r.wt, 'checkout', '-q', 'work'), git(r.clone, 'remote', 'set-head', 'origin', '-d'), r.wt), { defaultBranch: null, branch: 'work', localMains: ['main'] }],
      ['main and master both local', () => (git(r.clone, 'branch', 'master', 'main'), r.wt), { localMains: ['main', 'master'] }],
      ['not a repo', () => outside, { top: null, gitError: undefined }],
    ];
    for (const [name, arrange, expected] of states) {
      const facts = await gitFacts(arrange(), run);
      for (const [key, value] of Object.entries(expected)) {
        if (value === undefined) assert.match(String(facts[key as keyof typeof facts]), /^git rev-parse: .*not a git repository/, `${name}: ${key}`);
        else assert.deepEqual(facts[key as keyof typeof facts], value, `${name}: ${key}`);
      }
    }
  });

  it("finds the session's kind by its conversation or short id, and its worktree from Claude Code's session file", async (t) => {
    const r = setup(t);
    const kinds = path.join(r.data, 'worker-kinds.json');
    const sessionFile = path.join(r.claude, 'sessions', `${PID}.json`);
    const file = (extra: Record<string, unknown>) => writeFileSync(sessionFile, JSON.stringify({ pid: PID, sessionId: SESSION, cwd: r.wt, jobId: 'job1', version: '2.1.330', ...extra }));
    const entries = (list: unknown[]) => writeFileSync(kinds, JSON.stringify(list));
    const where = `~/.claude/sessions/${PID}.json`;
    // This process runs under 10, which runs under the claude process; 11 runs under nothing.
    const UNDER = { self: 11, parents: new Map([[11, 10], [10, PID], [PID, 1]]) };
    type Facts = { kind: string | null; sessionTop: string | null; sessionProblem: string | null };
    const ok = (kind: string | null, sessionTop: string | null = r.wt): Facts => ({ kind, sessionTop, sessionProblem: null });
    const unknown = (sessionProblem: string, kind: string | null = null): Facts => ({ kind, sessionTop: null, sessionProblem });
    const cases: Array<[string, () => void, Record<string, string>, Facts, typeof UNDER?]> = [
      ['a new start, by its short id', () => entries([{ id: 'job1', sessionId: null, kind: 'worker', at: 1 }]), {}, ok('worker')],
      ['a resumed one, by its conversation', () => entries([{ id: 'old', sessionId: SESSION, kind: 'read-only', at: 1 }]), {}, ok('read-only')],
      ['a resumed one without a jobId, by its conversation', () => file({ jobId: undefined }), {}, ok('read-only')],
      ['a short id already joined to another conversation', () => (file({}), entries([{ id: 'job1', sessionId: 'sess-other', kind: 'worker', at: 1 }])), {}, ok(null)],
      ['no entry', () => entries([]), {}, ok(null)],
      ['a new start whose session file has no jobId', () => (entries([{ id: 'job1', sessionId: null, kind: 'worker', at: 1 }]), file({ jobId: undefined })), {}, unknown(`${where} has no jobId, so a worker started and not yet resumed cannot be found`)],
      ['… on a Claude Code older than the one checked', () => file({ jobId: undefined, version: '2.1.320' }), {}, unknown(`${where} has no jobId, so a worker started and not yet resumed cannot be found (Claude Code 2.1.320: sync-main was checked on 2.1.330 and newer)`)],
      ['a session file of another conversation', () => file({ sessionId: 'sess-other' }), {}, unknown(`${where} names another session`)],
      ['a session file of another pid', () => file({ pid: PID + 1 }), {}, unknown(`${where} names another session`)],
      ['a session file without a cwd', () => file({ cwd: undefined }), {}, unknown(`${where} has no cwd`, 'worker')],
      ['the session in the main checkout', () => file({ cwd: r.clone }), {}, ok('worker', r.clone)],
      ['no CLAUDE_PID', () => file({}), { CLAUDE_PID: '' }, unknown('CLAUDE_CODE_SESSION_ID or CLAUDE_PID is not set; run it from your Claude Code session')],
      ['no session id', () => file({}), { CLAUDE_CODE_SESSION_ID: '' }, unknown('CLAUDE_CODE_SESSION_ID or CLAUDE_PID is not set; run it from your Claude Code session')],
      ['a CLAUDE_PID this command does not run under', () => file({}), {}, unknown(`CLAUDE_PID ${PID} is not a process this command runs under`), { self: 11, parents: new Map([[11, 10], [10, 1]]) }],
      ['a session file that is not JSON', () => writeFileSync(sessionFile, 'not json'), {}, unknown(`${where} is missing or not JSON`)],
      ['a session file that is JSON but no object', () => writeFileSync(sessionFile, 'null'), {}, unknown(`${where} is not a JSON object`)],
    ];
    for (const [name, arrange, env, expected, ancestry] of cases) {
      arrange();
      assert.deepEqual(await sessionFacts({ ...r.env, ...env }, r.claude, kinds, ancestry ?? UNDER, run), expected, name);
    }
  });
});

describe('bulbboard sync-main', () => {
  it('merges the default branch into the worker’s branch when the switch is on, and refuses while it is off', async (t) => {
    const off = setup(t, { settings: { operatorName: 'Ada' } });
    const head = git(off.wt, 'rev-parse', 'HEAD');
    const refused = await cli(off, off.wt);
    assert.equal(refused.code, SYNC_EXIT.refused, 'off by default: a settings file without the switch');
    assert.match(refused.note, /merging main without asking is off .* Ask Ada before/);
    assert.equal(git(off.wt, 'rev-parse', 'HEAD'), head, 'nothing merged');

    const r = setup(t);
    // A local branch named like the remote one is never what is merged.
    git(r.clone, 'branch', 'origin/main', 'main');
    git(r.origin, 'tag', 'v9.9.9');
    const ran: string[] = [];
    let fetchEnv: Record<string, string> = {};
    const merged = await cli(r, r.wt, { run: (command, args, options) => (ran.push(command), args[0] === 'fetch' && (fetchEnv = options.env ?? {}), run(command, args, options)) });
    assert.equal(merged.code, SYNC_EXIT.merged, merged.note);
    // The fetch runs as the update fetch does: git and Git Credential Manager never prompt, no program of the repo's config runs.
    assert.deepEqual([fetchEnv.GIT_TERMINAL_PROMPT, fetchEnv.GCM_INTERACTIVE], ['0', 'never'], 'no prompt');
    const keys = Object.entries(fetchEnv).filter(([k]) => k.startsWith('GIT_CONFIG_KEY_')).map(([, v]) => v);
    assert.ok(keys.includes('core.hooksPath') && keys.includes('core.sshCommand'), `the safe git config: ${keys.join(', ')}`);
    assert.deepEqual(ran.filter((c) => c.endsWith('ps')), [['/bin/ps', '/usr/bin/ps'].find((p) => existsSync(p))], 'the system’s ps, by its path');
    assert.match(merged.out, /^sync-main: merged origin\/main into work: /);
    assert.equal(isAncestor(r.wt, git(r.origin, 'rev-parse', 'main')), true, "origin's main as it is now is in the branch");
    assert.equal(existsSync(path.join(r.wt, 'main.txt')), true, 'with the commit the clone did not have');
    assert.equal(git(r.wt, 'rev-parse', '--abbrev-ref', 'HEAD'), 'work', 'still on its own branch');
    assert.equal(git(r.clone, 'log', '-1', '--format=%s', 'main'), 'shared.txt: one', 'the local main did not move');
    assert.equal(git(r.clone, 'rev-parse', 'refs/remotes/origin/main'), git(r.origin, 'rev-parse', 'main'), 'origin/main is fetched');
    assert.equal(git(r.clone, 'tag', '--list'), '', 'no tag fetched');
    const again = await cli(r, r.wt);
    assert.equal(again.code, SYNC_EXIT.merged);
    assert.match(again.out, /Already up to date/);

    // Without an origin, the local default branch.
    const local = setup(t);
    git(local.clone, 'remote', 'remove', 'origin');
    commit(local.clone, 'local.txt', 'from the local main\n');
    const alone = await cli(local, local.wt);
    assert.equal(alone.code, SYNC_EXIT.merged, alone.note);
    assert.match(alone.out, /^sync-main: merged main into work: /);
    assert.equal(isAncestor(local.wt, 'main'), true, 'the local main is in the branch');
  });

  it('refuses a read-only worker, another worktree, a main checkout, other folders named by the caller and any argument, with nothing merged', async (t) => {
    const cases: Array<[string, Parameters<typeof setup>[1], 'wt' | 'clone', { words?: string[]; env?: Record<string, string> }, RegExp]> = [
      ['a read-only worker', { kind: 'read-only' }, 'wt', {}, /not a worker/],
      ["the main checkout, the session's own folder", { sessionCwd: 'clone' }, 'clone', {}, /not a linked worktree/],
      ['a worktree that is not the session’s', { sessionCwd: 'clone' }, 'wt', {}, /not your worktree/],
      ['an argument', {}, 'wt', { words: ['--now'] }, /^Usage: bulbboard sync-main \(no arguments/],
      ['a data folder named by the caller', {}, 'wt', { env: { BULBBOARD_HOME: '/tmp/elsewhere' } }, /BULBBOARD_HOME is set, and sync-main reads/],
      ['a Claude folder named by the caller', {}, 'wt', { env: { CLAUDE_CONFIG_DIR: '/tmp/elsewhere' } }, /CLAUDE_CONFIG_DIR is set, and sync-main reads/],
      ['git pointed at another repo', {}, 'wt', { env: { GIT_DIR: '/tmp/elsewhere/.git' } }, /GIT_DIR is set, and sync-main reads/],
      ['git given other configuration', {}, 'wt', { env: { GIT_WORK_TREE: '/tmp', GIT_CONFIG_PARAMETERS: "'core.hooksPath'='/tmp'" } }, /GIT_CONFIG_PARAMETERS, GIT_WORK_TREE are set/],
      ['any other git variable, empty too', {}, 'wt', { env: { GIT_SSH_COMMAND: '', GIT_EXEC_PATH: '/tmp' } }, /GIT_EXEC_PATH, GIT_SSH_COMMAND are set/],
      ['a claude process it does not run under', {}, 'wt', { env: { CLAUDE_PID: '1' } }, /cannot tell which session runs it: CLAUDE_PID 1 is not a process this command runs under/],
    ];
    for (const [name, options, where, o, why] of cases) {
      const r = setup(t, options);
      const cwd = where === 'wt' ? r.wt : r.clone;
      const head = git(cwd, 'rev-parse', 'HEAD');
      const answer = await cli(r, cwd, o);
      assert.equal(answer.code, SYNC_EXIT.refused, name);
      assert.match(answer.note, why, name);
      assert.equal(git(cwd, 'rev-parse', 'HEAD'), head, `${name}: nothing merged`);
    }
  });

  it('leaves a conflict in the merge, lists its files, and tells the worker to finish with git commit --no-edit; after a merge stopped by time, to check the worktree; with no fetch, merges nothing', async (t) => {
    const r = setup(t);
    commit(r.origin, 'shared.txt', 'main says\n');
    commit(r.wt, 'shared.txt', 'work says\n');
    const answer = await cli(r, r.wt);
    assert.equal(answer.code, SYNC_EXIT.stopped);
    assert.match(answer.note, /merging origin\/main into work stopped at a conflict.*\n {2}shared\.txt\n/);
    assert.match(answer.note, /git add it, then finish with git commit --no-edit \(git merge --continue and git merge --abort ask/);
    const gitDir = git(r.wt, 'rev-parse', '--absolute-git-dir');
    assert.equal(existsSync(path.join(gitDir, 'MERGE_HEAD')), true, 'the worktree is in the merge');
    assert.match(readFileSync(path.join(r.wt, 'shared.txt'), 'utf8'), /^<<<<<<< /m);
    writeFileSync(path.join(r.wt, 'shared.txt'), 'both\n');
    git(r.wt, 'add', 'shared.txt');
    git(r.wt, 'commit', '--no-edit', '-q');
    assert.equal(isAncestor(r.wt, 'origin/main'), true, 'git commit --no-edit finishes the merge');

    // A merge that runs past its time (a slow hook) is stopped, and the worker is told to check the worktree.
    const slow = setup(t);
    let mergeLimit = 0;
    const timedOut: Runner = async (command, args, options) => {
      if (args[0] !== 'merge') return run(command, args, options);
      mergeLimit = options.timeoutMs;
      return { code: null, stdout: '', stderr: '', timedOut: true, spawnError: null, durationMs: options.timeoutMs, truncated: false };
    };
    const stopped = await cli(slow, slow.wt, { run: timedOut });
    assert.equal(stopped.code, SYNC_EXIT.stopped);
    assert.match(stopped.note, /^sync-main: git merge origin\/main failed: it did not finish in 30 minutes and was stopped, so the worktree may be in the middle of the merge .*check git status before you go on$/);
    assert.equal(mergeLimit, 30 * 60_000, 'the merge gets 30 minutes, not the 2 a read gets');

    // An origin it cannot or may not fetch from: nothing is merged, not even the local main, which may be behind;
    // the worker is told to run it again only when that may help.
    const unfetched: Array<[string, (r: ReturnType<typeof setup>) => void, RegExp]> = [
      ['an origin that is not there', (r) => git(r.clone, 'remote', 'set-url', 'origin', path.join(r.base, 'no-such-origin')), /^git fetch origin main failed: .*\. Run it again in a moment; if it keeps failing, report it\.$/],
      ['an origin over http', (r) => git(r.clone, 'remote', 'set-url', 'origin', 'http://127.0.0.1:9/origin.git'), /^origin is reached over http:\/\/, which has no authentication: .*report it, running it again will not help\.$/],
      ['an origin rewritten to git:// by insteadOf', (r) => git(r.clone, 'config', 'url.git://127.0.0.1:9/.insteadOf', `${r.base}/`), /^origin is reached over git:\/\/, which has no authentication/],
      ["an origin without the default branch's name", (r) => git(r.origin, 'branch', '-m', 'main', 'trunk'), /^origin has no branch main, the default branch here, so there is nothing of origin's to merge; report it, running it again will not help\.$/],
    ];
    for (const [name, arrange, why] of unfetched) {
      const gone = setup(t);
      arrange(gone);
      commit(gone.clone, 'local.txt', 'from the local main\n');
      const head = git(gone.wt, 'rev-parse', 'HEAD');
      const answer = await cli(gone, gone.wt);
      assert.equal(answer.code, SYNC_EXIT.stopped, name);
      assert.match(answer.note.replace(/^sync-main: nothing was merged: /, ''), why, name);
      assert.match(answer.note, /^sync-main: nothing was merged: /, name);
      assert.equal(git(gone.wt, 'rev-parse', 'HEAD'), head, `${name}: nothing merged`);
    }
  });
});
