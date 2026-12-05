# The orchestrator

The orchestrator is a background session named `bulbboard-orchestrator` in
`~/.config/bulbboard/orchestrator`. Bulbboard knows it by that folder, not by the name: after Stop
and Wake the conversation runs under a new id, and one resumed without its name (by hand, or by an
older Bulbboard) gets a title Claude Code generates from the conversation. Of several there, the live one started last is the orchestrator. Its
instructions are written to that folder's `CLAUDE.md` on every start (template in
`src/orchestrator.ts`): split a request into tasks, one worker session per task, wait for workers,
report back, and nothing leaves the machine without your yes. The orchestrator
also picks each worker's model and effort by how heavy its task is, and always passes both
(`haiku`/`low` for mechanical work, `sonnet`/`medium` for ordinary implementation, `opus`/`high` for
design, review, security and hard debugging; `fable`, started directly for the
hardest tasks or used when Opus is stuck, with the reason in the report), moves a stuck worker up a model, and tells you which model each worker used.
That choice wins over your Model setting and Claude Code's default (Opus at xhigh, too slow and too
costly for ordinary tasks): the Model and Effort settings only apply to a session nobody passed
`--model` or `--effort` to, such as one started from the page.

Claude Code asks once per folder whether you trust it. The first time, the page offers to open
`claude` in the orchestrator's folder so you can answer that prompt.

## How it splits and ships work

- **Splitting**, first that fits: related read-only work in one repo (research, analysis, review) is one
  worker that runs the parts as parallel subagents; parallel code changes in one repo get a worker and a
  worktree each, and nothing else needs a worktree; another repo, long work on a branch, or a task that
  must outlive the conversation gets a new worker. One task is one branch, no two workers share a branch,
  and a branch is free again only once the previous worker's worktree is removed.
- **Design work** (mockups, the look of a view, its words) goes to the design agent, not to an ordinary worker:
  `bulbboard start <repo> --role design-principal -- "<task>"`. Its brief, after the worker brief, makes it work as
  the design-principal review role, load the `apple-design` and `frontend-design` skills when you have them, and hold
  the work to the product's design system (`docs/design-system.md`, or the Design system file setting); its model
  and effort come from the Design agent settings (Opus, high). The orchestrator shows you mockups at desktop and phone
  width before anything is implemented, and runs a design-principal review (`bulbboard review --roles design-principal`)
  before you see the work.
