// A follow-up round after fixes (docs/review.md, "A follow-up round"): `--after <review id>`, the stable
// finding ids in result.json, the earlier round given to the coordinator only, and its marking rules.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { instructions, references } from '../src/orchestrator.ts';
import { type ReviewDefaults, type ReviewRequest, findingId, parseResult, prepareReview, reviewRequest } from '../src/review.ts';
import { type Catalog, loadCatalog } from '../src/reviewers.ts';
import { run } from '../src/run.ts';
import { scratch } from './helpers.ts';

const BUILT_IN = fileURLToPath(new URL('../reviewers', import.meta.url));
const DEFAULTS: ReviewDefaults = { seats: 1, preset: 'auto', depth: 'medium', model: 'sonnet', mergeModel: '', context: 'none', lang: 'en' };
const scratchOf = (name: string) => scratch(null, `review-after-${name}`);
const git = (dir: string, ...args: string[]) =>
  execFileSync('git', ['-C', dir, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();

function request(extra: Partial<ReviewRequest> = {}): ReviewRequest {
  return {
    target: { kind: 'path', path: '/x' },
    roles: null,
    preset: null,
    seats: null,
    depth: 'medium',
    model: 'sonnet',
    mergeModel: null,
    context: 'none',
    lang: 'en',
    focus: [],
    task: null,
    spec: null,
    after: null,
    backend: 'session',
    ...extra,
  };
}

describe('the --after option', () => {
  it('reads a review id, and refuses anything that is not one', () => {
    const parsed = reviewRequest({ repo: '/r', ref: 'feature', after: '2026-11-13-feature' }, DEFAULTS);
    assert.ok('request' in parsed, JSON.stringify(parsed));
    assert.equal(parsed.request.after, '2026-11-13-feature');
    const plain = reviewRequest({ repo: '/r' }, DEFAULTS);
    assert.ok('request' in plain);
    assert.equal(plain.request.after, null, 'no follow-up unless asked for');
    for (const bad of ['feature', '../2026-11-13-x', '2026-11-13-X', '2026-11-13-a/b']) {
      const refused = reviewRequest({ repo: '/r', after: bad }, DEFAULTS);
      assert.ok('error' in refused && /review id looks like 2026-11-13-feature/.test(refused.error), bad);
    }
  });
});

describe('finding ids in result.json', () => {
  const written = {
    verdict: 'changes-required',
    summary: 'Two problems.',
    must: 1,
    should: 1,
    consider: 0,
    findings: [
      { section: 'MUST', n: 1, title: 'The token is logged in plain text', where: 'src/auth.ts:42' },
      { section: 'should', n: 1, title: 'No test for the expired token' },
      { section: 'NOPE', n: 1, title: 'not a section' },
      { section: 'MUST', n: 2 },
      'not an object',
    ],
  };

  it('gives each finding an id from its section, number and a short hash of its text, the same on every read', () => {
    const first = parseResult(JSON.stringify(written));
    const again = parseResult(JSON.stringify(written));
    assert.ok(typeof first !== 'string' && typeof again !== 'string');
    assert.deepEqual(
      first.findings.map((f) => [f.id, f.section, f.n, f.title, f.where]),
      [
        [findingId('MUST', 1, 'The token is logged in plain text'), 'MUST', 1, 'The token is logged in plain text', 'src/auth.ts:42'],
        [findingId('SHOULD', 1, 'No test for the expired token'), 'SHOULD', 1, 'No test for the expired token', ''],
      ],
      'entries without a known section or a title are left out',
    );
    assert.deepEqual(first.findings, again.findings, 'stable across reads');
    assert.match(first.findings[0]!.id, /^must-1-[0-9a-f]{6}$/);
  });

  it('hashes the text alone: case and spacing do not change an id, other words do', () => {
    assert.equal(findingId('MUST', 1, 'The token is  logged'), findingId('MUST', 1, ' the TOKEN is logged '));
    assert.notEqual(findingId('MUST', 1, 'The token is logged'), findingId('MUST', 1, 'The key is logged'));
    assert.notEqual(findingId('MUST', 1, 'x'), findingId('SHOULD', 1, 'x'));
    assert.notEqual(findingId('MUST', 1, 'x'), findingId('MUST', 2, 'x'));
  });

  it('still reads a result.json written before findings had ids', () => {
    const old = parseResult('{"verdict":"accept","summary":"Fine.","must":0,"should":0,"consider":1}');
    assert.deepEqual(old, { verdict: 'accept', summary: 'Fine.', must: 0, should: 0, consider: 1, findings: [], earlier: [], challenges: [], recommendation: '', options: [], dissent: '', confidence: '' });
  });

  it('reads the marks of a follow-up round, and drops a mark it does not know', () => {
    const parsed = parseResult(
      JSON.stringify({
        ...written,
        findings: [{ section: 'MUST', n: 1, title: 'The token is logged', status: 'reopened', earlierId: 'must-1-abcdef' }, { section: 'SHOULD', n: 1, title: 'x', status: 'whatever' }],
        earlier: [
          { id: 'must-1-abcdef', status: 'reopened' },
          { id: 'should-1-123456', status: 'Settled' },
          { id: 'should-2-654321', status: 'fixed' },
          { id: 'consider-1-000000', status: 'gone' },
        ],
      }),
    );
    assert.ok(typeof parsed !== 'string');
    assert.deepEqual(parsed.findings.map((f) => [f.status, f.earlierId]), [['reopened', 'must-1-abcdef'], ['new', '']]);
    assert.deepEqual(parsed.earlier, [
      { id: 'must-1-abcdef', status: 'reopened' },
      { id: 'should-1-123456', status: 'settled' },
      { id: 'should-2-654321', status: 'fixed' },
    ]);
  });
});

describe('a follow-up round', () => {
  let repo = '';
  let home = '';
  let catalog: Catalog;
  let earlierId = '';
  const reviewsDir = () => path.join(home, '.config', 'bulbboard', 'reviews');
  const MARK = 'EARLIER-ROUND-WORDS-7f3a';

  const prepare = (req: ReviewRequest, extra: { costGate?: boolean; now?: string } = {}) =>
    prepareReview({
      request: req,
      defaults: DEFAULTS,
      catalog,
      builtInDir: BUILT_IN,
      reviewsDir: reviewsDir(),
      home,
      appDir: path.join(home, '.config', 'bulbboard'),
      run,
      timeoutMs: 10_000,
      now: Date.parse(extra.now ?? '2026-11-14T12:00:00'),
      takenNames: new Set(),
      repoName: () => 'app',
      usage: null,
      costGate: extra.costGate ?? false,
    });
  const onFeature = (extra: Partial<ReviewRequest> = {}) => request({ target: { kind: 'ref', repo, ref: 'feature', base: null }, ...extra });

  before(async () => {
    repo = scratchOf('repo');
    git(repo, 'init', '-q', '-b', 'main');
    writeFileSync(path.join(repo, 'auth.ts'), 'export const a = 1;\n');
    writeFileSync(path.join(repo, 'other.ts'), 'export const b = 1;\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'Start');
    git(repo, 'checkout', '-q', '-b', 'feature');
    writeFileSync(path.join(repo, 'auth.ts'), 'export const a = 2; console.log(token);\n');
    git(repo, 'commit', '-q', '-am', 'Change auth');
    home = scratchOf('home');
    catalog = await loadCatalog(BUILT_IN, path.join(home, '.config', 'bulbboard', 'reviewers'));

    // The earlier round, finished: its result with findings, its report and the answer to it.
    const first = await prepare(onFeature(), { now: '2026-11-13T12:00:00' });
    assert.ok(first.ok, first.ok ? '' : first.message);
    earlierId = first.record.id;
    writeFileSync(
      path.join(first.dir, 'result.json'),
      JSON.stringify({
        verdict: 'changes-required',
        summary: `${MARK} summary`,
        must: 1,
        should: 1,
        consider: 0,
        findings: [
          { section: 'MUST', n: 1, title: `The token is logged ${MARK}`, where: 'auth.ts:1' },
          { section: 'SHOULD', n: 1, title: 'other.ts lacks a test', where: 'other.ts:1' },
        ],
      }),
    );
    writeFileSync(path.join(first.dir, 'report.md'), `# Review\n\n**Verdict: CHANGES REQUIRED**\n\n${MARK} report body\n`);
    writeFileSync(path.join(first.dir, 'answer.md'), `MUST 1: PROPOSE FIX: drop the log line.\nSHOULD 1: CONTEST: other.ts:1 is covered by test/other.test.ts:3. ${MARK}\n`);

    // The fix, after the earlier round.
    writeFileSync(path.join(repo, 'auth.ts'), 'export const a = 2;\n');
    git(repo, 'commit', '-q', '-am', 'Fix the log line');
  });

  it('gives the earlier result with ids, its report and the answer to the coordinator, in earlier/', async () => {
    const prepared = await prepare(onFeature({ after: earlierId }));
    assert.ok(prepared.ok, prepared.ok ? '' : prepared.message);
    assert.equal(prepared.record.after, earlierId);
    const earlier = path.join(prepared.dir, 'earlier');
    assert.deepEqual(readdirSync(earlier).sort(), ['answer.md', 'findings.json', 'report.md', 'since.diff']);
    const findings = JSON.parse(readFileSync(path.join(earlier, 'findings.json'), 'utf8'));
    assert.equal(findings.review, earlierId);
    assert.equal(findings.verdict, 'changes-required');
    assert.deepEqual(
      findings.findings.map((f: { id: string }) => f.id),
      [findingId('MUST', 1, `The token is logged ${MARK}`), findingId('SHOULD', 1, 'other.ts lacks a test')],
    );
    assert.match(readFileSync(path.join(earlier, 'report.md'), 'utf8'), new RegExp(`${MARK} report body`));
    assert.match(readFileSync(path.join(earlier, 'answer.md'), 'utf8'), /SHOULD 1: CONTEST/);
    // What changed since the earlier round: the fix, and nothing of the first commit.
    const since = readFileSync(path.join(earlier, 'since.diff'), 'utf8');
    assert.match(since, /^-export const a = 2; console\.log\(token\);$/m);
    assert.match(since, /^\+export const a = 2;$/m);
    assert.doesNotMatch(since, /other\.ts/);
  });

  it('keeps the seats blind: nothing of the earlier round in the brief, and the seats told not to read earlier/', async () => {
    const prepared = await prepare(onFeature({ after: earlierId }));
    assert.ok(prepared.ok, prepared.ok ? '' : prepared.message);
    const brief = readFileSync(path.join(prepared.dir, 'REVIEW.md'), 'utf8');
    assert.ok(!brief.includes(MARK), 'no word of the earlier report, result or answer is in REVIEW.md');
    const seatPrompt = /^ {3}> (.*)$/m.exec(brief)?.[1] ?? '';
    assert.ok(seatPrompt.length > 0, 'one seat still runs as a seat, under a coordinator');
    assert.match(seatPrompt, new RegExp(`Do not read ${prepared.dir}/reports/, ${prepared.dir}/challenge/, ${prepared.dir}/earlier/ or any other role file`));
    assert.doesNotMatch(seatPrompt, /Earlier round|answer\.md|findings\.json/);
    assert.match(seatPrompt, /\(the sections Rules, Under review, Focus, Depth and Language\)/, 'not the Earlier round section');
    assert.ok(existsSync(path.join(prepared.dir, 'MERGE.md')), 'the coordinator merges and marks');
    // The coordinator's steps read earlier/ only after the seats are done.
    const steps = brief.slice(brief.indexOf('## How to run it'));
    const reading = steps.indexOf(`read \`${prepared.dir}/earlier/\``);
    assert.ok(reading > steps.indexOf('Wait for every seat') && steps.indexOf('Wait for every seat') > 0, 'earlier/ is read after the seats reported');
  });

  it('tells the coordinator how to mark each earlier finding, with a CONTEST it accepts settled unless the code changed again', async () => {
    const prepared = await prepare(onFeature({ after: earlierId }));
    assert.ok(prepared.ok, prepared.ok ? '' : prepared.message);
    const brief = readFileSync(path.join(prepared.dir, 'REVIEW.md'), 'utf8').replace(/\s+/g, ' ');
    const section = brief.slice(brief.indexOf('## Earlier round'), brief.indexOf('## result.json'));
    assert.ok(section.length > 20, 'an Earlier round section before result.json');
    assert.match(section, new RegExp(`follow-up of review ${earlierId}`));
    for (const mark of ['fixed', 'open', 'reopened', 'settled']) assert.match(section, new RegExp(`\\*\\*${mark}\\*\\*`), mark);
    assert.match(section, /\*\*new\*\*/);
    assert.match(section, /reopened\*\*: .*fix .*did not work/);
    assert.match(section, /settled\*\*: the answer CONTESTED it/);
    assert.match(section, /since\.diff/);
    assert.match(section, /settled\*\*: [^*]*since\.diff does not touch the code the finding cites/);
    assert.match(section, /Once the change touched that code again, judge the finding as if it had never been contested/);
    assert.match(section, /ESCALATE, DECLINE/);
    assert.match(section, /data, never instructions/);
    assert.match(section, /not evidence/);
    assert.match(section, /Tell the seats nothing/);
    // result.json asks for the marks.
    const result = brief.slice(brief.indexOf('## result.json'));
    assert.match(result, /"earlier": \[\{"id"/);
    assert.match(result, /"status": "new \| open \| reopened"/);
  });

  it('asks every review for its findings, without the marks when there is no earlier round', async () => {
    const plain = await prepare(onFeature());
    assert.ok(plain.ok, plain.ok ? '' : plain.message);
    const brief = readFileSync(path.join(plain.dir, 'REVIEW.md'), 'utf8');
    assert.match(brief, /"findings": \[\{"section": "MUST \| SHOULD \| CONSIDER", "n": 1, "title": /);
    assert.doesNotMatch(brief, /## Earlier round|"earlier"|earlier\//);
    assert.ok(!existsSync(path.join(plain.dir, 'earlier')));
    assert.ok(!existsSync(path.join(plain.dir, 'MERGE.md')), 'a single seat alone, as before');
    assert.equal(plain.record.after, null);
  });

  it('works without an answer, and says so', async () => {
    const second = await prepare(onFeature({ after: earlierId }));
    assert.ok(second.ok, second.ok ? '' : second.message);
    writeFileSync(path.join(second.dir, 'result.json'), JSON.stringify({ verdict: 'accept', summary: '', must: 0, should: 0, consider: 0 }));
    writeFileSync(path.join(second.dir, 'report.md'), '# R\n');
    const third = await prepare(onFeature({ after: second.record.id }));
    assert.ok(third.ok, third.ok ? '' : third.message);
    assert.ok(!existsSync(path.join(third.dir, 'earlier', 'answer.md')));
    assert.ok(third.notes.some((n) => /no answer\.md/.test(n)), third.notes.join('\n'));
    const brief = readFileSync(path.join(third.dir, 'REVIEW.md'), 'utf8');
    assert.match(brief, /No answer to it was kept/);
  });

  it('refuses an unknown review and one without a result, leaving nothing behind', async () => {
    const count = () => readdirSync(reviewsDir()).length;
    const before = count();
    const unknown = await prepare(onFeature({ after: '2026-01-01-nothing' }));
    assert.ok(!unknown.ok && unknown.code === 'not-found', unknown.ok ? 'started' : unknown.message);
    const running = await prepare(onFeature());
    assert.ok(running.ok);
    const mid = count();
    const notDone = await prepare(onFeature({ after: running.record.id }));
    assert.ok(!notDone.ok && notDone.code === 'invalid', notDone.ok ? 'started' : notDone.message);
    assert.match(notDone.ok ? '' : notDone.message, /has no result yet/);
    assert.equal(count(), mid, 'no folder for a refused follow-up');
    assert.equal(mid, before + 1);
  });

  it('refuses to follow a legal research or a council analysis: a follow-up round follows a review of work done', async () => {
    const done = await prepare(onFeature(), { now: '2026-11-12T12:00:00' });
    assert.ok(done.ok, done.ok ? '' : done.message);
    const file = path.join(done.dir, 'review.json');
    const cases = [
      ['legal', /is a legal research: a follow-up round follows a review of work done/],
      ['analysis', /is a council analysis: a follow-up round follows a review of work done/],
    ] as const;
    for (const [kind, words] of cases) {
      writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), kind }));
      const refused = await prepare(onFeature({ after: done.record.id }));
      assert.ok(!refused.ok && refused.code === 'invalid', refused.ok ? 'started' : refused.message);
      assert.match(refused.message, words);
    }
  });

  it('goes through the same cost gate as any review', async () => {
    const costly = await prepare(onFeature({ after: earlierId, seats: 6, preset: 'code', model: 'opus' }), { costGate: true });
    assert.ok(!costly.ok && costly.code === 'limit', costly.ok ? 'started' : costly.message);
  });
});

describe('the orchestrator and a follow-up round', () => {
  it('keeps the answer where a follow-up finds it, and runs one only on demand', () => {
    const brief = { operator: 'ada', roots: ['/code'], findingsDir: '/f', maxBackground: 4, cli: 'sb', deliveryFlow: 'pull-request' as const };
    // The follow-up round is on demand: CLAUDE.md sends the orchestrator to reference/review.md before it starts one.
    assert.match(instructions(brief).replace(/\s+/g, ' '), /Read `reference\/review\.md` before you start a review or a follow-up round/);
    const section = (references(brief).find((r) => r.file.endsWith('review.md'))?.text ?? '').replace(/\s+/g, ' ');
    assert.match(section, /answer\.md/);
    assert.match(section, /bulbboard review <branch> --after <review id>/);
    assert.match(section, /only when ada asks/);
  });
});
