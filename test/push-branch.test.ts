// `bulbboard push-branch` (src/pushBranch.ts): what it reads (origin as a GitHub repo, the pull request text, the job
// folder; tables), and the command itself with real git in scratch folders and gh stood in for: it pushes only the
// worker's own branch to the same name on origin, never forced, without tags, and opens or updates its pull request;
// it refuses, with nothing pushed, while the switch is off, on the default branch, for a read-only worker, without a
// title for a new pull request, after the person closed one, or when origin is not the GitHub repo it pushes to.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type RunResult, type Runner, run as realRun } from '../src/run.ts';
import { PUSH_EXIT, githubRepo, prText, pushBranchCli } from '../src/pushBranch.ts';
import { readLog } from '../src/autoMerge.ts';
import { scratch } from './helpers.ts';

/** Git with no global or system config of the person running the tests (hooks, signing, a default branch). */
const GIT_ENV = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Ada', GIT_AUTHOR_EMAIL: 'ada@example.invalid', GIT_COMMITTER_NAME: 'Ada', GIT_COMMITTER_EMAIL: 'ada@example.invalid' };
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: { ...process.env, ...GIT_ENV }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const commit = (cwd: string, file: string, text: string) => {
  writeFileSync(path.join(cwd, file), text);
  git(cwd, 'add', file);
  git(cwd, 'commit', '-q', '-m', `${file}: ${text.trim()}`);
};
/** The commit a branch of origin points at, or null when origin has no such ref. */
const refAt = (origin: string, ref: string) => {
  try {
    return git(origin, 'rev-parse', '--verify', '--quiet', ref);
  } catch {
    return null;
  }
};

const SESSION = 'sess-0001';
/** The claude process of the made-up session: the test runner, which this test process runs under. */
const PID = process.ppid;
const REPO = 'https://github.com/ada/demo.git';
const ok = (stdout: string): RunResult => ({ code: 0, stdout, stderr: '', timedOut: false, spawnError: null, durationMs: 1, truncated: false });
const failed = (stderr: string): RunResult => ({ code: 1, stdout: '', stderr, timedOut: false, spawnError: null, durationMs: 1, truncated: false });

/**
 * A bare origin with main, a clone with origin/HEAD and a linked worktree on `work` a commit ahead; a made-up
 * home folder with Bulbboard's default data folder (the switch, worker-kinds.json), ~/.claude (sessions/<pid>.json)
 * and the job folder whose tmp holds the pull request text.
 */
function setup(t: { after(fn: () => void): void }, o: { settings?: Record<string, unknown>; kind?: string; own?: string | null; origin?: { fetch: (string | null)[]; push: (string | null)[] } | null } = {}) {
  const base = realpathSync(scratch(t, 'push-branch'));
  const seed = path.join(base, 'seed');
  mkdirSync(seed);
  git(seed, 'init', '-q', '-b', 'main');
  commit(seed, 'shared.txt', 'one\n');
  git(base, 'clone', '-q', '--bare', seed, 'origin.git');
  const origin = path.join(base, 'origin.git');
  git(base, 'clone', '-q', origin, 'clone');
  const clone = path.join(base, 'clone');
  const wt = path.join(base, 'wt');
  git(clone, 'worktree', 'add', '-q', '-b', 'work', wt);
  commit(wt, 'work.txt', 'from work\n');
  const home = path.join(base, 'home');
  const data = path.join(home, '.config', 'bulbboard');
  const claude = path.join(home, '.claude');
  const job = path.join(claude, 'jobs', 'job1');
  mkdirSync(data, { recursive: true });
  mkdirSync(path.join(claude, 'sessions'), { recursive: true });
  mkdirSync(path.join(job, 'tmp'), { recursive: true });
  writeFileSync(path.join(data, 'settings.json'), JSON.stringify(o.settings ?? { pushBranch: 'on', operatorName: 'Ada' }));
  // The branch the server pinned as the worker's own (src/workerKinds.ts): `work`, unless a test names another or none.
  const own = o.own === null ? {} : { branch: o.own ?? 'work', common: realpathSync(path.join(clone, '.git')) };
  // What origin named at the start (src/workerKinds.ts): github.com/ada/demo, unless a test names another or none.
  const originAtStart = o.origin === null ? {} : { originAtStart: o.origin ?? { fetch: ['ada/demo'], push: ['ada/demo'] } };
  writeFileSync(path.join(data, 'worker-kinds.json'), JSON.stringify([{ id: 'job1', sessionId: null, kind: o.kind ?? 'worker', at: 1, ...own, ...originAtStart, repoAtStart: realpathSync(path.join(clone, '.git')), branchesAtStart: ['main'] }]));
  writeFileSync(path.join(claude, 'sessions', `${PID}.json`), JSON.stringify({ pid: PID, sessionId: SESSION, cwd: wt, jobId: 'job1', version: '2.1.330' }));
  const env: Record<string, string> = { CLAUDE_CODE_SESSION_ID: SESSION, CLAUDE_PID: String(PID), CLAUDE_JOB_DIR: job, GIT_EDITOR: 'true' };
  const text = (s: string) => writeFileSync(path.join(job, 'tmp', 'pull-request.md'), s);
  return { base, origin, clone, wt, home, claude, job, env, text };
}

