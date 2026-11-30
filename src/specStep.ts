import path from 'node:path';
import { CLI } from './brand.ts';
import type { Brief } from './orchestrator.ts';
import { SPEC_LIMITS } from './taskSpec.ts';

/**
 * The orchestrator's spec skill: the first step of new work, before planning-work. One round of questions
 * (at most MAX_QUESTIONS, as reply text), then a four-part spec on the task (src/taskSpec.ts) that the person
 * accepts on the page or in the chat; only then the analysis and the plan. Written into the orchestrator's
 * folder as a project skill (.claude/skills/spec/), like planning-work (src/planningWork.ts).
 *
 * The skip rule is written once, here, as data (SPEC_RULE): the skill shows it as an ordered list and its worked
 * cases as a table computed by specDecision, the function the tests and the behaviour eval check.
 */

/** The most questions in the one round. */
export const MAX_QUESTIONS = 4;

/** What the orchestrator knows about a request when it decides whether it gets a spec. */
export interface SpecFacts {
  /** The person asked for a spec, or for questions first. */
  askedForSpec?: boolean;
  /** The person said to skip the spec for this request. */
  declinedSpec?: boolean;
  /** A finding of the inbox or a follow-up becomes a task. */
  findingOrFollowUp?: boolean;
  /** A fix inside a plan item that runs now (its worker's work, its review's findings). */
  insideRunningItem?: boolean;
  /** One change whose whole result the request states, with nothing left to choose. */
  oneLiner?: boolean;
  /** The request and the repo answer every question the spec needs. */
  nothingToAsk?: boolean;
}

export interface SpecDecision {
  spec: boolean;
  /** Whether a round of questions comes before the spec; false without a spec, or when nothing is left to ask. */
  questions: boolean;
  /** The step of SPEC_RULE that decided, 1 first. */
  step: number;
  because: string;
}

/** The skip rule, in order: the first step whose condition holds decides. */
export const SPEC_RULE: ReadonlyArray<{ when: string; spec: boolean; then: string; holds: (f: SpecFacts) => boolean }> = [
  { when: '{You} asked for a spec, or for questions first', spec: true, then: 'write the spec', holds: (f) => !!f.askedForSpec },
  { when: '{You} said to skip the spec for this request', spec: false, then: 'no spec: go to planning-work', holds: (f) => !!f.declinedSpec },
  { when: 'A finding or a follow-up becomes a task', spec: false, then: 'no spec: planning-work alone, as before', holds: (f) => !!f.findingOrFollowUp },
  { when: 'A fix inside a plan item that runs now (its worker, its review findings)', spec: false, then: 'no spec: it goes to that item and its worker', holds: (f) => !!f.insideRunningItem },
  { when: 'A one-liner: one change whose whole result the request states, nothing left to choose', spec: false, then: 'no spec: go to planning-work', holds: (f) => !!f.oneLiner },
  { when: 'Anything else is new work (a feature, a screen, a flow, a module, a change in several parts)', spec: true, then: 'write the spec', holds: () => true },
];

/** Whether a request gets a spec, and a round of questions before it: the first step of SPEC_RULE that holds. */
export function specDecision(facts: SpecFacts): SpecDecision {
  const index = SPEC_RULE.findIndex((r) => r.holds(facts));
  const rule = SPEC_RULE[index]!;
  const questions = rule.spec && !facts.nothingToAsk;
  const because = rule.spec ? (questions ? 'questions, then the spec' : 'nothing to ask: the spec, then only the accept') : rule.then;
  return { spec: rule.spec, questions, step: index + 1, because };
}

/** Requests at the edges of the rule, and what it gives for each: the skill's table, the tests' and the eval's cases. */
export const SPEC_CASES: ReadonlyArray<{ request: string; facts: SpecFacts }> = [
  { request: 'Fix the typo "recieve" in the README', facts: { oneLiner: true } },
  { request: 'Change the poll interval from 4 s to 5 s', facts: { oneLiner: true } },
  { request: 'Rename "Calls for you" to "Waiting on you" everywhere', facts: { oneLiner: true } },
  { request: 'The review of the running export found its button cannot take focus: fix it', facts: { insideRunningItem: true } },
  { request: 'Turn finding f31 into a task', facts: { findingOrFollowUp: true } },
  { request: 'Add an export of the board', facts: {} },
  { request: 'Make Tasks simpler', facts: {} },
  { request: 'Add the dark theme exactly as docs/dark-theme.md describes it, on every screen', facts: { nothingToAsk: true } },
  { request: 'Skip the spec and plan the export', facts: { declinedSpec: true } },
  { request: 'Rename the poll setting, but ask me first', facts: { askedForSpec: true, oneLiner: true } },
];

export function specSkill(brief: Pick<Brief, 'operator'>): Array<{ file: string; text: string }> {
  return [{ file: path.join('.claude', 'skills', 'spec', 'SKILL.md'), text: skill(brief.operator) }];
}

/** What the spec's accept does, and what the plan's yes does: two gates, one sentence each. */
export const gates = (you: string) => ({
  spec: `The spec's accept is ${you}'s yes to what gets built: it lets the analysis and the plan start, and starts no worker.`,
  plan: `The plan's yes is ${you}'s yes to how it gets built (the milestones, their order and their gates): it lets the workers start.`,
});

