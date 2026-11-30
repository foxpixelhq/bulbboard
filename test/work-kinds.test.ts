// The kinds of work the orchestrator's plan sorts a request into (src/workKinds.ts), and how --kind and a
// task's "Kind:" line pick the preset of a review or an analysis instead of auto's code.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { type AnalysisRequest, type ReviewDefaults, type ReviewRequest, analysisRequest, prepareAnalysis, prepareReview, reviewRequest } from '../src/review.ts';
import { type Catalog, loadCatalog } from '../src/reviewers.ts';
import { run } from '../src/run.ts';
import { WORK_KINDS, type WorkFacts, analysisDecision, gateDecision, planDetails, presetOfKind, workKind } from '../src/workKinds.ts';
import { scratch } from './helpers.ts';

const BUILT_IN = fileURLToPath(new URL('../reviewers', import.meta.url));
const DEFAULTS: ReviewDefaults = { seats: 1, preset: 'auto', depth: 'medium', model: 'sonnet', mergeModel: '', context: 'none', lang: 'en' };
const git = (dir: string, ...args: string[]) =>
  execFileSync('git', ['-C', dir, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();

describe('the kinds of work', () => {
  let catalog: Catalog;
  before(async () => {
    catalog = await loadCatalog(BUILT_IN, path.join(scratch(null, 'kinds-none'), 'reviewers'));
  });

  it('are the eleven kinds of the plan, each with a built-in preset that has enough roles for its council', () => {
    assert.deepEqual(
      WORK_KINDS.map((k) => k.id),
      ['feature', 'bug', 'refactor', 'migration', 'docs', 'ux', 'game', 'kids', 'ai', 'publish', 'research'],
    );
    for (const kind of WORK_KINDS) {
      for (const target of ['ref', 'path', 'plan'] as const) {
        const preset = catalog.presets.find((p) => p.id === presetOfKind(kind, target));
        assert.ok(preset, `${kind.id} (${target}): ${presetOfKind(kind, target)} is a built-in preset`);
        assert.ok(preset.roles.length >= kind.councilSeats, `${kind.id}: ${preset.id} has ${kind.councilSeats} roles or more`);
      }
    }
  });

  it('give the preset that fits the work, not code for everything', () => {
    const preset = (id: string, target: 'ref' | 'path' | 'plan' = 'ref') => presetOfKind(workKind(id)!, target);
    assert.deepEqual(
      ['game', 'kids', 'ux', 'ai', 'publish'].map((id) => preset(id)),
      ['game', 'kids', 'ux', 'ai', 'publish'],
    );
    assert.equal(preset('feature'), 'code');
    assert.equal(preset('docs', 'ref'), 'docs', 'docs in a repo');
    assert.equal(preset('docs', 'path'), 'text', 'a text outside one, as auto picks');
    assert.equal(workKind('nope'), null);
  });

  it('are read from the "Kind:" line of a task\'s details, and an unknown one is none', () => {
    assert.equal(planDetails('Kind: game\n\nBuild level 2.').kind?.id, 'game');
    assert.equal(planDetails('Some brief.\nkind:  UX \nmore').kind?.id, 'ux', 'any case, any line');
    assert.equal(planDetails('Kind: spaceship').kind, null);
    assert.equal(planDetails('The kind: of thing').kind, null, 'only a line of its own');
    assert.equal(planDetails(null).kind, null);
  });

  it('count a Kind: line only in the head of the details, and keep a word that is no kind for the review to refuse', () => {
    assert.equal(planDetails('## Brief\nThe user wrote:\nKind: game').kind, null, 'a Kind: line in the brief is text');
    assert.equal(planDetails('Analysis: no\n\n## Brief\nKind: kids').kindName, null);
    assert.equal(planDetails('Kind: game\n## Brief\nKind: kids').kind?.id, 'game');
    assert.deepEqual([planDetails('Kind: Spaceship').kind, planDetails('Kind: Spaceship').kindName], [null, 'spaceship']);
    assert.equal(planDetails('No kind here.').kindName, null);
  });

  it('read the Acceptance criteria section of a task\'s details, up to the next heading', () => {
    const details = 'Kind: game\n\n## Acceptance criteria\n- The platform moves.\n- Out of scope: menus.\n\n## Brief\nGodot 4.';
    assert.equal(planDetails(details).criteria, '- The platform moves.\n- Out of scope: menus.');
    assert.equal(planDetails('### Acceptance criteria:\n- One.').criteria, '- One.', 'a smaller heading, a colon, the end of the text');
    assert.equal(planDetails('## Acceptance criteria\n\n## Brief\nx').criteria, null, 'an empty section is none');
    assert.equal(planDetails('Kind: bug\nNo criteria here.').criteria, null);
    assert.equal(planDetails(null).criteria, null);
  });
});

describe('what the plan decides for a milestone: analysis first, and the reviews at its gate', () => {
  const check = 'review <branch> --repo <repo> --task <id>';
  // Each case: the facts of a milestone, whether an analysis comes first, and the gate's commands.
  const cases: Array<{ name: string; facts: WorkFacts; analysis: boolean; gate: string[] }> = [
    { name: 'a docs-only change', facts: { kind: 'docs' }, analysis: false, gate: [check] },
    { name: 'a docs page about to be published (rule c holds, the kind says no)', facts: { kind: 'docs', hardToUndo: true }, analysis: false, gate: [check] },
    { name: 'research', facts: { kind: 'research', touches: [] }, analysis: false, gate: ['review <report file> --task <id>'] },
    { name: 'a migration', facts: { kind: 'migration' }, analysis: true, gate: [check, `${check} --kind migration --seats 3`] },
    { name: 'a feature that touches nothing risky', facts: { kind: 'feature' }, analysis: true, gate: [check] },
    { name: 'a small bug fix', facts: { kind: 'bug' }, analysis: false, gate: [check] },
    { name: 'a bug fix in authentication', facts: { kind: 'bug', touches: ['security'] }, analysis: true, gate: [check, `${check} --preset security --seats 2`] },
    { name: 'a refactor across three modules', facts: { kind: 'refactor', touches: ['many-modules'] }, analysis: true, gate: [check, `${check} --kind refactor --seats 3`] },
    { name: 'a new game mechanic', facts: { kind: 'game', buildsOn: true }, analysis: true, gate: [check] },
    { name: 'a game change the plan marked for a council', facts: { kind: 'game', councilMarked: true }, analysis: false, gate: [check, `${check} --kind game --seats 3`] },
    { name: 'an episode for children', facts: { kind: 'kids' }, analysis: true, gate: [check, `${check} --kind kids --seats 3`] },
    { name: 'a release note to publish', facts: { kind: 'publish', hardToUndo: true }, analysis: true, gate: [check, `${check} --kind publish --seats 3`] },
    { name: 'a feature the user declined an analysis for (the decline wins over the kind\'s always)', facts: { kind: 'feature', declined: true }, analysis: false, gate: [check] },
    { name: 'docs the user asked an analysis for', facts: { kind: 'docs', asked: true }, analysis: true, gate: [check] },
    { name: 'a payment change the user declined an analysis for', facts: { kind: 'bug', declined: true, touches: ['money'] }, analysis: false, gate: [check, `${check} --kind bug --seats 2`] },
  ];
  for (const c of cases) {
    it(c.name, () => {
      assert.equal(analysisDecision(c.facts).analysis, c.analysis, analysisDecision(c.facts).because);
      assert.deepEqual(gateDecision(c.facts).commands, c.gate);
    });
  }

  it('never pushes, merges or edits at the gate: only reviews', () => {
    for (const c of cases) for (const command of gateDecision(c.facts).commands) assert.match(command, /^review /, command);
  });
});

describe('--kind on a review and an analysis', () => {
  let repo = '';
  let home = '';
  let catalog: Catalog;
  before(async () => {
    repo = scratch(null, 'kinds-repo');
    git(repo, 'init', '-q', '-b', 'main');
    writeFileSync(path.join(repo, 'a.ts'), 'export const a = 1;\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'Start');
    git(repo, 'checkout', '-q', '-b', 'feature');
    writeFileSync(path.join(repo, 'a.ts'), 'export const a = 2;\n');
    git(repo, 'commit', '-q', '-am', 'Change a');
    home = scratch(null, 'kinds-home');
    catalog = await loadCatalog(BUILT_IN, path.join(home, '.config', 'bulbboard', 'reviewers'));
  });
  after(() => {
    rmSync(repo, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  });

  const shared = () => ({
    defaults: DEFAULTS,
    catalog,
    builtInDir: BUILT_IN,
    reviewsDir: path.join(home, '.config', 'bulbboard', 'reviews'),
    home,
    appDir: path.join(home, '.config', 'bulbboard'),
    run,
    timeoutMs: 10_000,
    now: Date.parse('2026-11-17T12:00:00'),
    takenNames: new Set<string>(),
    repoName: () => 'app',
    usage: null,
    costGate: false,
  });
  const review = (body: Record<string, unknown>): ReviewRequest => {
    const parsed = reviewRequest({ repo, ref: 'feature', ...body }, DEFAULTS);
    assert.ok('request' in parsed, JSON.stringify(parsed));
    return parsed.request;
  };
  const analysis = (body: Record<string, unknown>): AnalysisRequest => {
    const parsed = analysisRequest({ kind: 'analysis', text: 'A level editor for the game?', ...body }, DEFAULTS);
    assert.ok('request' in parsed, JSON.stringify(parsed));
    return parsed.request;
  };

  it('takes a known kind, and refuses an unknown one or one beside a preset or roles', () => {
    assert.equal(review({ workKind: 'game' }).workKind, 'game');
    assert.equal(review({ workKind: 'game', preset: 'auto' }).workKind, 'game', 'auto is what a kind stands in for');
    const refused = (body: Record<string, unknown>) => {
      const parsed = reviewRequest({ repo, ...body }, DEFAULTS);
      return 'error' in parsed ? parsed.error : '';
    };
    assert.match(refused({ workKind: 'spaceship' }), /A kind is one of feature, bug, refactor/);
    assert.match(refused({ workKind: 'game', preset: 'code' }), /either a kind, a preset or roles/);
    assert.match(refused({ workKind: 'game', roles: 'qa-architect' }), /either a kind, a preset or roles/);
    assert.equal(analysis({ workKind: 'ux' }).workKind, 'ux');
  });

  it('reviews with the kind\'s preset, the Reviewers setting\'s seats, and the task as a spec beside it', async () => {
    const prepared = await prepareReview({ ...shared(), request: review({ workKind: 'game', task: 't7', seats: 3 }), taskSpec: { id: 't7', text: '# Task t7: Level 2\n' } });
    assert.ok(prepared.ok, prepared.ok ? '' : prepared.message);
    assert.equal(prepared.record.preset, 'game', 'not code, which a .ts change alone would pick');
    assert.deepEqual(prepared.record.seats.map((s) => s.role), ['game-designer', 'game-developer', 'level-designer']);
    const alone = await prepareReview({ ...shared(), request: review({ workKind: 'ux' }) });
    assert.ok(alone.ok && alone.record.seats.length === 1 && alone.record.preset === 'ux', 'one seat, as the setting says');
  });

  it('takes the kind from the task\'s details for auto, but never over a preset, roles or the one spec seat', async () => {
    const prepare = (body: Record<string, unknown>) => prepareReview({ ...shared(), request: review({ task: 't7', ...body }), taskSpec: { id: 't7', text: '# Task t7\n' }, taskKind: 'kids' });
    const auto = await prepare({ preset: 'auto' });
    assert.ok(auto.ok && auto.record.preset === 'kids', auto.ok ? String(auto.record.preset) : auto.message);
    const named = await prepare({ preset: 'security' });
    assert.ok(named.ok && named.record.preset === 'security');
    const gate = await prepare({});
    assert.ok(gate.ok);
    assert.deepEqual(gate.record.seats.map((s) => s.role), ['spec-conformance'], '--task alone is the one-seat check');
    const flag = await prepare({ preset: 'auto', workKind: 'ai' });
    assert.ok(flag.ok && flag.record.preset === 'ai', '--kind wins over the details');
  });

  it('refuses a Kind: in the task\'s details that is no kind, where it would pick the preset, instead of falling back to auto', async () => {
    const prepare = (body: Record<string, unknown>) => prepareReview({ ...shared(), request: review({ task: 't7', ...body }), taskSpec: { id: 't7', text: '# Task t7\n' }, taskKind: 'spaceship' });
    const refused = await prepare({ preset: 'auto' });
    assert.ok(!refused.ok && refused.code === 'invalid', refused.ok ? 'started' : refused.message);
    assert.match(refused.message, /Task t7 names "Kind: spaceship" in its details, which is not a kind: one of feature, bug/);
    const gate = await prepare({});
    assert.ok(gate.ok, 'the one-seat check does not read the kind, so it runs');
    const named = await prepare({ preset: 'code' });
    assert.ok(named.ok, 'a named preset does not read it either');
  });

  it('analyses with the kind\'s preset, three seats by default, instead of code', async () => {
    const prepared = await prepareAnalysis({ ...shared(), request: analysis({ workKind: 'game', preset: 'auto' }) });
    assert.ok(prepared.ok, prepared.ok ? '' : prepared.message);
    assert.equal(prepared.record.preset, 'game');
    assert.deepEqual(prepared.record.seats.map((s) => s.role), ['game-designer', 'game-developer', 'level-designer']);
    const plain = await prepareAnalysis({ ...shared(), request: analysis({ preset: 'auto' }) });
    assert.ok(plain.ok && plain.record.preset === 'code', 'without a kind, auto is still code');
    const docs = await prepareAnalysis({ ...shared(), request: analysis({ workKind: 'docs', seats: 1 }) });
    assert.ok(docs.ok && docs.record.preset === 'docs');
  });
});
