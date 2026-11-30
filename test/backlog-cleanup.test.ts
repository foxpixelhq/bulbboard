// The bulbboard-backlog-cleanup skill: its file, and the line in the orchestrator's brief that runs it when a
// plan item closes. That setup installs it is in install.test.ts, with the other global skills.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseFrontmatter } from '../src/reviewers.ts';
import { instructions } from '../src/orchestrator.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const skill = readFileSync(`${root}skills/bulbboard-backlog-cleanup/SKILL.md`, 'utf8');
const help = readFileSync(`${root}bin/bulbboard.mjs`, 'utf8');

describe('the bulbboard-backlog-cleanup skill file', () => {
  it('has frontmatter with its name and a description that says when to use it', () => {
    const parsed = parseFrontmatter(skill);
    assert.ok(parsed, 'frontmatter parses');
    assert.deepEqual(Object.keys(parsed.fields).sort(), ['description', 'name']);
    assert.equal(parsed.fields.name, 'bulbboard-backlog-cleanup');
    assert.match(parsed.fields.description!, /^Use when /);
    assert.ok(parsed.body.startsWith('# Backlog cleanup'), 'the body follows the frontmatter');
  });

  it('asks for at most 5 proposals and changes nothing before a yes', () => {
    assert.match(skill, /At most 5, strongest first/);
    assert.match(skill, /Read-only/);
    assert.match(skill, /Never retire or promote by yourself/);
  });

  it('names only bulbboard commands that exist', () => {
    const verbs = new Set([...skill.matchAll(/`bulbboard ([a-z]+)(?: ([a-z]+))?/g)].map((m) => m[1]!));
    assert.ok(verbs.size >= 5, [...verbs].join(' '));
    for (const verb of verbs) assert.match(help, new RegExp(`^  ${verb}[ \\n]`, 'm'), `bulbboard ${verb}`);
  });
});

describe('the bulbboard-backlog-cleanup full sweep', () => {
  const flat = skill.replace(/\s+/g, ' ');
  const sweepFile = readFileSync(`${root}skills/bulbboard-backlog-cleanup/full-sweep.md`, 'utf8');
  const sweep = sweepFile.replace(/\s+/g, ' ');

  it('is a mode of this skill: the description names the whole Inbox next to the plan-item trigger, and SKILL.md points one level down to full-sweep.md', () => {
    const { description } = parseFrontmatter(skill)!.fields;
    assert.match(description!, /a plan item \(a numbered top-level task\) done and accepted by the user/);
    assert.match(description!, /clean up the whole Inbox \(a full sweep\)/);
    assert.match(flat, /## Full sweep \(the user asks to clean up the whole Inbox\) Read `full-sweep\.md` in this folder and follow it; steps 0 to 4 above still apply/);
    assert.ok(sweepFile.startsWith('# Full sweep'), 'the file has its own heading');
    assert.ok(sweepFile.split('\n').length < 500, 'under 500 lines, as skill guidance asks');
  });

  it('names only bulbboard commands that exist', () => {
    const verbs = new Set([...sweepFile.matchAll(/`bulbboard ([a-z]+)/g)].map((m) => m[1]!));
    assert.ok(verbs.has('reviews'), [...verbs].join(' '));
    for (const verb of verbs) assert.match(help, new RegExp(`^  ${verb}[ \\n]`, 'm'), `bulbboard ${verb}`);
  });

  it('lifts the cap of 5 and skips nothing, but keeps the default mode at 5', () => {
    assert.match(sweep, /there is no cap of 5 and nothing in the Inbox is skipped/);
    assert.match(flat, /At most 5, strongest first/);
  });

  it('ends every finding as done, dropped or still holds, each with its evidence, and edits only three fields', () => {
    assert.match(sweep, /\*\*done:\*\* the fix is in the code, a commit or a test\. Set `status` to `done`, `updatedAt` to now \(ISO time\) and `resolution` to the evidence/);
    assert.match(sweep, /\*\*dropped:\*\* it no longer applies[^]*duplicates another finding \(keep one and name it\)/);
    assert.match(sweep, /\*\*still holds:\*\* leave it `new`[^]*`file:line` proof from the code now, grouped by theme/);
    assert.match(sweep, /A fix that exists only on an unmerged branch still holds/);
    assert.match(sweep, /Edit a finding's JSON only in `status`, `updatedAt` and `resolution`; keep every other field\. Never close a security finding without code evidence/);
  });

  it('marks a review outdated only when merged, released and its MUSTs answered, and never imitates the page to mark it read', () => {
    assert.match(sweep, /outdated when its branch is merged into the default branch and released/);
    assert.match(sweep, /every MUST finding was fixed or answered/);
    assert.match(sweep, /Keep a review unread when it has an open MUST nobody answered/);
    assert.match(sweep, /Marking a review read is a page-only action[^]*you must not imitate the page to get around it/);
  });

  it('changes no guardrail, and works in the order read, findings, reviews, guardrails, the rest, report', () => {
    assert.match(sweep, /\*\*Guardrails\*\* \(step 1\), changing nothing: only the user approves/);
    const order = ['**Read first**', '**Findings, in parallel.**', '**Reviews.**', '**Guardrails**', '**Everything else the Inbox shows:**', '**Report**'].map((s) => sweep.indexOf(s));
    assert.ok(order.every((at) => at > 0), order.join(' '));
    assert.deepEqual([...order].sort((a, b) => a - b), order);
  });
});

describe('the orchestrator brief', () => {
  it('runs the skill in the Task board section when a numbered top-level task is done and accepted', () => {
    const text = instructions({ operator: 'Ada', roots: ['/code'], findingsDir: '/f', maxBackground: 4, cli: 'sb', deliveryFlow: 'pull-request' });
    const line = /When a plan item \(a numbered top-level task\) is done and Ada\s+accepted it, run the bulbboard-backlog-cleanup skill and bring Ada its proposals\./.exec(text);
    assert.ok(line, 'the line is there');
    const board = text.indexOf('## Task board');
    const next = text.indexOf('\n## ', board + 1);
    assert.ok(board > 0 && line.index > board && line.index < next, 'inside the Task board section');
  });
});
