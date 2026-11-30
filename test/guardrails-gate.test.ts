// Guardrails were called lessons before. The old word is written nowhere: the gate below fails on any
// `lesson`, in any case, in a file of the repo or in its path.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const OLD = /lesson/i;

/** Where the old word may still be written, and why. `lines`: only lines that match it; `after`: only lines below the first that matches it; else the whole file. */
interface Allowed {
  files: string[];
  why: string;
  lines?: RegExp;
  after?: RegExp;
}

const ALLOWED: Allowed[] = [
  {
    files: ['test/guardrails-gate.test.ts'],
    why: 'this gate, which names the word it keeps out',
  },
];

/** Whether line `i` of `lines` is allowed by `rule`. */
function allows(rule: Allowed, lines: string[], i: number): boolean {
  if (rule.lines) return rule.lines.test(lines[i]!);
  if (rule.after) {
    const from = lines.findIndex((line) => rule.after!.test(line));
    return from >= 0 && i > from;
  }
  return true;
}

/** Every `path:line: text` in `files` (path to its text) that names the old word outside ALLOWED. */
export function oldWordHits(files: Map<string, string>, allowed: Allowed[] = ALLOWED): string[] {
  const hits: string[] = [];
  for (const [file, text] of files) {
    const rules = allowed.filter((a) => a.files.includes(file));
    if (OLD.test(file) && rules.length === 0) hits.push(`${file}: the path`);
    if (rules.some((a) => !a.lines && !a.after)) continue;
    const lines = text.split('\n');
    lines.forEach((line, i) => {
      if (!OLD.test(line)) return;
      if (rules.some((a) => allows(a, lines, i))) return;
      hits.push(`${file}:${i + 1}: ${line.trim().slice(0, 120)}`);
    });
  }
  return hits;
}

/** The repo's text files as git sees them (also new ones not yet added), path to text; images by path only. */
function repoFiles(): Map<string, string> {
  const listed = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { cwd: ROOT, maxBuffer: 64 * 1024 * 1024 })
    .toString()
    .split('\0')
    .filter(Boolean);
  const files = new Map<string, string>();
  for (const file of listed) {
    const full = path.join(ROOT, file);
    if (!existsSync(full)) continue; // deleted in the working tree, not yet in the index
    const bytes = readFileSync(full);
    files.set(file, bytes.includes(0) ? '' : bytes.toString('utf8'));
  }
  return files;
}

describe('the old name of guardrails: the gate', () => {
  const files = repoFiles();

  it('names it nowhere but in the places ALLOWED lists', () => {
    assert.deepEqual(oldWordHits(files), [], 'say guardrail');
  });

  it('is red for one inserted Lesson, in a file of its own, beside an allowed line, above the released sections, and in a path', () => {
    const readme = files.get('README.md')!;
    assert.deepEqual(oldWordHits(new Map([['README.md', `${readme}\nLessons\n`]])), [`README.md:${readme.split('\n').length + 1}: Lessons`]);
    const changelog = files.get('CHANGELOG.md')!;
    const unreleased = changelog.replace('## [Unreleased]\n', '## [Unreleased]\n\n- A lesson.\n');
    // The inserted entry sits two lines under the Unreleased heading: line numbers count from 1.
    const inserted = changelog.split('\n').indexOf('## [Unreleased]') + 3;
    assert.deepEqual(oldWordHits(new Map([['CHANGELOG.md', unreleased]])), [`CHANGELOG.md:${inserted}: - A lesson.`], 'only the released sections');
    assert.deepEqual(oldWordHits(new Map([['src/lessons.ts', '']])), ['src/lessons.ts: the path']);
    assert.deepEqual(oldWordHits(new Map([['test/visual/__screenshots__/darwin/chromium/lesson-form-phone-dark.png', '']])), ['test/visual/__screenshots__/darwin/chromium/lesson-form-phone-dark.png: the path']);
    assert.deepEqual(oldWordHits(new Map([['docs/a.md', 'record a LESSON']])), ['docs/a.md:1: record a LESSON'], 'in any case');
  });

  it('lists only what is there, and says why for each', () => {
    for (const entry of ALLOWED) {
      assert.ok(entry.why.length > 30, `${entry.files.join(', ')}: says why`);
      for (const file of entry.files) {
        const text = files.get(file);
        assert.ok(text !== undefined, `${file} is in the repo`);
        const lines = text.split('\n');
        assert.ok(lines.some((line, i) => OLD.test(line) && allows(entry, lines, i)), `${file} still names the old word, else it leaves ALLOWED`);
      }
    }
  });
});