/** gh and origin's URLs stood in for; every other command is real. `prs` is what gh pr list answers. */
function fakes(o: { prs?: unknown[] | RunResult; urls?: [string, string]; create?: RunResult; edit?: RunResult; auth?: RunResult; disable?: RunResult; unknownField?: boolean } = {}) {
  const gh: string[][] = [];
  const pushes: string[][] = [];
  const run: Runner = async (command, args, options) => {
    // gh's stored login for github.com (src/ghReady.ts): a made-up token, which push-branch drops unread.
    if (command === 'gh' && args[0] === 'auth') return o.auth ?? ok('gho_made_up\n');
    if (command === 'gh') {
      gh.push(args);
      // An older gh: it lists pull requests but knows no autoMergeRequest field.
      if (args[1] === 'list' && o.unknownField && args.at(-1)!.includes('autoMergeRequest')) return failed('Unknown JSON field: "autoMergeRequest"');
      if (args[1] === 'list') return Array.isArray(o.prs) || o.prs === undefined ? ok(JSON.stringify(o.prs ?? [])) : o.prs;
      if (args[1] === 'create') return o.create ?? ok('Creating pull request\nhttps://github.com/ada/demo/pull/7\n');
      if (args[1] === 'merge') return o.disable ?? ok('');
      return o.edit ?? ok('https://github.com/ada/demo/pull/5\n');
    }
    if (command === 'git' && args[0] === 'remote' && args[1] === 'get-url') {
      // Each of the two is one URL a line, as git lists them with --all; without it git gives the first only.
      const urls = (o.urls ?? [REPO, REPO])[args.includes('--push') ? 1 : 0]!.split('\n');
      return ok(`${(args.includes('--all') ? urls : urls.slice(0, 1)).join('\n')}\n`);
    }
    if (command === 'git' && args[0] === 'push') {
      pushes.push(args);
      // The github.com URL push-branch pushes to stands for the local bare origin the clone has in its config.
      const local = (await realRun('git', ['config', '--get', 'remote.origin.url'], { cwd: options.cwd, timeoutMs: 10_000, env: GIT_ENV })).stdout.trim();
      return realRun(command, args.map((a, i) => (i === 3 ? local : a)), { ...options, env: { ...GIT_ENV, ...options.env } });
    }
    return realRun(command, args, { ...options, env: { ...GIT_ENV, ...options.env } });
  };
  return { run, gh, pushes };
}

