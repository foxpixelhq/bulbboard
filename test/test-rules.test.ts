// The test-writing rules (src/testRules.ts) are said the same in AGENTS.md, the QA architect's role, docs/testing.md
// and the worker brief; the test count line of npm test (scripts/test-counts.ts) and its record at a release.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { countLine, readBaseline, recordCounts, recordRun, totalOf, treeOf } from '../scripts/test-counts.ts';
import { TEST_RULES } from '../src/testRules.ts';
import { builtInBrief } from '../src/workerBrief.ts';

const ROOT = path.join(import.meta.dirname, '..');
/** A file's text with every run of white space (line breaks, list indents) as one space. */
const flat = (text: string): string => text.replace(/\s+/g, ' ');

describe('the test-writing rules', () => {
  const places: [string, () => string][] = [
    ['AGENTS.md', () => readFileSync(path.join(ROOT, 'AGENTS.md'), 'utf8')],
    ['reviewers/roles/qa-architect.md', () => readFileSync(path.join(ROOT, 'reviewers/roles/qa-architect.md'), 'utf8')],
    ['docs/testing.md', () => readFileSync(path.join(ROOT, 'docs/testing.md'), 'utf8')],
    ['the worker brief', () => builtInBrief('Ada')],
  ];
  for (const [name, text] of places) {
    it(`${name} holds every rule, word for word`, () => {
      const body = flat(text());
      for (const rule of TEST_RULES) assert.ok(body.includes(flat(rule)), `${name} lacks: ${rule}`);
    });
  }
});

describe('the test count of npm test', () => {
  const baseline = { version: '0.86.3', unit: 3200, page: 523 };

  it('reads the last total of a run, and says the change since the release', () => {
    assert.equal(totalOf('ℹ tests 5\nℹ pass 5\nℹ tests 3200\nℹ pass 3200\n'), 3200);
    assert.equal(totalOf('nothing'), null);
    assert.equal(countLine('unit', 3212, baseline), '# Test count: unit 3212 (+12 since v0.86.3)');
    assert.equal(countLine('page', 520, baseline), '# Test count: page 520 (−3 since v0.86.3)');
    assert.equal(countLine('page', 523, baseline), '# Test count: page 523 (±0 since v0.86.3)');
    assert.equal(countLine('unit', 7, null), '# Test count: unit 7');
  });

  it('copies the last whole run into the tracked file only when it ran on the tree being released', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'bulbboard-counts-'));
    try {
      const files = { baseline: path.join(dir, 'test-counts.json'), lastRun: path.join(dir, 'last.json') };
      assert.deepEqual(recordCounts('1.0.0', 'abc', files), { written: false, note: null }, 'no counts file: nothing to update');
      writeFileSync(files.baseline, JSON.stringify(baseline));
      assert.match(recordCounts('1.0.0', 'abc', files).note ?? '', /no whole `npm test` run on this tree \(abc\)/);
      writeFileSync(files.lastRun, JSON.stringify({ tree: 'old', unit: 1, page: 1 }));
      assert.equal(recordCounts('1.0.0', 'abc', files).written, false, 'a run on another tree does not count');
      assert.deepEqual(readBaseline(files.baseline), baseline, 'the file stays as it was');
      writeFileSync(files.lastRun, JSON.stringify({ tree: 'abc', unit: 3300, page: 530 }));
      assert.deepEqual(recordCounts('1.0.0', 'abc', files), { written: true, note: null });
      assert.deepEqual(readBaseline(files.baseline), { version: '1.0.0', unit: 3300, page: 530 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('records a whole run on the tree of HEAD, the same for another commit of the same files, and not on a working tree with changes', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'bulbboard-counts-git-'));
    const lastRun = path.join(dir, 'last.json');
    const repo = path.join(dir, 'repo');
    mkdirSync(repo);
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com' } }).trim();
    const recorded = () => (existsSync(lastRun) ? (JSON.parse(readFileSync(lastRun, 'utf8')) as { tree: string }).tree : null);
    try {
      git('init', '--quiet', '--initial-branch=main');
      writeFileSync(path.join(repo, 'a.txt'), 'a\n');
      git('add', '.');
      git('commit', '--quiet', '-m', 'One');
      const tree = git('rev-parse', 'HEAD^{tree}');
      assert.equal(recordRun({ unit: 5, page: 1 }, repo, lastRun), null);
      assert.equal(recorded(), tree, 'keyed by the tree');
      git('commit', '--quiet', '--allow-empty', '-m', 'Same files, another commit');
      assert.equal(treeOf(repo)!.tree, tree, 'another commit of the same files has the same tree');
      rmSync(lastRun);
      writeFileSync(path.join(repo, 'a.txt'), 'changed\n');
      assert.match(recordRun({ unit: 5, page: 1 }, repo, lastRun) ?? '', /not recorded for the release: the working tree has changes/);
      assert.equal(recorded(), null, 'a changed file: nothing written');
      git('checkout', '--', 'a.txt');
      writeFileSync(path.join(repo, 'new.txt'), 'untracked\n');
      assert.match(recordRun({ unit: 5, page: 1 }, repo, lastRun) ?? '', /working tree has changes/);
      assert.equal(recorded(), null, 'an untracked file: nothing written');
      assert.match(recordRun({ unit: 5, page: 1 }, path.join(dir, 'nowhere'), lastRun) ?? '', /git could not say/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('is the tracked baseline of the last release', () => {
    assert.ok(readBaseline(), 'test/test-counts.json is { version, unit, page }');
  });
});
