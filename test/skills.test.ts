// The prompts Bulbboard ships to every user's sessions: the skills and the reviewer protocol, roles and presets.
// A guard over all of them (S12): frontmatter, a size budget, and every bulbboard command and
// option they name exists in `bulbboard help`. Plus the rules the audit changed, each pinned to the words that
// carry it, so a rule that goes missing fails here.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseFrontmatter } from '../src/reviewers.ts';
import { FINDING_TYPES, parseFinding } from '../src/findings.ts';
import { MAX_SEATS } from '../src/review.ts';
import { demoAgentMatrix } from '../src/demoAgents.ts';
import path from 'node:path';
import { ideasRefusal } from '../src/actions/ideas.ts';
import { PARK_FINDING } from '../src/brand.ts';
import { CLAUDE_MD_LINE, COUNCIL_SKILLS } from '../src/install.ts';
import { type Brief, ORCHESTRATOR_NAME, instructions, references } from '../src/orchestrator.ts';
import { planningWorkSkill } from '../src/planningWork.ts';
import { specSkill } from '../src/specStep.ts';
import { builtInBrief, readOnlyBrief } from '../src/workerBrief.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (file: string) => readFileSync(`${root}${file}`, 'utf8');
const names = (dir: string) => readdirSync(`${root}${dir}`).filter((f) => f.endsWith('.md')).sort();

const skills = readdirSync(`${root}skills`).sort().map((dir) => ({ file: `skills/${dir}/SKILL.md`, dir, text: read(`skills/${dir}/SKILL.md`) }));
const prompts = [
  ...names('reviewers').map((f) => `reviewers/${f}`),
  ...names('reviewers/roles').map((f) => `reviewers/roles/${f}`),
  ...names('reviewers/presets').map((f) => `reviewers/presets/${f}`),
];

// `bulbboard help`, cut into its entries: a line with two spaces of indent starts one, the lines after it belong to it.
const usage = execFileSync(process.execPath, [`${root}bin/bulbboard.mjs`, 'help'], { encoding: 'utf8' });
const entries = new Map<string, string>();
{
  let verb = '';
  for (const line of usage.split('\n')) {
    const start = /^ {2}(\S+)/.exec(line);
    if (start) verb = start[1]!;
    if (verb) entries.set(verb, `${entries.get(verb) ?? ''}\n${line}`);
  }
}
/** The text of every entry a command's options may come from: the council commands share their options. */
const FAMILY = ['council-review', 'review', 'council-analysis'];
const usageOf = (verb: string) => (FAMILY.includes(verb) ? FAMILY : [verb]).map((v) => entries.get(v) ?? '').join('\n');
const hasFlag = (text: string, flag: string) => new RegExp(`${flag}(?![a-z-])`).test(text);

