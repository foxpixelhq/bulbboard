// What Agent notes decides (public/notes.js): which findings, guardrails and reviews show under which repo, what a view
// of every repo keeps back (a security finding is only counted there), and how a guardrail says where it came from.
// Run in Node: the rules touch no DOM.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error: plain JavaScript served to the page, without types.
import { filterItems, findingsIn, guardrailProvenance, guardrailsIn, recurrenceNote, repoOf, reviewRepo } from '../public/notes.js';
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
