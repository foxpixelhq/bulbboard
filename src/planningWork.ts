import path from 'node:path';
import { CLI } from './brand.ts';
import type { Brief } from './orchestrator.ts';
import { gates } from './specStep.ts';
import { RISKY, RISKY_TERMS, WORKED_CASES, WORK_KINDS, type WorkKind, analysisDecision, gateDecision, workKind } from './workKinds.ts';

/**
 * The orchestrator's own skill, planning-work: written into the orchestrator's folder as a project skill
 * (.claude/skills/planning-work/), like its CLAUDE.md, so only the orchestrator sees it. Claude Code loads
 * project skills from a folder that is not a git repo (checked on 2.1.326; docs/claude-dependencies.md).
 * SKILL.md says what to do; kinds.md, one level down, is the table of kinds, written from WORK_KINDS so the
 * plan and `--kind` (src/review.ts) never disagree.
 */
export function planningWorkSkill(brief: Pick<Brief, 'operator'>): Array<{ file: string; text: string }> {
  const dir = path.join('.claude', 'skills', 'planning-work');
  return [
    { file: path.join(dir, 'SKILL.md'), text: skill(brief.operator) },
    { file: path.join(dir, 'kinds.md'), text: kinds() },
  ];
}

function skill(you: string): string {
  const You = you.replace(/^\p{Ll}/u, (c) => c.toUpperCase());
  const bb = CLI;
  return `---
name: planning-work
description: Plans a request before any worker starts - decides the kind of work, whether a council analysis comes first, and the reviewer preset for the analysis and the milestone reviews, then writes each milestone with its acceptance criteria onto the task board. Use when a request of ${You}'s will become tasks on the board or change files in a repo, before the first \`${bb} start\` and after the spec skill; also when a finding or a follow-up becomes a plan item.
---

# Planning work

Written by Bulbboard into the orchestrator's folder. \`${bb}\` is the command CLAUDE.md gives in full.

A plan turns ${you}'s request into milestones. A milestone is a plan item: a numbered top-level task on
the board, something ${you} can accept on its own. Every milestone ends with a milestone review against
its task (CLAUDE.md, Independent review), so the task must say what done means.

New work comes here after the spec skill (.claude/skills/spec/SKILL.md), in this order: spec, accept,
analysis (when the rule below says so), plan, start. Plan a request only when ${you} accepted its spec
(\`${bb} tasks show <id>\` says so) or the spec skill's rule skips one; a finding or a follow-up comes here
directly. ${gates(you).spec} ${gates(you).plan}

## Steps

1. **Kind.** Read [kinds.md](kinds.md) (a file beside this one, not a command), then give each milestone
   one kind from its table. One request can hold milestones of
   different kinds (a feature, then its docs). When two kinds fit, take the one whose audience is most at
   risk: kids before game, ux or docs; publish before docs; migration before refactor or feature.
2. **Analysis or not.** Apply the analysis rule below to the request as a whole.
3. **Milestones.** Split the work into milestones in the order they ship. Each one:
   - works and can be accepted alone (a feature that runs end to end, not "the backend half");
   - is one branch, one worker, where it can be; a milestone too big for that is two milestones;
   - says whether it needs a council at the gate (the risk rule below).
4. **Write them down** before any start, one \`${bb} tasks add\` each, in order, with \`--details\` in the
   format below. A milestone already on the board gets \`${bb} tasks edit <id> --details\`. With an accepted
   spec, its task is the first milestone, and every Requirement is an acceptance criterion of exactly one
   milestone, in ${you}'s words.
5. **Show ${you} the plan:** the milestones in order, each with its kind, its acceptance criteria and
   whether it gets a council at the gate; the analysis, yes or no, with the rule that decided; and a
   legal research when the legal rule below holds. Start nothing before ${you}'s yes, unless a decision
   in force says to keep working.

## The analysis rule

Take the first step that decides, in this order, and write down which one did:

1. ${You} asked for an analysis of this request: propose one, whatever the kind says.
2. ${You} declined one for this request: no analysis.
3. The kind's Analysis column in kinds.md says no (docs, research): no analysis, even when a rule
   below would hold.
4. The kind's column says always (feature, migration, kids): propose one.
5. Otherwise propose one when a rule holds, else no analysis:
   a. It adds something others will build on: a new module, screen, game mechanic, agent or prompt.
   b. It touches ${RISKY}; or a data format, storage or the architecture.
   c. It is hard to undo: a migration, a public API or file format, anything published.

${RISKY_TERMS} The worked cases in kinds.md show the rule on common requests.

Write the plan as text (what, why, what it touches, out of scope, open questions) and run
\`${bb} council-analysis --text "<the plan>" --repo <repo> --kind <kind>\`, with \`--task <id>\` when the task
has an accepted spec (it goes with the plan): three seats of the kind's preset by default. Pass the plan with \`--text\`: a file under ~/.config or ~/.claude is refused as
Bulbboard's own. Start it when ${you} agrees (CLAUDE.md says what follows from its verdict).

## The legal rule: propose a legal research

When the work touches personal data (a form, a signup, a waitlist, accounts), emails sent to people,
analytics, tracking or cookies, or what a business must publish about itself (who runs the site and where,
terms, a privacy notice), propose a legal research to ${you}:
\`${bb} legal "<the question, in ${you}'s words>" --repo <repo>\`. One legal-advisor seat answers it from
official legal sources and the repo: the answer first, each law quoted with its URL and read date, what is
required, recommended or for a lawyer, and options with a recommendation. It uses a little of ${you}'s
plan and is not legal advice. Start it when ${you} agrees, and put what it finds required into the
milestone's acceptance criteria.

## The risk rule: a council at the gate

Every milestone gets the one-seat check against its task. It also gets a council of its kind's preset
when it touches ${RISKY}, or when kinds.md says always for its kind.
A milestone that touches security gets \`--preset security\`
instead of its kind.

## Details format

The milestone review reads \`Kind:\` and the Acceptance criteria section, so keep these headings:

\`\`\`
Kind: <kind from kinds.md>
Analysis: <yes or no, the step or rule that decided: why>
Council at the gate: <yes: why, N seats | no>

## Acceptance criteria
- <one observable result per line, checkable from the diff, a test or a command>
- Out of scope: <what this milestone must not touch>

## Brief
<repo, files, constraints, decisions in force, the order of work: what a worker needs to start>
\`\`\`

Good criteria name behaviour and proof ("\`bulbboard review --kind game\` picks the game preset; a test
fails without the change"), never effort ("works well", "clean code"). Three to eight per milestone. Put
them in the worker's task text too (\`${bb} start ... -- "<task>"\`), so the worker builds to them.

## Example

${You} asks: "Add a second level to the platformer, with a moving platform." Kind \`game\`; analysis
yes by rule a (a new mechanic). Two milestones: the moving platform; then level 2, which uses it.

\`\`\`
Kind: game
Analysis: yes, rule a: a new mechanic, the moving platform
Council at the gate: no

## Acceptance criteria
- A platform moves between two points set in the scene, at a speed set in the scene.
- The player standing on it moves with it and can jump off it.
- A test drives the platform and the player and fails without the platform script.
- Out of scope: level 2 itself, the menus.

## Brief
Repo platformer, Godot 4. Scripts in scripts/, scenes in scenes/.
\`\`\`
`;
}

