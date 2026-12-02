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

/**
 * A review of the board's task `task` at commit `head` of /code/demo, with a result (null: not finished); by default the
 * milestone gate the orchestrator starts: the one task-check seat, no focus.
 */
function review(id: string, o: { task?: string; head?: string; repo?: string; kind?: 'review' | 'analysis'; result?: Partial<ReviewResult> | null; startedBy?: string | null; focus?: string[]; seats?: string[] } = {}): ReviewFile {
  const result: ReviewResult | null =
    o.result === null ? null : { verdict: 'accept', summary: '', must: 0, should: 1, consider: 0, findings: [], earlier: [], challenges: [], recommendation: '', options: [], dissent: '', confidence: '', ...o.result };
  return {
    record: {
      id,
      title: id,
      createdAt: 1,
      target: { kind: 'ref', repo: o.repo ?? REPO_PATH, mode: 'branch', label: 'work', base: 'c'.repeat(40), head: o.head ?? SHA, baseLabel: 'origin/main', files: 2 },
      seats: (o.seats ?? ['spec-conformance']).map((role) => ({ role, name: role, model: 'opus' })),
      focus: o.focus ?? [],
      task: o.task ?? 't5',
      kind: o.kind ?? 'review',
      ...(o.startedBy === null ? {} : { startedBy: o.startedBy ?? 'orchestrator' }),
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

/** A file of a git tree as GitHub's git/trees lists it: [path, mode, type, object]. */
type Entry = [string, string, string, string];
const blob = (file: string, object: string, mode = '100644'): Entry => [file, mode, 'blob', object];
const FORK = '9'.repeat(40);
const BASE = 'd'.repeat(40);
/** The trees of a pull request's update: where it forked from main, its head, main now, and GitHub's clean merge of main into the head. */
const TREES: Record<string, Entry[]> = {
  [FORK]: [['src', '040000', 'tree', 't0'], blob('src/a.ts', 'a0'), blob('shared.txt', 's0')],
  [SHA]: [['src', '040000', 'tree', 't1'], blob('src/a.ts', 'aP'), blob('shared.txt', 's0')],
  [BASE]: [['src', '040000', 'tree', 't2'], blob('src/a.ts', 'a0'), blob('shared.txt', 's1'), blob('new.txt', 'n1')],
  [OTHER]: [['src', '040000', 'tree', 't3'], blob('src/a.ts', 'aP'), blob('shared.txt', 's1'), blob('new.txt', 'n1')],
};
/** A tree's id for a commit: made-up 40 hex characters of its own. */
const treeOf = (commit: string) => `0${commit.slice(1)}`;

/**
 * gh stood in for: `views` answers gh pr view in turn (the last one again after that), `files` the file list's lines,
 * `compare` GitHub's compare status of a commit against the base (ahead: the commit is on the base), `parents` those of
 * the head commit, `merged` its tree (by default GitHub's clean merge of main), `truncated` a tree GitHub cut short.
 */
function fakeGh(o: { views?: string[]; files?: string; login?: string; merge?: RunResult; update?: RunResult; auth?: RunResult; compare?: string; parents?: string[]; merged?: Entry[]; truncated?: boolean; rules?: RunResult; protection?: RunResult; disable?: RunResult } = {}) {
  const calls: string[][] = [];
  const views = [...(o.views ?? [view()])];
  const trees: Record<string, Entry[]> = { ...TREES, ...(o.merged ? { [OTHER]: o.merged } : {}) };
  const run: Runner = async (command, args) => {
    assert.equal(command, 'gh');
    if (args[0] === 'auth') return o.auth ?? ok('gho_made_up\n');
    calls.push(args);
    const route = args[1] ?? '';
    if (args[0] === 'pr' && args[1] === 'view') return ok(views.length > 1 ? views.shift()! : views[0]!);
    if (args[0] === 'api' && route === 'user') return ok(`${o.login ?? 'ada'}\n`);
    if (args[0] === 'api' && route === '-X') return o.update ?? ok('{"message":"Updating pull request branch."}\n');
    // The base branch's required checks: one in its rulesets by default, none in its branch protection.
    if (args[0] === 'api' && route.includes('/rules/branches/')) return o.rules ?? ok('1\n');
    if (args[0] === 'api' && route.includes('/branches/')) return o.protection ?? ok('0\n');
    if (args[0] === 'api' && route.includes('/compare/') && args.at(-1) === '.status') return ok(`${o.compare ?? 'ahead'}\n`);
    if (args[0] === 'api' && route.includes('/compare/') && args.at(-1) === '.merge_base_commit.sha') return ok(`${FORK}\n`);
    if (args[0] === 'api' && route.includes('/commits/') && args.at(-1) === '.commit.tree.sha') return ok(`${treeOf(route.slice(route.lastIndexOf('/') + 1))}\n`);
    if (args[0] === 'api' && route.includes('/commits/')) return ok(`${JSON.stringify(o.parents ?? [])}\n`);
    if (args[0] === 'api' && route.includes('/git/trees/')) {
      const commit = Object.keys(trees).find((c) => route.endsWith(`/git/trees/${treeOf(c)}?recursive=1`));
      return ok(`${JSON.stringify({ truncated: o.truncated ?? false, tree: commit ? trees[commit] : [] })}\n`);
    }
    if (args[0] === 'api') return ok(o.files ?? '["src/a.ts",null]\n["docs/b.md",null]\n');
    if (args[0] === 'pr' && args[1] === 'merge' && args.includes('--auto')) return o.merge ?? ok('');
    if (args[0] === 'pr' && args[1] === 'merge') return o.disable ?? ok('');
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
      // Who started it and its shape: the orchestrator's or the page's, unfocused, the task check or a council with a security seat.
      ['the page’s', [review('r1', { startedBy: 'page' })], ['r1']],
      ['a council with a security seat', [review('r1', { seats: ['security-engineer', 'infra-engineer'] })], ['r1']],
      ['a session’s is no gate', [review('r1', { startedBy: 'session' })], /Review r1 is no gate: it was started by a session, not by the orchestrator\./],
      ['nor one from outside every session', [review('r1', { startedBy: 'cli' })], /it was started by a command outside every session/],
      ['nor one whose starter was not kept', [review('r1', { startedBy: null })], /Bulbboard did not keep who started it/],
      ['nor a focused one', [review('r1', { focus: ['the docs only'] })], /it was given focus areas \(the docs only\)/],
      ['nor a council without a security seat', [review('r1', { seats: ['design-principal', 'staff-engineer'] })], /its seats \(design-principal, staff-engineer\) are neither the one task check nor a council with a security seat/],
      ['a session’s beside the gate is left out', [review('r1'), review('r2', { startedBy: 'session' })], ['r1']],
      ['a MUST stops it from any review at the head', [review('r1'), review('r2', { startedBy: 'session', result: { verdict: 'changes-required', must: 1 } })], /review r2 of t5 at a{12} says changes-required with 1 MUST/],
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
      // main requires a status check: its rulesets, then its branch protection.
      ['api', 'repos/ada/demo/rules/branches/main', '--jq', '[.[] | select(.type == "required_status_checks") | .parameters.required_status_checks | length] | add // 0'],
      ['api', 'repos/ada/demo/branches/main', '--jq', '[(.protection.required_status_checks.contexts // [])[], (.protection.required_status_checks.checks // [])[]] | length'],
      // Bound to the head the gate saw: GitHub merges that commit only.
      ['pr', 'merge', '7', '--repo=github.com/ada/demo', '--auto', '--merge', `--match-head-commit=${SHA}`],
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

    // GitHub merged it at once (nothing left to wait for): said with the commit it merged, which must be the gate's; no claim about checks.
    for (const [name, mergedAt, want] of [
      ['at the gate’s commit', SHA, { ok: true, message: `ada/demo#7 was merged at once at ${SHA.slice(0, 12)}, the commit its gate saw: GitHub had nothing left to wait for. https://github.com/ada/demo/pull/7` }],
      ['at another commit', OTHER, { ok: false, code: 'failed', message: `ada/demo#7 was merged at once at ${OTHER.slice(0, 12)}, not at ${SHA.slice(0, 12)}, the commit its gate saw: look at what merged. https://github.com/ada/demo/pull/7` }],
    ] as const) {
      const at = fakeGh({ views: [view(), view({ state: 'MERGED', headRefOid: mergedAt })] });
      const dm = deps(t, at.run);
      assert.deepEqual(await enableAutoMerge(INPUT, dm), want, name);
      assert.deepEqual((await readLog(dm.logFile)).map((l) => [l.event, l.sha, l.why]), [['enabled', SHA, null], ['disabled', mergedAt, 'it was merged']], `${name}: off in the log, nothing left to turn off`);
    }
  });

  it('brings a pull request behind its base up to date, at once and when run again; one whose head moved meanwhile goes off again', async (t) => {
    // Behind main after the enable: GitHub merges main into it, and the log says so.
    const behind = fakeGh({ views: [view(), view({ mergeStateStatus: 'BEHIND', autoMergeRequest: { enabledAt: 'x' } })] });
    const d1 = deps(t, behind.run);
    const a1 = await enableAutoMerge(INPUT, d1);
    assert.equal(a1.ok, true);
    assert.match(a1.message, /It was behind main: GitHub merges main into it, a new head\. Run the command again once that head is there, so auto-merge binds to it\.$/);
    // GitHub's update, only of the head read: one that moved meanwhile is not updated.
    assert.deepEqual(behind.calls.at(-1), ['api', '-X', 'PUT', 'repos/ada/demo/pulls/7/update-branch', '-f', `expected_head_sha=${SHA}`]);
    assert.deepEqual((await readLog(d1.logFile)).map((l) => l.event), ['enabled', 'updated']);

    // Run again later, its head now GitHub's merge of main into the commit it was turned on at, behind again: auto-merge is
    // bound anew to that head (off, then on with it), written down, then only the update; no gate asked again.
    const again = fakeGh({ views: [view({ headRefOid: OTHER, mergeStateStatus: 'BEHIND', autoMergeRequest: { enabledAt: 'x' } })], parents: [SHA, BASE] });
    const a2 = await enableAutoMerge(INPUT, { ...d1, run: again.run });
    assert.match(a2.message, /^Auto-merge is already on for ada\/demo#7: https:\/\/github\.com\/ada\/demo\/pull\/7\. It was behind main/);
    // Its parents, main's commit on main, where the two forked, and the whole tree of each of the four commits.
    const trees = [OTHER, SHA, BASE, FORK].flatMap((c) => [['api', `repos/ada/demo/commits/${c}`], ['api', `repos/ada/demo/git/trees/${treeOf(c)}?recursive=1`]]);
    assert.deepEqual(again.calls.map((a) => a.slice(0, 2)), [['pr', 'view'], ['api', `repos/ada/demo/commits/${OTHER}`], ['api', `repos/ada/demo/compare/${BASE}...main`], ['api', `repos/ada/demo/compare/${SHA}...${BASE}`], ...trees, ['pr', 'merge'], ['pr', 'merge'], ['api', '-X']]);
    assert.deepEqual(again.calls.filter((a) => a[1] === 'merge').map((a) => a.slice(3)), [['--repo=github.com/ada/demo', '--disable-auto'], ['--repo=github.com/ada/demo', '--auto', '--merge', `--match-head-commit=${OTHER}`]]);
    assert.deepEqual((await readLog(d1.logFile)).map((l) => [l.event, l.sha]), [['enabled', SHA], ['updated', SHA], ['updated', OTHER], ['updated', OTHER]]);
    // Bound anew fails: it stays off, the safe side, and the log says so.
    const unbound = fakeGh({ views: [view({ headRefOid: OTHER, autoMergeRequest: { enabledAt: 'x' } })], parents: [SHA, BASE], merge: failed('GraphQL: head moved') });
    const d5 = deps(t, unbound.run);
    await appendLog(d5.logFile, { at: 1, event: 'enabled', repo: 'ada/demo', pr: 7, url: 'https://github.com/ada/demo/pull/7', sha: SHA, task: 't5', gate: null, by: 'orchestrator', why: null });
    const a5 = await enableAutoMerge(INPUT, d5);
    assert.deepEqual(a5, { ok: false, code: 'failed', message: `ada/demo#7: binding auto-merge to GitHub's merge of main (${OTHER.slice(0, 12)}) failed: GraphQL: head moved. Auto-merge is off; run the command again.` });
    assert.deepEqual(stillEnabled(await readLog(d5.logFile)), [], 'the log holds it as off');
    // Up to date at the head written down: nothing to do.
    const clean = fakeGh({ views: [view({ headRefOid: OTHER, autoMergeRequest: { enabledAt: 'x' } })] });
    assert.match((await enableAutoMerge(INPUT, { ...d1, run: clean.run })).message, /It is not behind main\.$/);
    assert.deepEqual(clean.calls.map((a) => a[1]), ['view']);
    // A head that is neither, however it got there (a push that was not push-branch's, a merge commit of anything else): off, and refused.
    // The log says it was turned on at SHA; the head is OTHER, by default GitHub's clean merge of main (BASE) into SHA.
    const clean3 = TREES[OTHER]!;
    const without = (file: string) => clean3.filter((e) => e[0] !== file);
    type Push = [string, Parameters<typeof fakeGh>[0]];
    const pushes: Push[] = [
      ['a plain commit', { parents: [SHA] }],
      ['a merge whose first parent is another commit', { parents: ['f'.repeat(40), BASE] }],
      ['a merge of a commit that is not on main', { parents: [SHA, BASE], compare: 'diverged' }],
      // The shape of GitHub's merge, with content a clean merge would not have: judged by the whole trees, not by who signed it.
      ['a merge with one more file of its own', { parents: [SHA, BASE], merged: [...clean3, blob('extra.ts', 'x1')] }],
      ['a merge that changed a file neither side has so', { parents: [SHA, BASE], merged: [...without('shared.txt'), blob('shared.txt', 's9')] }],
      ['a merge that kept the head’s copy of a file main changed (a revert of main)', { parents: [SHA, BASE], merged: [...without('shared.txt'), blob('shared.txt', 's0')] }],
      ['a merge that removed a file main kept', { parents: [SHA, BASE], merged: without('shared.txt') }],
      ['a merge that renamed a file away', { parents: [SHA, BASE], merged: [...without('src/a.ts'), blob('src/b.ts', 'aP')] }],
      ['a merge that made a file executable', { parents: [SHA, BASE], merged: [...without('src/a.ts'), blob('src/a.ts', 'aP', '100755')] }],
      ['a tree GitHub cut short', { parents: [SHA, BASE], truncated: true }],
    ];
    for (const [name, fake] of pushes) {
      const pushed = fakeGh({ views: [view({ headRefOid: OTHER, autoMergeRequest: { enabledAt: 'x' } })], ...fake });
      const d4 = deps(t, pushed.run);
      await appendLog(d4.logFile, { at: 1, event: 'enabled', repo: 'ada/demo', pr: 7, url: 'https://github.com/ada/demo/pull/7', sha: SHA, task: 't5', gate: null, by: 'orchestrator', why: null });
      const a4 = await enableAutoMerge(INPUT, d4);
      assert.deepEqual(a4, { ok: false, code: 'forbidden', message: `Auto-merge not turned on: its head ${OTHER.slice(0, 12)} is neither the commit Bulbboard turned it on at (${SHA.slice(0, 12)}) nor GitHub's merge of main into it, so it was turned off: the new commits need a gate.` }, name);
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
      ['a gate a session started', {}, { reviews: [review('r1', { startedBy: 'session' })] }, 'forbidden', /Review r1 is no gate: it was started by a session/],
      // "When CI is green" needs a required check: without one GitHub merges at once.
      ['main requires no status check', { rules: ok('0\n'), protection: failed('HTTP 404: Branch not protected') }, {}, 'forbidden', /main of ada\/demo requires no status check, so GitHub would merge it without CI/],
      ['main’s rules cannot be read', { rules: failed('HTTP 403'), protection: failed('HTTP 403') }, {}, 'failed', /^GitHub's rules of main could not be read, so it is not known that main requires a status check\.$/],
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
    // A required check in the branch protection alone counts too.
    const protectedOnly = fakeGh({ rules: ok('0\n'), protection: ok('2\n') });
    assert.equal((await enableAutoMerge(INPUT, deps(t, protectedOnly.run))).ok, true);
    // Merged or closed, one Bulbboard turned it on for is marked off in the log, so turning the setting off skips it.
    for (const state of ['MERGED', 'CLOSED']) {
      const g = fakeGh({ views: [view({ state })] });
      const d = deps(t, g.run);
      await appendLog(d.logFile, { at: 1, event: 'enabled', repo: 'ada/demo', pr: 7, url: 'https://github.com/ada/demo/pull/7', sha: SHA, task: 't5', gate: null, by: 'orchestrator', why: null });
      assert.equal((await enableAutoMerge(INPUT, d)).ok, false, state);
      assert.deepEqual((await readLog(d.logFile)).map((l) => [l.event, l.why]), [['enabled', null], ['disabled', `it was ${state.toLowerCase()}`]], state);
      assert.deepEqual(g.calls.map((a) => a[1]), ['view'], `${state}: nothing asked of GitHub`);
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

    // Turned on, then off on the page: #2, on since, goes off in the background (the save never waits on GitHub), and
    // Settings says it is under way; server.log says how it went.
    assert.equal((await post('settings.update', { autoMerge: 'on' }, true)).message, 'Saved.');
    await appendLog(logFile, line(2));
    const saved = await post('settings.update', { autoMerge: 'off' }, true);
    assert.equal(saved.message, 'Saved. Auto-merge is being turned off on 1 pull request; server.log says how it went.');
    // The start said the same of #1: this is the second time.
    const outcomes = () => server.output().split('Auto-merge is off again on 1 pull request.').length - 1;
    for (const deadline = Date.now() + 30_000; outcomes() < 2; ) {
      assert.ok(Date.now() < deadline, `server.log has the outcome: ${server.output().slice(-400)}`);
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.match(asks(), /^pr merge 2 --repo=github\.com\/ada\/demo --disable-auto$/m);
    assert.deepEqual(stillEnabled(await readLog(logFile)), []);
    // Nothing left on: nothing to say.
    assert.equal((await post('settings.update', { autoMerge: 'on' }, true)).message, 'Saved.');
    assert.equal((await post('settings.update', { autoMerge: 'off' }, true)).message, 'Saved.');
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
