import { PARK_FINDING } from './brand.ts';
import { type PreferredLanguage, languageLine } from './language.ts';
import { TEST_RULES } from './testRules.ts';

/**
 * How each brief begins, after the task and a blank line. The compaction hook (src/workerSettings.ts) finds
 * the brief a worker started with by the last of these that follows a blank line in its first message: the
 * task comes before it, and the repo guardrails after it are one line each, so neither can put one later.
 */
export const BRIEF_MARK = '[Worker brief: added to every task by Bulbboard';
export const READ_ONLY_MARK = '[Worker brief (read-only): added to every task by Bulbboard';

/** How the block for a design agent begins; it follows the worker brief, so the compaction hook's slice from BRIEF_MARK keeps it. */
export const DESIGN_MARK = '[Design agent: added to this task by Bulbboard';

/** The roles `bulbboard start --role` takes: a review role (reviewers/roles/) that a worker can also work as. */
export const START_ROLES = ['design-principal'] as const;
export type StartRole = (typeof START_ROLES)[number];

/** Where a product keeps its design system when no setting says otherwise. */
export const DEFAULT_DESIGN_SYSTEM = 'docs/design-system.md';

export interface DesignBriefOptions {
  /** The role's instructions file (the review catalog's), so the worker reads them as its own bar; null when it is not found. */
  roleFile?: string | null;
  /** The Design system file setting; empty or left out means DEFAULT_DESIGN_SYSTEM. */
  designSystem?: string;
  /** The Design agent skills setting, comma-separated; empty or left out means DEFAULT_DESIGN_SKILLS. */
  skills?: string;
}

/** The skills the design agent loads when no setting says otherwise. */
export const DEFAULT_DESIGN_SKILLS = 'apple-design, frontend-design:frontend-design';

/**
 * What a worker started with `--role design-principal` is told, after the worker brief: design work (mockups, the
 * look of a view, its words) is done as the design principal, with the design skills, held to the product's design
 * system, and its mockups reach the person only after the orchestrator's design review.
 */
export function designAgentBrief(operator: string, options: DesignBriefOptions = {}): string {
  const system = options.designSystem || DEFAULT_DESIGN_SYSTEM;
  const names = (options.skills || DEFAULT_DESIGN_SKILLS).split(',').map((s) => s.trim()).filter(Boolean);
  const skills = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : (names[0] ?? '');
  const role = options.roleFile ? `read its instructions in ${options.roleFile} first and hold your work to them` : 'its instructions are the design-principal review role of Bulbboard (`bulbboard reviewers`)';
  return `${DESIGN_MARK}, not written by ${operator}. The task above is design work.]
- Work as the design principal: ${role}. The bar is work a strong designer would sign, one system, not a pile of decisions.
- Load the ${skills} skill${names.length > 1 ? 's' : ''} (Skill tool) when ${operator} has ${names.length > 1 ? 'them' : 'it'}. If one is missing, say so in your report and go on.
- Hold the work to the product's design system, \`${system}\` in the repo: its tokens, components with their states, rules, words and
  layout widths. A departure from it is yours to fix, or to argue in your report with the rule it breaks. A new pattern goes into
  the design system in the same change. If the file is missing, propose one first, from what the product already uses.
- Mockups first: show each view as a mockup at desktop (1440 px) and phone (390 px) width, and do not implement it until ${operator} has seen
  and accepted the mockups, unless the task says to. The orchestrator shows them: report where they are.
- Your work gets a design-principal review before ${operator} sees it: say in your report what you checked against the design system.`;
}

/** The file in a worker's job tmp folder that holds its pull request's title (first line) and body (the rest), for push-branch. */
export const PR_TEXT_FILE = 'pull-request.md';

export interface BriefOptions {
  language?: PreferredLanguage;
  /** The Findings folder setting when it is not the default (~/.claude/findings), else null: the brief names it then. */
  findingsDir?: string | null;
  /** Whether `bulbboard heavy-run` works on this system (src/platform/fileLock.ts): the brief names it only then. */
  heavyRun?: boolean;
  /** The Subagents per worker setting: the most subagents a worker may run at a time. 0 or left out: the brief says nothing. */
  subagents?: number;
  /** Bulbboard's CLI as one literal command (`'<node>' '<bulbboard.mjs>'`), for a worker whose PATH has no `bulbboard`. */
  cli?: string;
  /** The Push and open pull requests without asking setting, on: the brief tells the worker to push with `bulbboard push-branch`. */
  pushBranch?: boolean;
}

/** Bulbboard's CLI as one literal shell command, `'<node>' '<bulbboard.mjs>'`: the `cli` of the briefs and of the hook's refusal. */
export function literalCli(pair: { node: string; script: string }): string {
  const quoted = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;
  return `${quoted(pair.node)} ${quoted(pair.script)}`;
}

/**
 * How to write a shell command that the worker's outward hook (src/outwardCommand.ts) can read: the briefs and the
 * hook's refusal say the same. `cli` names Bulbboard's CLI by its literal path when it is known.
 */
