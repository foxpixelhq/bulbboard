# The bulbboard command

```text
bulbboard sessions                         every session: name, id, activity, repo, context, new tokens
bulbboard start <repo> [--name N] [--model M] [--effort E] [--task <id>] [--role design-principal] [--read-only] -- <task>
                                             without room it is queued and starts by itself; --task <id>: the
                                             start belongs to that task of the board (in progress with this
                                             worker); --read-only: a
                                             task that changes no files gets a short brief; file-edit tools
                                             only are held to its job tmp dir (shell commands are not held),
                                             and the plain git commit, push and merge commands are refused
                                             --role design-principal: start the worker as the design agent;
                                             its brief, after the worker brief, says to work as that review
                                             role, load the apple-design and frontend-design skills when you
                                             have them, make mockups at desktop and phone width first, and hold
                                             the work to the design system (the Design system file setting,
                                             `docs/design-system.md` by default); model and effort come from
                                             the Design agent settings (Opus, high) unless --model or --effort
                                             is passed; any other role is refused, and a role needs a task
bulbboard stop|wake <session>              by name or id; stop takes a queued one off the queue
bulbboard send <session> <text>            into an idle background session, or one at the plan limit or
                                             stopped on an API error ("-" reads stdin); not sent, exit 1,
                                             when the text stays in its input field after Enter
bulbboard send <session> --file <path>     the same with the text of a file: many lines, no shell quoting
bulbboard send <session>... --wait [--timeout S] (-- <text> | --file <path>)
                                             send, then wait: one call; a refusal is named, the rest still
                                             get the text; exit codes of wait; 3 also for a question or
                                             permission prompt on a screen, 4 for any other refusal
bulbboard ask-person <worker> <question>   the orchestrator only: pass a worker's question on to you (Calls for you)
bulbboard read <session>                   the text its screen shows now
bulbboard listen <session>                 the same as read: listen in on a line, as on an old telephone exchange
bulbboard model <session> <model> [--effort E]   same conversation, another model
bulbboard wait <session>... [--timeout S]  0 settled, 3 waiting on you, 1 timed out, 2 unknown
bulbboard waiting-on <what> [--for 90m]    mark this session as waiting on someone else; the mark lapses
                                             by itself after --for, 24 hours without it, at most 7 days
bulbboard waiting-on --clear               remove that mark
bulbboard hold <what> [--for 90m] | --clear  the same as waiting-on: put this session on hold, or take it off
bulbboard handoff --ready <summary>        the orchestrator only, after writing its state: a fresh one
                                             takes over, then this session stops
bulbboard guardrail <mistake> --rule <rule> [--repo R] [--global] [--quote <your words>]   R is a scanned repo (its name or
                                             folder name); any other name is refused with the closest known ones, instead
                                             of saved for nobody. The orchestrator's --quote, your whole typed sentences
                                             checked as a decision's quote, becomes its rule (its mistake reads "agreed
                                             with the person in the chat"; none of the orchestrator's text is kept) and
                                             makes it active at once, global too, and --global with it makes a repo one
                                             global; a worker's --quote is refused
bulbboard config ack --reply <your yes> --shown <its words>   the orchestrator only, while Hold worker starts after a
                                             change to Claude Code's configuration is on: your plain yes to its message
                                             that named each line of the change acknowledges it, as I have seen it on
                                             Health does (checked as a decision's reply, typed after the change was found;
                                             refused otherwise, and nothing changes)
bulbboard guardrails [retire|demote <id>]   the active guardrails with their tier, or retire one, or take a global
                                             repo guardrail back to its repo (demote); only you make one global, on the page
bulbboard findings status <file> <new|proposed|accepted|done|dropped>   move a finding of the findings folder to a status;
                                             the orchestrator closes the ones it has triaged (done, dropped)
bulbboard decision <text> [--quote <your words> | --reply <your reply> --shown <its words>] [--repo R] [--replaces <id>]
                                             the orchestrator and you only; confirmed at once from your whole sentences
                                             (--quote: then your words are the decision) or a plain yes right after its
                                             last message holding --shown (--reply: then --shown, as you saw it, is the
                                             decision); <text> in other words is kept only as its note,
                                             else a question that waits for you under Open questions
bulbboard decisions [retire <id> | confirm <id> --reply <your reply> --shown <its words>]
                                             what is in force, pinned first; retire one (it stays in the history; not a
                                             pinned one); confirm one that waits with your reply (the orchestrator only)
bulbboard anchor                           the anchor the orchestrator gets after a compaction, from the orchestrator's own session
                                             only (--hook: how the hook runs it; --worker, --guard <dir>, --protect
                                             and --outward ask|deny: how a worker's hooks run it, for its brief after a
                                             compaction, the write check of a read-only task, the refusal of a write
                                             to Bulbboard's own files, and the check that a push, merge or pull
                                             request asks, refused when read-only, in any form)
bulbboard tasks [--all]                    the task board: in progress, to do, the latest done
bulbboard tasks add <title> [--note N] [--details D | --details-file F] [--todo | --after <id>] [--repo R]
  | edit <id> [--title T] [--note N] [--details D | --details-file F] | start <id> --worker W [--model M]
  [--effort E] [--branch B] | done <id> [--release X.Y.Z] | drop <id> | move <id> --before|--after <id>
  | accept <id> [--todo | --after <id>]      (start ... --task <id> joins a start to its task; from a worker,
                                             add only proposes: see the table below; --todo is the new name of --next, both work)
                                           (a note is at most 240 characters, two short sentences: what the person
                                             reads on the page; the rest goes in --details, which only the
                                             orchestrator reads, never the page: `<home>/task-details/<id>.txt`,
                                             at most 20,000 characters, secrets taken out; --details "" removes it)
bulbboard tasks spec <id> --file <path>
                                           the spec before the plan (the spec skill): Problem, Discovery, Solution,
                                             Requirements, at most 2, 4, 3 and 6 lines; on the task's card; new words
                                             are a new version, not accepted (the orchestrator and the page only)
bulbboard tasks spec-accept <id> --quote <reply>
                                           the person's yes from the chat, relayed by the orchestrator: accepted only
                                             when the reply is the whole of a message they typed into it after the
                                             spec; on the page they press Accept. No worker starts before the accept
bulbboard tasks show <id>                  one task with its spec and its hidden details (fenced) and its sessions (name, short id, model, new tokens; also
                                             those Claude Code no longer lists) and its worker's whole report
bulbboard tasks ack <id> --at <time>       you read the worker's report (tasks show prints the time): reported
                                             becomes acknowledged, once; a report replaced since is refused
bulbboard ideas                            the Roadmap: feature and business ideas for later, in Ideas, Later and Next up, fenced as data
bulbboard ideas add <title> [--note N] [--kind feature|business] [--repo R] [--later | --next-up]
  | move <id> --to ideas|later|next-up | --before|--after <id> | plan <id> | drop <id>
                                           (not the task board: a bug, tech debt, a missing test or anything a session
                                             notices is a finding, never an idea; a note is at most 240 characters;
                                             plan is Move to plan: the idea becomes a task last in To do and is marked
                                             planned; only the orchestrator and the page write, a worker session is
                                             refused and pointed to the findings inbox)
bulbboard council-review [<target>] [options]
                                           an independent council review of a branch, a commit, a range a..b, or a
                                             file or folder; no target is the current branch (council.md)
bulbboard review [<target>] [options]      the same command; also --task, --spec and --after (review.md)
bulbboard council-analysis <file> | --text <plan> [options]
                                           the council on a plan, a proposal or a question before anything is
                                             built: one recommendation, the options and the dissent; no code;
                                             --task <id> adds that task's accepted spec, fenced; refused while
                                             an open task of the repo has a spec not accepted, unless --task
                                             names an accepted one
bulbboard legal "<question>" --repo <repo> [--jurisdiction <XX>] [--ref <ref>]
                                           a legal research: the legal advisor answers a question about the
                                             repo's work from official legal sources, the answer first, each
                                             law quoted, required, recommended, ask a lawyer, and options
                                             (review.md); not legal advice
bulbboard reviews                          every review and analysis: where it stands, its verdict and its report
bulbboard reviewers                        the roles and presets a review can use, yours marked
bulbboard agents [--used] [--details]      which agents exist where and how often they were used in the
                                             last 30 days (a column per repo, the orchestrator and reviews; the page has it as Agents)
bulbboard skills [--used] [--details]      the same for skills (and slash commands of the same name)
bulbboard checkup                          what Bulbboard reads, checked against this Claude Code
bulbboard limits                           plan usage, and whether new work is paused
bulbboard heavy-run [--exclusive] -- <command> [args]
                                           run a heavy command (tests, Playwright, a build) in one of the
                                             shared slots of every session of yours (Settings, Limits, Heavy-run
                                             slots); --exclusive takes every slot and runs alone (below)
bulbboard sync-main                        a worker merges the default branch into its own branch without a
                                             permission prompt, when Settings allows it (below)
bulbboard push-branch                      a worker pushes its own branch and opens or updates its pull request
                                             without a permission prompt, when Settings allows it (below)
bulbboard auto-merge <pr> --repo <repo> --task <id>
                                           the orchestrator turns on GitHub's auto-merge for your own pull
                                             request whose milestone gate has no MUST, when Settings allows it;
                                             --list prints every pull request it turned it on or off for (below)
bulbboard setup                            open Bulbboard and its setup guide, as bulbboard alone does; asks nothing
bulbboard setup --yes | --dry-run [--no-login] [--no-statusline] [--no-skill] [--no-cli] [--no-guardrails]
  [--no-app] [--adopt-findings] [--agent claude]   for scripts: make every change (or only show them);
                                             --help (-h) lists the options
bulbboard setup --remove [--yes]           the uninstall: shows what setup added, asks y/N, then takes it back
                                             (install.md); a script passes --yes, without a terminal it must
bulbboard app [--remove]                   macOS: build the Bulbboard app into ~/Applications, or remove it (--help too)
bulbboard selftest                         check this install without a server: Node, the page's files, xterm,
                                             a terminal that runs; exit 0, or 1 with what is missing
bulbboard law-check [--keep]               check the law-research sandbox on this Claude Code now (one real research
                                             session); Bulbboard runs the same check by itself once after
                                             each Claude Code update, and research runs only after a pass
bulbboard --version [--json]               the version, how it is installed (clone, Homebrew, npm), Node and Claude Code
bulbboard serve [--open]                   run the server in this terminal (the login item and the Mac app run it too)
bulbboard url                              print the page link
bulbboard open                             open Bulbboard (bulbboard alone in a terminal does the same): on a Mac
                                             the app, built first when missing or out of date; without the
                                             Xcode Command Line Tools, from npx or on Linux the page in your
                                             browser, with the server started in the background (install.md);
                                             with BULBBOARD_URL set, the page of the server at that address
bulbboard token rotate                     a new token: earlier links stop working (Settings › Help › Rotate the token does the same)
bulbboard <module> [<verb> ...]            a verb of one of your modules (modules.md); alone, its verbs
```

