# What Bulbboard can do

One list of what Bulbboard does, grouped by what you do with it. It is the source of truth for the
feature list: the README and the page's tour point here, and a test checks that every place named below
exists (`test/features-doc.test.ts`). For how a feature works in detail, follow the link under it.

How to read an entry: a sentence or two on what it does, then **Where** (the section of the page, the
setting, the `bulbboard` command), then **On** where it differs by system. An entry with no **On** line
works the same wherever it runs. A section is written `#/name`, the address the page opens it at.

- [Getting around](#getting-around)
- [Run sessions](#run-sessions)
- [The orchestrator and workers](#the-orchestrator-and-workers)
- [The task board](#the-task-board)
- [Reviews](#reviews)
- [Calls for you](#calls-for-you)
- [Limits and usage](#limits-and-usage)
- [Agents and skills](#agents-and-skills)
- [Modules](#modules)
- [Health and checkup](#health-and-checkup)
- [Keep awake](#keep-awake)
- [Updates](#updates)
- [The Mac app](#the-mac-app)
- [The command line](#the-command-line)
- [Security](#security)
- [Platforms](#platforms)

## Getting around

### The Now strip

At the top of every section: the oldest session that waits for you (with an Answer button), the
orchestrator's line, and one count per lamp state. It also says so when Claude Code cannot be started.

- **Where:** top of every section, `#/repos` and the rest.

### Sections

Repos, Tasks, Roadmap, Decisions, Inbox, Agent notes, Activity, Health and Agents, each with its own address, and keys 1 to 9
(Decisions, added later, takes 7, Roadmap 8 and Agent notes 9, so no other key moved). From 1200 px they are a rail down the left; narrower, tabs in the toolbar; on a phone, a bottom bar.

- **Where:** `#/repos`, `#/tasks`, `#/roadmap`, `#/decisions`, `#/inbox`, `#/notes`, `#/activity`, `#/health`, `#/agents`.

### The lamps

Every lamp-like mark of the page has one of four looks and no more, by one rule ([design-system.md](design-system.md#lamps)):
**Working** is lit gold and steady (something runs or works: a session in a turn, a connected server, a step done),
**Calling** is rose with a ring around it and pulses (you must act; the only look that moves), **Failed** is a
still rose disc cut by a bar (something failed and stays failed until it is fixed) and **Quiet** is unlit, a dark
face in a mauve ring (everything else: idle, on hold, not signed in, unknown, stopped, off, none). A word beside the
lamp, in lower case, says which quiet one it is, and what a calling, failed or working one is about. The word is
always on the page, never only in a tooltip. One helper draws every mark, `lamp()` in `public/dom.js`, which maps
the state a mark has to its look; "What the lamps mean" in the Now strip lists the four. The marks are in the table
further down. The lamp is one component in four sizes, the same shape at every one; its sizes, where each is used
and the loading screen's board are in [lamps.md](lamps.md).

The lamps speak as on an old telephone exchange (the [glossary](glossary.md) says what each telephone word
means here, in plain words): lit and steady is a line at work, a lamp that pulses is a call
for you, an unlit lamp is a line with nothing to do. They keep to the board's own colours: gold for what works, rose
for a call and for what failed, a mauve ring for quiet. Each look has a shape of its own, so it reads the same without colour and without
motion (reduced motion, a page in the background), and every lamp stands 3:1 or more against what is behind it
in both themes, Quiet by its ring. Only the call moves, and it stops while the page is hidden or has been in the
background a while.

**Sessions** (the board, the Now strip, Activity, the palette, the orchestrator's line, the team preview):

| Look | State | Word beside it |
| --- | --- | --- |
| Working (gold, lit, steady) | busy: the session is in a turn | Working |
| Calling (rose, ring, pulses) | waiting: a question, a permission, a choice on its screen | Calling (waiting for you) |
| Quiet (unlit, ringed) | idle: live, its turn done (also a turn ended on an API error, which the orchestrator continues) | Idle |
| Quiet | others: it marked itself as waiting on another session or a person | On hold (waiting on others) |
| Quiet | limited: at the plan limit, or done while a plan window was full; Bulbboard continues it after the reset, so it never calls | Plan limit, with the reset time |
| Quiet | interrupted: its turn ended on an API error (the Mac went to sleep); it stands idle until someone writes to it | API error (its row: Stopped on an API error) |
| Quiet | stopped: the repo has only stopped sessions | Stopped |
| Quiet | none: no session | No session |

**Every other mark** (not in the legend, which stays four rows) goes through the same rule: a state that
needs you to act is Calling, something that failed is Failed, work in progress is Working, and anything waiting for
nobody or unknown is Quiet. In Health gold means works: every item that works is lit, in every section.

| Mark | Old state | Look | Word |
| --- | --- | --- | --- |
| Health: a connected MCP server, a setup step done, a trusted folder, Claude Code that works, the Mac held awake | ok / done | Working (lit gold) | done, trusted, held off; a connected server's group says Connected |
| Health: a tile at the top (a setting, a power to switch on, a folder not trusted) | warn | Calling | needs you |
| Health: a tile at the top that only informs (a repo folder macOS or iCloud may get in the way of, a WSL note, a warning) or a check that runs | informational, passing | Quiet, on a calm tile, not counted | worth a look, checking |
| Health: a tile at the top that failed, an MCP server that failed, a folder Claude Code refuses | bad | Failed (a still disc cut by a bar) | failed, refused |
| Health, MCP: not signed in, unknown | needs-auth, unknown | Quiet: no tile at the top, not counted | not signed in, unknown |
| Inbox | a call for you, or a blocker only you can move (Needs you) | Calling | its kind |
| Inbox | a notice nothing waits on (For your information), a finding, guardrail or review kept for the agents, a task already answered | Quiet (Working when a session runs it) | its state |
| Setup list and guide steps | the step you are on, a setting to change | Calling | to do |
| Setup list and guide steps | done, off or not yet reached | Quiet | done, not available, to do later |
| Keep awake (the toolbar's button, and the Now strip's line) | the tool runs and a session works now | Working | Awake |
| Keep awake | the tool runs with no session at work (for as long as Bulbboard runs, the minutes after the last one, or held for a session on hold or at the plan limit) | Quiet | Awake, and its sentence says the tool runs |
| Keep awake | off, or nothing holds it | Quiet | Off |
| Keep awake | a problem (caffeinate cannot start) | Calling | its message |
| Exchange lamp (the version chip) | up to date | Quiet | up to date, beside the version |
| Exchange lamp | an update, things to do | Quiet (it waits for you, nothing must be done now) | update, to do, then the count ("v1.0.1 update 1") |
| Exchange lamp | a release that fixes a security problem | Calling | Security, with the count |
| Exchange lamp | an update or a restart under way, **Reconnecting…** (a server that missed a poll) | Working, steady (it no longer blinks) | Updating…, Reconnecting… |
| Exchange lamp | the page could not draw what the server sent | Calling | Page error |
| Status screen: the page needs its link | a board of lamps, nothing at work and nobody calling | Quiet, still: a board of unlit lamps | the title ("Open Bulbboard again") |
| Status screen: an error with its cause (an unreadable file, an unknown token) | a board of lamps | Calling: rose, ringed lamps that pulse, still under reduced motion | the title |
| Status screen: starting, reading, an update, Bulbboard not running | the exchange picture, a call routed between two cities (an illustration, not a mark; it no longer sweeps a board of lamps) | not a lamp | the title ("One moment, please…") |
| Status screen | the steps of an update | Working for the step under way, Quiet for the done and the rest | "Step 2 of 5" |
| Page that cannot load at all (served by the server when `public/` is unreadable) | an error | Calling, the same look in its own inline style | the title |
| Nav dots (Activity, Inbox, Health in the rail) | work under way / something to do | Working / Calling | the tab's name and its count (in the tab's name when the rail is narrow) |
| Folders in iCloud only (Repos) | not read by Bulbboard | Quiet | not read |
| Team preview (Settings) | a session of the example | by its state, as above | the state |
| Mac app menu bar lamp (it does not pulse, by decision) | sessions call / work (not on hold) / nothing calls and nothing works, or no server answers | Calling (rose, its ring apart from it) / Working (full) / Quiet (a dim face in its ring) | the first line of the menu and the tooltip, which also say when no server answers |

Exceptions where the word is not beside the lamp, each with the word in the control's name and tooltip: the
folded terminal dock (a strip as wide as a lamp), the nav dots, the exchange lamp under 620 px (the lamp and its
count; the version and the word stay in its name) and the Mac app's menu bar (its tooltip and menu). The Mac
app's lamp does not pulse, by decision: its rose and its ring are enough.

A repo's lamp shows the state of its sessions that matters most: calling, then working, then on hold, then at
the plan limit, then idle, then stopped, then none; its word is that state's. In the Now strip the counts are
one per look: calling, working and quiet, the quiet one with what it is made of ("3 idle · 1 on hold · 2
queued", the queued being starts that wait for room). "Working" is written in the working lamp's gold (as is
the dot on Activity).

- **Where:** the Now strip, `#/repos`; every view that draws a mark.

### Jump, ask or run (⌘K)

One field to jump to a section, repo, session, task or agent, and to run the page's own actions: start a
worker, a new task, a review, wake, stop, Keep awake, Restart to update. Ctrl+K off the Mac. The field says "Number, please?" until you type; its label stays "Jump, ask or run".

- **Where:** the "Jump, ask or run…" field in the rail and the search button in the toolbar; ⌘K › Go to, Actions.

### The setup guide

Short steps on a first start, opening on the first one not done: your agent, sign-in, your name and repo
folders, what to do with findings another tool left in `~/.claude/findings` (only when there are some:
start with an empty Inbox or use your existing findings, the empty Inbox until you pick; your files stay where they are either way), the
changes `bulbboard setup` makes to Claude Code, the Mac app and start at login (each change with its own
button, the exact change shown first, and an Undo), the orchestrator, and how it works. Nothing changes
before you press a button, and it can run again any time. The Mac app item shows only in a browser; in the
app the step says it is built already. Add folder opens the system's folder window (Choose folder…, in the
guide and in Settings › Repo folders); typing the path stays under "Type a path instead".

The first step is the choice of agent: Claude Code works; ChatGPT / OpenAI (Codex) and OpenCode are shown
as planned, not supported yet, and cannot be picked. For each it says whether its program is on your
PATH, which is all that is looked at: nothing of a planned agent is run. The second step is Claude Code's
sign-in (a terminal opens `claude auth login`; Bulbboard takes no key or token), the Model and Effort
sessions you start from the page use, and what each way to use Claude Code (a plan, a Console account, a
cloud provider) turns off in Bulbboard: plan usage, the pause and continuing after a limit need a plan.

- **Where:** `#/setup`; Settings › Run the setup guide, Agent, Model, Effort; Health, the Setup panel;
  `npm run setup -- --agent claude` (the only agent it takes, and the default).

### The guided tour

A short walkthrough of the page that points at the real parts of it and says what each is for. It starts
once, after the setup guide on a first start (when its last step, How it works, ends it), and can be
started again. It has twelve steps, one or two short sentences each, because it is one step for each main view
a new user needs; the terminal is explained on the Orchestrator step, and the rest is in the feature list it
ends with.

- **Where:** Settings › Take the tour.

### Themes and phones

A light and a dark theme (or the system's), and a layout for phones with a bottom bar. The terminals are a
view of their own on a phone.

- **Where:** Settings › Theme in this browser.

#### Palette

Every colour of the page (the default dark theme, the system's light scheme and the Theme button's
`[data-theme]` blocks) is defined in `public/palette.css`, and nowhere else. `public/styles.css` only uses
the tokens with `var()`. The page loads `palette.css` before `styles.css`. The website, bulbboard.com, copies
`palette.css` verbatim, so the palette is the same in the app and on the site. `test/palette-css.test.ts`
fails when a colour custom property is defined in another file.

### The terminal dock

Terminals in the page, on every section, kept across restarts. ⌘J folds the dock to a strip of its tabs'
lamps. Drag its left edge, or use the arrow keys on it, to set its width. A middle panel the dock leaves
narrow (under about 580 px, the Inbox 650) shows its sections in their phone layout; drag the dock further, until the
middle panel would be under 360 px, and it hides the middle panel and fills the window up to the left rail.
A click on a section in the rail, on the edge or an arrow key back brings the middle panel back at the width it had.
The rail keeps showing what waits for you (the Inbox count) while the middle panel is hidden.

- **Where:** the dock on the right of every section; Settings › Terminal tabs.

## Run sessions

### Repos

Every git repo under the folders you choose, a lamp for each, and under it a table of its sessions with
their state, model, effort and context size. Hide the repos you do not want to see; they wait at the end
of the list until you show them again.

- **Where:** `#/repos`; Settings › Repo folders, Folder depth.

### Start a background session

Start a Claude Code session in a repo with a name and a first task. With no room (the ceiling, or a busy
Mac) the start is queued and begins by itself. A task gets a short worker brief after it.

- **Where:** `#/repos` (a repo's start form); `bulbboard start`; ⌘K › Start a worker in…; Settings › Trunks.

### Stop, wake, open, read, remove

Stop a session and keep its conversation, wake it later, open its terminal, read its screen as text, or
remove it after a confirmation. Each session shows one action (Open, Wake or Take over) and keeps the rest
in its ⋯ menu.

- **Where:** `#/repos` (a session's row); `bulbboard stop`, `bulbboard wake`, `bulbboard read` (`bulbboard listen` is the same command).

### Send text to a session

Type a line into an idle session, one that asked a question in its reply, or one that stopped at the plan
limit or on an API error. It is refused when the screen shows a question or a permission prompt:
Bulbboard never answers a permission prompt for anyone.

- **Where:** `bulbboard send`; the Answer button in the Now strip.

### Questions go to the orchestrator first

A task's worker that ends its turn with a question or a wait, and shows no dialog, waits on the orchestrator,
not on you: Bulbboard tells the orchestrator once (the worker's name and the last line of its reply), and the
worker is not in Calls for you. The orchestrator answers from the task and your decisions, and passes a question
on only when it is yours (a push, a merge, a pull request, a taste or product call). A permission prompt and a
dialog always call you.

- **Where:** `bulbboard ask-person` (the orchestrator only); `bulbboard sessions` and `bulbboard wait` say "waiting on the orchestrator"; Calls for you.

### Wait for sessions

Wait until sessions are idle, waiting on others, at the plan limit or stopped, with an exit code that says
which. A session can also mark itself as waiting on someone else.

- **Where:** `bulbboard wait`, `bulbboard waiting-on` (`bulbboard hold` is the same command).

### Where a worker stopped

A worker that stopped (plan limit, API error, a question in its reply, stopped for good, or idle with work
left) gets one short line: its last tool and target, how many files its worktree has uncommitted, and whether
its last reply ends on an open question ("last tool: Edit src/x.ts · worktree: 3 uncommitted files · open
question"). The orchestrator reads it before it sends "continue". git runs only in the worker's own worktree,
with a time limit (a repo iCloud evicted says "worktree: unknown") and a short cache. The text is cleaned and
scrubbed, and the CLI prints it in a fenced block of data.

- **Where:** `bulbboard sessions`, `bulbboard wait`; a session's row on `#/repos` and Activity.

### Switch a session's model

Continue the same conversation on another model, and another effort.

- **Where:** `bulbboard model`; Settings › Model, Effort (for sessions nobody gave one).

### Take over a session

Sessions started in another terminal are listed but cannot be driven. Take over (an idle session that has
replied) restarts it as a background session Bulbboard can drive.

- **Where:** `#/repos` (a session's row).

### Adapt to the Mac

New background sessions start only while the Mac has room: judged every 20 seconds from the load, free
memory and the apps working beside them. The others wait in a queue and start by themselves.

A start that waits can be edited, not only cancelled: **Edit** on it opens a form with the task, model and
effort. The queue passes it over while the form is open, **Save** keeps its place, and an abandoned edit
returns to the queue unchanged after 10 minutes. Only from the page.

- **Where:** `#/activity` (the queue); Settings › Adapt to the Mac, Busy at CPU, Keep memory free, Trunks.

### Clean up stopped sessions

Stopped sessions are removed by the rules you set: after some days, keeping some per repo. The first
cleanup waits for your confirmation.

- **Where:** `#/health` (Stopped sessions); Settings › Remove stopped after, Stopped sessions kept per repo.

### Leftover processes of ended sessions

What a session leaves running once it has ended (a test server, a watch loop, a script in its
`~/.claude/jobs/<id>/tmp` folder, a test run with its node and Chrome children) is ended by Bulbboard by
itself, with SIGTERM and, after 5 seconds, SIGKILL:

- right after Bulbboard stops or replaces a session (Stop, Stop all, Remove, a model switch, Restart,
  Take over): what still runs of the tree under its claude process, read right before the stop;
- when Bulbboard wakes a stopped session (Wake, or a model switch of a stopped one): what that session
  left running, found as the check below finds it. The woken session runs under new ids;
- on server start and every 5 minutes: each process tree under pid 1 that traces to a session no longer
  alive, by its job folder in the command line, `CLAUDE_JOB_DIR` or `CLAUDE_CODE_SESSION_ID` in its
  environment, or a Bash tool shell whose claude process is gone. A session id counts only when it is a
  session of this Claude Code folder (on the list, in a session file, or with a transcript under
  `~/.claude/projects`): a Bulbboard with another home never ends the real sessions' processes. A stopped session whose name now belongs
  to a newer session counts as ended: liveness goes by session id, never by name (a woken session gets a
  new short id and session id; only its name stays).

Never touched: Bulbboard itself (and what runs above or under it), any process of a live session (the
orchestrator too), Claude Code's own processes (its background service, pty hosts, any `claude`), other
users' processes, and anything not traced to an ended session. A tree with any of these in it is left
whole. Each clean-up is logged in `server.log` (`[leftovers]`, with pids, session and reason) and listed
on Health with each command, secrets such as tokens and keys taken out; nothing asks you anything. A program a session starts to outlive it (`nohup`, `&`) is ended
too once that session has ended: start long-lived services from your own terminal. macOS only.

- **Where:** `#/health` (Leftover processes); `src/leftovers.ts`.

### Terminals

Open a session's terminal in the page (`claude attach` in a pseudo terminal). Closing the tab detaches;
open tabs come back after a restart.

- **Where:** the dock; Settings › Terminal tabs.

## The orchestrator and workers

### The orchestrator

A Claude Code session that you give requests to. It splits a request into tasks, starts one worker per
task through the `bulbboard` command, waits for them and reports back; nothing leaves the machine
without your yes. It picks each worker's model and effort by how heavy the task is.

Its line in the Now strip keeps to a few words that are never cut: its lamp, its state, a small mark when
an action from there failed, its tasks and its button. Pressing its state (or its lamp) opens its board:
the state in full and since when, the whole error of the last action that failed with Try again and Copy,
the tasks in progress with their workers, the next few, what waits on you, and Open, Wake, Restart and Stop.

- **Where:** the Orchestrator part of the Now strip and the rail; ⌘K › Go to; Settings › Shipping a branch.

### Hand off the orchestrator

The orchestrator reads its whole context on every reply. Past a size you set, Bulbboard asks it once to
hand off at a safe point (never during a release or a merge): it writes its state to its memory and the task board and runs `bulbboard handoff --ready`; a fresh orchestrator reads that state, waits again on every working worker, and takes over, and the old one stops with its conversation kept. Activity lists each handoff, and Calls for you says when one was asked 30 minutes ago and has not happened. `handoff.json` remembers what was asked.

- **Where:** Settings › Hand off at; ⌘K › Hand off the orchestrator; `bulbboard handoff`.

### Workers

Each worker is a background session on one task, on a branch of its own. The worker brief (work on a
branch, no push or pull request unless told or the setting below is on, park what is outside the task, run the tests, report) goes
after every task Bulbboard starts.

- **Where:** `#/repos`; `bulbboard start`; `bulbboard tasks start`.

### Merge main into a worker's branch

With the setting on, a worker brings the default branch into its own branch with `bulbboard sync-main`,
without a permission prompt, as origin has it now (it fetches that branch first). It runs only in the worker's own worktree, on a branch of its own, with no
uncommitted changes; a conflict stops the merge with the files listed, for the worker to resolve and
finish with `git commit --no-edit`. Off (the default), the command refuses and the worker asks you.
Merging into main, a push, a pull request and a plain `git merge` still ask. The setting is read each time
the command runs, so running workers follow a change at once.

- **Where:** Settings › Merge main without asking; `bulbboard sync-main` ([cli](cli.md#merge-main-into-a-workers-branch)).

### Push a worker's branch and open its pull request

With the setting on, a worker pushes its own branch to origin and opens or updates its pull request with
`bulbboard push-branch`, without a permission prompt; its brief tells it to once its work is committed and
tested. Never the default branch, never forced, no tags, only origin as it was when the worker started, on github.com, and no new
pull request after you closed one. Merging stays with you, and a `git push` or `gh pr` the worker types itself still asks. Off (the
default), the command refuses and the push waits for your yes.

- **Where:** Settings › Push and open pull requests without asking; `bulbboard push-branch` ([cli](cli.md#push-a-workers-branch-and-open-its-pull-request)).

### Merge pull requests when CI is green

With the setting on, the orchestrator turns on GitHub's auto-merge for your own pull request once the milestone
gate of its task has no MUST, and GitHub merges it when its required checks pass: you need not press merge. Only
`bulbboard auto-merge` does it, and it checks in code: the setting, that you opened the pull request from a branch
of the same repo (no fork, no outside contributor), that a gate the orchestrator or you started reviewed exactly its
head commit, that main requires a status check, and that it changes nothing under `.github/` or `scripts/`, no
`package.json`, `package-lock.json`, `tsconfig*.json` or `CODEOWNERS`; anything else is yours to merge. Auto-merge
is bound to the head commit the gate saw. A pull request that falls behind main gets main merged in, so it does not
wait forever, and the orchestrator runs the command again to bind the new head; new commits turn auto-merge off until
a gate saw them. Each step is a line of a log (`bulbboard auto-merge --list`); turning the setting off turns
auto-merge off on every pull request Bulbboard turned it on for.

- **Where:** Settings › Merge pull requests when CI is green (off by default); `bulbboard auto-merge` ([cli](cli.md#merge-a-pull-request-when-ci-is-green)).
- **Needs:** Allow auto-merge in the repo's settings on GitHub, and at least one required status check on main (a
  ruleset or branch protection); without one the command refuses.

### A change to Claude Code's configuration

At every start and resume of a worker Bulbboard compares what Claude Code would load (settings, hooks,
permissions, plugins, marketplaces, mods, `CLAUDE.md`, skills) with what was there before. By default a change
holds no worker: Health lists the last 10 on a quiet tile (Changes to Claude Code's configuration: no count,
no lamp, no button), each with its time, the worker whose start found it and what changed in each file, and
`server.log` keeps every one, also each acknowledgement and a check that could not run (which Health lists too).
With Hold worker starts on, a change holds every worker's start, wake and resume until you press I have seen it
on Health, or say yes in the chat to the orchestrator's message that named each line of it: it relays your yes
(`bulbboard config ack --reply --shown`), checked as a decision's reply is. Workers never write Claude Code's
configuration themselves; their hooks refuse it either way.

- **Where:** `#/health`; `bulbboard config ack` ([cli](cli.md)); Settings › Hold worker starts after a change to Claude Code's configuration until I look (off by default).
- **Why no hold by default:** [the security model](security-model.md#branches-and-claude-codes-configuration).

### Delivery flow

How a finished branch ships: a pull request that you merge (the default), or a local merge in a throwaway
clone with the full tests, then a push only after your yes. With Merge pull requests when CI is green on, GitHub
merges a pull request that qualifies by itself ([above](#merge-pull-requests-when-ci-is-green)).

- **Where:** Settings › Shipping a branch.

### Preferred language

The language sessions write to you in: a list of common languages, or any other as free text (a BCP 47 tag,
such as `pl`, and its name, such as Polski). The orchestrator, every worker and every review get one line
in their brief: replies, questions, the content of reports, task titles and notes, decisions, guardrails,
Roadmap ideas and review report prose are in that language. Always English, whatever you choose:
everything that goes into the repo or to GitHub (code, comments, identifiers, commit messages, pull
request titles and bodies, CHANGELOG, docs, README) and the fixed report headings Bulbboard parses
(Changed / Tests / Not done / For you to decide, and the review sections). Your own words are quoted as you
typed them. English, the default, adds nothing to any brief. The page itself is not translated. Reviews
follow it too (there is no separate Report language setting any more); `bulbboard review --lang <tag>` names
another language for one review.

- **Where:** Settings › Preferred language; the last step of the setup guide says which one is set.
  Takes effect for sessions started from now on, and for the orchestrator when it next starts.

### Guardrails

A mistake a session made and the rule since. Guardrails you approve go to every new session, or only to the workers of one repo: `--repo` on the command line and the Repo field of the form in Agent notes take a repo Bulbboard has scanned, and a name it does not know is refused with the closest ones. One you agree on in the chat needs no Approve: the orchestrator records it with your words (`--quote`), checked as a decision's quote is, and it is active at once, a global one too; Agent notes shows your words beside it.

- **Where:** `#/notes` (Guardrails); `bulbboard guardrail`, `bulbboard guardrails`.
- **Stored in:** `guardrails.json` in the data folder, and `guardrails.md`, which `~/.claude/CLAUDE.md` imports.

### Findings

Things sessions notice outside their task, parked with evidence instead of fixed in the wrong branch.

- **Where:** `#/notes` (Findings); Settings › Findings folder.

## The task board

### Tasks

One plan for the work in every repo, left to right like a kanban board: To do (in the order they will run), In progress (with a gold stripe on its left edge, the New task button's colour) and Done (the newest five,
the rest behind Show all). A tile reads at a glance: the title, the note on two lines and the state in words
beside its lamp. Its title opens the task's details: the problem, the spec, the worker's report, the worker and
its steps, who did what, and every action on the task.

- **Where:** `#/tasks`; `bulbboard tasks`.

### Add, reorder and close tasks

New task on the page. Drag a tile by its grip (mouse, touch or the keyboard) to reorder To do, to accept a
proposal or to mark a task done (it asks for the release first); **Move to** in the details does the same with one
press, and Up and Down reorder To do there. Each move is the CLI's own action, refused in its words where the CLI
would refuse it ([task-board.md](task-board.md) has the table). Clear finished older than a week asks first, and
only the page may do it.

- **Where:** `#/tasks`; `bulbboard tasks add`, `bulbboard tasks move`, `bulbboard tasks done`, `bulbboard tasks drop`.

### Worker reports

When a worker goes idle after a turn that ends with its fixed report (Changed / Tests / Not done / For
you to decide), Bulbboard keeps that block on the task, scrubbed and cut to a few KB, so it outlives the
orchestrator's context. The card shows it with whether it was acknowledged; the orchestrator (or you, on
the card) acknowledges it once. Unacknowledged reports are listed under their tasks, fenced as the
worker's text.

- **Where:** `#/tasks`; `bulbboard tasks show`, `bulbboard tasks ack`.

### Proposals

A task a worker adds does not enter To do on its own. It waits under Proposed until you (or the
orchestrator) accept or drop it.

- **Where:** `#/tasks` (Proposed); `bulbboard tasks accept`.

### Unplanned sessions

Every live session no task is joined to shows in In progress as a grey card. Add to plan makes it a task.

- **Where:** `#/tasks` (In progress).

### Roadmap

Feature and business ideas for later, kept apart from Tasks so the board stays a short plan of action. An
idea is a product feature or a business idea (pricing, Team, marketing, partnerships, platforms); bugs, tech
debt, missing tests and anything a session notices while it works are not ideas, they stay in the findings of
Agent notes and in Tasks. The page has the three columns **Ideas**, **Later** and **Next up** and the **Plan**
as a row below them, on the board Tasks has: the same tiles, details, drag and Show all (one column on a phone). **New idea** takes a
title (one line, up to 120 characters), a note (up to 240), its kind (feature or business) and, when it is about
one repo, the repo. An idea is dragged by its grip, by mouse, finger or keyboard, within its column, to another, or
onto the **Plan**, or moved with **Move to** in its details; the Plan makes a task of it, last in To do, which keeps
the idea's id ("From idea i3") while the idea leaves the columns and stands in the Plan with the task's id (the newest
five, the rest behind Show all). The move table is in [task-board.md](task-board.md#the-roadmap-moves-between-columns).
Tasks and the Roadmap each have a repo filter above the board (All, one repo, or No repo) that keeps its choice
after a reload and says when it is on; the counts count what shows.
Only you on the page and the orchestrator add, move, plan or drop ideas: when you voice an idea for later, the
orchestrator writes it down with `bulbboard ideas add` instead of a task, and moves it to the plan only when you
say so. A worker session (or the CLI outside a session) is refused, with a pointer to the findings inbox. The
ideas are in `~/.config/bulbboard/ideas.json`, text on one line with secrets taken out, and `bulbboard ideas`
prints them fenced as data.

- **Where:** `#/roadmap`; ⌘K (Roadmap, New idea…); `bulbboard ideas`, `bulbboard ideas add`, `bulbboard ideas move`, `bulbboard ideas plan`, `bulbboard ideas drop`.

### Decisions

Your standing orders and decisions ("up to 4 workers at a time", "security changes get an independent
review before a release"), which the orchestrator writes down the moment you give them, with your own
words and the date. A model writes the summary after a compaction or a handoff and can lose them; this
list cannot. A decision you write on the page is yours at once; the register is `~/.config/bulbboard/decisions.json`. A decision you make in the chat with the orchestrator is confirmed at once too, so nothing you said there waits for a second click; Bulbboard needs proof of it in the orchestrator's transcript, in one of two forms. With `--reply "tak" --shown "<its words>"`: your short reply, a plain yes (one of "tak", "ok", "okej", "leć", "leć dalej", "zgoda", "akceptuję", "pasuje", "jasne", "dobrze", "dawaj", "wydawaj", "wdrażaj", "yes", "go" at the start or the end of a reply of at most four words, such as "tak oba", "ok wdrażaj" or "Tag 1.0.7 tak", with no "nie" among them; anything else may answer something else and is refused), when it is your first message after the orchestrator's last message, which holds those words as whole sentences (compared on letters alone, so markdown and a question mark aside; in its own text on the screen, never a tool call or a sidechain; never right after a sentence that ends in a no; at least 15 characters), typed whole or a prompt suggestion Claude Code offered that you sent with Enter (a suggestion counts only as such a reply, never as a quote: a model wrote it): not while the orchestrator was still working, nothing pasted, no question, no reply that starts with a no, no condition or "but" ("ale", "tylko", "jeśli", "if"), at most 300 characters, in the last 24 hours. Then those words, exactly as you saw them and in the language you read them, are the decision: Bulbboard checked them literally, and any text the orchestrator wrote beside them is kept only as its note ("Orchestrator's note, not the decision"). The words shown must not also stand in a worker's or a reviewer's text that Bulbboard can read. Only the orchestrator relays a reply; a worker, the CLI outside a session and the page are refused (on the page you write the decision itself). With `--quote`: your own words, which are then what is in force (the orchestrator's text only when it says the same words, else it is kept as its note), found as whole sentences of a message you typed into the orchestrator in the last 24 hours: exactly (only white space, letter case and the closing full stop may differ), at least 15 characters, never holding a question mark, never right after nor holding a negation that ends a sentence such as "No.", and not also in text a worker or a reviewer wrote that Bulbboard can read (a report or task note, a review report, a session's latest replies; compared on letters alone, so markdown marks hide nothing), since you may have pasted from there. A sentence starts at the start of a line or after . ! ? or … followed by a capital letter, never after a full stop that ends an abbreviation ("e.g.", "i.e.", "etc."), a number ("2.") or one letter, so "we are not doing this, i.e. push to main" is one sentence and its end is no quote; too few cuts only means the decision waits for Confirm. The view, the anchor, the handoff file and `bulbboard decisions` show the text in force with your quote ("from your message at HH:MM"), or, for one confirmed by your reply, the words you answered with your reply ("your reply at HH:MM"). Without such proof, a decision the orchestrator wrote down shows "not confirmed yet" under Open questions, a question that waits for you, until you press Confirm or, after your answer in the chat, the orchestrator runs `bulbboard decisions confirm <id> --reply ... --shown ...`, which makes the words you answered its text; the anchor says so. Open questions holds only what waits for you: the questions and blockers the orchestrator records when it needs you. The orchestrator is told which happened, and why a proof failed. A paste Claude Code marks (`<pasted_content>`), a tool result, a system reminder, the compaction summary and any text Bulbboard typed into the orchestrator (a message sent from the page, its own notices, "continue", a start prompt; their hashes are kept in `typed-into-orchestrator.json`) never count, and a session other than the orchestrator cannot send it a message at all. A paste Claude Code does not mark (2.1.323 marks none) cannot be told from typing; the view says so on each such decision. If `typed-into-orchestrator.json` cannot be read, no quote confirms by itself for 24 hours and the server log says so. A message the page sends the orchestrator is typed in only at a free input field, never beside a draft of yours. The view has its own place,
Decisions, with a text on top on what the list is and why Confirm matters, and the number not yet confirmed next to its name; Calls for you has one line, "N decisions wait for your Confirm", while any is
unconfirmed. The view has up to four parts, each with a one-sentence caption under its title: Open questions, a fixed block on top that is always shown, with its count (only what waits for you: the questions the orchestrator recorded, not confirmed, with Confirm; with none, a lamp and a line say that nothing waits for you), Pinned (the confirmed ones you pinned; the part shows once one is pinned), In force (the other confirmed ones, with Edit, Pin and Retire, and Retire all unpinned) and Retired, which lists the newest five and Show all (N) for the rest, and says why each left (replaced, moved to history by age, by Retire all unpinned, or retired by hand). From two waiting decisions up, Open questions has Confirm all: a question with the count, then one request with the ids the list shows (one the orchestrator writes meanwhile waits for its own Confirm), and an Undo, for as long as the page is open, that puts that batch back under Open questions; the server keeps the batch, so Undo works after a server restart too. You correct a text or retire a decision there; a retired or replaced one stays under Retired, never deleted. Only you and the orchestrator write to it; a worker is refused.

The register keeps itself in order, with one rule and no refusal: 40 decisions you have not pinned stay in force, confirmed or not (`RECENT_KEPT` in `src/decisions.ts`), so the anchor stays short and the orchestrator is never stopped at a full list. When a new decision (or a Restore, or an Unpin) makes more than 40 unpinned ones, the oldest move to Retired "by age" in the same save. Waiting decisions past the newest 10 waiting go first (`WAITING_KEPT`): a flood of decisions the orchestrator wrote and you never confirmed pushes out at most 10 of your confirmed ones, and the newest 10 waiting stay under Open questions. They go in one batch, and the answer to `bulbboard decision`, the anchor and the handoff file say how many and which; a decision that waited for your Confirm goes to Retired still not confirmed. How new a decision is counts from when it was decided: written, or confirmed on the page, or restored (or pinned back). This order, not the creation time, is the intended one: otherwise a decision you just confirmed or restored would be the first to age out. A decision you Pin never ages out: a pinned decision is a standing order that stays in force for good, such as the worker cap. Only you pin and unpin, on the page; the orchestrator can neither pin nor retire nor replace a pinned decision, and the CLI only shows the pin. Up to 10 decisions are pinned (`MAX_PINNED`): the page then asks you to unpin one first, and the server refuses an 11th Pin, so at most 50 decisions are in force (`MAX_ACTIVE`), as many as the anchor carried before. Only a `decisions.json` edited by hand to hold more pins can go past that; the register keeps them. Restore on an aged-out one brings it back as the newest and retires an older unpinned one in its place; Pin on one brings it back pinned and retires none, since pinned ones are outside the 40. A rule by days (age out after N days) would be one more condition in the same age-out; there is none today.

**On upgrade.** The first start of this version reads `decisions.json` as it is and settles it once: when more than 40 unpinned decisions are in force, the oldest move to Retired by age in one batch, nothing is confirmed or pinned on the way, and every id and the next id stay. Before it writes, Bulbboard keeps the old file beside it as `decisions.json.before-age-out-<time>` (never over an earlier copy, and only the newest 3 such copies, `COPIES_KEPT`), then writes the new one atomically; a register within the bound is not written at all. When the copy or the write is refused (a full disk, a folder it may not write), the server starts anyway: the file stays as it was, the log says so in one line, and the next change writes the register; nothing is deleted, since an aged-out decision is under Retired. The anchor and the handoff file name what aged out for 14 days (`AGED_SHOWN_MS` in `src/decisions.ts`); after that the decision is only under Retired, where Restore or Pin brings it back.

Retire all unpinned, under In force, retires every confirmed, unpinned decision the list shows, after a question that says how many; pinned ones and ones waiting for your Confirm stay. It sends the ids the list showed, so a decision the orchestrator writes meanwhile is not cleared. Undo, shown for as long as the page is open, restores that batch, newest first, as many as fit under the 40 beside what is in force now: it says how many stay retired and stays on the page for them (and when none fits, it says so and stays) until nothing is left; after a reload the cleared ones are under Retired, each with Restore. Old `decisions.json` files load as they are: nothing is pinned, and a retired decision is read as replaced or retired by hand.

- **Where:** `#/decisions`; Calls for you in the Inbox; `bulbboard decision`, `bulbboard decisions`.

### Backlog cleanup

When a plan item (a numbered top-level task) is done and you accepted it, the orchestrator runs the global
`bulbboard-backlog-cleanup` skill and brings you its proposals: duplicate guardrails to merge and retire, findings to turn
into tasks or drop (each with its evidence, since a finding without evidence is not a task), MUST findings of
reviews that have no answer, and decisions that bind workers which no test, hook or repo guardrail enforces. At
most 5, strongest first, each with the exact `bulbboard` command that carries it out; the rest in one "also
seen" line. It only reads: nothing is retired, promoted or added until you say yes. It has no store and no
page section of its own.

Ask it to clean up the whole Inbox and it runs a full sweep instead (`full-sweep.md` next to the skill): no cap
of 5, every open finding checked against the code as it is now and closed as done or dropped with its evidence
written into the finding, the rest listed by theme with a proposal, the reviews whose work is merged and
released listed for you to mark as read, and merged wordings proposed for duplicate guardrails. Marking a review
read stays yours, and so does approving a guardrail.

- **Where:** the orchestrator's brief (Task board); the global `bulbboard-backlog-cleanup` skill, installed by `npm run setup` with the council skills.

### The anchor and the handoff file

What the orchestrator must not lose when its context is compacted or handed off, rebuilt from Bulbboard's
own records, not from a model's summary: that the summary may have lost details and this is the source of
truth, your decisions, what waits on you, the task board, the working workers with model and state, and your
first command and latest commands word for word (only what you typed). It is about 4000 characters; when it
does not fit it is cut from the end and says what was cut. A SessionStart hook, passed to the orchestrator with
`--settings`, gives it to the session after a compaction, on a start and on a resume; workers and reviews get
no hook. The hook has a time limit and always exits 0, so it never holds a session back; `bulbboard checkup`
and Health check that it is in place and fast enough. At `handoff --ready`, and when a new orchestrator starts
after one that stopped, Bulbboard writes the same content in full to `~/.config/bulbboard/handoff/<time>.md`,
and the take-over prompt starts with reading it. Handoff files older than 30 days are removed, the newest five always stay.
Only the orchestrator's own session reads the anchor.

- **Where:** `bulbboard anchor` (and `--hook`, which the hook runs); `~/.config/bulbboard/handoff/`; Health when the hook or its speed is wrong.

## Reviews

### Independent review

A reviewer from outside, who knows nothing of the repo's history or plans and judges only the change (a
branch, a commit, a range, or any file or folder): one reviewer, or a council of roles whose reports are
merged into one verdict. Every must and should comes with evidence you can check. It runs in a sandbox
with file tools only. More in [docs/review.md](review.md).

- **Where:** `#/notes` (Reviews, Start a review); `bulbboard review`, `bulbboard reviews`, `bulbboard legal`, `bulbboard law-check`; Settings › Reviewers, Preset, Depth, Reviewer model, Merge model, Context, Jurisdiction.

### Council review and the challenge round

`bulbboard council-review` (also `bulbboard review`): in a council, the merging session challenges
weak must and should findings, each challenged reviewer answers once (uphold, revise, withdraw), and the
report shows the outcome before the verdict. More in [docs/council.md](council.md).

- **Where:** `bulbboard council-review`, `--no-challenge`; the Challenge round box of the Start a review form; the global `bulbboard-council-review` skill.

### Council analysis

The same council on a plan, a proposal or a question before anything is built: one recommendation, the
options, the dissent, and proceed, proceed with changes, rethink or do not proceed. No code is written.

- **Where:** `bulbboard council-analysis`; `#/notes` (Reviews, Start a review, A plan or question); the global `bulbboard-council-analysis` skill.

### Legal research

Ask a legal question about a repo's work ("Do we need an imprint on the waitlist page?"): the legal
advisor answers it from official legal sources and the repo, in your language. The answer comes first,
then each law quoted with its address and read date, what is required now, recommended or for a lawyer,
and two or three options with a recommendation. It is an analysis, not legal advice. The orchestrator
proposes one when work touches personal data, a form, emails, analytics or what a business must publish
about itself.

- **Where:** `bulbboard legal` (a question, `--repo`, and `--jurisdiction PL` instead of the setting); the result in `#/notes` (Reviews) and `bulbboard reviews`.

### Roles and presets

27 roles built in (security, copy editing, accessibility, rights, law, game design and more) and presets that
group them. Roles of your own go in `~/.config/bulbboard/reviewers/`.

- **Where:** `bulbboard reviewers`; the Start a review form.

### Check work against a task or a spec

A review can measure a branch against a task of the board or a spec file, and a follow-up round marks each
earlier finding fixed, open, reopened or settled.

- **Where:** `bulbboard review`.

### Review verdicts

The verdict (accept, accept with changes, changes required or blocked) lands in the Reviews archive, with the report, and the
details of the task a review was started for link to it. A finished review is no call: the Inbox tells you only when one rejects something (the verdict is changes required or blocked, or it
has a MUST), in For your information, until you mark it as read. Hand to orchestrator asks it to propose fixes; it
starts nothing until you say yes.

- **Where:** a task's details; `#/notes` (Reviews).

## Calls for you

### What counts as a call

What is blocked on you, in one place (Needs you): a session waiting on a prompt, a conversation open in two places,
the plan pause, a pull request that can merge now, a Claude Code update that changed something Bulbboard reads. One
state field decides it (`weight` of each need in `src/state.ts`: blocking or informational), and the Inbox count, its
band, the rail's badge and the orchestrator's briefing all read it. The oldest call is in the Now strip.

What nothing waits on is quieter, under For your information, with no warn lamp and no count: starts waiting for room,
sessions the cleanup kept (one line with a count, the reasons behind it), an old Claude Code, a review that rejects
something. New findings and proposed guardrails are for the agents: they are in Agent notes, with no count in the Inbox.

- **Where:** the Now strip; `#/inbox` (Needs you, For your information and To decide); ⌘K › Calls for you.

### The Inbox

To decide lists the questions that wait for you: the sessions that call, each with a detail beside it. The oldest call
is in the call slot at the top of the page, so To decide lists the others (with one line saying so when the slot holds
the only call); its count and the Inbox badge count every session that waits. j and k walk the queue.

- **Where:** `#/inbox`.

### Agent notes

What the agents keep for themselves, on a page of its own and read-only: the findings they park, the guardrails they
write and the reviews they ask for, one line each, with the whole note in a panel beside the list. Nothing here waits for
you: the orchestrator triages findings (the panel only has Hand to orchestrator), a review is an archive, and the one tap
a guardrail still asks is **Approve** on one that is not in force yet. Each guardrail says who wrote it and when, where it
applies, and how often a session proposed it again since (the evidence of whether it works). A finding of type security
never leaves its repo: Bulbboard's state has only how many are open in each repo, and its title and evidence are read
when that repo is chosen. The lists are for every repo or one (the repo filter Tasks has). The orchestrator triages new
findings by itself when it is idle (`bulbboard findings status <file> done|dropped` closes one).

- **Where:** `#/notes`; key 9; ⌘K › Agent notes; `bulbboard findings`.

### Notifications

A notification when a session starts waiting for you or work pauses; optionally also when a background
session finishes, or none.

- **Where:** Settings › You (Notifications, with Send a test).
- **On:** macOS.
- **Clicking one (macOS):** with the Bulbboard app running, the notification comes from Bulbboard and a click brings the app forward on the session (or on Calls for you) that caused it. Without the app it comes from Script Editor, and a click opens Script Editor's empty Open panel; `bulbboard app` and opening the app fixes that (Settings › You › Notifications › Send a test says which way it went, and when the app ran but macOS had not allowed it, why the notification came from Script Editor with its icon).

## Limits and usage

### Work pace

One control at the top of Settings › Limits that sets how hard Bulbboard works this Mac: **Light** (a few
sessions, one heavy command at a time, a third of memory kept free: the Mac stays yours), **Balanced** (the
defaults) or **Full speed** (the whole Mac given to AI work: sessions sized to its cores and memory, every core
may be busy, 5% of memory kept free; other apps will slow down and the fans will run, and macOS memory pressure
still holds new sessions back). A level sets five values in one save (Trunks, Busy at CPU, Keep memory free,
Heavy-run slots, Subagents per worker) and the page lists what each sets. The level is read from those values
and never stored: change one by hand and it reads **Custom**, with the other values kept. A settings file you
customised before reads as Custom, unchanged.

- **Where:** Settings › Limits (the first control); [how it works](settings.md#work-pace).

### Plan usage

Your 5-hour and weekly limits, read from the Claude Code status line, in the toolbar and on Activity. At a
line you set for each window (one for the 5 hours, one for the week), new sessions and messages pause until you resume.
Each window pauses on its own line, and 0 turns off one line only. The Activity card holds only the two
meters with their reset times and their lines; while new work is paused it adds the paused line and Resume anyway.

- **Where:** `#/activity` (Plan usage); the usage chip in the toolbar; `bulbboard limits`; Settings › Pause at 5-hour usage, Pause at weekly usage.

### Continue after the limit resets

When a plan limit stopped background sessions, Bulbboard types "continue" into them a minute after it
resets: the orchestrator first, then the workers, one at a time, and only into a free input field. A reset
that passed too long ago waits in Calls for you with a Continue button. A reset that passed at most 12 hours ago while the Mac slept or Bulbboard was not running gets its round on the first reading after; one longer ago waits. An orchestrator idle after a turn that ended while a window stood at 95% or more (or at a lower threshold) counts as stopped at the limit too, and gets its "continue" first. `limit-continue.json` remembers which stops were handled; Activity lists each round and `server.log` each message.

- **Where:** Settings › Continue after the limit resets; `server.log` keeps each "continue" sent.

### Tokens per day

Tokens per day for the last two weeks, from your transcripts, split by model family (Opus, Sonnet, Haiku, Fable, other). A day's numbers (its new tokens by family, what was read from the cache, the replies, and whether it ran midnight to midnight) show in a tooltip while the pointer is on its bar or it has the keyboard focus; the bar's label says the same to a screen reader. Nothing is written under the chart.

- **Where:** `#/activity` (Tokens per day).

### Tokens per repo

The same two weeks, one bar per repo, the biggest first: each repo's sessions' new tokens over the days of the chart above. What no repo's session holds (the orchestrator, reviews, sessions Claude Code no longer lists) is one more bar, **Other**, so the bars add up to the chart's total.

- **Where:** `#/activity` (Tokens per repo).

### Tokens per session and per task

Which session or task ate the plan's 5-hour window: new tokens (uncached input, input written to the cache,
output) per session, subagents included, and per task over the sessions that worked on it. A line such as
"1.2M new tokens · opus · large context" sits on a session's row and on a task's card; "tokens unknown" where
no transcript was read, never zero. Three signs, in this order: above 3× average (against the other sessions
or tasks, from five of them), large context (100k or more), long output (20k or more in one reply).
Numbers only, never what a transcript says.

- **Where:** `#/activity` (Tokens per day, Tokens per repo), `#/repos` (a session's detail), `#/tasks`; `bulbboard sessions` (TOKENS).

### Background sessions

At the top of Repos while one runs or waits: the background sessions that run as tiles (each with its lamp, its model and since when), Reload plugins and Stop all beside them, for every background session at once, and the starts queued for room with Edit and Cancel. With none running and none waiting the section is not there, so it is never buttons alone. Each session's context column (the context size under a bar, the model and the effort) is in its repo's row; Activity has the plan usage and the two token charts.

- **Where:** `#/repos` (Background sessions, and the context column).

### Heavy runs

A queue for heavy commands (test suites, Playwright, builds) shared by every session of your user: at
most **Heavy-run slots** of them run at once, and the rest wait for a slot. A slot above the first is
taken only while Keep memory free holds. `--exclusive` takes every slot and runs alone, for the release
gate and visual baseline refreshes; new runs queue behind it. A run whose session ended stops waiting by
itself. Workers are told to use it on macOS; the slot count goes as high as you like to give the Mac to
AI work (up to 64). No server needed.

- **Where:** `bulbboard heavy-run`; Settings › Heavy-run slots; Settings › Work pace.

## Agents and skills

### The Agents section

The agents and skills Claude Code can use, as tiles in a grid (one column on a phone). Each tile says
where it comes from, decided from where its file is on disk: **Built in · Bulbboard** (the skills and review
roles Bulbboard ships), **Built in · Claude Code**, **Yours · repo payments-api** or **Yours · ~/.claude** (your own
files, with where they lie), **From the web** (a plugin and its marketplace) or Unknown. A click,
Enter or Space turns it over to the whole description, the file, and how often it was used in each repo,
the orchestrator and reviews in the last 30 days. Everything defined is shown at first; a switch, **All** or
**Used in 30 days**, each with its count, narrows it to what was used (and says how many that leaves out).
Filter by origin and by text too.

**Unknown** holds names that session transcripts used and no file on this Mac defines (the old
`council-*`, `*-scout`, `seat-*` seats and such), so there is nothing to delete. It is a folded list with one
sentence on what it is; each name has **Hide**, the list has **Hide all**, and **Show** / **Show all hidden**
bring them back. The server keeps the hidden names in `~/.config/bulbboard/hidden-agents.json`, per kind
(agents, skills); a name that gets a definition shows again. Only the page hides; the CLI lists every name.

- **Where:** `#/agents`; `bulbboard agents`, `bulbboard skills`; ⌘K › Go to.

### Delete an agent or skill to the archive

An agent, skill or slash command (`.claude/commands`) of yours can be deleted from the back of its tile (the front says `Details and delete`
when it can), after a confirmation in the page that names the file or folder. One that lies in a repo, in
any scanned repo, is deleted like the rest, whether git tracks it or not; the confirmation says git will show
a deleted file there and that Undo (or `git restore`) brings it back. A tile that cannot be deleted says why
on its back. It is moved into `~/.config/bulbboard/archive/agents-and-skills/`, never erased,
with an Undo while the page is open. Claude Code's built-in agents have no delete; a plugin's agent or skill
shows Claude Code's `claude plugin disable` / `uninstall` command instead. Only the page can delete, never
a session.

- **Where:** `#/agents`, the back of a tile; the rules in [docs/security-model.md](security-model.md#deleting-agents-and-skills).

### Turn a built-in skill off and on

A skill Bulbboard ships (`bulbboard-park-finding`, `bulbboard-council-review`, `bulbboard-council-analysis`, `bulbboard-backlog-cleanup`) is built in:
it is not deleted but **turned off** from the back of its tile (the front says `Details and turn off`), after a
confirmation that names the folder and the archive. Its folder in `~/.claude/skills` moves into the archive, so
sessions no longer see it, and its name goes into the setting `turnedOffSkills` in `settings.json` (it has no field in
the settings dialog). A turned-off skill stays on the page, marked **Turned off**, with **Turn on**, which copies
Bulbboard's own copy back into `~/.claude/skills`. While it is off, `bulbboard setup` and updates do not copy it
back (and setup adds no `CLAUDE.md` line for `bulbboard-park-finding`), and Health's Skills line says
`Turned off on the Agents page: ...` instead of calling it missing. `~/.claude/CLAUDE.md` is never edited from the
page: the confirmation for `bulbboard-park-finding` says its line is still there.

Review roles cannot be turned off: every review reads them from Bulbboard's package, and presets and the review
protocol name them by id, so a role left out would quietly shrink the panel a preset promises. To change one, put a
role with the same id in your reviewers folder (it replaces the built-in one, see [docs/review.md](review.md)).

- **Where:** `#/agents`, the back of a tile.

## Modules

### Modules of your own

Code of your own from `~/.config/bulbboard/modules/` can add sections, a line in the Now strip, a palette
group and task fields. Bulbboard ships none. A module runs with the page's rights, so it runs only after
you approve its code, and again after each change. More in [docs/modules.md](modules.md).

- **Where:** Settings › Modules.

## Health and checkup

### Health

What is wrong or worth a look, every item a tile ([health.md](health.md)): at the top only what you can act on,
each with the button that fixes it where a Bulbboard power does (Set up findings, Trust the reviews folder); then
MCP servers, a server that failed first, and over 12 of them two collapsible groups, Not connected and Connected,
each with its count, opened or closed as you left them; Setup with what is done; Keep awake; Folder trust; Claude Code. What
works is lit gold, what failed is a still rose disc cut by a bar, a server that is not signed in is calm.

- **Where:** `#/health`. The background sessions, with Reload plugins and Stop all, are in Repos.

### Checkup

Compares what Bulbboard reads from Claude Code with the version installed, and says which surface
changed. An older Claude Code than the minimum starts and warns.

- **Where:** `#/health`; `bulbboard checkup`.

### The setup panel

Whether Claude Code is found and signed in, and each change `npm run setup` makes, with undo. Health's Setup
section shows what is done; what is left is a tile at the top of Health.

- **Where:** `#/health` (Setup); `#/setup`.

## Keep awake

### Keep the Mac awake while sessions work

A sleep that comes mid-reply stops the session. Keep awake holds sleep off: off (the default), while
sessions work and for two minutes after, or always. It never holds the display awake.

- **Where:** the Awake button in the toolbar; `#/health` (Keep awake); ⌘K › Keep awake.
- **Not in Settings:** a setting has one place to change it, so Settings has no field for Keep awake.
- **On:** macOS (`caffeinate`).

## Updates

### Update from the page

The page shows its version in the exchange lamp; a count on it means something is waiting there, among it a newer release tag out on your clone's `origin`, or law research being off (its sandbox check did not pass; the row has Check again). Update moves
`main` forward (never a merge), installs only if dependencies changed, restarts and reloads. It refuses and
says why when the clone has changes or is on another branch.

- **Where:** the exchange lamp (the version chip) beside Settings, which opens a panel; Settings › Updates.

### The exchange lamp

The version chip in the toolbar is Bulbboard's own lamp, drawn in the same three looks as every other mark
([The lamps](#the-lamps)): a lamp, the version, a word and a count, never colour alone. **Quiet**, with *up to date*,
when there is nothing to do, and Quiet too, with the word and the count (*update 1*, *to do 4*), when something waits for you
but nothing must be done now: a newer release, newer files on disk, a setting that needs a restart, a Mac app
older than this version, law research off. **Working**, steady, with the step while an update or restart runs and for
**Reconnecting…**, a server that missed a poll less than five seconds ago (after that the status screen takes over;
it no longer blinks). **Calling**, rose with a ring and pulsing, only for **Security**, a release that fixes a security problem
(the server decides and sends the page one word, for a clone too: a section since the running version lists something under Security in its changelog; a Homebrew or npm install: the registry's manifest names a security fix newer than the running version in `bulbboard.lastSecurityFix`, and the panel row then says so and links the release notes; a manifest without a usable field, as every release before this one, says the security status is not known here), and for **Page error**, when the page could not draw what
the server sent. It opens a non-modal panel (Esc or the chip closes it and gives the focus back; a sheet over
the bottom bar on a phone) with Restart to update, Rebuild the app, Reload for a page older than the server,
Restart for a setting, Update… and Check now. What it holds is not in Calls for you or the Inbox count. The
result of an action that failed, and "Updated to X.Y.Z", are toasts; a page error also stays as a toast until
Reload or ×. No bar is drawn over the page. Under 620 px wide the chip is the lamp and its count; the version and the word stay in its name and in the panel.

- **Where:** the toolbar (the rail's foot on a wide page); Settings › Updates.
- **Also:** Health has the same Restart and Update buttons as the panel.

### Restart to update

When the files on disk are newer than the server running them, the exchange lamp counts it and its panel
says so, and Restart to update restarts on them. With **Restart onto a newer build** on (Settings, Updates; the
default), the login item restarts onto a newer build by itself once the files have not changed for a minute and
nothing would be cut off; the row says what it waits for ([docs/updates.md](updates.md#when-bulbboard-restarts-by-itself)).

- **Where:** the exchange lamp's panel; ⌘K › Restart to update.
- **On:** the login item restarts by itself; with `npm start` or the Mac app, you restart it yourself.

### Roll back

If a new version does not start, `npm run rollback` in the clone returns to the one before. See
[docs/updates.md](updates.md).

- **Where:** `npm run rollback` in the clone.

## The Mac app

### A window and a menu bar lamp

A window with the page and a lamp on the menu bar that follows the page's three looks and counts who waits (rose with a ring apart from it: a session calls; full: sessions work; a dim face in a ring: nothing calls and nothing works, or no server answers, which the tooltip and the menu say). Its
menu lists them, offers Restart to update, and opens or quits. It starts the server when none runs.

- **Where:** `bulbboard app` (also a step of `bulbboard setup`) builds `~/Applications/Bulbboard.app`; `npm run app` builds `dist/Bulbboard.app` in a clone; Settings › Bulbboard app.
- **On:** macOS only.

### Start at login

Runs Bulbboard from login: a LaunchAgent and the Mac app in Login
Items.

- **Where:** Settings › Bulbboard app; `npm run setup`; `#/health` (Setup).
- **On:** macOS.

## The command line

### The bulbboard command

Everything a session may do, from a terminal or from a session: sessions, start, stop, wake, send, read,
model, wait, tasks, review, plan, guardrail, agents, skills, checkup, limits.

- **Where:** `bulbboard sessions`; every other command is listed under the features above.

### Open the page and print its link

`bulbboard url` prints the link with its token; `bulbboard open` opens it without the token ever
appearing in a process's arguments.

- **Where:** `bulbboard url`, `bulbboard open`.

### Run the server

`bulbboard serve [--open]` runs the server in the terminal; `npm start`, the login item
and the Mac app all start it this way. On a Node older than `engines` in package.json every command stops
with a message and exit 1.

- **Where:** `bulbboard serve`, `npm start`.

### Setup, selftest and version from the command line

`bulbboard setup [--dry-run] [--yes] [--remove] …` shows every change setup would make and makes them with
your yes (`npm run setup` is the same). `bulbboard selftest` checks an install without a server (Node, the
page's files, xterm, that a terminal runs) and exits 1 with what is missing. `bulbboard --version [--json]`
says the version, how Bulbboard is installed, and the Node and Claude Code in use.

- **Where:** `bulbboard setup`, `bulbboard selftest`, `npm run setup`.

### Rotate the page token

A new token if a link leaked: earlier links stop working, open terminals are disconnected, and the CLI and
the Mac app follow.

- **Where:** `bulbboard token`; Settings › Help (Link leaked? Rotate the token).

## Security

### Local only

Bulbboard binds to 127.0.0.1, answers only a matching `Host`, needs the token on every `/api` request,
and keeps the token only in the page's memory. Nothing leaves your machine.

- **Where:** [docs/security-model.md](security-model.md).

### What a session may do

A session, through the CLI, may start, stop and message workers and add tasks; stopping all, changing
settings, approving guardrails, removing sessions and opening terminals are the page's only. No request runs
an arbitrary command.

- **Where:** [the table of what sessions may do](cli.md#what-sessions-may-do); `bulbboard sessions`.

### Sessions run on your subscription

Processes Bulbboard starts never get `ANTHROPIC_API_KEY` or `ANTHROPIC_AUTH_TOKEN`, even when one is
exported where Bulbboard runs.

- **Where:** [How sessions are driven](cli.md#how-sessions-are-driven).

## Platforms

Bulbboard supports macOS 13 or newer only; see [Install](install.md).