/** Every `bulbboard <verb> ...` a text names: inline in backticks, or as a line of a code block. */
function commands(text: string): string[] {
  const inline = [...text.matchAll(/`(bulbboard [^`]+)`/g)].map((m) => m[1]!);
  const fenced = [...text.matchAll(/^bulbboard .+$/gm)].map((m) => m[0]);
  return [...inline, ...fenced].map((c) => c.replace(/\s+#.*$/, ''));
}

describe('every skill', () => {
  for (const { file, dir, text } of skills) {
    it(`${file}: valid frontmatter, a trigger-first description, and a size within budget`, () => {
      const parsed = parseFrontmatter(text);
      assert.ok(parsed, 'frontmatter parses');
      assert.deepEqual(Object.keys(parsed.fields).sort(), ['description', 'name']);
      assert.equal(parsed.fields.name, dir, 'name is the folder');
      assert.match(parsed.fields.name!, /^bulbboard-[a-z0-9-]{1,54}$/, 'the prefix keeps it from sharing a name with a skill of the person\'s own');
      const description = parsed.fields.description!;
      assert.ok(description.length > 0 && description.length <= 1024, `${description.length} characters`);
      assert.match(description, /^Use (when|before) /);
      assert.doesNotMatch(description, /\b(you|your)\b/i, 'the description is third person (it is in every session\'s context)');
      assert.doesNotMatch(description, /[<>]/);
      assert.match(parsed.body, /^# /, 'the body follows the frontmatter');
      assert.ok(text.split('\n').length <= 120, 'at most 120 lines');
      assert.ok(Buffer.byteLength(text) <= 9000, 'at most 9000 bytes');
    });
  }

  it('name the CLI the same way: the full path from the brief first, and the fix for all three install paths', () => {
    for (const { file, text } of skills.filter((s) => s.dir !== 'bulbboard-park-finding')) {
      const flat = text.replace(/\s+/g, ' ');
      assert.match(flat, /gives it as a full path \(`'<node>' '<script>'`\)/, file);
      assert.match(flat, /`bulbboard setup` from a Homebrew or npm install, or `npm run setup` in a clone/, file);
    }
  });
});

describe('the skills a session is told to use', () => {
  it('names in every text a session reads only skills that exist: a folder of skills/ or a project skill Bulbboard writes', () => {
    const brief: Brief = { operator: 'Ada', roots: ['/code'], findingsDir: '/f', maxBackground: 4, cli: 'bulbboard', deliveryFlow: 'pull-request' };
    const project = [...planningWorkSkill(brief), ...specSkill(brief)];
    const known = new Set([...skills.map((s) => s.dir), ...project.map((f) => f.file.split(path.sep)[2]!)]);
    const texts: Array<[string, string]> = [
      ['the orchestrator instructions', instructions(brief)],
      ...references(brief).map((r): [string, string] => [`orchestrator ${r.file}`, r.text]),
      ...project.map((f): [string, string] => [`orchestrator ${f.file}`, f.text]),
      ['the worker brief', builtInBrief('Ada', undefined, { findingsDir: '/f' })],
      ['the read-only brief', readOnlyBrief('Ada')],
      ['the CLAUDE.md line', CLAUDE_MD_LINE],
      ['the Roadmap refusal', ideasRefusal('Ada', 'add an idea')],
      ...skills.flatMap((s) => readdirSync(`${root}skills/${s.dir}`).map((f): [string, string] => [`skills/${s.dir}/${f}`, read(`skills/${s.dir}/${f}`)])),
    ];
    // Words before "skill" that are no name: "the skill", "a skill".
    const notNames = new Set(['the', 'a', 'an', 'this', 'that', 'its', 'each', 'every', 'one', 'own', 'any']);
    let seen = 0;
    for (const [where, text] of texts) {
      const tokens = [...text.matchAll(/bulbboard-[a-z-]*[a-z]/g)].map((m) => m[0]).filter((t) => t !== ORCHESTRATOR_NAME);
      const mentions = [...text.matchAll(/`?([\w:-]+)`?\s+skill\b/g)].map((m) => m[1]!).filter((n) => !notNames.has(n.toLowerCase()));
      for (const name of [...tokens, ...mentions]) {
        seen++;
        assert.ok(known.has(name), `${where} names the skill ${name}, which is not one of ${[...known].join(', ')}`);
      }
    }
    assert.ok(seen >= 10, `only ${seen} names found: the scan is broken`);
    for (const name of [PARK_FINDING, ...COUNCIL_SKILLS]) assert.ok(known.has(name), `${name} is a folder of skills/`);
  });
});

describe('every skill and reviewer prompt', () => {
  const files = [...skills.map((s) => s.file), ...prompts];

  it('names only bulbboard commands that exist, with options that command has', () => {
    let seen = 0;
    for (const file of files) {
      for (const command of commands(read(file))) {
        const verb = /^bulbboard ([a-z][a-z-]*)/.exec(command)?.[1];
        if (!verb) continue;
        seen++;
        assert.ok(entries.has(verb), `${file}: bulbboard ${verb} is not in bulbboard help`);
        for (const flag of command.match(/--[a-z][a-z-]*/g) ?? []) assert.ok(hasFlag(usageOf(verb), flag), `${file}: ${flag} is not an option of bulbboard ${verb}: ${command}`);
      }
    }
    assert.ok(seen >= 25, `only ${seen} commands found: the scan is broken`);
  });

  it('name only options that bulbboard help knows, also outside a command line', () => {
    for (const { file, text } of skills) {
      for (const flag of new Set(text.match(/--[a-z][a-z-]*/g) ?? [])) assert.ok(hasFlag(usage, flag), `${file}: ${flag}`);
    }
  });
});

describe('the reviewer files', () => {
  it('give every role and preset parseable frontmatter and keep each file within budget', () => {
    for (const f of names('reviewers/roles')) {
      const text = read(`reviewers/roles/${f}`);
      const parsed = parseFrontmatter(text);
      assert.ok(parsed, f);
      assert.equal(parsed.fields.id, f.replace(/\.md$/, ''), `${f}: id is the file name`);
      assert.ok(parsed.fields.lane, `${f}: a lane`);
      assert.ok(text.split('\n').length <= 80 && Buffer.byteLength(text) <= 6000, `${f}: at most 80 lines and 6000 bytes`);
    }
    for (const f of names('reviewers/presets')) {
      const parsed = parseFrontmatter(read(`reviewers/presets/${f}`));
      assert.ok(parsed?.fields.roles, `${f}: roles`);
    }
    for (const f of names('reviewers')) assert.ok(Buffer.byteLength(read(`reviewers/${f}`)) <= 12000, `${f}: at most 12000 bytes`);
  });

  it('give the roles the audit named a bullet that says what MUST, SHOULD and CONSIDER mean in the lane', () => {
    const named = ['staff-engineer', 'accessibility-specialist', 'design-principal', 'infra-engineer', 'product-lead', 'prompt-eval-reviewer', 'developmental-editor', 'rights-counsel', 'ai-solution-researcher', 'game-developer', 'level-designer', 'platform-strategist', 'monetization-strategist'];
    for (const f of names('reviewers/roles')) {
      const text = read(`reviewers/roles/${f}`);
      if (named.includes(f.replace(/\.md$/, ''))) assert.match(text, /^- Severity in this lane: MUST [^]*?; SHOULD [^]*?; (?:naming, comments, magic values and\s+pattern choice are )?CONSIDER/m, `${f}: the severity bullet`);
    }
  });
});

describe('the demo', () => {
  it('shows bulbboard-park-finding with the description its skill file has', () => {
    const rows = demoAgentMatrix([{ path: '/code/storefront', name: 'storefront' }], Date.now()).skills.rows;
    const row = rows.find((r) => r.name === 'bulbboard-park-finding');
    assert.ok(row, 'the demo lists it');
    assert.equal(row.fullDescription, parseFrontmatter(read('skills/bulbboard-park-finding/SKILL.md'))!.fields.description);
    assert.match(row.description, /^Use when a session notices /, 'the short one opens the same way');
  });
});

describe('the council skills and the CLI', () => {
  it('list the presets that exist, and the seat limit the CLI has', () => {
    const review = read('skills/bulbboard-council-review/SKILL.md');
    const line = /`--preset P`: ([^\n]+)/.exec(review)![1]!;
    const listed = [...line.matchAll(/`([a-z]+)`/g)].map((m) => m[1]!).sort();
    assert.deepEqual(listed, names('reviewers/presets').map((f) => f.replace(/\.md$/, '')));
    assert.match(review, new RegExp(`--seats N\` \\(1-${MAX_SEATS}\\)`));
  });

  it('give bulbboard-park-finding an example finding that Bulbboard accepts', () => {
    const skill = read('skills/bulbboard-park-finding/SKILL.md');
    const json = /```json\n([^]*?)\n```/.exec(skill)![1]!;
    const finding = parseFinding('example.json', json);
    assert.ok((FINDING_TYPES as readonly string[]).includes(finding.type));
    assert.match(skill, /`type`: one of `bug`, `ux`, `security`, `test-gap`, `tech-debt`/);
  });
});