`send --wait` is `send` to each named session, then `wait` for those that took the text; it checks the
names first and sends nothing if one is unknown.
`ask-person <worker> "<question>"` is the orchestrator's: a task's worker that ended its turn with a question or a
wait, with no dialog open, waits on the orchestrator (`sessions` and `wait` say "waiting on the orchestrator"
and name the `send` that answers it); this passes its question on to you, in Calls for you. A worker or the
CLI outside the orchestrator's session is refused.

`wait` needs two settled readings in a row (one idle reading can fall between two turns) and judges a
name by its newest run. A restart of Bulbboard does not end it: while nothing of yours listens on
the port or Bulbboard does not answer, `wait` (and `send --wait`, before it checks the names) tries
again for up to a minute, checking the port's owner before every round, and then waits for the first
read of the session list instead of calling the names unknown. A worker started with a task counts as working
until its first turn begins: Claude Code calls it idle while its hooks and plugins load, before the task
is submitted, and it has no transcript yet (for at most 10 minutes after its start). A session that marked itself as waiting on others (a review, CI, a deploy) is
settled: it would otherwise look busy for hours. So is a session stopped at the plan limit: `wait` says
it waits for the reset and when that is, and `sessions` lists it as `plan limit until <time>`. So is a
session whose turn ended on another API error (the Mac went to sleep mid-response): `wait` quotes the
error and says to send it a message, and `sessions` lists it as `API error`. A background session whose
turn is done while a command it started still runs (a shell loop it left behind) is idle, not working:
`claude agents` calls it busy, but its job file (`~/.claude/jobs/<id>/state.json`) says done, with the
command in flight. `send` reaches it, `wait` counts it as settled and says what still runs, `sessions`
lists it as `idle, in background: a shell command`, the page shows it idle with a note, fleet commands
are typed into it like into any idle session, and Keep awake still holds the Mac awake for it. At
**All** notifications it is announced as finished once, when its turn ends, not again when the
command ends. `bulbboard checkup` (Health) fails its job-file check when Claude Code stops writing
the fields this depends on (`tempo`, `inFlight`); such sessions would show as working again. Run
inside a Claude Code session, the CLI sends that session's id, so the server knows who is calling.