function skill(you: string): string {
  const You = you.replace(/^\p{Ll}/u, (c) => c.toUpperCase());
  const bb = CLI;
  const L = SPEC_LIMITS;
  const two = gates(you);
  const steps = SPEC_RULE.map((r, i) => `${i + 1}. ${r.when.replace('{You}', You)}: ${r.then}.`).join('\n');
  const cases = SPEC_CASES.map(({ request, facts }) => {
    const d = specDecision(facts);
    return `| ${request} | ${d.step} | ${d.spec ? (d.questions ? 'spec, questions first' : 'spec, no questions: only the accept') : 'no spec'} |`;
  }).join('\n');
  return `---
name: spec
description: Turns a request of ${You}'s into a short spec before any plan - reads the repo, asks one round of at most ${MAX_QUESTIONS} questions as reply text, writes Problem, Discovery, Solution and Requirements onto the task, and waits for ${You}'s accept. Use first when a request is new work for the board, before planning-work, a council analysis or any \`${bb} start\`.
---

# Spec

Written by Bulbboard into the orchestrator's folder. \`${bb}\` is the command CLAUDE.md gives in full.

New work goes in this order: the request, then your own reading of the repo and one round of questions,
then the spec on its task, then ${you}'s accept, then the council analysis when the planning-work rule says
so, then planning-work, then the workers. A spec is what the work is for, so the analysis, the plan and the
reviews build on a goal ${you} stated, not one you guessed.

${two.spec}
${two.plan}

## Does this request get a spec?

Take the first step that holds, in this order:

${steps}

When you doubt between a one-liner and new work, write the spec: one message costs less than a milestone
built on a guess. The cases below show the rule at its edges.

| Request | Step | Gives |
| --- | --- | --- |
${cases}

## Steps

1. **Read first.** Look in the repo (the files the request touches, what exists, its docs), at the board
   (\`${bb} tasks\`) and at the decisions in force (\`${bb} decisions\`). What they answer, you never ask.
2. **One round of questions**, at most ${MAX_QUESTIONS}, only about what changes the spec and you could not
   find: the goal, who it is for, what is in and out, a choice between approaches. Write them as the text
   of your reply, numbered, each with lettered options and one marked "(recommended)" with a few words why,
   so ${you} can answer "1a 2b" from a phone, where a dialog cannot be answered. You may add the
   AskUserQuestion tool as well, never instead. End your reply after the questions; ${you}'s next message
   answers them. When the request and the repo leave nothing to ask, skip this step.
3. **Write the spec** in ${you}'s language (CLAUDE.md says which), on the task the request becomes: add it
   first when it is not on the board (\`${bb} tasks add "<title>" --note "<two short sentences>" --repo <repo>\`),
   then write the spec to \`specs/<id>.md\` in this folder with the Write tool (not the shell: a command of
   several lines asks ${you} for a permission) and run \`${bb} tasks spec <id> --file specs/<id>.md\`, one line,
   so it needs no permission prompt (the CLI takes a spec only from a file). Bulbboard refuses a spec
   over these limits:
   - Problem: at most ${L.problem.sentences} sentences, what is wrong or missing today and for whom.
   - Discovery: ${L.discovery.min} to ${L.discovery.max} points, what the repo, the board and ${you}'s answers showed.
   - Solution: at most ${L.solution.sentences} sentences, what will be built, not how each file changes.
   - Requirements: ${L.requirements.min} to ${L.requirements.max} points, each one checkable from a test, the page or a command.
4. **Ask for the accept.** Show ${you} the four parts as written and say: Accept in the task's details in
   Tasks, or a reply here. The task's note stays two sentences; the spec is shown in its details.
5. **The accept.** Accept on the page is the strong gate: ${you}'s own click on the version shown. A reply
   here is weaker, since you relay it, so it counts only as the first message ${you} types to you after the
   turn that showed this version, whole, with no "but", "only" or "if" in it ("tak, ale ..." is a change:
   write the new version and ask again). Then run \`${bb} tasks spec-accept <id> --quote "<the reply>"\`
   with ${you}'s whole message, exactly as typed. Bulbboard looks for it in what ${you} typed to you, and
   refuses anything else: you cannot accept for ${you}, and neither can a worker.
   When ${you} pressed Accept on the page, \`${bb} tasks show <id>\` says so. When ${you} asks for a change,
   write the new version into the same file, run \`${bb} tasks spec <id> --file specs/<id>.md\` and ask again:
   a change voids the accept.
6. **Then plan.** Run the council analysis when the planning-work rule says so, with
   \`--task <id>\` so the accepted spec goes with the plan, then the planning-work skill: every Requirement
   becomes an acceptance criterion of a milestone. Nothing starts while a task's spec is not accepted.

## Format

\`\`\`
Problem: <at most ${L.problem.sentences} sentences>
Discovery:
- <what you found>
Solution: <at most ${L.solution.sentences} sentences>
Requirements:
- <one checkable result per line>
\`\`\`

## Example

${You} asks: "Add an export of the board." The repo has no export; the board is src/tasks.ts. Two questions:

\`\`\`
1. What should the export hold? a) open tasks only (recommended: what the plan is now) b) every task, done ones too
2. Where does it start? a) a button in Tasks (recommended: where the board is) b) a CLI command c) both
\`\`\`

${You} answers "1a 2c". The spec:

\`\`\`
Problem: The board lives only in Bulbboard, so ${you} cannot share the plan with anyone who has no Bulbboard.
Discovery:
- src/tasks.ts keeps the board; nothing exports it today.
- ${You} wants open tasks only, from Tasks and from the CLI.
Solution: An Export button in Tasks and \`${bb} tasks export\` write the open tasks as a Markdown file.
Requirements:
- Export in Tasks downloads a Markdown file with every open task, in board order.
- \`${bb} tasks export\` prints the same Markdown.
- Done and dropped tasks are not in it; a test fails without the filter.
\`\`\`
`;
}