export function readableCommands(cli?: string): string {
  const bulbboard = cli ? `\`bulbboard\`, or \`${cli}\` when that is not found` : '`bulbboard`, or by the literal node and script path';
  return (
    `name each program as written, never in a variable or $(…) (Bulbboard as ${bulbboard}); change files with the ` +
    'Edit tool, not with a script written and run in the same command; send output to a literal file path; run one program per command'
  );
}

/**
 * What a worker does with a command the outward hook could not check (it could not run, or not finish in time): the
 * briefs and the hook's refusal say the same. It goes back to the worker, never to the person: a question nobody can
 * answer would hold the worker until someone is at the machine. The hook keeps no count, so the worker does.
 * The words carry no single quote: the hook's command line prints them inside one when Bulbboard cannot run.
 */
export const UNCHECKED_RETRY = 'Run it again in a moment, as it is; after 3 such refusals in a row, stop and report it instead of trying another way.';

/** The line on commands the outward hook can read: what it cannot read or check comes back refused, and nobody is asked. */
function readableLine(operator: string, cli: string | undefined, readOnly: boolean): string {
  const asks = readOnly ? '' : ` Only a push, a merge or a pull request asks ${operator}.`;
  return `- Write each shell command so Bulbboard can read it: ${readableCommands(cli)}. A command it cannot read is
  refused back to you with the reason, and nobody is asked: rewrite it that way. A command it could not check (it
  could not run, or not finish in time) is refused too, and nobody is asked. ${UNCHECKED_RETRY}${asks}`;
}

/** The subagents line, only when the setting names a number. Words only: Claude Code has no hard cap on subagents. */
function subagentsLine(count: number | undefined): string {
  if (!count || count < 1) return '';
  return `\n- Run at most ${count} subagent${count === 1 ? '' : 's'} at a time; subagents use plan usage like any session.`;
}

/**
 * A Bulbboard command as the brief names it: `bulbboard <rest>`, and with the literal CLI (`cli`) the same command by it
 * "when that is not found", as readableLine says for the briefs' own commands: setup may not have linked `bulbboard`
 * onto the worker's PATH (setup --no-cli, or a bin folder that is not on it).
 */
function command(rest: string, cli: string | undefined): string {
  return `\`bulbboard ${rest}\`${cli ? ` (\`${cli} ${rest}\` when \`bulbboard\` is not found)` : ''}`;
}

/** The heavy-run line: heavy commands queue for the slots every session shares (docs/cli.md, Heavy runs). */
function heavyRunLine(cli: string | undefined): string {
  return `
- Run heavy commands (a test suite, browser or visual tests, a build) through
  ${command('heavy-run -- <command>', cli)}: it waits for one of the slots every session on this computer shares
  (Settings, Limits), so sessions do not run their heavy commands all at once. Refresh visual baselines
  with ${command('heavy-run --exclusive -- <command>', cli)}, which runs alone.`;
}

/**
 * What the brief says about a push and a pull request: with the setting off, that they wait for the task or a later
 * message, and the person's yes; on, that the worker pushes and opens or updates its pull request with push-branch.
 */
function pushLine(operator: string, cli: string | undefined, on: boolean | undefined): string {
  if (!on) {
    return `- Do not push, open a pull request or merge unless the task, or a later message about it, says so
  explicitly: anything that leaves this machine needs ${operator}'s yes, and Bulbboard asks for it.`;
  }
  return `- When your work is committed and its tests pass, push your branch and open or update its pull request
  with ${command('push-branch', cli)} exactly so, with no arguments, in your worktree, unless the
  task says to leave that to someone else. Before its first run, write the pull request's title on the first
  line of $CLAUDE_JOB_DIR/tmp/${PR_TEXT_FILE} and its body below it; change the file and run it again to update
  them. Never push, open a pull request or merge with git or gh yourself: they ask ${operator}, and merging stays
  with ${operator}. If it refuses, do what its line says.`;
}

/** The findings-skill line, with the folder when the person moved it: the skill writes to the one its brief names. */
function parkLine(findingsDir: string | null | undefined): string {
  const where = findingsDir ? ` (findings folder: ${JSON.stringify(findingsDir).slice(1, -1)})` : '';
  return `- Something outside the task (a bug, UX, security, a missing test, tech debt): park it with the
  ${PARK_FINDING} skill${where} instead of fixing it on this branch.`;
}

/** The report form both briefs end with; its English headings are what src/outcome.ts parses. */
function reportForm(operator: string, changed: string, tests: string, notDone: string): string {
  return `- End with this report; it is the last thing you write:
  Status: done, done with doubts, blocked, or needs a decision.
  Changed: ${changed}
  Tests: ${tests}
  Not done: ${notDone}
  For ${operator} to decide: the decisions only a person can make, or "none". If you are stuck or need a
  decision, say so here in one sentence.`;
}

/**
 * The working rules Bulbboard appends to every task it starts a worker with, from the CLI and from
 * the page alike. Marked as Bulbboard's, so the worker never reads it as words of yours. Worded for any
 * stack: a repo's own commands are in its own files (AGENTS.md, CLAUDE.md, README), never here.
 */
