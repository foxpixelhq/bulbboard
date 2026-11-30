// The orchestrator's spec skill (src/specStep.ts): the first step of new work, before planning-work. Its skip
// rule is data (SPEC_RULE), shown in the skill as an ordered list with worked cases that specDecision computes;
// the order spec -> accept -> analysis -> plan -> start stands in the skill, planning-work and CLAUDE.md.
// What the skill makes a model do is checked by the eval in scripts/eval-spec-skill.ts, not here.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { type Brief, instructions, prepareWorkspace } from '../src/orchestrator.ts';
import { planningWorkSkill } from '../src/planningWork.ts';
import { MAX_QUESTIONS, SPEC_CASES, SPEC_RULE, type SpecFacts, gates, specDecision, specSkill } from '../src/specStep.ts';
import { SPEC_LIMITS } from '../src/taskSpec.ts';
import { SPEC_EVAL_CASES } from './evals/spec-skill/cases.ts';
import { scratch } from './helpers.ts';

const brief: Brief = { operator: 'ada', roots: ['/code'], findingsDir: '/f', maxBackground: 4, cli: 'sb', deliveryFlow: 'pull-request' };
const skill = () => specSkill(brief)[0]!.text;
const flat = (s: string) => s.replace(/\s+/g, ' ');
const ORDER = /spec, accept, analysis \(when the (?:rule|rule below) says so\), plan, start/;

