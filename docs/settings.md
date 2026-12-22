# Settings

The Settings dialog edits `~/.config/bulbboard/settings.json`. Each setting comes from one
registry (`src/settings.ts`): environment variable, then file, then default. A value set in the
environment is shown locked.

| Setting | Default | Env | Takes effect |
| --- | --- | --- | --- |
| Your name | "the user" | `BULBBOARD_OPERATOR` | new sessions |
| Preferred language (`preferredLanguage`) | English; or a common language, or free text: a BCP 47 tag and its name (`pl`, Polski). One line in the orchestrator and worker briefs, and the language of review reports (there is no separate report language; a review may name another with `--lang <tag>`); code, commits, pull requests, docs and the report headings stay English. A Report language setting from an earlier version is carried over once: a Polish one becomes Preferred language Polish when that was still English | | new sessions |
| Hide Team offers (`hideTeamOffers`) | off; or on: the Team section (a preview of Bulbboard Team with a link to bulbboard.com) and its entry in the navigation are gone, and nothing else changes | | now |
| Notifications | when a session waits for you or work pauses; or also when a background session finishes; or off | | now |
| Repo folders | `~/Developer` (not `~/Documents`: iCloud Optimize Mac Storage can evict files there, and background processes cannot download them back) | `BULBBOARD_ROOTS` (colon-separated) | now |
| Folder depth | 2 | | now |
| Model, effort for started sessions | Claude Code's | | new sessions |
| Design agent model, effort (`designAgentModel`, `designAgentEffort`) | Opus, high. Used by a worker started with `bulbboard start --role design-principal` when no `--model` or `--effort` is passed; empty means the Model and Effort above ([design work](orchestrator.md#how-it-splits-and-ships-work)) | | new sessions |
| Design agent skills (`designAgentSkills`) | `apple-design, frontend-design:frontend-design`. The skills the design agent's brief names, comma-separated; empty means the default | | new sessions |
| Design system file (`designSystemFile`) | `docs/design-system.md`. The file in the repo that the design agent's brief tells it to hold its work to; a path inside the repo, empty means the default | | new sessions |
| Compact at (`CLAUDE_CODE_AUTO_COMPACT_WINDOW`) | Claude Code's | | new sessions |
| Hand off at (`handoffAt`) | 300k tokens (0 = never asks) | | now |
| Shipping a branch (`deliveryFlow`) | pull request; or local merge, then push | | new sessions (the orchestrator reads it when it starts) |
| Merge pull requests when CI is green (`autoMerge`) | off; or on: the orchestrator may turn on GitHub's auto-merge with `bulbboard auto-merge` ([below](#merge-pull-requests-when-ci-is-green)) | | now (the command reads it each time; the orchestrator's rules when it starts) |
| Work pace | Balanced; or Light, Full speed, Custom. Not a setting of its own: the level is read from the five below and never stored; picking one sets all five in one save ([how it works](#work-pace)) | | now (Subagents per worker: new sessions) |
| Trunks (sessions at once) | 6 | | now |
| Adapt to the Mac (`adaptToMac`) | on; or off: only Trunks counts | | now |
| Busy at CPU (`busyLoadPercent`) | 85 % (100 = every core busy; the CPU's busy share over the last minute) | | now |
| Keep memory free (`minFreeMemoryPercent`) | 20 % | | now |
| Heavy-run slots (`heavyRunSlots`) | 2 heavy commands at once, 1 to 64 ([heavy runs](cli.md#heavy-runs)) | | now (read at each try of a waiting run) |
| Heavy-run time limit (`heavyRunLimitMinutes`) | 60 minutes per heavy command, 1 to 1440; 0 sets no limit. Past it, heavy-run ends the command's whole process group and frees the slot ([heavy runs](cli.md#heavy-runs)) | | now (read when the command starts) |
| Subagents per worker (`workerSubagents`) | 0: the brief says nothing and Claude Code decides; or 1 to 16, the most subagents a worker may run at a time. Words in the brief only: Claude Code has no hard cap | | new sessions |
| Terminal tabs at once | 8 | | now |
| Pause at 5-hour usage (`pauseAtFiveHour`) | 80 % (0 = this window never pauses) | | now |
| Pause at weekly usage (`pauseAtWeek`) | 80 % (0 = this window never pauses) | | now |
| Continue after the limit resets (`continueAfterLimit`) | on; or off | | now |
| Remove stopped after (`removeStoppedAfterDays`) | 3 days (0 = never by age) | | now |
| Stopped sessions kept per repo (`keepStoppedPerRepo`) | 10 (0 = any number) | | now |
| Archive size limit (`archiveMaxGb`) | 2 GB (0 = no size limit) | | now |
| Keep archived files for (`archiveKeepDays`) | 30 days (0 = never deleted by age) | | now |
| Independent review: reviewers, preset, depth, reviewer model, merge model, context | 1, auto, medium, Sonnet, same as the reviewers, none | | now |
| Keep awake (`keepAwake`) | off; or while sessions work, and 2 minutes after; or always. Changed with the Awake button in the toolbar (and the ⌘K palette), not in Settings: see [one place for each setting](#one-place-for-each-setting) | | now |
| Findings folder | `~/.claude/findings` | `BULBBOARD_FINDINGS_DIR` | now |
| Check for updates (`checkForUpdates`) | on; or off, then only **Check now** looks ([updates](updates.md#finding-a-newer-version)) | | now |
| Restart onto a newer build (`autoRestart`) | on, for every kind of install; or off, then only **Restart to update** restarts ([updates](updates.md#when-bulbboard-restarts-by-itself)) | | now |
| Port | 4747 | `BULBBOARD_PORT` | restart |

## The dialog

Settings is a list of folded sections. Each one is a heading with a button (`aria-expanded`) that opens and
closes it; a folded section says in one sentence what is inside. **Limits** is open when the dialog opens and the
others are folded. The sections run from the most to the least important: Limits, You, Repos, Sessions Bulbboard
starts, Orchestrator, Independent review, Stopped sessions, Updates, Bulbboard app, Server, Modules (only while a module is installed or waiting for approval), Help, and last the theme (a choice of this browser, not a setting of the server). Buttons, fields and lists are at
least 44 px tall.

The **X** at the top right, a click outside the dialog and **Esc** each close it, and focus goes back to the
Settings button. If you changed a field and did not save it, the dialog asks first (Keep editing, or Discard and
close); after Save, after picking a Work pace level (it saves at once), or with a field put back as it was, it
closes without asking.

### One place for each setting

A setting can be changed in one place only. One that another part of the page already changes has no field in
Settings: **Keep awake** is the toolbar's Awake button (and the ⌘K palette), and the built-in skills turned off are
the Agents page's. The registry (`src/settings.ts`) names that place in `offDialog`, and a test fails when a setting
has two controls or a setting changed elsewhere has a field in the dialog.

The setup guide is the one exception, and only while it is a first-run walk: a step of the setup that is still open
shows its fields (Model, Effort, your name, the folders, the notifications). Once every step of the setup is done the
guide shows no field: it says where the setting is and links to that section of Settings.

### Pause at plan usage: one line for each window

The 5-hour window and the weekly window each have a pause line, **Pause at 5-hour usage** and **Pause at weekly
usage** (`pauseAtFiveHour`, `pauseAtWeek`). Each window pauses new sessions and messages on its own line, whatever
the other one holds, and 0 turns off the line of that window only. A plan with no 5-hour limit (an Ultra login) has
the weekly line alone. A settings file from before the split, with the one `pauseAtPercent`, is read once: its value
becomes the line of both windows, and the old key is removed from the file.

Hidden repos are kept in `~/.config/bulbboard/hidden.json`, by full path. Hiding takes a repo off
the lamps and the repo list in Repos and stops `npm outdated` for it until you show it again: it is still
scanned, sessions in it still show in Now, the Inbox and Activity, and the CLI lists it as before.

Names the Agents section hides (agents and skills that transcripts used and no file defines) are kept in
`~/.config/bulbboard/hidden-agents.json`, per kind, by name; only the page's view changes.

`BULBBOARD_HOME` moves `~/.config/bulbboard` (the tests use it). `BULBBOARD_MODULES=off` starts
without modules ([docs/modules.md](modules.md#starting-without-modules)).

**Link leaked? Rotate the token** in Settings › Help rotates the token, as `bulbboard token rotate` does from a terminal, when a
link leaked. It asks first, on the page: Rotate the page token, then Rotate now (or Cancel). Every page
and terminal that is open is disconnected, this one too, and every earlier link is refused. The new
token is not sent to the page (a page on a leaked link that rotates would get it otherwise): open the
page again with `bulbboard open` in a terminal, or in the Mac app, which loads the new link by itself
within a few seconds. After a rotation, another one, from the page or the CLI, waits 5 minutes
([security model](security-model.md#where-the-lines-are)).

## Work pace

One control at the top of Settings › Limits sets how hard Bulbboard works this Mac. It is not a setting:
the file never holds a level. The level is read from five settings, the first row of this table whose
values all match, else **Custom**:

| Level | Trunks | Busy at CPU | Keep memory free | Heavy-run slots | Subagents per worker |
| --- | --- | --- | --- | --- | --- |
| Light | 3 | 60 % | 35 % | 1 | 1 |
| Balanced (the defaults) | 6 | 85 % | 20 % | 2 | 0 (not limited) |
| Full speed | the Mac's cores or the memory for them, 6 to 32 | 100 % | 5 % | half the cores or the memory for them, 2 to 64 | 0 (not limited) |

- **Balanced is the defaults**, so a new install and a settings file you never touched read as Balanced.
  A file whose values match no row reads as Custom and nothing in it changes; reading never writes.
- **Picking a level** writes all five values in one save: nothing is saved unless all of them are allowed.
  It applies at once, except Subagents per worker, which applies to sessions started from then on. The page
  lists what each level sets, and the five fields follow the pick. Fields changed by hand and not yet
  saved show Custom (the other values stay); once saved, the server says which level the values read as. Custom
  is what the values read as, not a choice: picking it saves nothing and says what they read as now.
- **Full speed gives the whole Mac to AI work.** It is sized to the Mac as `src/capacity.ts` is: one
  session per core and one heavy command per two cores, as far as 95 % of the memory holds them (a session
  counted as 1.5 GB, a heavy command as 3 GB), up to the settings' ceilings (32 sessions, 64 heavy commands)
  and never below Balanced. Every core may be busy, and only 5 % of memory is kept free: other apps, a game
  included, will slow down and the fans will run. macOS memory pressure still holds new sessions back. On a
  Mac of another size the same level has other numbers, so a file moved to another Mac may read as Custom there.
- **Light leaves the Mac to you:** few sessions, one heavy command at a time, a third of memory kept free.
- Not set by a level: how often tests repeat (workers are told 3 times in a row and 3 in parallel at every
  level), the Independent review settings (a milestone review stays one seat, the release gate takes every
  heavy-run slot) and the model and effort of sessions.

## How many sessions run at once

**Trunks** (sessions at once) is the ceiling, however idle the Mac is. Below it, with **Adapt to the
Mac** on (the default), Bulbboard lets in only as many new background sessions as the Mac takes now.
Many sessions running tests at once can make a machine unusable.

Every 20 seconds Bulbboard reads, without any special permission (no screen recording, no
Accessibility):

- how much of the CPU is busy and the number of cores (the CPU times from `os.cpus`, over the last
  minute or so, and `os.availableParallelism`). Not the load average: on macOS it also counts processes
  waiting for the disk (iCloud, Spotlight), so it can read 10 on a Mac whose CPU is nearly idle. The load
  average stands in only until the first CPU reading, a minute at most;
- memory as macOS counts it: `sysctl kern.memorystatus_level`, the free percentage `memory_pressure`
  prints, and `kern.memorystatus_vm_pressure_level` (on Linux `MemAvailable` in `/proc/meminfo`;
  elsewhere Node's free memory);
- `ps -A -o pid,ppid,pcpu,comm`: the apps outside Bulbboard and Claude Code, by bundle name. Claude
  Code, Bulbboard and everything they started (a session's tests and their Chrome) are their own
  load, not an app's; kernel_task and WindowServer are left out too. An app that used a core or more in
  two readings in a row (macOS's %CPU is already an average over about a minute) is busy beside the
  sessions: a game, iCloud syncing. On Linux, where ps's %CPU is the average over a process's whole
  life, the CPU ticks in `/proc/<pid>/stat` between two readings instead; the kernel's threads, the
  display server and the desktop's shell (Xorg, Xwayland, gnome-shell, kwin, plasmashell) and systemd
  are left out.

From that, a new session is counted as 2 cores and 1.5 GB, and the Mac takes as many as fit under
**Busy at CPU** (85% by default; 100% is every core busy), with the cores busy apps use kept free for them,
and in the memory above **Keep memory free**; none while macOS reports memory pressure. Sessions
started or woken in the last 3 minutes are taken from that, since the readings do not show them yet.
Without a reading, or with one older than two minutes, only the ceiling counts.

A start, a wake or a review without room waits in the start queue, kept in
`~/.config/bulbboard/start-queue.json`, so a restart keeps it. Queued starts begin by themselves,
in the order they came, one at a time as the session list is read (every 5 seconds) and as the Mac is
read. A new start waits behind those already queued. A review is exported when you ask for it, and
its session gets its sandbox again when it starts. One a session asked for waits on while new work is
paused at the plan usage line. An entry that was starting when Bulbboard stopped is not started
again once the session list shows it; if it does not show within two minutes, it starts again. Drains
run one at a time, an entry is marked as starting in the same step it is taken, and the room check
counts a start under way in the same step it checks, so nothing starts twice.

For your information, under Needs you in the Inbox, names the queued starts and why the first waits ("The Mac is busy: CPU 93% busy on
12 cores."). Activity lists each with why and **Cancel**, says how many more may start now and what
the Mac reads, and what the queue started or gave up on lately; `server.log` has a `[queue]` line for
each. The orchestrator's instructions say a start may be queued and must not be forced.

A waiting start (not a review or a wake) can be edited on Activity: **Edit** opens a form with its task,
model and effort, and **Save** puts the new text in the same place in the queue; **Cancel edit** and Escape
leave it as it was. While the form is open the queue passes the entry over and starts the next one; if the
page is closed without saving or leaving, the entry is back as it was after 10 minutes, and a restart ends
every edit. The new text passes the same limits as a start (20,000 characters, the model and effort
names), and the text kept for its task is replaced, with secrets taken out as at a start. A save that
arrives when the queue has let the start in is refused ("has already started") and changes nothing about
the running session. Only the page edits: from the CLI and from a session the three actions
(`queue.editBegin`, `queue.editSave`, `queue.editCancel`) are refused; to change a text from there,
`stop <name>` and start it again.

## Cleaning up stopped sessions

Stopped background sessions pile up: every stop, wake and model switch leaves one. Bulbboard removes
the ones nobody needs by the two settings above, the same way the Remove button does (`claude rm`):

- A stopped background session goes when it had no activity for longer than **Remove stopped after**
  (its last activity is the latest of its job file in `~/.claude/jobs/<id>/state.json` and its
  transcript's latest reply, never its start), or when it is not among the **Stopped sessions kept per
  repo** most recently active ones of its repo (a session outside every repo counts with its folder).
- Never removed: live sessions, sessions started in another terminal, the orchestrator (stopped or
  not), a review's session until that review is marked as read (the page keeps no other record of a
  report being opened; a session in the reviews folder that no review started stays too), a stopped
  entry whose conversation goes on in a live session under another id, and a session whose last
  activity is unknown.
- Before a session goes, the files in its `tmp/` folder (which `claude rm` deletes with
  `~/.claude/jobs/<id>`) are copied to `~/.config/bulbboard/archive/sessions/<name>-<id>/`; if the copy
  fails, nothing of it stays and neither does the session go. The conversation stays on disk, as with Remove.
- Not copied: folders named `node_modules`; Node downloads named as on nodejs.org (such as
  `node-v24.3.0-darwin-arm64.tar.gz`); and an unpacked Node folder, only when it is named `node-v<x.y.z>`
  (with or without `-<os>-<arch>`) and holds `include/node/node_version.h`. One session keeps at most
  200 MB, smallest files first. The session is removed all the same, and `server.log` says what was left out.
- The archive keeps at most **Archive size limit** (oldest folders go first), each for **Keep archived files
  for** counted from when it was copied; a folder copied by an older version has no recorded time and goes
  only by size. The check runs at the start of each hourly run, also while the cleanup is off, so the archive
  can be over its size limit until the next one. **Deleting from the archive asks for an OK of its own**,
  once, in Calls for you, saying how many folders and how much space would go; the OK for the first cleanup
  does not count. It deletes at most what it showed: if more would go by then, nothing is deleted and it shows
  the new amount. What is deleted cannot be restored. A check that fails, or a folder it cannot delete, is a
  problem in Health until the next good check; `server.log` says why, and names folders it cannot read.
- `claude rm` keeps a session whose worktree has uncommitted or unpushed work (when every unpushed commit is on the
  repo's local default branch, the reason says so instead of warning of loss, except in a worktree with a
  submodule). Those stay, and one entry
  in Calls for you says which and why; once the work is committed and pushed, a later run removes them.
- It runs when the server starts and then once an hour, at most 20 removals a run,
  and writes each removal to `server.log`. Health shows the last run: what it removed, what it kept and
  why. `claude rm` runs no model (it works with the network cut off), so the usage pause does not stop it.
- The first cleanup removes nothing by itself: Calls for you shows how many sessions it would remove, with a
  button to go ahead. From then on it runs on its own. The OKs and the last run are kept in
  `~/.config/bulbboard/cleanup.json`; set **Remove stopped after** and **Stopped sessions kept per repo**
  to 0 to turn the cleanup off.
- Review folders (`~/.config/bulbboard/reviews/<id>/`) go on the same hourly run once you gave the
  first cleanup its OK, whatever the two settings say: a folder whose review started more than 30 days
  ago and is not among the 30 newest is removed, never one whose session runs and never one without a
  `review.json` yet (being prepared). Before the OK, `server.log` only says which would go; each
  removal is written there too. A stopped session of a removed review is then removed by the
  rules above, like one of a review marked as read.

## Keep awake

A Mac that goes to sleep in the middle of a reply stops the session with "API Error: Your computer went
to sleep mid-response". The Awake button in the toolbar (the same choice is in Settings and on Health)
runs `/usr/bin/caffeinate -i -s -w <server pid>`:

- **Off**, the default: the Mac sleeps as usual.
- **While sessions work**: while at least one live session is working, waiting on others, stopped at
  the plan limit (also the orchestrator idle after a turn that ended with a plan window full, until the window resets
  and Bulbboard has sent it "continue"), or done with a command it started still running in the
  background, and for 2 minutes
  after the last session reading that had one. A session waiting for you does not count: nothing runs
  until you answer.
- **Always**: as long as Bulbboard runs.

One `caffeinate` runs at a time. It stops when you change the setting and when Bulbboard stops, and
`-w` ends it with the server even when the server is killed. There is no `-d`, so the display still
sleeps. What it cannot do: `-s` holds off system sleep only on AC power (on battery, `-i` still holds off
idle sleep), and a MacBook goes to sleep when its lid closes anyway, unless it is on power with an
external display connected. The toolbar's lamp is lit while `caffeinate` runs; Health and the dialog say
why it runs or not, and for which sessions. The server decides which sessions count (`keepsAwake` on
each session); a failure to start `caffeinate` is also written to the server log, once.

## Guardrails and tokens

- **Guardrails** live in `~/.config/bulbboard/guardrails.json`, in two tiers. A **global** guardrail (no `--repo`, or a
  repo guardrail that was promoted) is written to `guardrails.md` next to it, which `~/.claude/CLAUDE.md` imports, so
  every new session starts with it; at most 20, since each one costs context in every session. At the cap the
  page and `bulbboard guardrails` name the guardrail to retire (the one that came back the fewest times, then the
  oldest) and never retire anything themselves. A **repo** guardrail (`--repo`) names a repo Bulbboard has scanned, by its name or folder name (a full path is saved under the name); a name no repo has is refused with the closest known ones, since a guardrail for it would reach no worker. The Inbox's form has a Repo field for the same (All repos is a global guardrail). A repo guardrail stays out of that file: a worker
  started with a task in that repo gets the repo's approved guardrails after the worker brief, as rules to follow, in one fenced block
  of at most ten, never in a review. A session you open yourself in that repo does not get them; make the
  guardrail global for that, with Make global in the Inbox, which only you can do. You or the orchestrator take a
  global one back to its repo (`bulbboard guardrails demote <id>`); the Inbox shows each guardrail's tier and changes
  it. A session, the orchestrator included, can only ask with `--global`: the guardrail stays in its repo until you
  make it global. A new guardrail whose rule has most of its words in common with one already
  there (a share of 0.6 of the words either has, ignoring order, punctuation and filler) adds to that guardrail's
  "came back" count instead of a duplicate. The file reaches every new session, so a session can only propose
  a guardrail and you approve it on the page; a guardrail with `@` is refused, since `@path` in CLAUDE.md imports a
  file. Retire one on the page and new sessions no longer get it. "Tidy with the orchestrator" asks it to merge
  duplicates; it shows you the plan first.
- **Tokens per day** are summed from `~/.claude/projects/**/*.jsonl`, subagents included, each reply once
  by message id. New tokens are uncached input, input written to the cache, and output; cache reads are
  shown apart. A day runs from midnight to midnight in your computer's time zone, so the day the clocks
  change has 23 or 25 hours.
- **Tokens per session and per task** come from the same transcripts: new tokens per session (its subagents'
  transcripts included, each reply once), kept for the last 30 days, and a task's total over the sessions that
  worked on it (the session joined by id, and sessions with its worker's name that started while it was open).
  A session with no counted reply is "unknown", not zero. Three signs, in this order: **above 3× average**
  (more than three times the average of the others, from five of them), **large context** (100k tokens or
  more in the latest reply) and **long output** (20k tokens or more in one reply); the limits are constants in
  `src/tokenUse.ts`. They show on a session's row, a task's card, in Activity's list of the day's most
  expensive tasks and in `bulbboard sessions`. Only numbers, never what a transcript says. The sums refresh
  with the tokens poller, every five minutes.

## Each setting

The Settings dialog gives each setting one short sentence and a **More** link to its section here. The
sections are in the order of the dialog; a test holds each field to one (the heading is the field's label).
A small muted label beside a field's name says when a change takes effect: **New sessions** (it applies to
sessions started from now on) or **After restart** (it applies after Bulbboard restarts); no label means at once.

### Your name

What the orchestrator and the text Bulbboard types into sessions call you. Empty means "the user".

### Preferred language

The language sessions write to you in: replies, questions, reports, task titles and notes, decisions,
guardrails, Roadmap ideas and review reports. Code, comments, commit messages, pull requests, CHANGELOG, docs
and the report headings stay English. The page is not translated. English changes nothing.

### Notifications

macOS notifications while Bulbboard runs: when a session waits for you or work pauses, or also when a
background session finishes, or none.

### Repo folders

Folders whose git repos are listed, one per line. A repo under two folders belongs to the more specific one.

### Built-in skills turned off

Skills Bulbboard ships that you turned off on the Agents page: setup, updates and Health leave them out. The
Agents page turns them on again; this setting has no field in the dialog (one place for each setting).

### Folder depth

How many folder levels below each repo folder are searched for repos.

### Agent

The agent that runs the sessions. Only Claude Code is supported for now; ChatGPT / OpenAI (Codex) and others
are planned, not supported yet, so Claude Code is the one choice. Setup, the checkup and Health read it.

### Model

Passed as `--model` only when no one passes one: a session started from the page. An orchestrator picks the
model and effort of each worker it starts, and that choice wins over this setting and Claude Code's default.
Bulbboard never types `/model` into a session, which would change your global default.

### Effort

Passed as `--effort`, on the same terms as Model: only when no one passes one.

### Design agent model

The model of a worker started with `bulbboard start --role design-principal`, the design agent. Opus by
default. It applies when no one passes `--model`, and comes before the Model setting; empty means the Model
setting. The orchestrator starts design work this way ([design work](orchestrator.md#how-it-splits-and-ships-work)).

### Design agent effort

The effort of the design agent, on the same terms as Design agent model: high by default, used when no one
passes `--effort`, and empty means the Effort setting.

### Design agent skills

The skills the design agent's brief tells it to load when you have them: `apple-design, frontend-design:frontend-design`
by default, separated by commas (a plugin skill as `plugin:skill`). Empty means the default. A skill you do not have is
reported by the agent and skipped.

### Design system file

The product's design system, as a path inside the repo: `docs/design-system.md` by default, and empty means the
default. The design agent's brief names it and tells the agent to hold its work to it, and to put a new pattern
into it in the same change. The design-principal review seat reads the same file. A path that starts with `/` or
`~`, holds `..` or has a space is refused.

### Compact at

The context size at which sessions compact, set as `CLAUDE_CODE_AUTO_COMPACT_WINDOW`. 0 leaves it to Claude
Code.

### Shipping a branch

How the orchestrator ships a worker's finished branch, always after your yes: push it and open a pull
request, or merge it into the default branch here (tested first in a throwaway clone) and push that. The
orchestrator reads it when it starts.

### Merge pull requests when CI is green

Off (the default), you merge every pull request. On, the orchestrator may turn on GitHub's auto-merge for a pull
request with `bulbboard auto-merge`, and GitHub merges it once its required checks pass. The command checks
everything itself, each time: the setting; that the caller is the orchestrator; that the pull request is open, not a
draft, opened by the account `gh` is logged in as, from a branch of the same repo (no fork, no outside
contributor); that it changes nothing under `.github/` or `scripts/`, no `package.json`, `package-lock.json`,
`tsconfig*.json` or `CODEOWNERS`; that the milestone gate of its task, started by the orchestrator or you, reviewed
exactly its head commit, against the base branch, with no MUST; and that the base branch requires at least one status
check. Auto-merge is bound to that head commit (`--match-head-commit`). A pull request that is behind its base branch
gets the base merged in (GitHub's update-branch), so a ruleset that wants branches up to date does not hold it
forever; the orchestrator runs the command again once the new head is there, which binds auto-merge to it, and after
each merge. New commits pushed with `bulbboard push-branch` turn auto-merge off until a gate saw them.

Each step is a line of `auto-merge.jsonl` in Bulbboard's folder and of `server.log` (the pull request, its commit,
the gate's reviews and verdicts); `bulbboard auto-merge --list` prints them. Turning the setting off turns
auto-merge off, in the background, on every pull request Bulbboard turned it on for: Settings says how many, and
`server.log` how it went; a start of Bulbboard with the setting off does the same. Only for pull requests (Shipping
a branch, Pull request). It needs two steps that are yours, on GitHub: Allow auto-merge in the repo's settings, and
at least one required status check on the base branch (a ruleset or branch protection); without one the command
refuses. Details in [the cli](cli.md#merge-a-pull-request-when-ci-is-green).

### Merge main without asking

Lets a worker bring the default branch into its own branch with `bulbboard sync-main`, without a permission
prompt: only in its own worktree, on a branch of its own, with no uncommitted changes. A conflict stops the
merge for the worker to resolve. Merging into main, a push and a pull request still ask, and so does a plain
`git merge`. It is read each time the command runs, so running workers follow a change at once.

### Push and open pull requests without asking

Lets a worker push its own branch to origin and open or update its pull request with `bulbboard push-branch`,
without a permission prompt. Never the default branch, `main` or `master`, never forced, no tags, only to
origin as it was when the worker started and only on github.com, and no new pull request after you closed one; the title and body come from the worker's
`$CLAUDE_JOB_DIR/tmp/pull-request.md`. Merging stays with you: `gh pr merge`, `git merge`, and a `git push` or
`gh pr create` the worker types itself still ask. It is read each time the command runs, so running workers
follow a change at once; with it on, the brief of a new worker tells it to push this way. Off (the default),
a push and a pull request ask you. The limits are in
[the security model](security-model.md#push-and-pull-request-without-asking-a-setting-off-by-default).

It needs the GitHub CLI: `gh` installed, on Bulbboard's `PATH` and on the workers', and logged in to github.com
(`gh auth login --hostname github.com`). Turning the setting on checks that and, when it is not so, says how to
fix it; Health says the same while the setting is on ([GitHub CLI](health.md#github-cli)), and push-branch
refuses with the same words before any push.

### Hold worker starts after a change to Claude Code's configuration until I look

Off (the default), a change to what Claude Code loads (settings, hooks, permissions, plugins, marketplaces, mods,
`CLAUDE.md`, skills) holds no worker: Health lists it on a quiet tile with what changed in each file, and workers
start, wake and resume as before. On, no worker starts, wakes or resumes after such a change until you press I
have seen it on Health, or say yes in the chat to the orchestrator's message that named each line of it: it relays
your yes with `bulbboard config ack --reply --shown`, checked as a decision's reply is. Turning it off releases a change that waits. It applies at
once. What the default leaves open is in
[the security model](security-model.md#branches-and-claude-codes-configuration).

### Hand off at

The orchestrator reads its whole context on every reply. Once its context passes this, Bulbboard asks it
once, while it is idle, to hand off at its next safe point (never during a release or a merge): it writes its
state to its memory and the task board, a fresh orchestrator takes over from that, and the old one stops with
its conversation kept. Hand off the orchestrator in the ⌘K palette asks the same at any time. 0 never asks.

### Reviewers

How many seats a review has when you name no preset or roles: the first ones of the preset. 1 is a single
reviewer; more is a council whose reports are merged. Every seat reads the whole change.

### Preset

Which roles a review uses when you name none. Auto picks docs or text for prose and code for everything
else. Presets of your own can be picked per review.

### Depth

The review session's effort, and how many findings each reviewer reports: up to 3, 6 or 10, or no limit at
the highest effort.

### Reviewer model

The model each reviewer runs on. Opus seats cost the most plan usage (a council of six on Opus used about 40%
of a 5-hour window), and Fable about 2.5 times that.

### Merge model

The model of the session that runs a council and merges its reports. With one reviewer, that reviewer's model.

### Context

What reviewers see besides the change. None: the change and the code, without agent instructions, READMEs,
docs or commit messages. Docs adds those notes. Full is the whole repo.

### Jurisdiction

Whose law the legal advisor reviews against, and which official sources its law-research step may read
(eur-lex.europa.eu, isap.sejm.gov.pl and the like, nothing else). Auto is this computer's region plus the
EU. For a country without official sources the review checks EU law and marks that country's duties
unverified; it stops only when Auto finds no region.

### Trunks

The trunks are the lines to Claude Code: the most background sessions that may run at once, the orchestrator
not counted, however idle the Mac is. A start, wake or review above it waits in the queue on Activity and
starts by itself when one stops ([how many sessions run at once](#how-many-sessions-run-at-once)).

### Adapt to the Mac

Bulbboard reads the load, free memory and the apps that work hard beside the sessions (a game, iCloud
syncing) every 20 seconds, and lets in only as many new background sessions as the Mac takes now, each
counted as 2 cores and 1.5 GB until its readings show it. The others wait in the queue on Activity and start
by themselves when there is room. Trunks stays the ceiling. No special permission is needed.

### Busy at CPU

With Adapt to the Mac on: the share of the CPU that is busy (over the last minute or so) at which no new
session starts. 100% is every core busy. The load average is not used: on a Mac it also counts processes
waiting for the disk (iCloud, Spotlight). Cores an app outside Bulbboard has used for a while are kept free
for it.

### Keep memory free

With Adapt to the Mac on: no new session starts while less memory than this is free, as macOS counts it (the
free percentage `memory_pressure` prints), nor while macOS reports memory pressure.

### Heavy-run slots

How many heavy commands (test suites, browser tests, builds) sessions run at once through `bulbboard
heavy-run`, across every session of yours; the others wait for a slot. With Adapt to the Mac on, a slot above
the first is taken only while Keep memory free holds. Raise it to give the Mac to AI work, lower it to keep
the Mac usable beside it ([heavy runs](cli.md#heavy-runs)).

### Heavy-run time limit

How long one heavy command (`bulbboard heavy-run`) may hold its slot. Past it, heavy-run ends the command and
everything it started and frees the slot, so a hung test run does not keep the others waiting. A release gate
or a full visual run takes about half an hour; the default leaves room for that. 0 sets no limit. It is read
when the command starts.

### Subagents per worker

How many subagents a worker may run at a time. Only words in the brief each new worker starts with: Claude
Code has no hard cap, so a worker may not keep to it. Subagents use plan usage like any session. 0 says
nothing, and Claude Code decides.

### Terminal tabs

How many terminal tabs may be open at once.

### Pause at 5-hour usage

When your usage of the 5-hour window reaches this, sessions can no longer start or message sessions through
Bulbboard until you resume or the window resets. The weekly window has its own line. Needs the status line
(see Setup). 0 never pauses on this window.

### Pause at weekly usage

When your usage of the weekly window reaches this, sessions can no longer start or message sessions through
Bulbboard until you resume or the week resets. A plan with no 5-hour limit has only this line. Needs the
status line (see Setup). 0 never pauses on this window.

### Continue after the limit resets

When a plan limit stopped background sessions, Bulbboard types "continue" into them once it resets: the
orchestrator first, then the workers, one at a time. Never into a session that shows a dialog or unsent text,
and not while new work is paused at the pause lines. Each message is listed on Activity.

### Hide Team offers

Takes the Team section, a preview of Bulbboard Team with a link to bulbboard.com, and its entry in the
navigation off the page. Nothing else changes.

### Remove stopped after

A stopped background session with no activity for longer than this is removed as the Remove button does, its
`tmp/` files archived first; 0 never removes by age ([cleaning up](#cleaning-up-stopped-sessions)).

### Stopped sessions kept per repo

Only this many of the most recently active stopped background sessions stay in each repo, the older ones are
removed the same way; 0 keeps any number ([cleaning up](#cleaning-up-stopped-sessions)).

### Archive size limit

The most the archive of removed sessions' files may take; past it the oldest folders are deleted. 0 sets no
limit ([cleaning up](#cleaning-up-stopped-sessions)).

### Keep archived files for

A folder of the archive is deleted this many days after its files were copied into it; 0 never deletes by age
([cleaning up](#cleaning-up-stopped-sessions)).

### Findings folder

Where findings are saved and the Inbox reads them: an empty Inbox, or your existing findings. The
bulbboard-park-finding skill writes there. The setup guide asks, when ~/.claude/findings already holds files another tool left, whether to start with an empty Inbox (a folder of Bulbboard's own) or use your existing findings; your files stay where they are either way.

### Check for updates

In the Updates section. Looks for a newer Bulbboard every 6 hours: a clone fetches release tags from its origin, a
Homebrew or npm install asks registry.npmjs.org for the latest version (one GET, nothing that names you). Off stops
those checks; **Check now** in the Updates panel still works ([updates](updates.md#finding-a-newer-version)).

### Restart onto a newer build

In the Updates section, on by default. When the Bulbboard on disk is newer than the one that runs (a pull or a
release in a clone, `npm i -g` or `brew upgrade` outside the page), the server, when it runs as the login item,
restarts onto it by itself once the files have not changed for a minute and nothing would be cut off; the row
for the newer files says so and what it waits for. A disk that differs but is not newer (another branch) never
restarts by itself. Off keeps the row and its **Restart to update** button, and nothing restarts by itself
([updates](updates.md#when-bulbboard-restarts-by-itself)).

### Port

Port on 127.0.0.1. The page link and the CLI follow it after a restart.

## The sections the page adds

Updates, Modules and the Bulbboard app are not settings of the file: the page brings them to the
dialog. Each says one short sentence there, and this is the rest.

### Bulbboard app

**Start at login** starts Bulbboard's server when you log in: a LaunchAgent in `~/Library/LaunchAgents` on a Mac,
a systemd user unit (`~/.config/systemd/user/bulbboard.service`) on Linux, so notifications and the page work
before you open anything, and launchd or systemd starts it again if it crashes. In the Mac app the same switch also
opens the app at login, on the menu bar. A change takes effect at your next login: the server that runs now keeps
running. Where the system cannot start it at login, the switch is off and says why.

**When you quit the app** (in the Mac app only): Quit asks whether to stop the server too, until you tick Don't
ask again there; that answer is kept here. Background sessions keep running either way: they belong to Claude
Code.

### Updates

The panel shows which version runs and whether a newer one is out, above the two settings of the section (Check for
updates, Restart onto a newer build). A clone of the repo fetches release tags from
its origin (tags on main only); a Homebrew or npm install asks registry.npmjs.org for the newest version. Nothing
is installed until you press Update ([updates](updates.md#finding-a-newer-version)).

### Modules

A module runs in this page with the page's rights: it can do whatever the page can, such as start and stop
sessions and read what the page shows. Only folders of your own in `~/.config/bulbboard/modules` are read, never
anything from the network or a repo. Any program or session running as you that can write there can put code
there, so a module runs only after you approve it here, and again after each change. Approve only code you know
([modules](modules.md)).

### Page token

In Settings › Help, the line **Link leaked? Rotate the token** opens this control in place.

The token in the page's link lets whoever has the link use Bulbboard. If a link leaked (a screenshot, a shared
screen, a copied line), rotate it: Bulbboard makes a new token at once, without a restart. Every page and
terminal that is open is disconnected, this one too, and every earlier link stops working. The new token is not
sent to this page: open it again with `bulbboard open` in a terminal, or in the Bulbboard app on your Mac, which
loads the new link by itself. After a rotation, another one waits 5 minutes.