/** The words that carry a rule the audit changed. Each is a rule a person or a model follows, so the text is what to check. */
const RULES: Array<[string, RegExp, string]> = [
  // Skills (S1, S3, S5, S6, S7, S8, S9, S10)
  ['skills/bulbboard-park-finding/SKILL.md', /the one your Bulbboard brief names, else the `findingsDir` in `~\/\.config\/bulbboard\/settings\.json`, else `~\/\.claude\/findings\/`/, 'S1: the findings folder is the one the brief names, else the one setup saved'],
  ['skills/bulbboard-backlog-cleanup/SKILL.md', /If it prints `A guardrail like it is already <id>`, nothing new was\s+added: keep that id, retire only the others/, 'S3: a guardrail merge cannot retire the only copy'],
  ['skills/bulbboard-backlog-cleanup/SKILL.md', /`status` is `new`, `proposed` or `accepted`[^]*skip `done` and\s+`dropped`/, 'S5: closed findings are not read again'],
  ['skills/bulbboard-backlog-cleanup/SKILL.md', /Close it yourself: `bulbboard findings status <file> dropped` \(or `done` for one that was fixed\)/, 'S5: how a finding gets closed'],
  ['skills/bulbboard-backlog-cleanup/SKILL.md', /`bulbboard tasks add "Security fix in <module>" --details\s+"<evidence>" --repo <repo>`: a neutral title, no `--note`/, 'S6: a security finding becomes a task without a note'],
  ['skills/bulbboard-backlog-cleanup/SKILL.md', /## 0\. Read first\n\nRun `bulbboard decisions` and `bulbboard tasks`\. No proposal may go against a decision in force/, 'S7: decisions and the board are read first'],
  ['skills/bulbboard-backlog-cleanup/SKILL.md', /`findings\[\]` with `section`, `n` and `title`; a follow-up round's `earlier\[\]` marks/, 'S10: result.json as it is'],
  ['skills/bulbboard-council-review/SKILL.md', /name it by\s+section and number \(`MUST 2: PROPOSE FIX \.\.\.`\), ESCALATE first, then PROPOSE FIX/, 'S8: the answer format of the orchestrator'],
  ['skills/bulbboard-council-review/SKILL.md', /If `wait` exits 1 \(`Still working\s+after 540 s`\), run the same `wait` again/, 'S9: a long wait is not a failure'],
  ['skills/bulbboard-council-analysis/SKILL.md', /If `wait` exits 1 \(`Still\s+working after 540 s`\), run the same `wait` again/, 'S9: a long wait is not a failure'],
  // Protocols and merge
  ['reviewers/MERGE.md', /Keep these headings and the verdict line in English/, 'headings stay English'],
  ['reviewers/ANALYSIS-MERGE.md', /Keep these headings and the verdict line in English/, 'headings stay English'],
  ['reviewers/PROTOCOL.md', /where your role file says that an unverified claim\s+the work depends on is a MUST \(the fact checker and the mechanism engineer\), it is a MUST/, 'the exception for an unverified claim'],
  ['reviewers/ANALYSIS.md', /where your role file says that an unverified claim the plan depends on is a MUST \(the fact\s+checker and the mechanism engineer\), it is a MUST/, 'the exception for an unverified claim'],
  ['reviewers/MERGE.md', /confirm that\s+the claim is quoted correctly and that no source for it is in the folder/, 'how the coordinator checks it'],
  ['reviewers/ANALYSIS-MERGE.md', /confirm that the claim is quoted correctly and that no source for it is in the\s+folder/, 'how the coordinator checks it'],
  ['reviewers/PROTOCOL.md', /When you are the only seat \(REVIEW\.md says so\), nobody else looks/, 'a lone seat knows it is alone'],
  ['reviewers/PROTOCOL.md', /\*\*Do the review yourself\.\*\* Start no subagents/, 'no subagents'],
  ['reviewers/ANALYSIS.md', /\*\*Do the analysis yourself\.\*\* Start no subagents/, 'no subagents'],
  ['reviewers/ANALYSIS.md', /\*\*Your role file is written for reviewing finished work\.\*\*[^]*start your RECOMMENDATION with it/, 'how an analysis seat reads its role'],
  ['reviewers/PROTOCOL.md', /\*\*Judge the change, not the codebase\.\*\*[^]*marked "not from this change"/, 'old problems are not findings against the change'],
  ['reviewers/MERGE.md', /Each finding stands once, numbered from 1, under Must fix, Should or Consider/, 'findings are numbered once'],
  ['reviewers/ANALYSIS-MERGE.md', /Each finding stands once, numbered from 1, under Must address, Should or Consider/, 'findings are numbered once'],
  // Roles
  ['reviewers/roles/qa-architect.md', /For any other\s+project, hold the tests to that project's own standard[^]*do not ask for Bulbboard's per-diff results/, 'the per-diff standard is Bulbboard\'s own'],
  ['reviewers/roles/qa-architect.md', /Where the project has such a suite \(in Bulbboard: `npm run test:visual`/, 'the visual suite is asked for only where there is one'],
  ['reviewers/roles/design-principal.md', /\(Bulbboard's `npm run test:visual`, for example,/, 'Bulbboard\'s screenshots are an example'],
  ['reviewers/roles/design-principal.md', /read the product's design system[^]*By default it is `docs\/design-system\.md`[^]*A deviation is a finding\.[^]*A new pattern goes into the design system in the same change\.[^]*No design system: propose one first\./, 'the design system first, and the work held to it'],
  ['reviewers/roles/copy-editor.md', /^lane: .* in the language the text is written in\.$/m, 'any language'],
  ['reviewers/roles/copy-editor.md', /the user's language as REVIEW\.md names it/, 'the user\'s language as the brief names it'],
  ['reviewers/roles/localization-reviewer.md', /^lane: Every language version against the source/m, 'any language'],
  ['reviewers/roles/localization-reviewer.md', /the user's language as REVIEW\.md names it/, 'the user\'s language as the brief names it'],
  ['reviewers/roles/ai-solution-researcher.md', /voices in the work's languages/, 'any language'],
  ['reviewers/presets/text.md', /in any language: language first/, 'any language'],
];

describe('the rules the audit changed', () => {
  for (const [file, pattern, why] of RULES) {
    // Lines wrap, so a rule is found in the text as written or with its line breaks flattened.
    it(`${file}: ${why}`, () => {
      const text = read(file);
      assert.ok(pattern.test(text) || pattern.test(text.replace(/\s+/g, ' ')), `${pattern}`);
    });
  }

  it('no longer tells the coordinator to translate the report headings', () => {
    for (const f of ['MERGE.md', 'ANALYSIS-MERGE.md']) assert.doesNotMatch(read(`reviewers/${f}`), /headings translated/);
  });

  it('gives the exception to the roles that ask for it, and no others', () => {
    const asks = names('reviewers/roles').filter((f) => /Unverified claims that[^.]*are a MUST|MUST that blocks the work/.test(read(`reviewers/roles/${f}`)));
    assert.deepEqual(asks, ['fact-checker.md', 'mechanism-engineer.md']);
  });

  it('shows in the merge example the headings the merged report really has', () => {
    for (const [f, must] of [['MERGE.md', 'Must fix'], ['ANALYSIS-MERGE.md', 'Must address']] as const) {
      const text = read(`reviewers/${f}`);
      const example = /<example>\n([^]*?)<\/example>/.exec(text)![1]!;
      for (const heading of example.match(/^## .+$/gm)!) assert.ok(text.indexOf(`\n${heading}\n`) < text.indexOf('<example>'), `${f}: ${heading} is a heading of the report`);
      assert.match(example, new RegExp(`^## ${must}$`, 'm'));
    }
  });
});
