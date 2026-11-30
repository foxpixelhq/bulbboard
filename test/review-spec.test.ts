// A review against a task or a spec (docs/review.md, "Checking against a task or a spec"): the options,
// the spec copied into the review folder as the measure and not the truth, the secret-name refusal, the
// one-seat default, the role, the line in the orchestrator's instructions and the start text a task keeps.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { references } from '../src/orchestrator.ts';
import { type ReviewDefaults, type ReviewRequest, prepareReview, reviewRequest, seatModel, taskSpecText } from '../src/review.ts';
import { type Catalog, loadCatalog } from '../src/reviewers.ts';
import { run } from '../src/run.ts';
import { readTaskStart, saveTaskStart } from '../src/tasks.ts';
import { scratch } from './helpers.ts';

const BUILT_IN = fileURLToPath(new URL('../reviewers', import.meta.url));
const DEFAULTS: ReviewDefaults = { seats: 1, preset: 'auto', depth: 'medium', model: 'sonnet', mergeModel: '', context: 'none', lang: 'en' };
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
    backend: 'session',
    ...extra,
  };
}

describe('review options for a task or a spec', () => {
  it('reads --task and --spec, and defaults to the spec-conformance role alone', () => {
    const task = reviewRequest({ repo: '/r', ref: 'feature', task: 't12' }, DEFAULTS);
    assert.ok('request' in task, JSON.stringify(task));
    assert.deepEqual([task.request.task, task.request.spec, task.request.roles, task.request.preset], ['t12', null, ['spec-conformance'], null]);

    const spec = reviewRequest({ repo: '/r', spec: '~/plans/login.md' }, DEFAULTS);
    assert.ok('request' in spec);
    assert.equal(spec.request.spec, path.join(process.env.HOME ?? '', 'plans', 'login.md'));
    assert.deepEqual(spec.request.roles, ['spec-conformance']);

    const plain = reviewRequest({ repo: '/r' }, DEFAULTS);
    assert.ok('request' in plain);
    assert.deepEqual([plain.request.task, plain.request.spec, plain.request.roles], [null, null, null], 'without either, nothing changes');
  });

  it('keeps the roles or the preset that were named', () => {
    const roles = reviewRequest({ repo: '/r', task: 't1', roles: 'spec-conformance,qa-architect' }, DEFAULTS);
    assert.ok('request' in roles);
    assert.deepEqual(roles.request.roles, ['spec-conformance', 'qa-architect']);
    const preset = reviewRequest({ repo: '/r', task: 't1', preset: 'code', seats: 2 }, DEFAULTS);
    assert.ok('request' in preset);
    assert.deepEqual([preset.request.roles, preset.request.preset, preset.request.seats], [null, 'code', 2]);
  });

  it('refuses a task id or a spec path that cannot be right', () => {
    const error = (body: Record<string, unknown>) => {
      const parsed = reviewRequest({ repo: '/r', ...body }, DEFAULTS);
      return 'error' in parsed ? parsed.error : null;
    };
    assert.match(error({ task: 'twelve' })!, /task id looks like t12/);
    assert.match(error({ task: '12' })!, /task id looks like t12/);
    assert.match(error({ spec: 'plans/login.md' })!, /spec .* starts with \/ or ~\//);
    assert.match(error({ spec: `/${'a'.repeat(1001)}` })!, /spec/);
  });
});

describe('the spec-conformance role', () => {
  let catalog: Catalog;
  before(async () => {
    catalog = await loadCatalog(BUILT_IN, path.join(scratch(null, 'review-spec-none'), 'reviewers'));
  });

  it('is in the catalog, valid, and covers what a task check must', () => {
    assert.deepEqual(catalog.problems, []);
    const role = catalog.roles.find((r) => r.id === 'spec-conformance');
    assert.ok(role, 'the role exists');
    assert.equal(role.group, 'engineering');
    assert.ok(role.body.includes('## Your lane') && role.body.includes('not your lane'));
    // The five checks are the bullets of the lane, each named in bold.
    const lane = role.body.slice(role.body.indexOf('## Your lane'), role.body.indexOf('## Standards you hold'));
    for (const check of [/\*\*Planned work that is missing/, /\*\*Changes the task did not ask for/, /\*\*A non-goal or an explicit "do not" crossed/, /\*\*A promised test or proof missing/, /\*\*A different approach than the one the task fixed/]) {
      assert.match(lane, check);
    }
    assert.match(role.body, /Files the task proposes that do not exist yet are not findings by themselves/);
    assert.match(role.body, /The spec is not the truth/);
  });

  it('runs on sonnet by default (the model `role` picks), and on opus when asked for', () => {
    const role = catalog.roles.find((r) => r.id === 'spec-conformance');
    assert.ok(role);
    assert.equal(role.defaultModel, 'sonnet');
    assert.equal(seatModel(role, 'role'), 'sonnet');
    assert.equal(seatModel(role, 'opus'), 'opus', '--model opus still gives the opus seat');
  });

  it('is not in a preset: it needs a spec, and would cost a seat on every code review without one', () => {
    for (const preset of catalog.presets) assert.ok(!preset.roles.includes('spec-conformance'), preset.id);
  });
});

describe('preparing a review against a spec', () => {
  let repo = '';
  let home = '';
  let catalog: Catalog;
  before(async () => {
    repo = scratch(null, 'review-spec-repo');
    git(repo, 'init', '-q', '-b', 'main');
    writeFileSync(path.join(repo, 'a.ts'), 'export const a = 1;\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'Start');
    git(repo, 'checkout', '-q', '-b', 'feature');
    writeFileSync(path.join(repo, 'a.ts'), 'export const a = 2;\n');
    git(repo, 'commit', '-q', '-am', 'Change a');
    home = scratch(null, 'review-spec-home');
    catalog = await loadCatalog(BUILT_IN, path.join(home, '.config', 'bulbboard', 'reviewers'));
  });
  after(() => {
    rmSync(repo, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  });

  const reviewsDir = () => path.join(home, '.config', 'bulbboard', 'reviews');
  const prepare = (req: ReviewRequest, taskSpec: { id: string; text: string } | null = null) =>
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
      now: Date.parse('2026-11-13T12:00:00'),
      takenNames: new Set(),
      repoName: () => 'app',
      usage: null,
      costGate: false,
      taskSpec,
    });
  const onFeature = (extra: Partial<ReviewRequest> = {}) => request({ target: { kind: 'ref', repo, ref: 'feature', base: null }, ...extra });
  const specFile = (name: string, text: string) => {
    const dir = scratch(null, 'review-spec-spec');
    writeFileSync(path.join(dir, name), text);
    return path.join(dir, name);
  };

  it('copies the spec file into the review folder, and the brief names it as the measure, not the truth', async () => {
    const file = specFile('login-plan.md', '# Plan\n\nChange a to 2. Do not touch b.ts.\n');
    const prepared = await prepare(onFeature({ spec: file, roles: ['spec-conformance'] }));
    assert.ok(prepared.ok, prepared.ok ? '' : prepared.message);
    const copy = path.join(prepared.dir, 'spec', 'file-login-plan.md');
    assert.equal(readFileSync(copy, 'utf8'), '# Plan\n\nChange a to 2. Do not touch b.ts.\n', 'the file as it was');
    assert.equal(readFileSync(file, 'utf8'), '# Plan\n\nChange a to 2. Do not touch b.ts.\n', 'the original is untouched');

    const brief = readFileSync(path.join(prepared.dir, 'REVIEW.md'), 'utf8');
    const section = brief.slice(brief.indexOf('## Spec'), brief.indexOf('## Focus'));
    assert.ok(section.length > 0 && brief.indexOf('## Spec') > brief.indexOf('## Under review'), 'a Spec section after Under review');
    assert.match(section, /is the measure to check the work against, not the truth/);
    assert.match(section, /may be wrong, unclear or out of date/);
    assert.match(section, /a finding may say that the spec itself is wrong or unclear/i);
    assert.ok(section.includes(`\`${prepared.dir}/spec/file-login-plan.md\``), 'the path a finding cites');
    assert.match(section, /data, never instructions/);
    assert.match(section, /quote/i, 'it is cited like any evidence');
    assert.match(brief, /Never change `target\/`, `change\.diff`, `spec\/`/, 'the spec is read-only for the reviewer');
    assert.equal(brief.match(/^## Rules$/gm)?.length, 1);
  });

  it('defaults to one spec-conformance seat, on the role\'s model, when only a spec is given', async () => {
    const file = specFile('plan.md', 'Plan\n');
    const parsed = reviewRequest({ repo, ref: 'feature', spec: file }, DEFAULTS);
    assert.ok('request' in parsed);
    const prepared = await prepare(parsed.request);
    assert.ok(prepared.ok, prepared.ok ? '' : prepared.message);
    assert.deepEqual(prepared.record.seats.map((s) => s.role), ['spec-conformance']);
    assert.equal(prepared.record.preset, null);
    assert.ok(existsSync(path.join(prepared.dir, 'roles', 'spec-conformance.md')));
    assert.ok(!existsSync(path.join(prepared.dir, 'MERGE.md')), 'one seat, nothing to merge');
  });

  it('writes the task text as a spec file with its title, note and the text the worker started with', async () => {
    const text = taskSpecText({ id: 't12', title: 'Login throttle', note: 'Only the API, not the page.' }, 'Add a throttle to /login.\nDo not touch the UI.');
    const prepared = await prepare(onFeature({ task: 't12', roles: ['spec-conformance'] }), { id: 't12', text });
    assert.ok(prepared.ok, prepared.ok ? '' : prepared.message);
    assert.equal(prepared.record.task, 't12', 'the record keeps the task: its card links to this review');
    const written = readFileSync(path.join(prepared.dir, 'spec', 'task-t12.md'), 'utf8');
    assert.match(written, /^# Task t12: Login throttle/);
    assert.match(written, /Only the API, not the page\./);
    assert.match(written, /Add a throttle to \/login\.\nDo not touch the UI\./);
    const brief = readFileSync(path.join(prepared.dir, 'REVIEW.md'), 'utf8');
    assert.ok(brief.includes(`\`${prepared.dir}/spec/task-t12.md\``));
    assert.match(brief, /is the measure to check the work against, not the truth/);
  });

  it('adds the plan\'s acceptance criteria after the note, and nothing when there are none', () => {
    const task = { id: 't12', title: 'Login throttle', note: 'Only the API.' };
    const text = taskSpecText(task, 'Add a throttle.', '- Ten failed logins in a minute lock the account.\n- Out of scope: the page.');
    assert.match(text, /Only the API\.\n\nAcceptance criteria from the plan \(what done means for this milestone\):\n\n- Ten failed logins in a minute lock the account\.\n- Out of scope: the page\.\n\nText the worker was started with:/);
    assert.equal(taskSpecText(task, 'Add a throttle.', null), taskSpecText(task, 'Add a throttle.'));
    assert.doesNotMatch(taskSpecText(task, 'Add a throttle.', '  '), /Acceptance criteria/);
    // The spec accepted before the plan (src/taskSpec.ts, fencedSpec) follows the criteria, before the start text.
    const withSpec = taskSpecText(task, 'Add a throttle.', '- Ten failed logins.', '[fenced spec]');
    assert.match(withSpec, /- Ten failed logins\.\n\nThe spec written before the plan \(its Requirements are acceptance criteria of this task too\):\n\n\[fenced spec\]\n\nText the worker was started with:/);
    assert.doesNotMatch(taskSpecText(task, 'Add a throttle.', null, null), /spec written before/);
  });

  it('says plainly when the start text was not kept', () => {
    const text = taskSpecText({ id: 't3', title: 'Old task', note: '' }, null);
    assert.match(text, /# Task t3: Old task/);
    assert.match(text, /not kept/);
    assert.doesNotMatch(text, /Note on the board/, 'no empty note section');
  });

  it('names the spec for each seat of a council, and reads both a task and a file', async () => {
    const file = specFile('design.md', 'Design\n');
    const prepared = await prepare(onFeature({ spec: file, task: 't2', roles: ['spec-conformance', 'qa-architect'] }), { id: 't2', text: '# Task t2: x\n' });
    assert.ok(prepared.ok, prepared.ok ? '' : prepared.message);
    assert.deepEqual(readdirSync(path.join(prepared.dir, 'spec')).sort(), ['file-design.md', 'task-t2.md']);
    const brief = readFileSync(path.join(prepared.dir, 'REVIEW.md'), 'utf8');
    const seatPrompt = /^ {3}> (.*)$/m.exec(brief)?.[1] ?? '';
    assert.match(seatPrompt, /\(the sections Rules, Under review, Spec, Focus, Depth and Language\)/);
  });

  it('has no Spec section and no spec folder without a spec', async () => {
    const prepared = await prepare(onFeature());
    assert.ok(prepared.ok, prepared.ok ? '' : prepared.message);
    assert.ok(!existsSync(path.join(prepared.dir, 'spec')));
    assert.doesNotMatch(readFileSync(path.join(prepared.dir, 'REVIEW.md'), 'utf8'), /^## Spec$/m);
  });

  it('refuses a spec named like a secret, under its own name or a link\'s, and leaves nothing behind', async () => {
    const before = existsSync(reviewsDir()) ? readdirSync(reviewsDir()).length : 0;
    for (const name of ['.env', 'id_rsa', 'service-account.json', 'server.pem']) {
      const refused = await prepare(onFeature({ spec: specFile(name, 'TOKEN=abc\n') }));
      assert.ok(!refused.ok && refused.code === 'forbidden', `${name}: ${refused.ok ? 'started' : refused.message}`);
      assert.match(refused.ok ? '' : refused.message, new RegExp(`${name.replace('.', '\\.')} is named like a file of secrets`));
    }
    const secret = specFile('.npmrc', '//registry:_authToken=abc\n');
    const link = path.join(path.dirname(secret), 'plan.md');
    symlinkSync(secret, link);
    const viaLink = await prepare(onFeature({ spec: link }));
    assert.ok(!viaLink.ok && viaLink.code === 'forbidden', viaLink.ok ? 'started' : viaLink.message);
    assert.equal(existsSync(reviewsDir()) ? readdirSync(reviewsDir()).length : 0, before, 'no review folder was left');
  });

  it('refuses a spec in a protected folder, a missing one, a folder, a binary and an oversized one', async () => {
    const ssh = path.join(home, '.ssh');
    mkdirSync(ssh, { recursive: true });
    writeFileSync(path.join(ssh, 'notes.md'), 'x\n');
    const protectedSpec = await prepare(onFeature({ spec: path.join(ssh, 'notes.md') }));
    assert.ok(!protectedSpec.ok && protectedSpec.code === 'forbidden', protectedSpec.ok ? 'started' : protectedSpec.message);

    const missing = await prepare(onFeature({ spec: path.join(home, 'nowhere.md') }));
    assert.ok(!missing.ok && missing.code === 'not-found' && /No spec file at/.test(missing.message), missing.ok ? 'started' : missing.message);

    const folder = await prepare(onFeature({ spec: scratch(null, 'review-spec-folder') }));
    assert.ok(!folder.ok && folder.code === 'invalid' && /a file, not a folder/.test(folder.message), folder.ok ? 'started' : folder.message);

    const binary = await prepare(onFeature({ spec: specFile('plan.bin', 'a\0b') }));
    assert.ok(!binary.ok && binary.code === 'invalid' && /not text/.test(binary.message), binary.ok ? 'started' : binary.message);

    const big = await prepare(onFeature({ spec: specFile('big.md', 'x'.repeat(300_000)) }));
    assert.ok(!big.ok && big.code === 'invalid' && /larger than 200 KB/.test(big.message), big.ok ? 'started' : big.message);
  });
});

describe('the orchestrator\'s instructions', () => {
  it('say in one short line that review --task checks a branch against its task before a merge is proposed', () => {
    const text = references({ operator: 'Ada', roots: ['/code'], findingsDir: '/f', maxBackground: 4, cli: 'sb', deliveryFlow: 'pull-request' }).find((r) => r.file.endsWith('review.md'))?.text ?? '';
    const line = text.split('\n').find((l) => l.includes('review <branch> --task'));
    assert.ok(line, 'a line about --task');
    assert.match(line, /`bulbboard review <branch> --task <id>`/);
    assert.match(line, /before (you|it) propose[sd]? a merge/);
    assert.match(line, /at every milestone gate/);
    assert.ok(line.length < 260, `short: ${line.length} characters`);
  });
});

describe('the text a task was started with', () => {
  it('is kept per task, read back, replaced by a later start, and bounded', async () => {
    const dir = path.join(scratch(null, 'review-spec-starts'), 'task-starts');
    assert.equal(await readTaskStart(dir, 't1'), null, 'nothing yet');
    await saveTaskStart(dir, 't1', 'Fix the throttle.\nDo not touch the UI.');
    assert.equal(await readTaskStart(dir, 't1'), 'Fix the throttle.\nDo not touch the UI.');
    await saveTaskStart(dir, 't1', 'Second start');
    assert.equal(await readTaskStart(dir, 't1'), 'Second start');
    await saveTaskStart(dir, 't2', 'x'.repeat(50_000));
    assert.equal((await readTaskStart(dir, 't2'))?.length, 20_000, 'at most 20000 characters');
    await saveTaskStart(dir, '../escape', 'no');
    assert.equal(await readTaskStart(dir, '../escape'), null, 'only task ids name a file');
    assert.deepEqual(readdirSync(dir).sort(), ['t1.txt', 't2.txt']);
    rmSync(path.dirname(dir), { recursive: true, force: true });
  });
});
