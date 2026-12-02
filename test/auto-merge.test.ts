// `bulbboard auto-merge` (src/autoMerge.ts): which files and pull requests qualify and what the gate is (tables), the
// command with gh stood in for (what it asks GitHub, what it turns on, the log line it leaves, each refusal with nothing
// turned on), turning it off on every pull request it was on for, and the same in a running server: the setting turned
// off, a start with the setting off, and a caller that is not the orchestrator.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { type AutoMergeDeps, type LogLine, VIEW_FIELDS, appendLog, disableAll, disabledWords, enableAutoMerge, gateOf, logText, parsePr, protectedRule, readLog, stillEnabled } from '../src/autoMerge.ts';
import type { ReviewFile, ReviewResult } from '../src/review.ts';
import type { RunResult, Runner } from '../src/run.ts';
import { emptySessionList, scratch, startBulbboard } from './helpers.ts';

const ok = (stdout = ''): RunResult => ({ code: 0, stdout, stderr: '', timedOut: false, spawnError: null, durationMs: 1, truncated: false });
const failed = (stderr: string): RunResult => ({ code: 1, stdout: '', stderr, timedOut: false, spawnError: null, durationMs: 1, truncated: false });

const SHA = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
const REPO_PATH = '/code/demo';

/** A review of the board's task `task` at commit `head` of /code/demo, with a result (null: not finished). */
function review(id: string, o: { task?: string; head?: string; repo?: string; kind?: 'review' | 'analysis'; result?: Partial<ReviewResult> | null } = {}): ReviewFile {
  const result: ReviewResult | null =
    o.result === null ? null : { verdict: 'accept', summary: '', must: 0, should: 1, consider: 0, findings: [], earlier: [], challenges: [], recommendation: '', options: [], dissent: '', confidence: '', ...o.result };
  return {
    record: {
      id,
      title: id,
      createdAt: 1,
      target: { kind: 'ref', repo: o.repo ?? REPO_PATH, mode: 'branch', label: 'work', base: 'c'.repeat(40), head: o.head ?? SHA, baseLabel: 'origin/main', files: 2 },
      seats: [],
      task: o.task ?? 't5',
      kind: o.kind ?? 'review',
    } as unknown as ReviewFile['record'],
    result,
    resultProblem: null,
  };
}

/** gh pr view's answer: an open, ready pull request of ada's own branch, up to date, auto-merge off. */
const view = (o: Record<string, unknown> = {}) =>
  JSON.stringify({
    number: 7,
    url: 'https://github.com/ada/demo/pull/7',
    state: 'OPEN',
    isDraft: false,
    author: { login: 'ada' },
    headRefName: 'work',
    headRefOid: SHA,
    headRepositoryOwner: { login: 'ada' },
    isCrossRepository: false,
    baseRefName: 'main',
    changedFiles: 2,
    mergeStateStatus: 'CLEAN',
    autoMergeRequest: null,
    ...o,
  });

/** gh stood in for: `views` answers gh pr view in turn (the last one again after that), `files` the file list's lines. */
/**
 * gh stood in for: `views` answers gh pr view in turn (the last one again after that), `files` the file list's lines,
 * `compare` GitHub's compare status of a commit against the base (ahead: the commit is on the base), `commit` a commit's
 * parents and what it changes: `merged` the files of the compare from its first parent to it, `base` those the base side
 * brought (the compare to its second parent); each a [file, status, blob]. By default a clean merge: what the base brought.
 */