export function builtInBrief(operator: string, language?: PreferredLanguage, options: Omit<BriefOptions, 'language'> = {}): string {
  const line = languageLine(language, operator);
  return `${BRIEF_MARK}, not written by ${operator}. The task is above.]
- If the task changes no files in the repo (research, analysis, a review, a question), the branch, commit,
  test, sabotage and CHANGELOG lines below do not apply: work read-only and report "Changed: nothing
  (read-only task)" and "Tests: not run (no code change)", then your findings under Not done and For
  ${operator} to decide, or in the file the task names.
- Work on a branch of your own, never on the default branch.
${pushLine(operator, options.cli, options.pushBranch)}
${readableLine(operator, options.cli, false)}
- To bring the default branch into your branch, run ${command('sync-main', options.cli)} exactly so, with no arguments,
  in your worktree, instead of \`git merge\`, which asks for permission. On a conflict, resolve the files it
  lists, \`git add\` them and finish with \`git commit --no-edit\` (\`git merge --continue\` asks). If it
  refuses, do what its line says.
${parkLine(options.findingsDir)}
- Leave no new technical debt: anything temporary (a fallback, shim, flag, TODO, skipped test, suppression)
  gets a removal condition and is listed in your report; one that outlives the task is parked with
  ${PARK_FINDING} as tech-debt.
- Test per diff: run the typecheck, the new and changed tests, and the tests that import the changed code;
  not the whole suite (the release gate runs that). Use the repo's own commands (its AGENTS.md, CLAUDE.md,
  README or package scripts) and always give a test run a time limit, because a test that never settles
  can hang for hours. Where the repo's own per-diff command also runs the checks its release gate runs on the
  whole tree (checks that no import reaches, added whenever a file changed), run that command instead of
  choosing tests by hand: it catches those failures before the gate does.${options.heavyRun ? heavyRunLine(options.cli) : ''}${subagentsLine(options.subagents)}
- Keep test and build output short in the conversation: it is re-read on every later reply. Run tests so
  you see only totals and failures (a quiet, dot or line reporter); send the full output to a file in your
  job tmp dir and read only what a failure needs (grep, tail). Never print a whole test log, build log or
  long diff.
- A test asserts the effect of the change in every place it should show (a new repo appears in the list,
  the board, the counters, the stored file), not only that the action ran. The test rules, the same in
  AGENTS.md, so the suite does not grow by one test per change:
${TEST_RULES.map((rule) => `  - ${rule}`).join('\n')}
- List each sabotage in your report.
- Run the new and changed tests and their direct importers 3 times in a row and 3 times in parallel
  (separate output folders, ports and temp dirs), and the indirect importers once. A test that fails in
  only some runs is flaky: fix it, do not rerun it. If the machine is too busy for the parallel runs, say
  so in the report instead of skipping silently.
- Commit your work on your branch when its tests pass.
- If the repo has a CHANGELOG.md, add a short entry under Unreleased (Added, Changed, Fixed or Security)
  for every change a user can see.
- Delete no files or links outside your task. Leave worktree cleanup to the orchestrator.
${reportForm(
  operator,
  'what you changed.',
  'the typecheck, each sabotage, and the results of the 3 runs in a row, the 3 parallel runs and the\n  indirect run (passed, failed, skipped).',
  'what you left out, and why.',
)}${line ? `\n- ${line}` : ''}`;
}

/**
 * The short brief of a task started with --read-only (research, analysis, a review, a question): no branch,
 * tests, sabotage or CHANGELOG, and the same report headings. The harness holds it to its word
 * (workerSettings in src/workerSettings.ts): no file edits outside its job tmp dir and the findings folder,
 * and no commit, push, merge or pull request.
 */
export function readOnlyBrief(operator: string, language?: PreferredLanguage, options: Omit<BriefOptions, 'language'> = {}): string {
  const line = languageLine(language, operator);
  return `${READ_ONLY_MARK}, not written by ${operator}. The task is above.]
- This task changes no files in the repo. Read, run commands that change nothing, and write notes or
  drafts only in your job tmp dir (findings go to the findings folder). Change no other file by any tool,
  the shell included, and make no commit, push, merge or pull request. Bulbboard holds the file-edit
  tools only (shell commands are not held) to those folders, and refuses the plain git and gh commands
  for these steps.
${readableLine(operator, options.cli, true)}
${parkLine(options.findingsDir).replace(' on this branch', '')}
- Give every finding its source: a file:line, a command and what it printed, or a link with the date you
  read it.
- Keep command output short in the conversation: it is re-read on every later reply. Send long output to
  a file in your job tmp dir and read only what you need (grep, tail).
- Delete no files or links.${subagentsLine(options.subagents)}
${reportForm(
  operator,
  'nothing (read-only task).',
  'not run (no code change).',
  'your findings with their sources (or the file in your job tmp dir that holds them), then what you\n  left out, and why.',
)}${line ? `\n- ${line}` : ''}`;
}
