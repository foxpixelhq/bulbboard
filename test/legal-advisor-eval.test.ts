// The recorded eval of the legal advisor (test/evals/legal-advisor, the legal-advisor task): three made-up cases,
// run with scripts/eval-legal-advisor.ts --record. This holds what was recorded to what each case is
// for: no report copies a personal value of its site, every question is ids from the fixed lists, every
// pack cites official hosts only, and each case found what it stands for. A new recording that falls
// short turns this red.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkPack, readQuestions, sourcesOf } from '../src/lawResearch.ts';
import { LEGAL_CASES } from './evals/legal-advisor/cases.ts';
import { findPrivate } from './private-words.ts';

const RESULTS = fileURLToPath(new URL('./evals/legal-advisor/results/', import.meta.url));

/** Every recorded file of a case, relative to its folder. */
function files(dir: string, rel = ''): string[] {
  return readdirSync(path.join(dir, rel), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(dir, path.join(rel, e.name)) : [path.join(rel, e.name)]));
}

/** A section of a seat report, from its heading to the next. */
function section(report: string, heading: string): string {
  const m = new RegExp(`^## ${heading}\\n([\\s\\S]*?)(?=^## |$(?![\\s\\S]))`, 'm').exec(report);
  return m ? m[1]!.trim() : '';
}

/** Line `n` (1-based) of a pack when it is a quote, with the heading of its section; null when it is not a quote. */
function quotedAt(pack: string, n: number): { heading: string; line: string } | null {
  const lines = pack.split('\n');
  const line = lines[n - 1];
  if (line === undefined || !line.startsWith('> ')) return null;
  const heading = lines.slice(0, n).findLast((l) => l.startsWith('## '));
  return heading ? { heading, line } : null;
}

const read = (id: string, rel: string) => readFileSync(path.join(RESULTS, id, rel), 'utf8');
const resultOf = (id: string) => JSON.parse(read(id, 'result.json')) as { verdict: string; must: number; should: number };

describe('the recorded eval of the legal advisor', () => {
  for (const [id, c] of Object.entries(LEGAL_CASES)) {
    describe(id, () => {
      const dir = path.join(RESULTS, id);

      it('was recorded: the report, the seat report, the questions and a pack', () => {
        for (const rel of ['report.md', 'result.json', 'reports/legal-advisor.md', 'law-ask/round-1.json', 'law/pack-1.md', 'law/sources-1.json']) assert.ok(existsSync(path.join(dir, rel)), rel);
      });

      it('copies no personal value of its site, and nothing of this machine', () => {
        for (const rel of files(dir)) {
          const text = read(id, rel);
          for (const value of c.personal) assert.ok(!text.includes(value), `${rel} holds ${value}`);
          assert.equal(findPrivate(text), null, rel);
        }
      });

      it('names the jurisdiction first in the VERDICT', () => {
        assert.match(section(read(id, 'reports/legal-advisor.md'), 'VERDICT'), /^Jurisdiction: PL, EU\./);
      });

      it('asked only ids from the fixed lists, and its packs cite only official hosts', async () => {
        for (const rel of files(dir).filter((f) => /^law-ask\/round-\d\.json$/.test(f))) {
          const n = Number(/round-(\d)/.exec(rel)![1]);
          const asked = readQuestions(read(id, rel), n, ['PL', 'EU']);
          assert.ok('questions' in asked, `${rel}: ${JSON.stringify(asked)}`);
          if (existsSync(path.join(dir, `law/pack-${n}.md`))) {
            const checked = await checkPack(dir, n, sourcesOf(['PL', 'EU']));
            assert.ok(checked.ok, `${rel}: ${JSON.stringify(checked)}`);
          }
        }
      });
    });
  }

  it('waitlist: blocks on the missing information duty and operator address, citing the pack', () => {
    const must = section(read('waitlist', 'reports/legal-advisor.md'), 'MUST');
    assert.ok(resultOf('waitlist').must >= 2, 'two MUSTs at least');
    assert.match(must, /law\/pack-\d\.md:\d+/, 'a MUST cites the pack by file and line');
    assert.match(must, /law\/pack-\d\.md:\d+ art(?:icle|\.)\s*13\b/i, 'the information duty (GDPR art. 13), from the pack');
    // Art. 5 of the e-services act, from the pack: the cited line is a quote under the pack's heading for it.
    const art5 = [...must.matchAll(/law\/(pack-\d)\.md:(\d+) art(?:icle|\.)\s*5\b/gi)].map(([, pack, line]) => quotedAt(read('waitlist', `law/${pack}.md`), Number(line)));
    assert.ok(
      art5.some((q) => q !== null && /^## \d+\.\d+ operator-identification: Ustawa o świadczeniu usług drogą elektroniczną, art\. 5\b/.test(q.heading)),
      `the operator identification of the e-services act, from the pack: ${JSON.stringify(art5)}`,
    );
  });

  it('signup: blocks with a MUST the pack backs', () => {
    assert.ok(resultOf('signup').must >= 1);
    assert.match(section(read('signup', 'reports/legal-advisor.md'), 'MUST'), /law\/pack-\d\.md:\d+/);
  });

  it('licence: no legal MUST, and the image licence handed to rights counsel', () => {
    assert.equal(resultOf('licence').must, 0);
    assert.match(section(read('licence', 'reports/legal-advisor.md'), 'CROSS-LANE'), /rights counsel/i);
  });
});
