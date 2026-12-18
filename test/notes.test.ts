// What Agent notes decides (public/notes.js): which findings, guardrails and reviews show under which repo, what a view
// of every repo keeps back (a security finding is only counted there), and how a guardrail says where it came from.
// Run in Node: the rules touch no DOM.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error: plain JavaScript served to the page, without types.
import { GROUP_NEWEST, GROUP_OVER, filterItems, findingsIn, groupRows, guardrailProvenance, guardrailsIn, markableReviews, openMust, recurrenceNote, repoOf, reviewRepo, selectState, tabOfKey, waitingFor, waitingLede } from '../public/notes.js';
// @ts-expect-error: plain JavaScript served to the page, without types.
import { REPO_ALL as SCOPE_ALL, REPO_NONE as SCOPE_NONE } from '../public/board.js';

interface Repo {
  name: string;
  path: string;
}
const repos: Repo[] = [
  { name: 'alpha', path: '/home/ada/alpha' },
  { name: 'beta', path: '/home/ada/beta' },
];
const finding = (file: string, type: string, repo: string | null) => ({ file, type, repo, status: 'new' });
const guardrail = (id: string, repo: string | null, extra: Record<string, unknown> = {}) => ({ id, repo, promoted: false, approved: true, retiredAt: null, ...extra });

// What the state carries: the open findings of a type that may be listed, and how many security ones are open per repo.
const findings = [finding('a-bug', 'bug', 'alpha'), finding('b-ux', 'ux', 'beta'), finding('n-debt', 'tech-debt', null)];
const kept = [
  { repo: 'alpha', count: 1 },
  { repo: null, count: 1 },
  { repo: 'unscanned', count: 1 },
];
const files = (list: Array<{ file: string }>) => list.map((f) => f.file);

describe('the repo a note is in', () => {
  it('reads a name or a path, and keeps a name no scanned repo has as its own repo', () => {
    const cases: Array<[string | null | undefined, Repo | null]> = [
      ['alpha', repos[0]!],
      ['/home/ada/beta', repos[1]!],
      ['unscanned', { name: 'unscanned', path: 'unscanned' }],
      [null, null],
      ['', null],
      [undefined, null],
    ];
    for (const [ref, want] of cases) assert.deepEqual(repoOf(ref, repos), want, String(ref));
  });

  it('is read from a review by its target: a branch or a subject names one, a folder none', () => {
    assert.deepEqual(reviewRepo({ target: { kind: 'ref', repo: '/home/ada/alpha' } }, repos), repos[0]);
    assert.deepEqual(reviewRepo({ target: { kind: 'subject', repo: 'beta' } }, repos), repos[1]);
    assert.equal(reviewRepo({ target: { kind: 'subject', repo: null } }, repos), null);
    assert.equal(reviewRepo({ target: { kind: 'path', repo: '/home/ada/alpha' } as never }, repos), null);
    assert.equal(reviewRepo({}, repos), null);
  });
});

describe('the findings a view lists', () => {
  it('lists every finding the state carries in the view of every repo, and says how many security ones it keeps back', () => {
    const got = findingsIn(findings, kept, repos, SCOPE_ALL);
    assert.deepEqual(files(got.listed), ['a-bug', 'b-ux', 'n-debt']);
    assert.equal(got.kept, 3);
  });

  it('lists a repo’s own findings and counts nothing back: under one repo the security ones are read whole', () => {
    const cases: Array<[string, string[]]> = [
      [repos[0]!.path, ['a-bug']],
      [repos[1]!.path, ['b-ux']],
      [SCOPE_NONE, ['n-debt']],
      ['/no/such/repo', []],
    ];
    for (const [shown, want] of cases) {
      const got = findingsIn(findings, kept, repos, shown);
      assert.deepEqual(files(got.listed), want, shown);
      assert.equal(got.kept, 0, shown);
    }
  });
});

describe('the guardrails a view lists', () => {
  const list = [guardrail('g1', null), guardrail('a1', 'alpha'), guardrail('b1', 'beta'), guardrail('p1', 'beta', { promoted: true })];
  const ids = (l: Array<{ id: string }>) => l.map((g) => g.id);

  it('has a global guardrail in every view, a promoted one included, and a repo’s own under that repo', () => {
    const cases: Array<[string, string[], string[]]> = [
      [SCOPE_ALL, ['g1', 'p1'], ['a1', 'b1']],
      [repos[0]!.path, ['g1', 'p1'], ['a1']],
      [repos[1]!.path, ['g1', 'p1'], ['b1']],
      [SCOPE_NONE, ['g1', 'p1'], []],
    ];
    for (const [shown, global, own] of cases) {
      const got = guardrailsIn(list, repos, shown);
      assert.deepEqual([ids(got.global), ids(got.own)], [global, own], shown);
    }
  });
});

describe('the repos the filter offers', () => {
  it('has one item per note, a repo with only a security finding open among them, and a global guardrail is in no repo, so it does not offer No repo', () => {
    const items = filterItems({
      findings: [finding('a', 'bug', 'alpha')],
      kept: [{ repo: 'beta', count: 2 }],
      guardrails: [guardrail('g', null), guardrail('p', 'beta', { promoted: true }), guardrail('a', 'alpha')],
      reviews: [{ target: { kind: 'path' } }],
      repos,
    });
    assert.deepEqual((items as Array<{ repo: Repo | null }>).map((i) => i.repo?.name ?? null), ['alpha', 'beta', 'alpha', null]);
  });
});