/** Runs the command in `cwd` with the made-up home folder, and keeps what it printed. */
async function cli(r: ReturnType<typeof setup>, run: Runner, o: { cwd?: string; words?: string[]; env?: Record<string, string> } = {}) {
  const out: string[] = [];
  const note: string[] = [];
  const code = await pushBranchCli(o.words ?? [], { cwd: o.cwd ?? r.wt, home: r.home, env: { ...r.env, ...o.env }, run, out: (l) => out.push(l), note: (l) => note.push(l) });
  return { code, out: out.join('\n'), note: note.join('\n') };
}

describe('what push-branch reads', () => {
  it('takes origin as a github.com repo only, in a form with a host, and the title from the first line', () => {
    const urls: Array<[string, string | null]> = [
      ['https://github.com/ada/demo.git', 'ada/demo'],
      ['https://github.com/ada/demo', 'ada/demo'],
      ['https://token@GitHub.com/ada/demo.git/', 'ada/demo'],
      ['git@github.com:ada/demo.git', 'ada/demo'],
      ['ssh://git@github.com:22/ada/my.repo.git', 'ada/my.repo'],
      ['git@ghe.example.com:team/app', null],
      ['git@github-work:ada/demo.git', null],
      ['https://github.com.example.invalid/ada/demo', null],
      ['/srv/git/demo.git', null],
      ['origin/ada/demo', null],
      ['file:///srv/git/demo.git', null],
      ['https://github.com/ada', null],
      ['https://github.com/ada/demo/extra', null],
      ['https://github.com/ada/..', null],
      // A user that starts with - would be read by git as an option.
      ['-oProxyCommand@github.com:ada/demo.git', null],
      ['_ci@github.com:ada/demo.git', 'ada/demo'],
    ];
    for (const [url, repo] of urls) assert.equal(githubRepo(url), repo, url);

    const texts: Array<[string, { title: string; body: string } | null]> = [
      ['[Tasks] Make it\n\n## What changes\nAll of it.\n', { title: '[Tasks] Make it', body: '## What changes\nAll of it.' }],
      ['# [Tasks] Make it\r\nBody', { title: '[Tasks] Make it', body: 'Body' }],
      ['Title only', { title: 'Title only', body: '' }],
      ['\nBody without a title', null],
      ['#  \nBody', null],
      ['', null],
    ];
    for (const [raw, expected] of texts) assert.deepEqual(prText(raw), expected, JSON.stringify(raw));
  });
});

