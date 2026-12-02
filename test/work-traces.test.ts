// A guard over the tracked tree: no trace of the work that made it. A task id (t12) or a decision id (d45)
// in a comment or a string means a private plan leaks into the public code, and so does the name of a person.
// Say the reason in words instead. An id that is real data (a board task in a fixture, the id format an
// example shows) is allowed below, per file and id, with its reason; an entry that no longer matches fails too,
// so the list cannot grow stale. CHANGELOG.md is left out: its released sections are compared with their tags.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const root = new URL('..', import.meta.url);
const PATTERN = /\b[td]\d{2,3}\b|Dawid/g;
const BINARY = /\.(png|jpe?g|gif|webp|ico|icns|woff2?|ttf|pdf|gz|tgz|zip)$/i;

const TASK = 'a task id of the board, the format the product itself uses (t12), as fixture or example data';
const DECISION = 'a decision id of the register, the format the product itself uses (d42), as fixture data';
const WHO = 'the author of the project, named as the licence holder';

/** file → the matches allowed in it, and why. */
const ALLOWED: Record<string, { found: string[]; reason: string }> = {
  'docs/review.md': { found: ['t12'], reason: TASK },
  'public/app.js': { found: ['t12'], reason: TASK },
  'src/actions/autoMerge.ts': { found: ['t12'], reason: TASK },
  'src/demo.ts': { found: ['t10', 't11'], reason: TASK },
  'src/review.ts': { found: ['t12'], reason: TASK },
  'test/auto-merge.test.ts': { found: ['t99'], reason: TASK },
  'test/cli-decisions.test.ts': { found: ['t26'], reason: TASK },
  'test/cli-details-reviews.test.ts': { found: ['t12'], reason: TASK },
  'test/decisions-server.test.ts': { found: ['d42', 'd77', 'd99'], reason: DECISION },
  'test/handoff.test.ts': { found: ['t26'], reason: TASK },
  'test/e2e/notes.spec.ts': { found: ['t12'], reason: TASK },
  'test/e2e/now.spec.ts': { found: ['t99'], reason: TASK },
  'test/e2e/tasks.spec.ts': { found: ['t10'], reason: TASK },
  'test/review-spec.test.ts': { found: ['t12'], reason: TASK },
  'test/task-outcome.test.ts': { found: ['t104', 't99'], reason: TASK },
  'test/tasks-server.test.ts': { found: ['t99', 't999'], reason: TASK },
  'test/tasks.test.ts': { found: ['t99'], reason: TASK },
  'test/visual/rules.spec.ts': { found: ['t999'], reason: TASK },
  'test/visual/task-proposals.spec.ts': { found: ['t41'], reason: TASK },
  'test/where-stopped.test.ts': { found: ['t102'], reason: 'a worktree folder name in a made-up path' },
  LICENSE: { found: ['Dawid'], reason: WHO },
  'package.json': { found: ['Dawid'], reason: WHO },
  'README.md': { found: ['Dawid'], reason: 'the author, credited at the foot of the README' },
};

const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' })
  .split('\0')
  .filter((file) => file !== '' && file !== 'CHANGELOG.md' && file !== 'test/work-traces.test.ts' && !BINARY.test(file));

/** Every distinct match of the pattern, per file. */
function found(): Map<string, Set<string>> {
  const all = new Map<string, Set<string>>();
  for (const file of tracked) {
    const hits = new Set(readFileSync(new URL(file, root), 'utf8').match(PATTERN) ?? []);
    if (hits.size > 0) all.set(file, hits);
  }
  return all;
}

describe('no trace of the work in the tracked tree', () => {
  it('has no task id, decision id or personal name outside the allowed list', () => {
    const stray: string[] = [];
    for (const [file, hits] of found()) {
      const allowed = ALLOWED[file]?.found ?? [];
      for (const hit of hits) if (!allowed.includes(hit)) stray.push(`${file}: ${hit}`);
    }
    assert.deepEqual(stray, [], 'say it in words (drop the id), or allow it here with the reason');
  });

  it('allows only what is still there, each with a reason', () => {
    const all = found();
    for (const [file, { found: ids, reason }] of Object.entries(ALLOWED)) {
      assert.ok(reason.length > 10, `${file} has a reason`);
      for (const id of ids) assert.ok(all.get(file)?.has(id), `${file} no longer has ${id}: take it off the list`);
    }
  });
});