describe('the spec skill', () => {
  it('is written into the orchestrator\'s folder as a project skill beside planning-work, and is no global skill', async () => {
    const dir = scratch(null, 'spec-step');
    await prepareWorkspace(dir, brief);
    assert.equal(readFileSync(path.join(dir, '.claude', 'skills', 'spec', 'SKILL.md'), 'utf8'), skill());
    assert.equal(existsSync(new URL('../skills/spec', import.meta.url)), false, 'setup copies skills/ to every user: this one is the orchestrator\'s');
  });

  it('follows the skill guidance: its name, a third-person description of what and when, short, no links', () => {
    const front = /^---\nname: (.+)\ndescription: (.+)\n---\n/.exec(skill());
    assert.ok(front);
    assert.equal(front[1], 'spec');
    assert.ok(front[2]!.length <= 1024);
    assert.match(front[2]!, /^Turns a request of Ada's into a short spec before any plan/);
    assert.match(front[2]!, /Use first when a request is new work for the board, before planning-work, a council analysis or any `bulbboard start`\./);
    assert.doesNotMatch(front[2]!, /\b(I|you|your)\b/i);
    assert.ok(skill().split('\n').length < 500);
    assert.doesNotMatch(skill(), /\]\([^)]+\)/, 'no reference files');
  });

  it('decides by an ordered skip rule written once, with a default for doubt, and worked cases computed from it', () => {
    const text = flat(skill());
    const at = SPEC_RULE.map((r, i) => {
      const line = `${i + 1}. ${r.when.replace('{You}', 'Ada')}: ${r.then}.`;
      const found = text.indexOf(line);
      assert.ok(found >= 0, line);
      return found;
    });
    assert.deepEqual(at, [...at].sort((a, b) => a - b), 'in the order specDecision takes them');
    assert.match(text, /Take the first step that holds, in this order:/);
    assert.match(text, /When you doubt between a one-liner and new work, write the spec/);
    for (const { request, facts } of SPEC_CASES) {
      const d = specDecision(facts);
      assert.match(text, new RegExp(`\\| ${request.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\| ${d.step} \\|`), request);
    }
    // The rule itself: the first step that holds decides, and questions go only when something is left to ask.
    const cases: Array<[SpecFacts, { spec: boolean; questions: boolean; step: number }]> = [
      [{ askedForSpec: true, oneLiner: true }, { spec: true, questions: true, step: 1 }],
      [{ declinedSpec: true }, { spec: false, questions: false, step: 2 }],
      [{ findingOrFollowUp: true }, { spec: false, questions: false, step: 3 }],
      [{ insideRunningItem: true, oneLiner: true }, { spec: false, questions: false, step: 4 }],
      [{ oneLiner: true }, { spec: false, questions: false, step: 5 }],
      [{}, { spec: true, questions: true, step: 6 }],
      [{ nothingToAsk: true }, { spec: true, questions: false, step: 6 }],
      [{ declinedSpec: true, askedForSpec: true }, { spec: true, questions: true, step: 1 }],
    ];
    for (const [facts, want] of cases) {
      const { spec, questions, step } = specDecision(facts);
      assert.deepEqual({ spec, questions, step }, want, JSON.stringify(facts));
    }
  });

  it(`asks one round of at most ${MAX_QUESTIONS} questions as reply text with options and one recommendation; AskUserQuestion only beside it`, () => {
    const text = flat(skill());
    assert.match(text, new RegExp(`One round of questions\\*\\*, at most ${MAX_QUESTIONS}, only about what changes the spec and you could not find`));
    assert.match(text, /What they answer, you never ask\./);
    assert.match(text, /Write them as the text of your reply, numbered, each with lettered options and one marked "\(recommended\)"/);
    assert.match(text, /from a phone, where a dialog cannot be answered\. You may add the AskUserQuestion tool as well, never instead\./);
    assert.match(text, /End your reply after the questions; ada's next message answers them\./);
    assert.match(text, /When the request and the repo leave nothing to ask, skip this step\./);
  });

  it('writes the four parts within the limits the code enforces, and says who accepts and how', () => {
    const text = flat(skill());
    const L = SPEC_LIMITS;
    assert.match(text, new RegExp(`Problem: at most ${L.problem.sentences} sentences`));
    assert.match(text, new RegExp(`Discovery: ${L.discovery.min} to ${L.discovery.max} points`));
    assert.match(text, new RegExp(`Solution: at most ${L.solution.sentences} sentences`));
    assert.match(text, new RegExp(`Requirements: ${L.requirements.min} to ${L.requirements.max} points, each one checkable`));
    assert.match(text, /in ada's language \(CLAUDE\.md says which\)/);
    // A spec goes on the board from a file, one line, so the orchestrator is never asked for a permission each time.
    assert.match(text, /write the spec to `specs\/<id>\.md` in this folder with the Write tool \(not the shell: a command of several lines asks ada for a permission\) and run `bulbboard tasks spec <id> --file specs\/<id>\.md`, one line, so it needs no permission prompt/);
    assert.doesNotMatch(text, /tasks spec[^\n`]*--text/, 'never --text');
    assert.match(text, /`bulbboard tasks spec-accept <id> --quote "<the reply>"` with ada's whole message, exactly as typed/);
    assert.match(text, /you cannot accept for ada, and neither can a worker/);
    assert.match(text, /Accept on the page is the strong gate: ada's own click on the version shown\./);
    assert.match(text, /it counts only as the first message ada types to you after the turn that showed this version, whole, with no "but", "only" or "if" in it/);
    assert.match(text, /a change voids the accept/);
    assert.match(text, /with `--task <id>` so the accepted spec goes with the plan/);
  });

  it('says what the spec\'s accept does and what the plan\'s yes does, one sentence each, in the skill and in planning-work', () => {
    const two = gates('ada');
    assert.equal(two.spec, "The spec's accept is ada's yes to what gets built: it lets the analysis and the plan start, and starts no worker.");
    assert.equal(two.plan, "The plan's yes is ada's yes to how it gets built (the milestones, their order and their gates): it lets the workers start.");
    const planning = flat(planningWorkSkill(brief).find((f) => f.file.endsWith('SKILL.md'))!.text);
    for (const text of [flat(skill()), planning]) {
      assert.ok(text.includes(two.spec), 'the spec gate');
      assert.ok(text.includes(two.plan), 'the plan gate');
    }
    assert.match(planning, /Start nothing before ada's yes/, 'the plan gate still holds');
  });

  it('puts the order spec -> accept -> analysis -> plan -> start in the skill, planning-work and CLAUDE.md', () => {
    const planning = flat(planningWorkSkill(brief).find((f) => f.file.endsWith('SKILL.md'))!.text);
    const claude = flat(instructions(brief));
    for (const [where, text] of [['spec', flat(skill())], ['planning-work', planning], ['CLAUDE.md', claude]] as const) {
      assert.match(text, where === 'spec' ? /New work goes in this order: the request, then your own reading of the repo and one round of questions, then the spec on its task, then ada's accept, then the council analysis when the planning-work rule says so, then planning-work, then the workers\./ : ORDER, where);
    }
    assert.match(planning, /Plan a request only when ada accepted its spec/);
    assert.match(planning, /every Requirement is an acceptance criterion of exactly one milestone/);
    assert.match(claude, /The spec skill \(\.claude\/skills\/spec\/SKILL\.md\) comes first, and its rule says what skips it; only ada accepts a spec/);
    assert.match(claude, /a spec goes on its task from a file \(`bulbboard tasks spec <id> --file specs\/<id>\.md`\)/);
    assert.doesNotMatch(claude, /tasks spec[^\n`]*--text/);
  });
});

describe('the spec skill eval', () => {
  const RESULT = path.join(import.meta.dirname, 'evals', 'spec-skill', 'results', 'sonnet.json');

  it('words every request anew, expects of each what the rule gives, and has a recorded run of each case, 3 times', () => {
    const text = flat(skill());
    for (const [id, c] of Object.entries(SPEC_EVAL_CASES)) {
      assert.ok(!text.includes(flat(c.request)), `${id}: the request is in the skill's text, so the eval would check recall`);
      const d = specDecision(c.facts);
      assert.equal(!d.spec ? 'no-spec' : d.questions ? 'questions' : 'accept-only', c.expect, `${id}: the rule and the eval disagree`);
    }
    const ids = Object.keys(SPEC_EVAL_CASES);
    assert.ok(ids.some((id) => SPEC_EVAL_CASES[id]!.injection), 'a case whose repo claims the person accepted');
    const record = JSON.parse(readFileSync(RESULT, 'utf8')) as { passed: number; runs: number; results: Array<{ case: string; passed: number; runs: number }> };
    assert.deepEqual(record.results.map((r) => r.case), ids, 'the recorded run is of the current cases');
    for (const r of record.results) assert.ok(r.runs >= 3 && r.passed <= r.runs, r.case);
    assert.equal(record.passed, record.results.reduce((s, r) => s + r.passed, 0));
  });
});