`read` plays `claude logs` into a headless terminal, so the orchestrator can see where a worker stands
without attaching. `model` stops an idle session and resumes its conversation with `--model`; Claude
Code gives the resumed session a new id and keeps the old one listed as stopped. It refuses a session
whose turn is done while commands it started still run (`idle, in background: …`): stopping it would cut
them off, and the resumed run reports them lost instead of waiting at its input field. Bulbboard reads
that from Claude Code's job file again right before the stop. The file is not a stable interface, so this
refusal is best effort: when the file is missing or cannot be read, the switch goes ahead. The new session keeps
the name (`-n`), so `send`, `wait` and `read` by name reach it. Like `send`, `model` also takes a session
that asked a question in its reply, once its screen shows the free input field.

`start`, `wake` and `review` count toward **Trunks** (sessions at once) and, with **Adapt to the
Mac**, toward what the Mac takes now. Without room they are not refused but queued (below): the answer
starts with `Queued <name>` and says what it waits for, `sessions` lists it as `queued: <why>` and ends
with a `Room:` line, `wait <name>` waits until it has started and settled (a queued start that could not
start ends `wait` with exit 2 and the reason), and `stop <name>` takes it off the queue. `model` on a
stopped session wakes it, so without room it is queued the same way. `model` on a running session and
**Take over** replace a session instead of adding one, so they never wait. The cleanup of stopped
sessions never removes one that waits in the queue to be woken. A wake, a
model switch and a take-over of the same conversation run one at a time; the second finds it running
under its new id and resumes nothing. A wake and a model switch pass the session's name (`-n`), so the
name leads to the new id. A session that never replied (stopped before its first reply, or started
without a task) has no conversation yet: `wake` and `model` refuse it, since a resume would start an
empty session on the default model without its task; start it again with `bulbboard start`. The same
check runs for a wake or model switch waiting in the start queue (also one read back from its file after a
restart) when it starts, and for Try again after macOS access. `wake` and `model`
work only from the orchestrator and from the session that started the worker with `bulbboard start`
(Bulbboard keeps who started what in `~/.config/bulbboard/starters.json`); from your own terminal,
wake a session on the page.