function analysisCell(kind: WorkKind): string {
  if (kind.analysis === 'always') return 'always, 3 seats';
  if (kind.analysis === 'by-rule') return 'by the rule, 3 seats';
  return 'no';
}

function councilCell(kind: WorkKind): string {
  const seats = `${kind.councilSeats} seat${kind.councilSeats === 1 ? '' : 's'}`;
  return kind.alwaysCouncil ? `always (${kind.alwaysCouncil}), ${seats}` : `when risky, ${seats}`;
}

function kinds(): string {
  const bb = CLI;
  const rows = WORK_KINDS.map(
    (k) => `| \`${k.id}\` | ${k.examples} | \`${k.preset}\`${k.id === 'docs' ? ' (`text` outside a repo)' : ''} | ${analysisCell(k)} | ${councilCell(k)} |`,
  ).join('\n');
  return `# Kinds of work

Written by Bulbboard from the table \`--kind\` reads, so the preset here is the one the council gets.

| Kind | What falls under it | Preset | Analysis first | Council at the gate |
| --- | --- | --- | --- | --- |
${rows}

- **Analysis first:** "by the rule" is the analysis rule in SKILL.md. Run it as
  \`${bb} council-analysis --text "<the plan>" --repo <repo> --kind <kind>\` (three seats by default).
- **Council at the gate:** besides the one-seat check every milestone gets
  (\`${bb} review <branch> --task <id>\`), \`${bb} review <branch> --repo <repo> --task <id> --kind <kind> --seats <n>\`.
  "When risky" is the risk rule in SKILL.md.
- **Research** changes no repo: its gate checks the report, \`${bb} review <report file> --task <id>\`.
- \`${bb} reviewers\` lists the roles of each preset; a kind's council is the first seats of its preset.
- **Design work** (mockups, the look of a view, its words; kind \`ux\`) is started as the design agent,
  \`${bb} start <repo> --role design-principal -- "<the task>"\`: mockups reach the person before any implementation,
  and a design-principal review comes before the person sees the work.

## Worked cases

What the analysis rule and the risk rule of SKILL.md give for a few common requests, computed from the
same rules the tests check:

| Request | Kind | Analysis first | At the gate |
| --- | --- | --- | --- |
${workedCases()}
`;
}

/** The worked cases as table rows: each request's analysis decision and its gate commands. */
function workedCases(): string {
  const bb = CLI;
  return WORKED_CASES.map(({ request, facts }) => {
    const analysis = analysisDecision(facts);
    const gate = gateDecision(facts);
    const kind = workKind(facts.kind)!;
    const commands = gate.commands.map((c) => `\`${bb} ${c}\``).join(', then ');
    return `| ${request} | \`${kind.id}\` | ${analysis.analysis ? 'yes' : 'no'}: ${analysis.because} | ${commands} |`;
  }).join('\n');
}
