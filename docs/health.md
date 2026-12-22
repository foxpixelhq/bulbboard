# Health

The Health view says what Bulbboard depends on and whether it works. Every item there is a tile: its lamp, its name,
one short sentence and at most one action; what needs more words is here, and the item links to its heading. No
path and no command is on the page.

- **At the top**: only what you can act on, each item once. Where a Bulbboard power fixes it (plan usage, the findings
  skill, the trust of Bulbboard's own folders, start at login), its button makes the change at once, as the power's
  switch in the setup guide does; elsewhere it links here. "N things to look at" counts these.
- **MCP servers**: a tile each, a server that failed first. Over 12 servers ([design-system.md](design-system.md#tile),
  over about 12 items) they go into two groups, Not connected and Connected, each with its count. Not connected
  comes first, with a server that failed leading it; it opens by itself when one failed. Open or closed is
  remembered in this browser.
  A server that is not signed in is calm: no tile at the top, not counted, an unlit lamp and the words "not signed
  in"; sign in from Claude Code when you need it. One that failed says so in one sentence; `claude mcp get <name>` in
  a terminal shows why.
- **Setup**: what is done; what is left is at the top.
- **Keep awake**, **Folder trust**, **Claude Code**: one tile each, or one per folder.

What works is lit gold (a connected server, a step done, a trusted folder, the Mac held awake), what needs you calls,
what failed is a still rose disc cut by a bar, and what is off or not signed in is unlit
([the lamps](features.md#the-lamps), [design-system.md](design-system.md#lamps)). The background sessions, with
Reload plugins and Stop all, are in Repos.

## Old login

A background session, or Claude Code's background service, started before you logged in again (a logout, a restart of
the login session, a WindowServer crash). It runs with the old login's Mach bootstrap, which is gone: in it `pgrep`
and copy and paste fail.

A session counts only when it, or the service it still runs under, started before the console login (`who`). When
Claude Code upgrades itself (`daemon.log`: "self-restarting", then "bg adopt"), the new service adopts the running
sessions and their pty hosts sit under pid 1; that is no logout, and nothing is flagged for it.

What to do:

- **A session only:** press Restart on its line in Repos. It stops and starts again under this login, same
  conversation; a turn in progress is cut off.
- **The service itself:** run `claude daemon stop --any --keep-workers` in a terminal (on a Claude Code whose
  `daemon stop` has no `--any`, `kill <pid>` of the old service, which `claude daemon status` shows). The sessions
  keep running. The next session list starts a new service under this login; then restart each session as above.

## Changed surface

Bulbboard reads Claude Code's output and files ([claude-dependencies.md](claude-dependencies.md)). The checkup runs
after the first sessions are read and on Check again on the Claude Code tile. A failed check means Claude Code
changed something Bulbboard reads: look for a Bulbboard update, and hold the mouse over the item for the check's own
words. The tile says "Works with Claude Code <version>", or how many surfaces changed; each check that failed is a
tile at the top of Health; Details holds every check. A check that could not be told (a Claude Code newer than the `claude --help` Bulbboard recorded, no
usage reading yet) is "not checked" there, not a problem.

## Protected folders

A repo folder in a folder macOS protects (Documents, Desktop, Downloads) or that iCloud syncs makes every app ask for
permission, or may move files to the cloud. A folder such as `~/Developer` or `~/code` needs no macOS permission and
keeps its files on this Mac. Nothing is moved for you ([macos-folders.md](macos-folders.md)).

## WSL

WSL stops an idle distribution about 15 seconds after its last process, systemd services do not prevent it, and
Bulbboard stops with it. On the Windows side, add `[general] instanceIdleTimeout=-1` and `[wsl2] vmIdleTimeout=-1` (the
second needs Windows 11) to `%UserProfile%\.wslconfig`, then run `wsl --shutdown` once. A `wsl.exe` session must stay
open as well, for example `wsl.exe -d <your distribution> --exec sleep infinity`. Bulbboard writes no Windows file.

Files on a Windows drive (`/mnt/<drive>`): `chmod` does not work there unless the drive is mounted with the metadata
option, so the token file is not kept at mode 600. Keep both on the Linux file system (ext4, under your home folder).

## Mods

A Claude Code mod can switch off the worker guard. Bulbboard does not block mods. Keep only mods you trust: turn one
off with `/plugin` in Claude Code or remove its folder; in a terminal, `claude plugin validate <folder>` lists what a
mod hooks. [security-model.md](security-model.md), Mods, says more. The item's tooltip names the mods.

## Folder trust

Claude Code starts a background session only in a folder you trusted. Trusting a folder lets Claude Code run that
folder's own `.claude` settings, hooks and MCP servers (`.mcp.json`) without asking first: code from the folder runs
on this Mac as you. Trust only folders whose contents you trust.

Trust in Health asks once, in the folder's own tile, before anything is changed. Bulbboard's own folders (the
orchestrator's, the reviews folder) are a tile at the top instead, whose button is the setup guide's power "Trust for
Bulbboard's own folders". Bulbboard sets
`hasTrustDialogAccepted` for the folder in `~/.claude.json` and keeps a copy of that file as it was; to take trust
back, set it to `false` there.

A trusted repo covers its worktrees and subfolders. A trusted folder covers the folders below it that are no git repo,
never a repo inside it, so each repo needs its own. Your home folder is never trusted from here.

## Keep awake

Bulbboard runs `caffeinate -i -s` on a Mac so it does not fall asleep in the middle of a session's reply: `-i` holds
off idle sleep, `-s` system sleep while the Mac is on AC power (on battery, `-s` does nothing). Neither stops a
MacBook from sleeping when its lid closes, unless it is on power with an external display connected. The display can
still turn off. On Linux the holder is `systemd-inhibit`. Change keep awake… sets the choice (the `keepAwake`
setting).

## Stopped sessions

Bulbboard removes stopped background sessions by itself, with the rules of the cleanup settings (no activity for more
than N days, or not among the M most recently active in their repo), up to a number an hour, the way Remove does.
Files in their `tmp/` folders go to `~/.config/bulbboard/archive/sessions` first, within limits
([what is kept](settings.md#cleaning-up-stopped-sessions)); conversations stay on disk. The first
cleanup asks in Calls for you before it removes anything, and so does the first deletion from the archive. Never removed: the orchestrator, a review session whose
review is not marked as read, a session whose conversation goes on under another id, one whose last activity is
unknown, one waiting in the start queue. Health shows a problem only when a run or the pruning of the archive
failed.

## Leftover processes

What a session leaves running once it has ended (test servers, watch loops, scripts in its job folder) is ended by
Bulbboard: right after it stops, replaces or wakes a session, and on start and every few minutes for sessions that
ended any other way. SIGTERM first, SIGKILL after a few seconds. Never touched: Bulbboard itself, any process of a
live session (the orchestrator too), Claude Code itself, other users' processes, and anything not traced to an ended
session. Health shows a problem only when a clean-up failed.

## Data sources

Bulbboard reads sessions (`claude agents --json --all`), repos (a scan of the roots), MCP servers
(`claude mcp list`), findings (`~/.claude/findings`) and tokens (the transcripts), and keeps the last good reading when
one fails. Health shows an item only when a source could not be read; the item's tooltip has the error. Read now,
in the Claude Code panel, reads the sessions at once; the others are read on their own schedule. Packages
(`npm outdated`) are asked at most every 12 hours. Background sessions keep running when you close their terminal or
stop Bulbboard.

## Plugins

Reload plugins and Stop all are in Repos, beside the background sessions they act on, while one runs or waits.
Reload plugins types `/reload-plugins` into each idle background session; working and waiting ones are skipped.
Stop all stops every background session and keeps its conversation; the orchestrator keeps running.

## Setup

`bulbboard setup` (or `npm run setup`) installs the status line that feeds Plan usage, the skills in
`~/.claude/skills` and the bulbboard-park-finding line in `~/.claude/CLAUDE.md`, and can start Bulbboard at login (a LaunchAgent
on macOS, a systemd user unit on Linux). `-- --dry-run` shows every change before it makes one. An update of Bulbboard
does not replace the skill copies, so a stale or missing one is offered to setup, which replaces only an unedited copy of its own.

"Claude Code: Not on the server's PATH" means the server cannot find `claude`, though your terminal may: the login
item and the Mac app run the server without your `.zshrc`. Run `bulbboard setup` in a terminal where `command -v claude`
prints a path; it records that PATH for the server ([install.md](install.md#the-servers-path-claude-code-from-the-official-installer)).

## Law research

When the law-research sandbox check does not pass on the installed Claude Code, law research is off and the legal
advisor labels every duty unverified. Bulbboard checks again by itself when a research round is asked for, at most
once a day, and after a Claude Code update; Check again checks now.

## Notifications of the Mac app

When the Bulbboard Mac app runs and macOS does not allow its notifications, every notification comes from Script
Editor, with its icon. Health says so once, with a button that opens System Settings at Notifications; the tile
goes when you allow Bulbboard there (one late answer from the app does not hide it; the next poll does, if the app still says nothing). No tile while the app is not running, while macOS has not asked yet, or with
an app built before the status request (docs/mac-app.md, Notifications): rebuild it with `bulbboard app`.

## GitHub CLI

With Settings › Push and open pull requests without asking on, a worker pushes and opens its pull request with
`bulbboard push-branch`, which uses the GitHub CLI. Health says so when `gh` is not installed (on Bulbboard's
`PATH`), or holds no login for github.com, with the fix: install it (`brew install gh`, or
https://cli.github.com) and run `gh auth login --hostname github.com` in a terminal. Bulbboard asks `gh auth
token --hostname github.com`, which reads gh's stored login and asks no server; it drops the token unread. So it
does not know whether GitHub still takes that login: a revoked one shows at the worker's first push-branch, with
gh's own words. Checked when you turn the setting on and every 5 minutes while a page looks; no tile while the
setting is off.

## Refused requests

A program running inside a Claude Code session sent a request only you may send (a page-only action, a terminal,
a module, the token rotation) with the token and the page's Origin, and Bulbboard refused it; or it sent any other
action so, which then ran as that session's own request, without your rights. The tooltip and the log line say which of
the two happened. A worker does that
only when text it read told it to, so look at what that session was working on. The tooltip names the last request,
the process that sent it and its session. The server log keeps at most one line a second about these requests, with a
count of the ones it left out since the last line. The count and the last one are kept in the data folder
(`person-only.json`), so a restart keeps the tile; it goes 24 hours after the last one. docs/security-model.md, "Only you", says what this check stops and what it does not.

## Warnings

A line Bulbboard read from Claude Code (a session entry with no id or folder, an `mcp list` line it could not parse)
looked wrong and was left out. The item's tooltip has the line.