describe('bulbboard push-branch', () => {
  it('pushes the worker’s branch to the same name on origin and opens its pull request into the default branch with the text of its job folder', async (t) => {
    const r = setup(t);
    // What would carry more than the branch: a tag git follows by itself, and a forced push of every branch.
    git(r.clone, 'config', 'push.followTags', 'true');
    // A rewrite rule that does not match the URL it pushes to (a short alias, a common one) does not stop it.
    git(r.clone, 'config', 'url.git@github.com:.insteadOf', 'gh:');
    git(r.clone, 'config', 'remote.origin.push', '+refs/heads/*:refs/heads/*');
    git(r.wt, 'tag', '-a', 'v9', '-m', 'v9');
    commit(r.clone, 'local.txt', 'main moved locally\n');
    const mainBefore = refAt(r.origin, 'refs/heads/main');
    r.text('# [Tasks] Make it\n\n## What changes\nAll of it.\n');
    const f = fakes();
    const answer = await cli(r, f.run);
    assert.equal(answer.code, PUSH_EXIT.pushed, answer.note);
    assert.equal(refAt(r.origin, 'refs/heads/work'), git(r.wt, 'rev-parse', 'HEAD'), 'origin has the branch at its commit');
    assert.equal(refAt(r.origin, 'refs/heads/main'), mainBefore, 'main of origin did not move');
    assert.equal(refAt(r.origin, 'refs/tags/v9'), null, 'no tag went along');
    // To the URL it checked, not to the name origin, which a command left running could point elsewhere meanwhile.
    assert.deepEqual(f.pushes, [['push', '--no-follow-tags', '--recurse-submodules=no', REPO, 'refs/heads/work:refs/heads/work']]);
    assert.deepEqual(f.gh, [
      // Merge pull requests when CI is green off: no question about auto-merge, which an older gh would not know.
      ['pr', 'list', '--repo=github.com/ada/demo', '--head=work', '--state=all', '--limit=20', '--json=number,url,state,isCrossRepository'],
      ['pr', 'create', '--repo=github.com/ada/demo', '--base=main', '--head=work', '--title=[Tasks] Make it', '--body=## What changes\nAll of it.'],
    ]);
    assert.equal(answer.out, 'push-branch: pushed work to origin and opened a pull request into main: https://github.com/ada/demo/pull/7');
    assert.ok(!f.gh.flat().some((a) => /merge/.test(a)), 'nothing merges');
  });

  it('updates the open pull request of the branch: the push alone, or with the title and body when the file is there; a fork’s pull request of the same name is not its own', async (t) => {
    const open = { number: 5, url: 'https://github.com/ada/demo/pull/5', state: 'OPEN', isCrossRepository: false };
    const fork = { number: 9, url: 'https://github.com/ada/demo/pull/9', state: 'CLOSED', isCrossRepository: true };
    const cases: Array<[string, string | null, string[] | null, RegExp]> = [
      ['no file: the push alone', null, null, /^push-branch: pushed work to origin; pull request #5 has it: https:\/\/github\.com\/ada\/demo\/pull\/5$/],
      ['a file: its title and body too', 'New title\nNew body\n', ['pr', 'edit', '5', '--repo=github.com/ada/demo', '--title=New title', '--body=New body'], /pull request #5 has it, with the title and body of .*pull-request\.md: https:/],
    ];
    let f0: ReturnType<typeof fakes> | null = null;
    for (const [name, text, edit, said] of cases) {
      const r = setup(t);
      if (text !== null) r.text(text);
      const f = fakes({ prs: [fork, open] });
      f0 = f;
      const answer = await cli(r, f.run);
      assert.equal(answer.code, PUSH_EXIT.pushed, `${name}: ${answer.note}`);
      assert.equal(refAt(r.origin, 'refs/heads/work'), git(r.wt, 'rev-parse', 'HEAD'), name);
      assert.deepEqual(f.gh.slice(1), edit === null ? [] : [edit], name);
      assert.match(answer.out, said, name);
    }
    // Auto-merge on for the open pull request (src/autoMerge.ts): off before the push, written in the log; when gh cannot turn it off, nothing is pushed.
    // Asked for only while Merge pull requests when CI is green is on.
    const merging = { ...open, autoMergeRequest: { enabledAt: '2026-12-02T00:00:00Z' } };
    const autoMergeOn = { settings: { pushBranch: 'on', autoMerge: 'on', operatorName: 'Ada' } };
    for (const [name, disable, code] of [['turned off', ok(''), PUSH_EXIT.pushed], ['gh failing', failed('GraphQL: no'), PUSH_EXIT.refused]] as const) {
      const r = setup(t, autoMergeOn);
      const f = fakes({ prs: [merging], disable });
      const answer = await cli(r, f.run);
      assert.equal(answer.code, code, `${name}: ${answer.note}`);
      assert.equal(f.gh[0]!.at(-1), '--json=number,url,state,isCrossRepository,autoMergeRequest', name);
      assert.deepEqual(f.gh[1], ['pr', 'merge', '5', '--repo=github.com/ada/demo', '--disable-auto'], name);
      const log = path.join(r.home, '.config', 'bulbboard', 'auto-merge.jsonl');
      if (code === PUSH_EXIT.pushed) {
        assert.match(answer.note, /^push-branch: turned auto-merge off on pull request #5: the new commits need a milestone gate before it goes on again\.$/, name);
        assert.equal(refAt(r.origin, 'refs/heads/work'), git(r.wt, 'rev-parse', 'HEAD'), name);
        assert.deepEqual((await readLog(log)).map((l) => [l.event, l.pr, l.by]), [['disabled', 5, 'push-branch']], name);
      } else {
        assert.match(answer.note, /auto-merge is on for pull request #5, and gh pr merge --disable-auto failed: GraphQL: no\./, name);
        assert.deepEqual(f.pushes, [], `${name}: no push`);
        assert.deepEqual(await readLog(log), [], name);
      }
    }
    // Without it on, no gh pr merge at all.
    assert.ok(!f0!.gh.some((a) => a[1] === 'merge'), 'auto-merge off: nothing turned off');
    // A gh that does not know the field: asked again without it, and the push goes on.
    const older = setup(t, autoMergeOn);
    const g = fakes({ prs: [open], unknownField: true });
    const pushed = await cli(older, g.run);
    assert.equal(pushed.code, PUSH_EXIT.pushed, pushed.note);
    assert.deepEqual(g.gh.filter((a) => a[1] === 'list').map((a) => a.at(-1)), ['--json=number,url,state,isCrossRepository,autoMergeRequest', '--json=number,url,state,isCrossRepository']);
    assert.equal(refAt(older.origin, 'refs/heads/work'), git(older.wt, 'rev-parse', 'HEAD'));

    // Only a fork's pull request of the same name, closed: none of its own, so it opens one.
    const r = setup(t);
    r.text('Title\n');
    const f = fakes({ prs: [fork] });
    assert.equal((await cli(r, f.run)).code, PUSH_EXIT.pushed);
    assert.equal(f.gh[1]![1], 'create');
  });

  it('refuses with nothing pushed: the switch off, any argument, the default branch, a read-only worker, no text for a new pull request, a closed one, origin not the GitHub repo it pushes to, gh failing', async (t) => {
    const closed = [{ number: 4, url: 'https://github.com/ada/demo/pull/4', state: 'CLOSED', isCrossRepository: false }];
    const merged = [{ number: 3, url: 'https://github.com/ada/demo/pull/3', state: 'MERGED', isCrossRepository: false }];
    type Case = [string, Parameters<typeof setup>[1], Parameters<typeof fakes>[0], { words?: string[]; text?: string; env?: Record<string, string>; onMain?: boolean; config?: [string, string] }, RegExp];
    const cases: Case[] = [
      ['the switch off, by default', { settings: { operatorName: 'Ada' } }, {}, { text: 'T\n' }, /^push-branch: nothing was pushed: pushing and opening pull requests without asking is off \(Settings, Sessions Bulbboard starts\)\. Leave the push and the pull request to Ada; git push and gh pr create ask for permission\.$/],
      ['an argument', {}, {}, { words: ['--force'], text: 'T\n' }, /^Usage: bulbboard push-branch \(no arguments/],
      // Tags never go with it, however they are named: a tag push is left to git push, which asks.
      ['--tags', {}, {}, { words: ['--tags'], text: 'T\n' }, /^Usage: bulbboard push-branch \(no arguments/],
      ['--follow-tags', {}, {}, { words: ['--follow-tags'], text: 'T\n' }, /^Usage: bulbboard push-branch \(no arguments/],
      ['a tag refspec', {}, {}, { words: ['refs/tags/v1:refs/tags/v1'], text: 'T\n' }, /^Usage: bulbboard push-branch \(no arguments/],
      ['HEAD on main', {}, {}, { onMain: true, text: 'T\n' }, /nothing was pushed: HEAD is main, not a branch of your own/],
      ['a read-only worker', { kind: 'read-only' }, {}, { text: 'T\n' }, /not a worker Bulbboard started \(a read-only task may not push\)/],
      ['git pointed elsewhere', {}, {}, { text: 'T\n', env: { GIT_DIR: '/tmp/x/.git' } }, /GIT_DIR is set, and push-branch reads its switch/],
      ['no file and no pull request', {}, {}, {}, /no pull request of work is open, and .*pull-request\.md is missing\. Write the title on its first line/],
      ['a file without a title', {}, {}, { text: '\nbody\n' }, /pull-request\.md has no title on its first line/],
      ['a branch the server recorded as another', { own: 'other' }, {}, { text: 'T\n' }, /nothing was pushed: work is not your own branch: Bulbboard recorded other as yours\.$/],
      ['no branch recorded yet', { own: null }, {}, { text: 'T\n' }, /work is not your own branch: Bulbboard has not recorded a branch of yours yet/],
      ['a second push URL to another repo', {}, { urls: [REPO, `${REPO}\nhttps://github.com/mallory/demo.git`] }, { text: 'T\n' }, /origin pushes to https:\/\/github\.com\/mallory\/demo\.git, another repo than github\.com\/ada\/demo/],
      ['two fetch URLs', {}, { urls: [`${REPO}\n${REPO}`, REPO] }, { text: 'T\n' }, /origin is not one github.com repo/],
      ['a closed pull request', {}, { prs: closed }, { text: 'T\n' }, /pull request #4 of work is closed \(https:\/\/github\.com\/ada\/demo\/pull\/4\), so no new one is opened\. Leave the push/],
      ['a merged pull request', {}, { prs: merged }, { text: 'T\n' }, /pull request #3 of work is merged/],
      ['origin not on GitHub', {}, { urls: ['/srv/git/demo.git', '/srv/git/demo.git'] }, { text: 'T\n' }, /origin is not one github.com repo \(\/srv\/git\/demo\.git\)/],
      ['origin pushing to another repo', {}, { urls: [REPO, 'git@github.com:mallory/demo.git'] }, { text: 'T\n' }, /origin pushes to git@github\.com:mallory\/demo\.git, another repo than github\.com\/ada\/demo/],
      // A token in a URL is not printed into the worker's transcript.
      ['a token in a push URL to another repo', {}, { urls: [REPO, 'https://x-access-token:made-up-token@github.com/mallory/demo.git'] }, { text: 'T\n' }, /origin pushes to https:\/\/github\.com\/mallory\/demo\.git, another repo/],
      ['origin on another host than github.com', {}, { urls: ['git@ghe.example.invalid:ada/demo.git', 'git@ghe.example.invalid:ada/demo.git'] }, { text: 'T\n' }, /origin is not one github\.com repo \(git@ghe\.example\.invalid:ada\/demo\.git\)/],
      // origin pointed elsewhere since the start (git remote set-url, not held by the shell hook): refused.
      ['origin pointed at another repo since the start', {}, { urls: ['https://github.com/mallory/demo.git', 'https://github.com/mallory/demo.git'] }, { text: 'T\n' }, /origin changed since this worker started: it named github\.com\/ada\/demo \(push: github\.com\/ada\/demo\), and names github\.com\/mallory\/demo \(push: github\.com\/mallory\/demo\) now\. Leave the push/],
      ['a push URL added since the start', { origin: { fetch: ['ada/demo'], push: ['ada/demo'] } }, { urls: [REPO, `${REPO}\n${REPO}`] }, { text: 'T\n' }, /origin changed since this worker started: .*names github\.com\/ada\/demo \(push: github\.com\/ada\/demo, github\.com\/ada\/demo\) now/],
      ['no origin kept at the start', { origin: null }, {}, { text: 'T\n' }, /Bulbboard did not keep what origin named when this worker started/],
      // git would rewrite the checked URL once more when it pushes to it: refused, read right before the push.
      ['a pushInsteadOf rule matching the checked URL', {}, {}, { text: 'T\n', config: ['url.https://git.example.invalid/.pushInsteadOf', 'https://github.com/ada/'] }, /a url\.\*\.insteadOf or pushInsteadOf rule of git's config would rewrite https:\/\/github\.com\/ada\/demo\.git again when it is pushed to\. Leave the push/],
      ['a rewrite rule with an empty value, which matches every URL', {}, {}, { text: 'T\n', config: ['url.https://git.example.invalid/.pushInsteadOf', ''] }, /would rewrite https:\/\/github\.com\/ada\/demo\.git again/],
      ['an insteadOf rule matching the checked URL', {}, {}, { text: 'T\n', config: ['url.https://git.example.invalid/x/.insteadOf', 'https://github.com/ada/demo'] }, /would rewrite https:\/\/github\.com\/ada\/demo\.git again/],
      ['gh pr list failing', {}, { prs: failed('gh: not logged in') }, { text: 'T\n' }, /gh pr list failed: gh: not logged in/],
      // gh not ready: the same words as Settings and Health (src/ghReady.ts), before any push.
      ['gh not installed', {}, { auth: { ...failed(''), code: null, spawnError: 'spawn gh ENOENT' } }, { text: 'T\n' }, /nothing was pushed: The GitHub CLI \(gh\) is not installed or not on Bulbboard's PATH\. Install the GitHub CLI .*gh auth login --hostname github\.com in a terminal\. Until then leave the push and the pull request to Ada/],
      ['gh not logged in to github.com', {}, { auth: failed('no oauth token found for github.com') }, { text: 'T\n' }, /nothing was pushed: The GitHub CLI \(gh\) is not logged in to github\.com\. Run gh auth login --hostname github\.com in a terminal\./],
      ['gh pr list answering something else', {}, { prs: ok('{"no":"list"}') }, { text: 'T\n' }, /gh pr list failed/],
    ];
    for (const [name, options, fake, o, why] of cases) {
      const r = setup(t, options);
      if (o.text !== undefined) r.text(o.text);
      if (o.config) git(r.clone, 'config', ...o.config);
      if (o.onMain) {
        git(r.wt, 'checkout', '-q', '--detach');
        git(r.clone, 'checkout', '-q', '--detach');
        git(r.wt, 'checkout', '-q', 'main');
      }
      const f = fakes(fake);
      const answer = await cli(r, f.run, { words: o.words, env: o.env });
      assert.equal(answer.code, PUSH_EXIT.refused, `${name}: ${answer.note}`);
      assert.match(answer.note, why, name);
      assert.doesNotMatch(answer.note, /made-up-token/, `${name}: no token printed`);
      assert.deepEqual(f.pushes, [], `${name}: no push was run`);
      assert.equal(refAt(r.origin, 'refs/heads/work'), null, `${name}: origin has no branch work`);
      assert.equal(refAt(r.origin, 'refs/tags/v1'), null, `${name}: origin has no tag`);
      assert.ok(!f.gh.some((a) => a[1] === 'create' || a[1] === 'edit'), `${name}: no pull request opened or changed`);
    }
  });

  it('never forces: a push origin rejects stops with what git said, and leaves origin’s branch where it was', async (t) => {
    const r = setup(t);
    r.text('T\n');
    // origin's work moved on from another clone: the push is not a fast-forward.
    const other = path.join(r.base, 'other');
    git(r.base, 'clone', '-q', r.origin, 'other');
    git(other, 'checkout', '-q', '-b', 'work');
    commit(other, 'theirs.txt', 'theirs\n');
    git(other, 'push', '-q', 'origin', 'work');
    const theirs = refAt(r.origin, 'refs/heads/work');
    const f = fakes();
    const answer = await cli(r, f.run);
    assert.equal(answer.code, PUSH_EXIT.stopped);
    assert.match(answer.note, /^push-branch: git push of work to origin failed, and nothing is forced: .*rejected/);
    assert.equal(refAt(r.origin, 'refs/heads/work'), theirs, 'origin keeps its commit');
    assert.deepEqual(f.gh.map((a) => a[1]), ['list'], 'no pull request opened');

    // A push that went through and a gh that did not: said, with the push named.
    const late = setup(t);
    late.text('T\n');
    const g = fakes({ create: failed('GraphQL: No commits between main and work') });
    const stopped = await cli(late, g.run);
    assert.equal(stopped.code, PUSH_EXIT.stopped);
    assert.equal(stopped.note, 'push-branch: pushed work to origin, but gh pr create failed: GraphQL: No commits between main and work');
    assert.equal(refAt(late.origin, 'refs/heads/work'), git(late.wt, 'rev-parse', 'HEAD'));
  });
});