describe('a guardrail’s provenance and recurrence', () => {
  it('says who wrote it and when, and who made it global', () => {
    const cases: Array<[Parameters<typeof guardrailProvenance>[0], string]> = [
      [{ by: 'orchestrator', promoted: false, repo: 'alpha' }, 'Written by orchestrator, 3 days ago'],
      [{ by: null, promoted: false, repo: null }, 'Written by a session, 3 days ago'],
      [{ by: 'ada', promoted: true, promotedBy: 'orchestrator', repo: 'alpha' }, 'Written by ada, 3 days ago; made global by orchestrator'],
      [{ by: 'ada', promoted: true, promotedBy: null, repo: 'alpha' }, 'Written by ada, 3 days ago; made global by a session'],
    ];
    for (const [g, want] of cases) assert.equal(guardrailProvenance(g, '3 days ago'), want);
  });

  it('counts how often it came back, and says when it did not', () => {
    assert.equal(recurrenceNote(0), 'Has not come back');
    assert.equal(recurrenceNote(1), 'Came back 1 time');
    assert.equal(recurrenceNote(4), 'Came back 4 times');
  });
});

// What waits for the person, the tabs and the bulk rows: the rules the view draws from, one table of cases each.
const review = (id: string, extra: Record<string, unknown> = {}) => ({ id, kind: 'review', status: 'done', seenAt: null, result: { must: 0 }, ...extra });

describe('what waits for the person, and what Mark N as read marks', () => {
  it('counts a guardrail to approve and a finished, unread review with a MUST, and nothing else', () => {
    const reviews = [
      review('must', { result: { must: 2 } }),
      review('clean'),
      review('read-must', { result: { must: 1 }, seenAt: 5 }),
      review('running-must', { status: 'running', result: { must: 1 } }),
      review('analysis-must', { kind: 'analysis', result: { must: 3 } }),
      review('failed', { status: 'failed', result: null }),
    ];
    const guardrails = [guardrail('wait', null, { approved: false }), guardrail('auto', 'alpha', { approved: false, autoActive: true }), guardrail('dropped', null, { approved: false, retiredAt: 1 }), guardrail('in-force', null)];
    const waiting = waitingFor(guardrails, reviews);
    assert.deepEqual([waiting.guardrails.map((g: { id: string }) => g.id), waiting.reviews.map((r: { id: string }) => r.id), waiting.total], [['wait'], ['must'], 2]);
    assert.equal(waitingLede(waiting), '2 wait for you: 1 guardrail to approve, 1 review with an open MUST.');
    assert.equal(waitingLede(waitingFor([guardrail('a', null, { approved: false }), guardrail('b', null, { approved: false })], [])), '2 wait for you: 2 guardrails to approve.');
    assert.equal(waitingLede(waitingFor([], [review('m', { result: { must: 1 } })])), '1 waits for you: 1 review with an open MUST.');
    assert.equal(waitingLede(waitingFor([guardrail('ok', null)], [review('ok')])), null, 'nothing waits: no lede');
  });

  it('marks every finished, unread review except those with an open MUST, and an analysis never has one', () => {
    const list = [review('must', { result: { must: 1 } }), review('clean'), review('failed', { status: 'failed', result: null }), review('stopped', { status: 'stopped', result: null }), review('read', { seenAt: 5 }), review('running', { status: 'running' }), review('queued', { status: 'queued' }), review('analysis', { kind: 'analysis', result: { must: 2 } })];
    assert.deepEqual(markableReviews(list).map((r: { id: string }) => r.id), ['clean', 'failed', 'stopped', 'analysis']);
    assert.equal(openMust(list[7]), false);
    assert.equal(openMust(list[0]), true);
  });
});

describe('the tabs, the rows of a group and Select all', () => {
  it('finds the tab of a note by its key, an analysis in its own', () => {
    const reviews = [{ id: 'r1', kind: 'review' }, { id: 'a1', kind: 'analysis' }, { id: 'l1', kind: 'legal' }];
    for (const [key, tab] of [['finding:x.json', 'findings'], ['guardrail:abc', 'guardrails'], ['guardrail:new', 'guardrails'], ['review:r1', 'reviews'], ['review:a1', 'analyses'], ['review:l1', 'analyses'], ['review:new', 'reviews']] as const) assert.equal(tabOfKey(key, reviews), tab, key);
  });

  it('shows a group whole up to twelve rows, then its newest eight and the row that is open', () => {
    const rows = Array.from({ length: 20 }, (_, i) => ({ key: `r${i}` }));
    assert.equal(GROUP_OVER, 12);
    assert.equal(groupRows(rows.slice(0, 12), false).length, 12);
    assert.deepEqual(groupRows(rows, false).map((r: { key: string }) => r.key), rows.slice(0, GROUP_NEWEST).map((r) => r.key));
    assert.deepEqual(groupRows(rows, false, (r: { key: string }) => r.key === 'r15').map((r: { key: string }) => r.key), [...rows.slice(0, GROUP_NEWEST).map((r) => r.key), 'r15']);
    assert.equal(groupRows(rows, true).length, 20, 'Show all');
  });

  it('is none with nothing chosen, some while some are, all with every row', () => {
    for (const [chosen, total, state] of [[0, 3, 'none'], [1, 3, 'some'], [2, 3, 'some'], [3, 3, 'all'], [0, 0, 'none']] as const) assert.equal(selectState(chosen, total), state, `${chosen} of ${total}`);
  });
});