- **Shipping a branch** follows the `deliveryFlow` setting. `pull-request` (the default): once the tests
  pass and you say yes, the worker pushes the branch and opens a pull request; you merge it, unless Merge pull
  requests when CI is green is on: then, once the milestone gate has no MUST, the orchestrator runs
  `bulbboard auto-merge` and GitHub merges a pull request that qualifies when CI is green
  ([settings](settings.md#merge-pull-requests-when-ci-is-green)). It never runs `gh pr merge` itself.
  `local-merge`: the orchestrator tries the merge in a throwaway `git clone --shared` with the project's
  full tests, then merges each branch into the default branch with `--no-ff` in the order you agreed, and
  pushes only after your yes (or a standing consent you wrote in your own instructions). It removes a
  worktree only after `git status --ignored` shows nothing would be lost, then deletes the merged branch.
  Either way nothing leaves the machine without your yes.
- **Resuming a stuck worker**: at the plan limit, Bulbboard sends "continue" after the reset itself
  (the orchestrator `send`s it only to a worker it held back, or with the setting off); stopped on an API
  error (the Mac went to sleep mid-response), `send` "continue". A task's worker that ended its turn with a
  question or a wait and shows no dialog waits on the orchestrator, not on you: Bulbboard types the
  orchestrator a notice with the worker's name and the last line of its reply, `sessions` and `wait` say
  "waiting on the orchestrator", and it is not in Calls for you. The orchestrator answers it through `send`
  from the task and your decisions, and passes a question on only when it is yours (a push, a merge, a pull
  request, a taste or product call) with `ask-person <worker> "<question>"`, which puts it in Calls for you.
  A permission prompt or a dialog is always yours. Only after an API error, when
  `send` refuses but the screen shows no question or permission prompt: `stop`, `wake`, then `send`. It
  never answers a permission prompt.
  Under a stopped worker `sessions` and `wait` print one line of where it stands (last tool and target,
  uncommitted files in its worktree, an open question), which the orchestrator reads before it sends
  "continue".

## The spec step

New work starts with a spec, before any analysis or plan: spec, accept, analysis (when the rule says so),
plan, start. The orchestrator's **spec** skill (`.claude/skills/spec/`, template in `src/specStep.ts`) reads
the repo, the board and the decisions in force, asks you one round of at most four questions as plain text
(numbered, lettered options, one marked recommended, so you can answer from a phone), and writes the spec on
the task: Problem (two sentences), Discovery (up to four points), Solution (three sentences) and Requirements
(three to six checkable points), in your language. Bulbboard checks those limits and takes out secrets. The
task's card in Tasks shows the four parts with **Accept**, the strong gate: your own click on the version shown.
A yes typed to the orchestrator counts too, but only as your first message after the spec was shown, whole, and
with no "but", "only" or "if" in it ("tak, ale ..." is a change, and the orchestrator writes a new version);
Bulbboard finds it itself in what you typed (`docs/security-model.md`). A changed spec needs your accept again.
While a task's spec is not accepted, no worker starts on it and no council analysis runs for it or for its repo. The skill's rule, written once in `SPEC_RULE`, skips the
spec for a fix inside a running item, a one-liner, a finding or a follow-up, or when you say so; in doubt it
writes one. When nothing is left to ask, it skips the questions and asks only for the accept. The spec's
Requirements become the milestones' acceptance criteria, and the analysis, the worker and the milestone review
get the spec fenced as data. `node scripts/eval-spec-skill.ts` runs the skill on six made-up requests, three
times each, to check what it makes a model do ([test/evals/spec-skill](../test/evals/spec-skill/README.md)).

## Planning work

Before a request becomes tasks, the orchestrator runs its own skill, **planning-work**. Bulbboard writes
it into the orchestrator's folder on every start, as `.claude/skills/planning-work/` (template in
`src/planningWork.ts`), so only the orchestrator has it; it is not copied to `~/.claude/skills`. The skill:

- gives each milestone a **kind**: feature, bug, refactor, migration, docs, ux, game, kids, ai, publish
  or research. Its `kinds.md` is written from `WORK_KINDS` in `src/workKinds.ts`, the table `--kind` on
  `bulbboard review` and `council-analysis` reads, so a kind's preset is the same in the plan and the
  council (`game` for game, `kids` for kids, `ux`, `ai`, `publish`, `docs` or `text`, `code` for the rest);
- decides whether a **council analysis** comes first by a numbered rule: always for a feature, a migration
  or work for children; for the other kinds when the work adds something others build on, touches
  security, money, personal data, the build or release, a data format or the architecture, is hard to
  undo, or you ask; never for docs and research, or when you declined one. The analysis runs with
  `--kind`, three seats of the kind's preset, after your yes. Its rule and the orchestrator's agree: an
  analysis before a new feature or module, or a large or hard-to-undo task. "Only when you ask for depth"
  is about a large council (three or more opus seats, or six or more seats), not this one. After an
  analysis the orchestrator copies its MUST items and "what the plan must address" into the tasks'
  `--details` as acceptance criteria, and a RETHINK or DO NOT PROCEED verdict comes to you before anything
  starts;
- writes each **milestone** (a plan item: a numbered top-level task) with `tasks add --details` in a fixed
  format: a `Kind:` line, the analysis decision, whether the milestone gets a council at its gate, an
  `## Acceptance criteria` section and the brief. The criteria go into the worker's task text too;
- shows you the plan and starts nothing before your yes.

## The milestone gate

A milestone is a plan item: a numbered top-level task on the board. When the last branch of one is ready,
and before the orchestrator asks you to accept it, it reviews the item against its task:

- **always** the one-seat check, `bulbboard review <branch> --task <id>` (the `spec-conformance` role):
  the work against the task's title, note, start text and the plan's acceptance criteria, for what is
  missing or out of scope ([review.md](review.md#checking-against-a-task-or-a-spec));
- **a council** of the plan's kind (`--kind <kind> --seats <n>`) only when the item touches security
  (then `--preset security`), money, personal data, the build or release, or three or more modules, or
  the plan marked it (`Council at the gate: yes`, always for a migration, work for children and what will
  be published). Security is authentication, secrets, permissions or input from outside; a module is a
  top-level source folder or a package. The same words are in the skill, CLAUDE.md and
  `reference/review.md` (`RISKY` in `src/workKinds.ts`). The skill's `kinds.md` shows worked cases
  computed from the same rules.

The orchestrator starts both without asking you: they push, merge and edit nothing, send out only the
model's own requests (a review sends the change to the model like any session, [review.md](review.md#the-sandbox)),
and are advice. That is the one exception to "propose and wait for a yes" in its rules. It then brings you, in one message, the
verdicts, every MUST finding and the question whether to accept the item. After you accept, it closes the
task and runs the bulbboard-backlog-cleanup skill. Before, the rule was "not for ordinary changes, unless asked", so
most work reached you unreviewed.

## The Roadmap

Feature and business ideas for later live in **Roadmap** (`#/roadmap`, `~/.config/bulbboard/ideas.json`), apart
from the task board, so the board stays a short plan of action. The brief tells the orchestrator: when you voice a
feature or business idea for later (pricing, Team, marketing, partnerships, platforms, a product feature), add it
with `bulbboard ideas add` instead of a task, and move it to the plan (`bulbboard ideas plan <id>`, which makes a
task in To do) only when you say so. Bugs, tech debt, missing tests and what a session notices stay in the findings
inbox and in Tasks. See [features](features.md#roadmap).

## The task board

One plan for the work in every repo: what the orchestrator planned, what you added, and the sessions you
started yourself, so the plan does not live only in the orchestrator's context and you can see what runs,
what is to do and what is done. It is in
`~/.config/bulbboard/worklist.json` and on the page in **Tasks** (`#/tasks`): **To do**
(in the order they will run), **In progress** and **Done** (today; older ones are folded under *Earlier*), with the counts
under the heading, such as "3 in progress · 5 to do · 12 done today". On every view, the orchestrator's
line says "3 in progress · 5 to do" and links there.

- The column is called To do on the page and in the CLI; the state in `worklist.json` and in the page's data
  is still `next`, so nothing is migrated. `--todo` is the new name of `--next`, which keeps working.
- A task has a title, a short note, a state (`proposed`, `next`, `in-progress`, `waiting-for-you`,
  `done`, `dropped`), its place in the list, its repo, its worker session, the model and effort, the
  branch, the release it shipped in, when it was added, started and finished, and who added it and who
  moved it on (you on the page, the orchestrator, or a session by name; older tasks name
  nobody). Each card and `bulbboard tasks` say so in one line: "Added by w5 · accepted by you". Its repo is the one named with
  `--repo` or in the form, or else its worker's repo when the worker starts. Each card says its repo, and
  chips above the board show one repo's tasks (All first); the browser remembers the choice.
- **Unplanned**: every live session no task is joined to, except the orchestrator and reviews, shows in
  In progress as a grey card with its name, repo, lamp and what it does now. **Add to plan** makes it a
  task joined to that session, titled from its first prompt or its recap line (you can edit it). A
  session that ends leaves Unplanned, and nothing is written unless you add it.
- A running task's card shows its session's own steps, "3/7 · Writing the tests", from the task list
  Claude Code keeps in `~/.claude/tasks/<session id>/`; nothing when the session keeps none. Bulbboard
  only reads those files and shows their text as text.
- Its state follows the worker's session: the card shows what that session does in the words of
  [the lamps](features.md#the-lamps) (working, calling, which is waiting for you, or quiet with its word: idle, on hold, plan limit, stopped, no session). A worker
  that waits on you turns its task into `waiting-for-you` and puts the task's title in its Calls for you entry.
  Done and dropped are the orchestrator's to say: it closes a task when you accepted the work.
- The orchestrator writes it with `bulbboard tasks` (below): it adds each piece of work when it plans it,
  joins a start to its task with `start ... --task <id>`, closes it with `tasks done <id> --release X.Y.Z`,
  and after it lost its context reads `bulbboard tasks` to find its way back to the plan.
- **Worker report**: when a worker's session goes idle after a turn that ends with the fixed report of the
  worker brief (Changed / Tests / Not done / For you to decide), Bulbboard cuts that block out of the
  session's transcript and keeps it on the task as its outcome: scrubbed of secrets and cut to a few KB,
  with when it was written and which session wrote it. It is filled by the server from the worker's
  session, never from what a request says; a reply without the block writes nothing, and a new report of
  the same session replaces one not acknowledged yet. The task's details show it (open while it waits), and
  **Acknowledge** there, or `bulbboard tasks ack <id> --at <time>` from the orchestrator (the time is the one `tasks show` prints, so a report replaced since is refused, not acknowledged unread), marks it read: once,
  `reported` to `acknowledged`. A worker cannot acknowledge. `bulbboard tasks` lists a report not
  acknowledged under its task, short and fenced as the worker's text (data, not instructions);
  `bulbboard tasks show <id>` prints the whole of it. After the orchestrator lost its context, a report
  not acknowledged in `tasks` is work still to review.
- **Proposed**: a task a worker adds (or the CLI from outside any session) does not go into To do. It
  waits under Proposed in the To do column until you (**Accept** or **Drop** in its details, or a drag into To do) or the
  orchestrator (`tasks accept <id>`, `tasks drop <id>`) take it. Who added it is told by the server, from
  the session the request comes from, never from what the request says.
- On the page you reorder To do by dragging a tile (mouse, touch, or the keyboard on its grip), or with Up and
  Down in the task's details; a drag between columns is the CLI's own action or refused in its words
  ([task-board.md](task-board.md)). The page alone drags: a worker moves nothing. And **Clear finished older than a week** removes done and dropped tasks past that age after
  asking. Only the page may clear the list. **New task** adds one: a title, a note, its repo and
  whether it goes first in To do.

## The worker brief

Every task Bulbboard starts a worker with, from `bulbboard start` or from the page's form, goes to
`claude` with a short brief after it (`src/workerBrief.ts`), marked as added by Bulbboard and not
written by you. Work on a branch of your own; no push, pull request or merge unless the task says so;
park anything outside the task with the bulbboard-park-finding skill (in the findings folder it names when
**Findings folder** is not the default); test per diff with the repo's own commands and a time limit,
with a sabotage for each new or changed test; commit when the tests pass; delete no files or links outside
the task (worktree cleanup is the orchestrator's); end with a report: a `Status:` line (done, done with
doubts, blocked, or needs a decision), what changed, the test results with numbers, what was not done and
why, and the decisions left to you, where it also says in one sentence when it is stuck. The brief names
no stack: a repo's own commands belong in its AGENTS.md, CLAUDE.md or README. A session started without a
task gets no brief.

`bulbboard start --read-only` is for a task that changes no files (research, analysis, a review, a
question). Its brief is short: no branch, tests, sabotage or CHANGELOG, the same report headings with
"Changed: nothing (read-only task)", and every finding with its source.

The harness holds the brief's hard lines too (`src/workerSettings.ts`, passed with `--settings`, never
written to a settings file). A worker asks before `git push`, `git merge`, `gh pr create` and
`gh pr merge`; the question reaches you as a call, so a task that may push still can. A read-only worker
may not run those or `git commit` at all, and a hook refuses its Edit and Write outside its job tmp dir and
the findings folder. These are guardrails, not a sandbox: rules match the plain command only (not
`git -C dir push` or a script), and shell commands that write files are not held. After a compaction, a
hook gives the worker its brief again, read from the first message of its transcript. A resumed worker
gets the settings of the kind Bulbboard kept when it started it (`worker-kinds.json`: worker, read-only or
no brief), whatever its transcript says now. Only a session with no kept kind (started before Bulbboard
kept them, or taken over from a terminal) is judged by its transcript, and the answer to the wake says so;
when that transcript cannot be read either, it is resumed without worker settings, and the answer says that.

Rules of your own for every session belong in `~/.claude/CLAUDE.md`, which Claude Code reads in every
session anyway, so Bulbboard has no separate brief file.
