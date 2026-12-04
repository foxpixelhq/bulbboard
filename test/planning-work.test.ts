// The orchestrator's own skill, planning-work (src/planningWork.ts): written into the orchestrator's folder
// as a project skill, never into ~/.claude/skills; its kinds table comes from the one --kind reads.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { type Brief, instructions, prepareWorkspace, references } from '../src/orchestrator.ts';
import { planningWorkSkill } from '../src/planningWork.ts';
import { RISKY, RISKY_TERMS, WORKED_CASES, WORK_KINDS, analysisDecision, gateDecision, planDetails } from '../src/workKinds.ts';
import { scratch } from './helpers.ts';

const brief: Brief = { operator: 'ada', roots: ['/code'], findingsDir: '/f', maxBackground: 4, cli: 'sb', deliveryFlow: 'pull-request' };
const file = (name: string) => planningWorkSkill(brief).find((f) => path.basename(f.file) === name)?.text ?? '';
const flat = (s: string) => s.replace(/\s+/g, ' ');

describe('the planning-work skill', () => {
  it('proposes a legal research when the work touches personal data, emails, analytics or what a business must publish', () => {
    const text = flat(file('SKILL.md'));
    assert.match(text, /## The legal rule: propose a legal research/);
    assert.match(text, /When the work touches personal data \(a form, a signup, a waitlist, accounts\), emails sent to people, analytics, tracking or cookies, or what a business must publish about itself/);
    assert.match(text, /propose a legal research to ada: `bulbboard legal "<the question, in ada's words>" --repo <repo>`/);
    assert.match(text, /Start it when ada agrees, and put what it finds required into the milestone's acceptance criteria\./);
    assert.match(text, /and a legal research when the legal rule below holds/, 'the plan shown says whether one is proposed');
  });

  it('is written into the orchestrator\'s folder as a project skill, beside CLAUDE.md, and not as a global one', async () => {
    const dir = scratch(null, 'planning-work');
    await prepareWorkspace(dir, brief);
    const skillDir = path.join(dir, '.claude', 'skills', 'planning-work');
    assert.equal(readFileSync(path.join(skillDir, 'SKILL.md'), 'utf8'), file('SKILL.md'));
    assert.equal(readFileSync(path.join(skillDir, 'kinds.md'), 'utf8'), file('kinds.md'));
    // Setup copies only the skills in skills/ to ~/.claude/skills: this one is the orchestrator's alone.
    assert.equal(existsSync(new URL('../skills/planning-work', import.meta.url)), false);
    assert.doesNotMatch(readFileSync(new URL('../src/install.ts', import.meta.url), 'utf8'), /planning-work/);
  });

  it('follows Anthropic\'s skill guidance: a gerund name, a third-person description of what and when, short, one level of references', () => {
    const text = file('SKILL.md');
    const front = /^---\nname: (.+)\ndescription: (.+)\n---\n/.exec(text);
    assert.ok(front, 'frontmatter with a name and a description');
    assert.equal(front[1], 'planning-work');
    const description = front[2]!;
    assert.ok(description.length <= 1024, `${description.length} characters`);
    assert.match(description, /^Plans a request before any worker starts - decides the kind of work, whether a council analysis comes first/, 'third person, what it does first');
    assert.match(description, /Use when a request of Ada's will become tasks on the board or change files in a repo, before the first `bulbboard start`/);
    assert.doesNotMatch(description, /\b(I|you|your)\b/i, 'no first or second person');
    assert.ok(text.split('\n').length < 500, `${text.split('\n').length} lines`);
    const links = [...text.matchAll(/\]\(([^)]+)\)/g)].map((m) => m[1]);
    assert.deepEqual(links, ['kinds.md'], 'one reference, one level down');
    assert.doesNotMatch(file('kinds.md'), /\]\([^)]+\.md\)/, 'kinds.md points nowhere further');
    assert.doesNotMatch(text, /'\/|\/Users\//, 'no full command or path: CLAUDE.md gives the command');
  });

  it('decides analysis by an explicit rule, the gate council by a risk rule, and writes acceptance criteria into --details', () => {
    const text = flat(file('SKILL.md'));
    assert.match(text, /a\. It adds something others will build on: a new module, screen, game mechanic, agent or prompt\./);
    assert.match(text, /b\. It touches security, money, personal data, the build or release, or three or more modules; or a data format, storage or the architecture\./);
    assert.match(text, /c\. It is hard to undo/);
    assert.match(text, /`bulbboard council-analysis --text "<the plan>" --repo <repo> --kind <kind>`/);
    assert.match(text, /Every milestone gets the one-seat check against its task\. It also gets a council of its kind's preset when it touches security, money, personal data, the build or release, or three or more modules/);
    assert.match(text, /one `bulbboard tasks add` each, in order, with `--details`/);
    assert.match(text, /Start nothing before ada's yes/);
  });

  it('states the analysis rule in the order analysisDecision takes it: the ask, the decline, the kind\'s no, the kind\'s always, then the rules', () => {
    const text = flat(file('SKILL.md'));
    const steps = [
      /1\. Ada asked for an analysis of this request: propose one, whatever the kind says\./,
      /2\. Ada declined one for this request: no analysis\./,
      /3\. The kind's Analysis column in kinds\.md says no \(docs, research\): no analysis, even when a rule below would hold\./,
      /4\. The kind's column says always \(feature, migration, kids\): propose one\./,
      /5\. Otherwise propose one when a rule holds, else no analysis:/,
    ].map((step) => {
      const at = text.search(step);
      assert.ok(at >= 0, String(step));
      return at;
    });
    assert.deepEqual(steps, [...steps].sort((a, b) => a - b), 'in that order');
    assert.match(text, /Take the first step that decides, in this order/);
  });

  it('points only to CLAUDE.md sections that exist', () => {
    const headings = new Set([...instructions(brief).matchAll(/^## (.+)$/gm)].map((m) => m[1]));
    const pointers = [...file('SKILL.md').matchAll(/CLAUDE\.md, ([A-Z][^)]*)\)/g)].map((m) => m[1]!);
    assert.ok(pointers.length > 0, 'the skill names a section');
    for (const p of pointers) assert.ok(headings.has(p), `CLAUDE.md has no section "${p}"`);
  });

  it('says what is risky in the same words as CLAUDE.md and reference/review.md, with no "many modules" left to guess', () => {
    const texts = { skill: file('SKILL.md'), claude: instructions(brief), reference: references(brief).find((r) => r.file.endsWith('review.md'))!.text };
    for (const [name, text] of Object.entries(texts)) {
      assert.ok(flat(text).includes(RISKY), `${name} says: ${RISKY}`);
      assert.doesNotMatch(text, /many modules/, name);
    }
    for (const name of ['skill', 'reference'] as const) assert.ok(flat(texts[name]).includes(RISKY_TERMS), `${name} defines the terms`);
  });

  it('shows worked cases in kinds.md as the rules compute them', () => {
    const kinds = file('kinds.md');
    assert.match(flat(kinds), /\*\*Design work\*\* \(mockups, the look of a view, its words; kind `ux`\) is started as the design agent, `bulbboard start <repo> --role design-principal/);
    for (const { request, facts } of WORKED_CASES) {
      const row = kinds.split('\n').find((l) => l.startsWith(`| ${request} |`));
      assert.ok(row, request);
      assert.match(row, new RegExp(`\\| ${analysisDecision(facts).analysis ? 'yes' : 'no'}: `), request);
      for (const c of gateDecision(facts).commands) assert.ok(row.includes(`\`bulbboard ${c}\``), `${request}: ${c}`);
    }
  });

  it('writes details the milestone review can read: the example\'s kind and acceptance criteria parse', () => {
    const text = file('SKILL.md');
    const format = /## Details format[\s\S]*?```\n([\s\S]*?)```/.exec(text)?.[1] ?? '';
    assert.match(format, /^Kind: <kind from kinds\.md>$/m);
    assert.match(format, /^## Acceptance criteria$/m);
    const example = /## Example[\s\S]*?```\n([\s\S]*?)```/.exec(text)?.[1] ?? '';
    assert.equal(planDetails(example).kind?.id, 'game');
  });

  it('lists every kind with the preset --kind gives it, from the same table', () => {
    const kinds = file('kinds.md');
    for (const kind of WORK_KINDS) {
      const row = kinds.split('\n').find((l) => l.startsWith(`| \`${kind.id}\` |`));
      assert.ok(row, `a row for ${kind.id}`);
      assert.ok(row.includes(`| \`${kind.preset}\``), `${kind.id} gets ${kind.preset}: ${row}`);
      assert.ok(row.includes(`${kind.councilSeats} seat`), `${kind.id}: ${kind.councilSeats} seats at the gate`);
      if (kind.analysis === 'always') assert.match(row, /\| always, 3 seats \|/, kind.id);
      if (kind.analysis === 'never') assert.match(row, /\| no \|/, kind.id);
    }
    assert.match(kinds, /`bulbboard review <branch> --repo <repo> --task <id> --kind <kind> --seats <n>`/);
  });

  it('is what CLAUDE.md sends the orchestrator to when it plans work', () => {
    const board = flat(instructions(brief).split('\n## Task board\n')[1]?.split('\n## ')[0] ?? '');
    assert.match(board, /When you plan work \(a request split into tasks, a finding turned into a task, a follow-up\), run the planning-work skill \(\.claude\/skills\/planning-work\/SKILL\.md\)/);
    assert.ok(planningWorkSkill(brief).some((f) => f.file === path.join('.claude', 'skills', 'planning-work', 'SKILL.md')), 'the path CLAUDE.md names is where it is written');
  });
});