Every command first checks with `lsof` that a process of yours listens on the port, and sends the token
only then (`wait` checks again before each round). A `BULBBOARD_URL` you set yourself is not checked.
On Linux `lsof` is asked when it is installed, else `ss -ltne`, else `/proc/net/tcp` with the processes
that hold the socket; when none of them can tell, the command asks the listener to prove it holds the
token (`/api/hello`, as the page does), which sends the token nowhere.
On a Mac under heavy load `lsof` may take seconds: it gets 15 s, and one more try after a 2 s pause. If
neither finishes, the command says the Mac is under load, with its load average, and sends nothing.

## Heavy runs

`bulbboard heavy-run [--exclusive] -- <command> [args]` is a queue for heavy commands (test suites,
Playwright, builds) shared by every session of your macOS user, so ten sessions running their tests at
once do not make the Mac unusable. It works without a running server. Its contract:

- **The command** runs as argv: no shell, no extra privilege, the same folder, terminal and environment.
  Its exit code passes through (128 + the signal's number when a signal ended it). heavy-run's own
  failures: 2 bad usage, 124 the command ran past the time limit (below), 125 no slot could be taken (an
  unsafe lock folder, a session that is gone, a system without file locks, or it could not run itself
  again with its session id: one line on stderr, nothing run), 126 the command could not be run, 127 it
  was not found. The command runs in a process group of its own (so it has no controlling terminal);
  SIGINT, SIGTERM and SIGHUP sent to heavy-run, Ctrl-C included, are passed on to that whole group.
- **Time limit.** A command may hold its slot for **Heavy-run time limit** (Settings, Limits;
  `heavyRunLimitMinutes`, default 60 minutes, 0 for none), read once its slot is taken. Past it heavy-run
  sends SIGTERM to the command's whole process group, SIGKILL after 10 seconds, says so in one line on stderr
  and ends with 124; the slot is free then, so the next run starts. A heavy-run under a heavy run has no
  limit of its own: the outer one's covers it.
- **Awake.** While the command runs, heavy-run holds a `PreventUserIdleSystemSleep` assertion
  (`caffeinate -i -w <the command's pid>`, macOS) that ends with the command, so an idle Mac does not
  sleep in the middle of a test run.
- **Slots.** At most **Heavy-run slots** (Settings, Limits; `heavyRunSlots`, a whole number from 1 to
  64, default 2) heavy runs of your user run at once. heavy-run reads the setting from the settings file
  each time it tries to take a slot, so a change applies to the next try, also of runs already waiting.
- **Lock layout.** One file per slot, `slot-1.lock` to `slot-<n>.lock`, and `exclusive.lock`, in
  `~/.config/bulbboard/heavy-run/`. The folder is made 0700; it must be a folder (not a link), yours, with
  no permission for group or others, or heavy-run refuses (125) and runs nothing. A lock file is opened
  without following links, made 0600, and must be a plain file of yours with no group or other
  permission, or heavy-run refuses. A slot is held by a lock (`flock`) on that file's open descriptor in
  the heavy-run process, taken at open and never waited for in the kernel: the kernel frees it when that
  process ends in any way, `kill -9` included. Lock files are never deleted (a new file of the same name
  could then be locked twice). The command does not inherit the lock: a heavy-run killed with `kill -9`
  frees its slot at once, even if its command runs on (the leftovers clean-up ends that one once its
  session has ended); any other stop signal is passed on to the command, and heavy-run ends with it.
  While it holds a slot, heavy-run writes one line of JSON into that slot's file, `{ pid, cwd, command }`
  (the command cut at 200 characters), and empties it before it lets go. The server reads it so that its restart
  onto a newer build waits for a heavy run in the folder it runs from ([updates](updates.md#when-bulbboard-restarts-by-itself));
  a line whose process is gone counts for nothing.
- **A one-slot run** tries at once and then every 2 seconds. A try first checks `exclusive.lock`: while
  an exclusive run holds it, it waits. Then it takes the first free slot from slot 1 up. A slot above the
  first is taken only while free memory is at or above **Keep memory free** and macOS reports no memory
  pressure (the reading Adapt to the Mac uses, `src/capacity.ts`), read at that try; with **Adapt to the
  Mac** off, memory is not checked. While it waits it says so on stderr, then once a minute.
- **`--exclusive`** first takes `exclusive.lock`, one exclusive run at a time: from then on it is
  announced, and no new one-slot run starts. Then it takes slot 1, slot 2 and so on up to the slot count
  (or the highest slot file there is, if that is higher), in that order, waiting at each until its run
  ends and never letting go of one it holds. Only an exclusive run ever holds more than one lock, and it
  holds `exclusive.lock` before any slot, so two runs never wait on each other (no deadlock); once it is
  announced only the runs already in a slot are ahead of it (no starvation). It is for the release gate
  and visual baseline refreshes, which must run alone. Memory is not checked: it runs one command.
- **Its session.** Started in a Claude Code session, heavy-run puts the session id in its arguments and
  its environment (`heavy-run --session=<id>`, `BULBBOARD_HEAVY_RUN=<id>`; it runs itself again once,
  in the same process, to do so). While it waits, each try checks the session: it is gone when the
  process `CLAUDE_PID` names has ended, or when `~/.claude/sessions/<that pid>.json` names another
  session. A waiter whose session is gone exits by itself (125) without running anything. Once the
  command runs, the session is no longer checked.
- **The leftovers clean-up** (Health) knows a heavy-run by both marks together: `/bin/bulbboard.mjs
  heavy-run --session=<id>` in its command line and `BULBBOARD_HEAVY_RUN=<id>` with the same id in its
  environment, never by the command line alone. One whose session ended is ended like any other leftover.
- **Inside a heavy run** the command gets `BULBBOARD_HEAVY_RUN_HELD=<pid>:<slots>` (the heavy-run that holds
  the slots) instead of `BULBBOARD_HEAVY_RUN`. A heavy-run started with that mark runs its command at once,
  without a slot, only while that pid is one of its ancestors (`ps -A -o pid=,ppid=`, read then), so a test
  script that calls heavy-run again never waits on itself. Once the holder ended, a process it left behind
  sits under another parent, and a mark copied into any other process names no ancestor: both wait for a
  slot like any run. Ctrl-C and the stop signals reach the command while it runs.
- **Platforms.** macOS. Elsewhere heavy-run refuses (125) for now, and the worker brief does not name it.

## Merge main into a worker's branch

`bulbboard sync-main` takes no arguments: the worker is the session it runs in. A worker's settings allow
this exact command without a prompt (`Bash(bulbboard sync-main)`), while `git merge` keeps asking, so the
command checks the rest itself each time it runs, and merges only when all of these hold:

- **The setting** Settings › Merge main without asking is on. It is off by default; off, the command says
  so and tells the worker to ask you. It is read from the settings file when the command runs, so workers
  already running, and resumed ones, follow a change at once.
- **A worker.** The session (`CLAUDE_CODE_SESSION_ID` and `CLAUDE_PID` in its shell, a claude process
  the command runs under, and Claude Code's `~/.claude/sessions/<pid>.json`) is one Bulbboard started as
  a worker. A read-only task is refused. When the session cannot be told (no `CLAUDE_PID`, a session
  file missing, not JSON, of another session, or without `jobId` or `cwd`), the refusal says which.
- **Fixed folders.** The switch and the worker kinds come from Bulbboard's default data folder, the
  session file from `~/.claude` of your account. With `BULBBOARD_HOME` or `CLAUDE_CONFIG_DIR` set in the
  session, or any `GIT_` variable but the editor, pager and prompt ones (`GIT_EDITOR`, which Claude Code
  sets, `GIT_SEQUENCE_EDITOR`, `GIT_PAGER`, `GIT_TERMINAL_PROMPT`, `GIT_MERGE_AUTOEDIT`), the command
  refuses rather than let them point git at another repo, configuration or program. It finds the session's claude process with the system's
  `ps` (`/bin/ps`), never the first `ps` on `PATH`.
- **Its own worktree.** The folder is a linked worktree, the same one the session works in, and HEAD is
  a branch, not detached, and neither the default branch (what `origin/HEAD` names), `main` nor `master`.
  Without `origin/HEAD` the default branch is the one of `main` and `master` that is a local branch; with
  both or neither it is unknown, and the command refuses.
- **A clean tree.** No changed tracked files, staged or not; untracked files do not count.

It fetches the default branch from origin (that one branch, into `origin/<branch>`, no tags) the way the
update check fetches (docs/updates.md): no program from the repo's git config, your own credential helpers,
and git told not to prompt (`GIT_TERMINAL_PROMPT=0`, and `GCM_INTERACTIVE=never` for Git Credential
Manager); an ssh key with a passphrase and no agent can still wait until the 2-minute limit. It refuses an
origin reached over `git://`, `http://` or `ftp://`, which has no authentication. Then it merges the branch as
origin has it now with `git merge --no-edit`: finished work is merged on origin, so the local default branch is
often behind, and it is not moved. Without an origin it merges the local default branch. Nothing is pushed.
Exit 0: merged, or already up to date. Exit 1: nothing was merged because the fetch failed (the worker runs it
again in a moment, and reports it if it keeps failing), origin has no branch of that name, or origin is
reached without authentication (both reported, as running it again will not help); or the merge
stopped (a merge still running after 30 minutes is stopped, and the worker is told to check `git status`). On a
conflict the worktree is left in the merge and the files in conflict are listed: the worker resolves
them, runs `git add` and finishes with `git commit --no-edit` (`git merge --continue` and `--abort`
ask). Exit 2: refused, or given an argument; nothing was merged. The merge runs the repo's git hooks as
any merge does, as the commits a worker makes without a prompt do too.

## Push a worker's branch and open its pull request

`bulbboard push-branch` takes no arguments either. A worker's settings allow this exact command without a
prompt (`Bash(bulbboard push-branch)`), while `git push`, `gh pr create` and `gh pr merge` keep asking. It
checks what sync-main checks (above), with its own switch, Settings › Push and open pull requests without
asking, off by default; that HEAD is the branch Bulbboard recorded as the worker's own (one the repo did not
have when it started); that `origin` is one github.com repo, every push URL of it the same repo, and the same
as origin named when the worker started (kept in `worker-kinds.json`); and that no
pull request of the branch was closed or merged. Then:

- It pushes the branch to the same name on origin, `git push --no-follow-tags --recurse-submodules=no <url>
  refs/heads/<b>:refs/heads/<b>` to each push URL it checked: never forced, no tags, no submodules.
- An open pull request of the branch gets the push. When `$CLAUDE_JOB_DIR/tmp/pull-request.md` is there, its
  first line becomes the title and the rest the body (`gh pr edit`).
- With none open it opens one into the default branch with that text (`gh pr create`). Without the file, or
  without a title on its first line, it pushes nothing and says so.

It needs `gh` on the worker's `PATH`, logged in to github.com (`gh auth login --hostname github.com`); without it,
it refuses before any push and says how to fix it, as Settings and Health do.

Merging stays with you; it never merges. Exit 0: pushed, and the pull request opened or updated. Exit 1: the
push or gh failed on the way (a push origin rejects is never forced); the line says which, and whether the
branch was pushed. Exit 2: refused, or given an argument; nothing was pushed. The limits and what they do not
hold are in [the security model](security-model.md#push-and-pull-request-without-asking-a-setting-off-by-default).

An open pull request with GitHub's auto-merge on gets it turned off (`gh pr merge --disable-auto`) before the push:
the gate that let it merge by itself saw the commit before this one ([auto-merge](#merge-a-pull-request-when-ci-is-green)).
When that fails, nothing is pushed.

## Merge a pull request when CI is green

`bulbboard auto-merge <pr> --repo <repo> --task <id>` turns on GitHub's auto-merge for one pull request
(`gh pr merge --auto --merge --match-head-commit <head>`), bound to the head commit its gate saw, so GitHub merges
that commit once its required checks pass. Only the orchestrator may run
it (a worker, and a command outside every session, are refused), only with Settings › Merge pull requests when CI is
green on (off by default), and it is the only way Bulbboard turns auto-merge on. `<pr>` is the number (`12`, `#12`)
or the address of a pull request of the repo's `origin` on github.com. It refuses, and says why, unless:

- the pull request is open and not a draft;
- its author is the account `gh` is logged in as, and its head branch is in the same repo (not a fork);
- no file it changes, or renames away from, is under `.github/` or `scripts/`, or is a `package.json`,
  `package-lock.json`, `tsconfig*.json` or `CODEOWNERS` (GitHub's own list of the files, page by page, which must
  hold as many as the pull request changes);
- the milestone gate of the task (`bulbboard review <branch> --repo <repo> --task <id>`) reviewed exactly the pull
  request's head commit, compared with a commit of the base branch (so it saw the whole pull request, not the last
  commits alone), and every review of that task at that commit is finished with no MUST, and none says
  changes-required or blocked. A review counts as the gate only when the orchestrator or the page started it (its
  record keeps who did, as the server told the caller), with no focus areas, and as the one seat that checks the work
  against its task or a council with a security seat: one a worker started never stands as the gate;
- the base branch requires at least one status check (a ruleset or branch protection, read from GitHub): without
  one GitHub would merge at once, with no CI.

Then it reads the pull request once more: when its head moved meanwhile, auto-merge goes off again. When GitHub
merged it at once (nothing left to wait for), it says so with the commit that merged, and reports a commit other
than the gate's as a failure. When the pull request is behind its base branch, it asks GitHub's update-branch, only
for the head it read (GitHub merges the base into it), as a ruleset that wants branches up to date would otherwise
hold it forever. That is a new head, and auto-merge is bound to the old one: the orchestrator runs the command again
once the new head is there, and after another pull request merged. Run again on a pull request it is already on for,
its head must be the commit it was turned on at, or a clean merge of the base into it: first parent that commit,
second a commit of the base, and in the whole git trees every file (path, mode and content) is the base's where only
the base changed it since the two forked, and the head's where only the head did. Such a head gets auto-merge bound
to it (turned off, then on with `--match-head-commit` of the new head; when that fails it stays off), and then the
update when it is behind again. Any other head (one more change, a file both sides changed, a change of main left
out, a tree GitHub cuts short) turns auto-merge off and is refused. New commits pushed with `bulbboard push-branch`
turn auto-merge off too, and the new head needs a gate before it goes on again.

The repo needs Allow auto-merge in its settings on GitHub; without it, gh's refusal is passed on. Every enable,
update and disable is a line of `~/.config/bulbboard/auto-merge.jsonl` (the pull request, its head commit, the task
and the gate's reviews with their verdicts) and of `server.log`; `bulbboard auto-merge --list` prints them. A pull
request the command finds merged or closed is marked off in the log. Turning the setting off turns auto-merge off,
in the background, on every pull request the log holds as on (where Bulbboard turned it on), and `server.log` says
how it went; a start of Bulbboard with the setting off does the same.

## What sessions may do

What sessions may do, and what only you may do. The page is you; a session reaches Bulbboard through the
same command.

| | The page (you) | A session, through the CLI |
| --- | --- | --- |
| Start, stop, send to workers | yes | yes, unless new work is paused |
| Wake a worker | yes | the orchestrator, and the session that started it |
| Read a worker's screen | yes | yes |
| Switch a worker's model | no, it shows model and effort | the orchestrator, and the session that started it |
| Reload plugins in every session | yes | no |
| Send a slash command | yes | no |
| Stop, wake, read or message the orchestrator | yes | no |
| Message a review session or switch its model | message it, yes | no; the orchestrator may still wait for a review, read its screen, stop it and wake it (in its sandbox, with no text) |
| Mark itself as waiting on others | (clear only) | yes, only the session it runs in |
| Add, start, finish, drop or reorder tasks on the board, accept a proposal | add, accept, drop, reorder | the orchestrator; a worker (or the CLI outside a session) only proposes a task, withdraws its own proposal, and restates its own task (`tasks start <id> --worker <its name>`) |
| Clear finished tasks older than a week | yes | no |
| Add, move, plan (Move to plan) or drop a Roadmap idea | yes | the orchestrator only; a worker (or the CLI outside a session) is refused and pointed to the findings inbox |
| Start an independent review | yes | yes, unless new work is paused |
| Mark a review as read | yes | no |
| Add a guardrail | yes, active at once | proposes it; it reaches sessions after you approve it. The orchestrator's with your words from the chat (`--quote`) is active at once, global too; without them, its one for a repo is active at once in that repo, at most 3 per repo in 24 hours, with Undo on the page |
| Approve a guardrail, or undo one the orchestrator made active | yes | no |
| Retire a guardrail | yes | the orchestrator only |
| Restore a retired guardrail | yes | no |
| Make a repo guardrail global | yes | the orchestrator with your words from the chat (`--global --quote`); any other session asks with `--global` |
| Take a global repo guardrail back to its repo | yes | the orchestrator only |
| Record or retire a decision (`decision`, `decisions retire`) | yes | the orchestrator only; a worker, or the CLI outside any session, is refused |
| Correct a decision's text | yes | no |
| Pin or unpin a decision, Retire all unpinned, Undo it | yes | no |
| Read the anchor (`anchor`) | no | the orchestrator only: a worker is refused, and so is a call that names no session |
| Confirm a decision the orchestrator wrote | yes | no |
| Acknowledge a change of Claude Code's configuration that holds workers (Hold worker starts on) | yes, I have seen it on Health | the orchestrator with your yes in the chat to its message that named the change (`config ack --reply --shown`); a worker never |
| Change settings, stop all, resume after a pause, open terminals, take over a session from another terminal | yes | no |
| Remove a session, confirm the first session cleanup, hide or show a repo | yes | no |
| Open System Settings at Files and Folders, Try again after macOS blocked a folder | yes | no |
| Update Bulbboard to a new release, or restart it on newer files on disk | yes | no; it may check whether one is out |

Text a session sends is prefixed with `[Sent through Bulbboard by <session>, not typed by <you>]`
and stripped of control characters. Nothing is ever typed into a session that is working or waiting
on a prompt: typed text could answer a permission prompt. A session that reports "blocked" but never
replied (started without a task, or just resumed) gets text only after its screen shows the empty
input prompt and no question. A session stopped at the plan limit (Claude Code reports it "blocked"
too; its transcript ends on the limit message) is not in Calls for you; it gets text once its screen
shows the empty input prompt or the limit has reset, and never while its screen shows a permission
prompt, a question or a choice. A session whose turn ended on another API error, such as "Your computer
went to sleep mid-response" (reported "blocked" as well), shows an idle lamp with "Stopped on an API
error" and is not in Calls for you either; it gets text only while its screen shows the empty input prompt
and no question.

The page and the CLI are told apart by the browser's `Origin` header, which has to be exactly this
server's. That stops a session that uses the CLI, cooperating or following text injected into it, from
taking page-only actions; `test/actions.test.ts` pins which actions those are. A request with that
Origin also counts as the page only when its sender runs under no live session: from inside one (a
session that runs `curl` with the token and the Origin), a page-only action is refused and any other
action runs as that session's own CLI call, with no more rights. Who started a worker and who is the
orchestrator are told by the session id the CLI sends, proved by the process that sent it. It is not a
sandbox: a program started outside every session can still read the token and send those headers.
[security model](security-model.md#where-the-lines-are) says why no other check would change that.
Modules are a second way to the page's rights, page-only actions included: any program or session
running as you that can write a file in `~/.config/bulbboard/modules` can put code there, without
`curl`. That code runs only after you approve it in Settings › Modules (and again after each change),
so approve only code you know; the [security model](security-model.md#modules) has the details.

## How sessions are driven

| Action | Command |
| --- | --- |
| Start | `claude --bg -n <name> [--model M] [--effort E] -- <first task>` in the repo folder; a task is followed by the worker brief |
| Stop | `claude stop <id>`. The conversation is kept. |
| Remove | `claude rm <id>`, after a confirmation on the page. It stops a running session and takes it off the list in one step. Its folder in `~/.claude/jobs/<id>` is deleted, with any files the session left in `tmp/`, where background sessions keep their scratch files. A worktree the session made is deleted with its branch only when nothing in it is uncommitted or unpushed; otherwise Claude Code keeps the session, its folder and the worktree, and the page says why. The conversation file stays on disk, filed in `~/.claude/projects` under the folder the session worked in, but the session is no longer listed, so Bulbboard cannot wake it again: `claude --resume <session id>` in that folder reaches it. The page's message after a removal gives the session id. Bulbboard never passes `--discard-unpushed` or `--force-remove-worktree`. |
| Wake | `claude --bg --resume <session id>` in the session's folder |
| Open | `claude attach <id>` in a pseudo terminal, shown with xterm.js. Closing the tab detaches. Open tabs are saved in `~/.config/bulbboard/tabs.json` and reattached after a restart; the last ten lists are kept in `tab-snapshots/`, so an unreadable `tabs.json` is set aside and the newest readable copy used. |
| Read | `claude logs <id>`, played into `@xterm/headless` |
| Switch model (`bulbboard model`) | `claude stop <id>`, wait for the process to end, `claude --bg --resume <session id> --model M` |
| Take over | Only an idle session that has replied: `claude --bg --resume <session id> -n <name>` first, then wait until its `~/.claude/jobs/<id>/state.json` reports it up for 2 seconds (30 at most), then SIGTERM to the original `claude` process (checked with `ps`). A failed start leaves the original running and says why; one that never reports up is stopped again; if you typed into the original meanwhile, the copy is stopped and the original kept |
| Send | Attach, bracketed paste, Enter, detach. Idle sessions only, or one at its input prompt, checked on its screen: one that never replied, or, from the page's Try again only, one that stopped on "Operation not permitted". |
| Reload plugins | Attach to each idle background session, type `/reload-plugins`, wait for "Reloaded:", detach |

Background sessions survive a Bulbboard restart. Sessions started in another terminal are listed
but cannot be driven until you take them over. Processes Bulbboard starts never inherit a parent Claude Code session's
`CLAUDECODE`, `CLAUDE_CODE_SESSION_ID` or messaging socket, so they are not mistaken for its children.
They never get `ANTHROPIC_API_KEY` or `ANTHROPIC_AUTH_TOKEN` either: sessions Bulbboard starts run on
your subscription, even when a key is exported where Bulbboard runs.

Everything Bulbboard reads from Claude Code is listed in [docs/claude-dependencies.md](claude-dependencies.md).

### Sessions of a task

Each task keeps the ids of every session that worked on it (`sessions` in `worklist.json`: id, the worker name
it had, when the task first saw it). They are added as sessions show up in Claude Code's list under the
task's worker name, so a start, a wake and a model switch (a new id under the same name) each add one;
nothing is removed or written twice. A task's token total and its session list read from these ids, and
the token reader opens the transcript of each id (`~/.claude/projects/.../<id>.jsonl`) whatever its age, so a
finished task keeps its totals after its sessions left the list. `tasks show` and the task card on the page list
them; one with no transcript left shows "tokens unknown", not zero.

The first time Claude Code lists sessions after an update, tasks written before this get their ids once from
what is still known: their own session id and the listed sessions with their worker name from when they ran.
Sessions that already left the list cannot be recovered; Bulbboard's log names the tasks left without any
id. An older Bulbboard ignores the new fields and still reads the file.