interface Commit {
  parents: string[];
  merged?: string[][];
  base?: string[][];
}
const BROUGHT = [['shared.txt', 'modified', 'b1'], ['new.txt', 'added', 'b2']];
function fakeGh(o: { views?: string[]; files?: string; login?: string; merge?: RunResult; update?: RunResult; auth?: RunResult; compare?: string; commit?: Commit } = {}) {
  const calls: string[][] = [];
  const views = [...(o.views ?? [view()])];
  const run: Runner = async (command, args) => {
    assert.equal(command, 'gh');
    if (args[0] === 'auth') return o.auth ?? ok('gho_made_up\n');
    calls.push(args);
    if (args[0] === 'pr' && args[1] === 'view') return ok(views.length > 1 ? views.shift()! : views[0]!);
    if (args[0] === 'api' && args[1] === 'user') return ok(`${o.login ?? 'ada'}\n`);
    if (args[0] === 'api' && args[1]!.includes('/compare/') && args.at(-1) === '.status') return ok(`${o.compare ?? 'ahead'}\n`);
    if (args[0] === 'api' && args[1]!.includes('/compare/')) {
      const c = o.commit ?? { parents: [] };
      const toBase = c.parents[1] !== undefined && args[1]!.endsWith(`...${c.parents[1]}`);
      return ok(((toBase ? c.base : c.merged) ?? BROUGHT).map((f) => `${JSON.stringify(f)}\n`).join(''));
    }
    if (args[0] === 'api' && args[1] === '-X') return o.update ?? ok('{"message":"Updating pull request branch."}\n');
    if (args[0] === 'api' && args[1]!.includes('/commits/')) {
      const c = o.commit ?? { parents: [] };
      return ok(`${JSON.stringify(c.parents)}\n`);
    }
    if (args[0] === 'api') return ok(o.files ?? '["src/a.ts",null]\n["docs/b.md",null]\n');
    if (args[0] === 'pr' && args[1] === 'merge' && args.includes('--auto')) return o.merge ?? ok('');
    if (args[0] === 'pr' && args[1] === 'merge') return ok('');
    throw new Error(`unexpected gh ${args.join(' ')}`);
  };
  return { run, calls };
}

function deps(t: { after(fn: () => void): void }, run: Runner, o: { on?: boolean; reviews?: ReviewFile[] } = {}): AutoMergeDeps & { said: string[] } {
  const said: string[] = [];
  return { run, on: () => o.on ?? true, reviews: async () => o.reviews ?? [review('r1')], logFile: path.join(scratch(t, 'auto-merge'), 'auto-merge.jsonl'), say: (m) => said.push(m), now: () => 1_000, said };
}

const INPUT = { repo: 'ada/demo', repoPath: REPO_PATH, pr: 7, task: 't5', by: 'orchestrator' as const };
const enabled = (calls: string[][]) => calls.filter((a) => a[1] === 'merge' && a.includes('--auto'));

describe('what auto-merge takes', () => {
  it('keeps build, test and release files to the person, names a pull request of the repo only, and reads the gate of the head commit', () => {
    const files: Array<[string, string | null]> = [
      ['src/a.ts', null],
      ['docs/release.md', null],
      ['test/package.test.ts', null],
      ['.github/workflows/ci.yml', '.github/**'],
      ['.GitHub/CODEOWNERS', '.github/**'],
      ['./.github/dependabot.yml', '.github/**'],
      ['scripts/package.ts', 'scripts/**'],
      ['src/scripts/x.ts', null],
      ['package.json', 'package.json'],
      ['packages/app/package.json', 'package.json'],
      ['package-lock.json', 'package-lock.json'],
      ['tsconfig.json', 'tsconfig*.json'],
      ['tsconfig.build.json', 'tsconfig*.json'],
      ['bin/tsconfig.json', 'tsconfig*.json'],
      ['CODEOWNERS', 'CODEOWNERS'],
      ['docs/CODEOWNERS', 'CODEOWNERS'],
    ];
    for (const [file, rule] of files) assert.equal(protectedRule(file), rule, file);

    const prs: Array<[string, number | RegExp]> = [
      ['7', 7],
      ['#12', 12],
      ['https://github.com/ada/demo/pull/9', 9],
      ['https://github.com/Ada/Demo/pull/9/', 9],
      ['https://github.com/mallory/demo/pull/9', /is a pull request of github\.com\/mallory\/demo, not of github\.com\/ada\/demo/],
      ['work', /Name the pull request by its number/],
      ['7; rm -rf', /Name the pull request by its number/],
    ];
    for (const [value, want] of prs) {
      const got = parsePr(value, 'ada/demo');
      if (typeof want === 'number') assert.equal(got, want, value);
      else assert.match((got as { error: string }).error, want, value);
    }

    const gates: Array<[string, ReviewFile[], RegExp | string[]]> = [
      ['one accepting review at the head', [review('r1')], ['r1']],
      ['every review at the head counts; others are not the gate', [review('r1'), review('r2', { result: { verdict: 'accept-with-changes', should: 3 } }), review('r0', { head: OTHER, result: { must: 2 } })], ['r1', 'r2']],
      ['none', [], /no milestone gate review of t5 looked at the pull request's head commit a{12}/],
      ['only of another commit', [review('r0', { head: OTHER })], /Its reviews looked at other commits \(b{12}\): the pull request changed since/],
      ['of another task', [review('r1', { task: 't6' })], /no milestone gate review of t5/],
      ['of another repo', [review('r1', { repo: '/code/other' })], /no milestone gate review of t5/],
      ['an analysis is no gate', [review('r1', { kind: 'analysis' })], /no milestone gate review of t5/],
      ['a MUST', [review('r1'), review('r2', { result: { verdict: 'accept-with-changes', must: 1 } })], /review r2 of t5 at a{12} says accept-with-changes with 1 MUST/],
      ['changes required', [review('r1', { result: { verdict: 'changes-required' } })], /says changes-required/],
      ['blocked', [review('r1', { result: { verdict: 'blocked' } })], /says blocked/],
      ['not finished', [review('r1', { result: null })], /review r1 of t5 at a{12} has no result yet: wait until it is done/],
    ];
    for (const [name, files, want] of gates) {
      const gate = gateOf(files, { task: 't5', repoPath: REPO_PATH, sha: SHA });
      if (Array.isArray(want)) assert.deepEqual(gate.ok && gate.reviews.map((g) => g.review), want, name);
      else assert.match(gate.ok ? '' : gate.why, want, name);
    }
  });
});

describe('bulbboard auto-merge', () => {
  it('turns auto-merge on for the owner’s own pull request whose gate saw its head, and leaves a line with the pull request, the commit and the gate', async (t) => {
    const g = fakeGh();
    const d = deps(t, g.run, { reviews: [review('r1', { result: { should: 2 } })] });
    const answer = await enableAutoMerge(INPUT, d);
    assert.deepEqual(answer, { ok: true, message: `Auto-merge is on for ada/demo#7 at ${SHA.slice(0, 12)} (gate: r1 accept): GitHub merges it once its required checks pass. https://github.com/ada/demo/pull/7` });
    assert.deepEqual(g.calls, [
      ['pr', 'view', '7', '--repo=github.com/ada/demo', `--json=${VIEW_FIELDS}`],
      ['api', 'user', '--jq', '.login'],
      ['api', '--paginate', 'repos/ada/demo/pulls/7/files', '--jq', '.[] | [.filename, .previous_filename] | @json'],
      // The gate's review compared the head with a commit of main.
      ['api', `repos/ada/demo/compare/${'c'.repeat(40)}...main`, '--jq', '.status'],
      ['pr', 'merge', '7', '--repo=github.com/ada/demo', '--auto', '--merge'],
      ['pr', 'view', '7', '--repo=github.com/ada/demo', `--json=${VIEW_FIELDS}`],
    ]);
    const lines = await readLog(d.logFile);
    assert.deepEqual(lines, [
      { at: 1_000, event: 'enabled', repo: 'ada/demo', pr: 7, url: 'https://github.com/ada/demo/pull/7', sha: SHA, task: 't5', gate: [{ review: 'r1', verdict: 'accept', must: 0, should: 2 }], by: 'orchestrator', why: null },
    ]);
    assert.deepEqual(stillEnabled(lines).map((l) => l.pr), [7]);
    assert.match(logText(lines), /^1970-01-01 00:00  enabled  ada\/demo#7 \(t5\) at a{12}; gate r1 accept, 0 MUST, by orchestrator$/);
    assert.deepEqual(d.said, [`auto-merge: turned on for ada/demo#7 at ${SHA} (t5, gate r1 accept)`], 'server.log has it too');
    assert.equal(readFileSync(d.logFile, 'utf8').split('\n').length, 2, 'one line');
  });

  it('brings a pull request behind its base up to date, at once and when run again; one whose head moved meanwhile goes off again', async (t) => {
    // Behind main after the enable: GitHub merges main into it, and the log says so.
    const behind = fakeGh({ views: [view(), view({ mergeStateStatus: 'BEHIND', autoMergeRequest: { enabledAt: 'x' } })] });
    const d1 = deps(t, behind.run);
    const a1 = await enableAutoMerge(INPUT, d1);
    assert.equal(a1.ok, true);
    assert.match(a1.message, /It was behind main: GitHub merged main into it, and the checks run again\.$/);
    // GitHub's update, only of the head read: one that moved meanwhile is not updated.
    assert.deepEqual(behind.calls.at(-1), ['api', '-X', 'PUT', 'repos/ada/demo/pulls/7/update-branch', '-f', `expected_head_sha=${SHA}`]);
    assert.deepEqual((await readLog(d1.logFile)).map((l) => l.event), ['enabled', 'updated']);

    // Run again later, its head now GitHub's merge of main into the commit it was turned on at, behind again: that head
    // is written down, then only the update; no second enable.
    const again = fakeGh({ views: [view({ headRefOid: OTHER, mergeStateStatus: 'BEHIND', autoMergeRequest: { enabledAt: 'x' } })], commit: { parents: [SHA, 'd'.repeat(40)] } });
    const a2 = await enableAutoMerge(INPUT, { ...d1, run: again.run });
    assert.match(a2.message, /^Auto-merge is already on for ada\/demo#7: https:\/\/github\.com\/ada\/demo\/pull\/7\. It was behind main/);
    assert.deepEqual(again.calls.map((a) => a.slice(0, 2)), [['pr', 'view'], ['api', `repos/ada/demo/commits/${OTHER}`], ['api', `repos/ada/demo/compare/${'d'.repeat(40)}...main`], ['api', `repos/ada/demo/compare/${SHA}...${OTHER}`], ['api', `repos/ada/demo/compare/${SHA}...${'d'.repeat(40)}`], ['api', '-X']]);
    assert.deepEqual((await readLog(d1.logFile)).map((l) => [l.event, l.sha]), [['enabled', SHA], ['updated', SHA], ['updated', OTHER], ['updated', OTHER]]);
    // Up to date at the head written down: nothing to do.
    const clean = fakeGh({ views: [view({ headRefOid: OTHER, autoMergeRequest: { enabledAt: 'x' } })] });
    assert.match((await enableAutoMerge(INPUT, { ...d1, run: clean.run })).message, /It is not behind main\.$/);
    assert.deepEqual(clean.calls.map((a) => a[1]), ['view']);
    // A head that is neither, however it got there (a push that was not push-branch's, a merge commit of anything else): off, and refused.
    const other = 'e'.repeat(40);
    const merge = [OTHER, 'd'.repeat(40)];
    const pushes: Array<[string, Commit, string]> = [
      ['a plain commit', { parents: [OTHER] }, 'ahead'],
      ['a merge whose first parent is another commit', { parents: ['f'.repeat(40), 'd'.repeat(40)] }, 'ahead'],
      ['a merge of a commit that is not on main', { parents: merge }, 'diverged'],
      // The shape of GitHub's merge, with content the base did not bring: by content, not by who signed it.
      ['a merge with one more change of its own', { parents: merge, merged: [...BROUGHT, ['src/a.ts', 'modified', 'b9']] }, 'ahead'],
      ['a merge that changed a file the base brought otherwise', { parents: merge, merged: [['shared.txt', 'modified', 'b9']] }, 'ahead'],
      ['a merge that removed a file the base kept', { parents: merge, merged: [['shared.txt', 'removed', 'b1']] }, 'ahead'],
    ];
    for (const [name, commit, compare] of pushes) {
      const pushed = fakeGh({ views: [view({ headRefOid: other, autoMergeRequest: { enabledAt: 'x' } })], commit, compare });
      const d4 = deps(t, pushed.run);
      await appendLog(d4.logFile, { at: 1, event: 'enabled', repo: 'ada/demo', pr: 7, url: 'https://github.com/ada/demo/pull/7', sha: OTHER, task: 't5', gate: null, by: 'orchestrator', why: null });
      const a4 = await enableAutoMerge(INPUT, d4);
      assert.deepEqual(a4, { ok: false, code: 'forbidden', message: `Auto-merge not turned on: its head ${other.slice(0, 12)} is neither the commit Bulbboard turned it on at (${OTHER.slice(0, 12)}) nor GitHub's merge of main into it, so it was turned off: the new commits need a gate.` }, name);
      assert.deepEqual(pushed.calls.at(-1), ['pr', 'merge', '7', '--repo=github.com/ada/demo', '--disable-auto'], name);
      assert.ok(!pushed.calls.some((a) => a[1] === '-X'), `${name}: not updated`);
      assert.deepEqual(stillEnabled(await readLog(d4.logFile)), [], `${name}: the log holds it as off`);
    }

    // Already on, but not by Bulbboard's log (the person's own): the full checks, as for any.
    const theirs = fakeGh({ views: [view({ autoMergeRequest: { enabledAt: 'x' } })] });
    const d3 = deps(t, theirs.run);
    assert.equal((await enableAutoMerge(INPUT, d3)).ok, true);
    assert.equal(enabled(theirs.calls).length, 1);

    // A push landed between the checks and the enable: off again, and refused.
    const moved = fakeGh({ views: [view(), view({ headRefOid: OTHER })] });
    const d2 = deps(t, moved.run);
    const a3 = await enableAutoMerge(INPUT, d2);
    assert.deepEqual(a3, { ok: false, code: 'forbidden', message: `Auto-merge not turned on: its head moved from ${SHA.slice(0, 12)} to ${OTHER.slice(0, 12)} while auto-merge was turned on, so it was turned off again: the new commit needs a gate.` });
    assert.deepEqual(moved.calls.at(-1), ['pr', 'merge', '7', '--repo=github.com/ada/demo', '--disable-auto']);
    assert.deepEqual(stillEnabled(await readLog(d2.logFile)), [], 'the log holds it as off');
  });

  it('refuses with auto-merge left off: the setting off, gh not ready, not open, a draft, a fork, another author, a protected file, a list short of files, no gate of the head, a MUST, gh refusing', async (t) => {
    type Row = [string, Parameters<typeof fakeGh>[0], { on?: boolean; reviews?: ReviewFile[] }, ActionCode, RegExp];
    type ActionCode = 'forbidden' | 'failed';
    const rows: Row[] = [
      ['the setting off', {}, { on: false }, 'forbidden', /^Auto-merge not turned on: Merge pull requests when CI is green is off \(Settings, Sessions Bulbboard starts\)\. The person merges it\.$/],
      ['gh not logged in', { auth: failed('no oauth token found for github.com') }, {}, 'forbidden', /The GitHub CLI \(gh\) is not logged in to github\.com/],
      ['merged', { views: [view({ state: 'MERGED' })] }, {}, 'forbidden', /ada\/demo#7 is merged\.$/],
      ['closed', { views: [view({ state: 'CLOSED' })] }, {}, 'forbidden', /ada\/demo#7 is closed\.$/],
      ['a draft', { views: [view({ isDraft: true })] }, {}, 'forbidden', /ada\/demo#7 is a draft\.$/],
      ['a fork', { views: [view({ isCrossRepository: true, headRepositoryOwner: { login: 'mallory' } })] }, {}, 'forbidden', /comes from a fork \(mallory\), not from a branch of ada\/demo/],
      ['a branch of another owner, not marked as a fork', { views: [view({ headRepositoryOwner: { login: 'mallory' } })] }, {}, 'forbidden', /comes from a fork \(mallory\)/],
      ['an outside contributor', { views: [view({ author: { login: 'mallory' } })] }, {}, 'forbidden', /was opened by mallory, not by ada, the account gh is logged in as/],
      ['a workflow', { files: '["src/a.ts",null]\n[".github/workflows/ci.yml",null]\n' }, {}, 'forbidden', /changes \.github\/workflows\/ci\.yml \(\.github\/\*\*\): a change there is the person's to merge/],
      ['a rename out of scripts/', { files: '["src/a.ts",null]\n["tools/package.ts","scripts/package.ts"]\n' }, {}, 'forbidden', /changes scripts\/package\.ts \(scripts\/\*\*\)/],
      ['package.json', { files: '["package.json",null]\n["src/a.ts",null]\n' }, {}, 'forbidden', /changes package\.json \(package\.json\)/],
      ['a list short of files', { files: '["src/a.ts",null]\n' }, {}, 'forbidden', /GitHub lists 1 of the 2 files ada\/demo#7 changes, so not every file could be checked/],
      ['a list it cannot read', { files: 'src/a.ts\n' }, {}, 'failed', /in a form Bulbboard does not read/],
      ['no gate of the head', {}, { reviews: [review('r0', { head: OTHER })] }, 'forbidden', /no milestone gate review of t5 looked at the pull request's head commit/],
      ['a MUST in the gate', {}, { reviews: [review('r1', { result: { verdict: 'changes-required', must: 1 } })] }, 'forbidden', /review r1 of t5 at a{12} says changes-required with 1 MUST/],
      // A review of the last commits alone (--base on the branch) is no gate of the whole pull request.
      ['a gate that compared with a commit not on main', { compare: 'diverged' }, {}, 'forbidden', /review r1 compared the pull request's head with c{12}, which is not a commit of main, so it did not see the whole pull request/],
      ['GitHub refusing auto-merge', { merge: failed('GraphQL: Auto merge is not allowed for this repository') }, {}, 'failed', /gh pr merge --auto of ada\/demo#7 failed: GraphQL: Auto merge is not allowed for this repository\. If it says auto-merge is not allowed, the repo needs Allow auto-merge/],
    ];
    for (const [name, gh, o, code, why] of rows) {
      const g = fakeGh(gh);
      const d = deps(t, g.run, o);
      const answer = await enableAutoMerge(INPUT, d);
      assert.equal(answer.ok, false, name);
      assert.equal(!answer.ok && answer.code, code, name);
      assert.match(answer.message, why, name);
      const turnedOn = enabled(g.calls).length;
      assert.equal(turnedOn, name === 'GitHub refusing auto-merge' ? 1 : 0, `${name}: auto-merge not asked for`);
      assert.deepEqual(await readLog(d.logFile), [], `${name}: no line in the log`);
    }
  });

  it('turns auto-merge off on every pull request it turned on and not off since; one merged or closed is marked so, one gh cannot turn off stays', async (t) => {
    const file = path.join(scratch(t, 'auto-merge-off'), 'auto-merge.jsonl');
    const line = (pr: number, event: LogLine['event']): LogLine => ({ at: 1, event, repo: 'ada/demo', pr, url: `https://github.com/ada/demo/pull/${pr}`, sha: null, task: 't5', gate: null, by: 'orchestrator', why: null });
    for (const l of [line(1, 'enabled'), line(2, 'enabled'), line(2, 'disabled'), line(3, 'enabled'), line(3, 'updated'), line(4, 'enabled'), line(5, 'enabled')]) await appendLog(file, l);
    writeFileSync(file, `${readFileSync(file, 'utf8')}not json\n`);
    assert.deepEqual(stillEnabled(await readLog(file)).map((l) => l.pr), [1, 3, 4, 5]);
    const calls: string[][] = [];
    // 1 and 3 turn off; 4 is merged already; 5 is open and gh fails.
    const run: Runner = async (_command, args) => {
      calls.push(args);
      const pr = args[2];
      if (args[1] === 'merge') return pr === '1' || pr === '3' ? ok() : failed('GraphQL: something');
      return ok(pr === '4' ? 'MERGED\n' : 'OPEN\n');
    };
    const said: string[] = [];
    const r = await disableAll({ run, logFile: file, say: (m) => said.push(m), now: () => 9 }, 'setting');
    assert.deepEqual(r, { disabled: ['https://github.com/ada/demo/pull/1', 'https://github.com/ada/demo/pull/3', 'https://github.com/ada/demo/pull/4'], failed: ['https://github.com/ada/demo/pull/5'] });
    assert.deepEqual(calls.filter((a) => a[1] === 'merge').map((a) => [a[2], a.at(-1)]), [['1', '--disable-auto'], ['3', '--disable-auto'], ['4', '--disable-auto'], ['5', '--disable-auto']]);
    assert.deepEqual(stillEnabled(await readLog(file)).map((l) => l.pr), [5], 'only the one gh could not turn off');
    const last = (await readLog(file)).filter((l) => l.at === 9);
    assert.deepEqual(last.map((l) => [l.pr, l.by, l.why]), [
      [1, 'setting', 'Merge pull requests when CI is green was turned off'],
      [3, 'setting', 'Merge pull requests when CI is green was turned off'],
      [4, 'setting', 'Merge pull requests when CI is green was turned off; it was merged already'],
    ]);
    assert.equal(disabledWords(r), 'Auto-merge is off again on 3 pull requests. Turning it off failed on https://github.com/ada/demo/pull/5: turn it off there by hand.');
    assert.equal(disabledWords({ disabled: [], failed: [] }), null);
    assert.equal(said.length, 4, 'server.log has each');
  });
});

describe('auto-merge in a running server', () => {
  it('turns auto-merge off at a start with the setting off and when the setting is turned off, and refuses a caller that is not the orchestrator', async (t) => {
    const home = scratch(t, 'auto-merge-server');
    const appDir = path.join(home, '.config', 'bulbboard');
    mkdirSync(appDir, { recursive: true });
    writeFileSync(path.join(appDir, 'settings.json'), JSON.stringify({ adaptToMac: 'off' }));
    const logFile = path.join(appDir, 'auto-merge.jsonl');
    const line = (pr: number): LogLine => ({ at: 1, event: 'enabled', repo: 'ada/demo', pr, url: `https://github.com/ada/demo/pull/${pr}`, sha: SHA, task: 't5', gate: null, by: 'orchestrator', why: null });
    await appendLog(logFile, line(1));
    // A scanned repo whose origin is github.com/ada/demo.
    const repo = path.join(home, 'code', 'demo');
    mkdirSync(repo, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }, stdio: 'ignore' });
    git('init', '-q', '-b', 'main');
    git('remote', 'add', 'origin', 'https://github.com/ada/demo.git');
    const bin = emptySessionList(home);
    // A gh that writes down what it was asked and says yes.
    const asked = path.join(home, 'gh-asked');
    writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\necho "$*" >> ${JSON.stringify(asked)}\n[ "$1" = auth ] && echo gho_made_up\nexit 0\n`);
    chmodSync(path.join(bin, 'gh'), 0o755);
    const token = 'test-token-auto-merge';
    const server = await startBulbboard({ PATH: `${bin}:/usr/bin:/bin`, HOME: home, BULBBOARD_HOME: appDir, BULBBOARD_TOKEN: token, BULBBOARD_ROOTS: path.join(home, 'code'), BULBBOARD_OPERATOR: 'Ada' });
    t.after(() => server.stop());
    const origin = `http://127.0.0.1:${server.port}`;
    const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
    const post = async (name: string, body: Record<string, unknown>, page: boolean) => {
      const res = await fetch(`${origin}/api/actions/${name}`, { method: 'POST', headers: page ? { ...headers, origin } : headers, body: JSON.stringify(body) });
      return { status: res.status, ...((await res.json()) as { ok: boolean; message: string }) };
    };
    const off = async (pr: number) => (await readLog(logFile)).some((l) => l.pr === pr && l.event === 'disabled');
    const asks = () => readFileSync(asked, 'utf8');

    // The start, with the setting off: #1 goes off (the server is up once it answers, the disable may still run).
    for (const deadline = Date.now() + 30_000; !(await off(1)); ) {
      assert.ok(Date.now() < deadline, 'turned off at the start');
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.match(asks(), /^pr merge 1 --repo=github\.com\/ada\/demo --disable-auto$/m);
    assert.equal((await readLog(logFile)).at(-1)!.by, 'start');

    // Turned on, then off on the page: #2, on since, goes off, and Settings says so.
    assert.equal((await post('settings.update', { autoMerge: 'on' }, true)).message, 'Saved.');
    await appendLog(logFile, line(2));
    const saved = await post('settings.update', { autoMerge: 'off' }, true);
    assert.equal(saved.message, 'Saved. Auto-merge is off again on 1 pull request.');
    assert.match(asks(), /^pr merge 2 --repo=github\.com\/ada\/demo --disable-auto$/m);
    assert.deepEqual(stillEnabled(await readLog(logFile)), []);
    assert.notEqual(JSON.parse(readFileSync(path.join(appDir, 'settings.json'), 'utf8')).autoMerge, 'on', 'the stored file: off, the default, is not written');

    // A command outside every session (what a worker that drops its session id looks like) is not the orchestrator.
    const cli = await post('automerge.enable', { repo: 'demo', pr: '7', task: 't5' }, false);
    assert.deepEqual([cli.status, cli.ok, cli.message], [403, false, 'Only the orchestrator turns auto-merge on, and only with this command; Ada merges otherwise.']);
    assert.doesNotMatch(asks(), /--auto/, 'nothing turned on');

    // The person on the page, through the repo's origin: an unknown task, a pull request of another repo, the setting off.
    const page = (body: Record<string, unknown>) => post('automerge.enable', body, true);
    let unknown = await page({ repo: 'demo', pr: '7', task: 't99' });
    for (const deadline = Date.now() + 30_000; unknown.message === 'No scanned repo called demo.'; unknown = await page({ repo: 'demo', pr: '7', task: 't99' })) {
      assert.ok(Date.now() < deadline, 'the repo is scanned');
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.deepEqual([unknown.status, unknown.message], [404, 'No task t99 on the board.']);
    const task = /^Added (t\d+):/.exec((await post('tasks.add', { title: 'Ship it' }, true)).message)![1]!;
    const elsewhere = await page({ repo: 'demo', pr: 'https://github.com/mallory/demo/pull/7', task });
    assert.deepEqual([elsewhere.status, elsewhere.message], [400, 'https://github.com/mallory/demo/pull/7 is a pull request of github.com/mallory/demo, not of github.com/ada/demo.']);
    const settingOff = await page({ repo: 'demo', pr: '#7', task });
    assert.deepEqual([settingOff.status, settingOff.message], [403, 'Auto-merge not turned on: Merge pull requests when CI is green is off (Settings, Sessions Bulbboard starts). The person merges it.']);
    assert.doesNotMatch(asks(), /--auto/, 'nothing turned on');
    // The log, for anyone who asks.
    assert.match((await post('automerge.list', {}, false)).message, /disabled ada\/demo#2 \(t5\), by setting: Merge pull requests when CI is green was turned off/);
  });
});
