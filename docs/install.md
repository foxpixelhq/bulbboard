# Install and set up

Bulbboard comes three ways: from Homebrew, from npm, and as a clone of this
repository for contributors. Each ends with `bulbboard`, which opens Bulbboard and its setup guide
whichever way you installed it ([what `bulbboard` does](#what-bulbboard-does)).

Version 1.0.0 is a source release: **Homebrew and npm come with 1.0.1**. Until it is published,
`brew install foxpixelhq/tap/bulbboard` and `npm install -g bulbboard` find nothing to install; use
[a clone](#from-a-clone). The sections below describe all three ways as they work from 1.0.1.

## Requirements

- **macOS 13 or newer.** Bulbboard supports macOS only; it is tested on macOS 26, and the app is built for macOS 13.
- **Claude Code 2.1.330 or newer**, signed in. With an older Claude Code Bulbboard still starts and warns
  (`bulbboard checkup`, Calls for you).
- **Node 24.3 or newer** for npm and a clone. Homebrew installs its own `node`.
- **On a Mac: the Xcode Command Line Tools** (`xcode-select --install`) for git and for the Swift compiler
  that builds the Mac app on your machine. Without them Bulbboard opens in your browser and the setup
  guide says how to get the app.

Keep your repos in a folder of their own, such as `~/Developer` or `~/code`, not in Documents, Desktop,
Downloads or iCloud Drive: [macOS and your repo folders](macos-folders.md) says why.

## Homebrew

```sh
brew install foxpixelhq/tap/bulbboard
bulbboard
```

The formula is for macOS and installs Bulbboard with Homebrew's `node`. Everything setup writes outside
the package (the login item, the status line, the guardrail line, the Mac app's `runtime.json`) points at
Homebrew's stable `opt` paths, not at a versioned folder, so a `brew upgrade` does not break them.

## npm

```sh
npm install -g bulbboard
bulbboard
```

With a version manager (nvm, fnm, Volta, asdf), switch to Node 24.3 or newer before `npm install -g`
and `bulbboard`: the global install needs it, while your default Node may stay older. Setup records
the `node` it ran with, and the login item and the status line use that one
([Node from nvm or fnm](#node-from-nvm-or-fnm-or-a-moved-clone)).

node-pty, the terminal library, comes prebuilt. npm 11 may print a warning about `allowScripts` and `node-pty`
on a global install. That is expected, and setup fixes what it would have done: it makes node-pty's helper
executable (again at every start). If your npm prefix is not writable by your user (a system Node in `/usr`), the
page cannot update Bulbboard for you and gives the `sudo` command to run yourself; a Node of your own
(nvm, fnm, or a prefix in your home) avoids that.

`npx bulbboard` runs it once, but setup refuses the login item, the status line and the other changes
there: npx's cache is deleted without notice, and they would stop working. Install it with
`npm install -g bulbboard` to keep it.

## From a clone

For contributors, or to run the newest `main`:

```sh
git clone https://github.com/foxpixelhq/bulbboard.git && cd bulbboard
npm install                  # node-pty's helper is made executable by setup and at every start
npm run setup                # opens Bulbboard and its setup guide, as `bulbboard` does
```

`npm run setup` is `bulbboard setup` run from the clone. In a clone the `allowScripts` entry for node-pty
in `package.json` applies, so npm 10, 11 and 12 all install it the same way. [CONTRIBUTING.md](../CONTRIBUTING.md) has the rest.

## What `bulbboard` does

`bulbboard` (the same as `bulbboard open`, and as `bulbboard setup` without options) asks nothing and prints
a few lines:

- **On a Mac with the Xcode Command Line Tools** it builds the Bulbboard app into `~/Applications` when it
  is not there, or was built from another `mac/Bulbboard.swift` (after `brew upgrade`), printing
  "Building the Bulbboard app, about 20 s…" (or "Updating…") first, and opens it. When the app is current
  it only brings it to the front. It records the install, its `node` and your terminal's `PATH` in
  `~/.config/bulbboard/runtime.json` for the app, and changes nothing in `~/.claude` or
  `~/Library/LaunchAgents`. The app starts the server as its own child: quitting the app stops it, until
  you turn on Start at login in the setup guide. Whether the tools are there is told by
  `xcode-select -p` and the files it names, never by running macOS's `/usr/bin/swiftc`, which would open
  the system's install dialog.
- **Without the tools, from `npx`, or on Linux** it starts the server in the background (its log is
  `~/.config/bulbboard/background-server.log`) and opens the page in your browser. That server runs until
  you log out, or until you turn on Start at login (from the next login the login item runs it). To stop it
  sooner: `pkill -f 'bulbboard.mjs serve'` (this stops any Bulbboard server of yours).

On a first start the app or the page shows the setup guide. For scripts, `bulbboard setup --yes` makes
every change at once (`--dry-run` only shows them; each `--no-…` option below leaves one out), and
`bulbboard setup --remove` takes them back ([Uninstall](#uninstall)).

## The setup guide and signing in

`bulbboard serve` (`npm start` in a clone) also runs the server; a first start opens your browser on the
**setup guide**: your agent, sign-in, your name and repo folders (it counts the repos in
each), what to do with findings another tool left in `~/.claude/findings` (start with an empty Inbox, or use
your existing findings; only when there are some), **Bulbboard powers** (the same changes `bulbboard setup` makes, each a switch with
one sentence of what it gives you: switch it on and it is set up, off and it is taken back; the exact changes are the table
below, and every change is also written to `~/.config/bulbboard/changes.log`; `bulbboard setup --remove` takes them all back), the orchestrator's folder
trust, and how it works. Every step ends the same way: its own button that saves and goes on, or Continue. Settings has "Run the setup guide" to see
it again.

The first step is the choice of agent. Bulbboard drives Claude Code and nothing else yet: Claude is
chosen, and ChatGPT / OpenAI (Codex) and OpenCode are shown as **planned, not supported yet**, dimmed and
not a choice. For each the step says whether its program is on your `PATH`, which is all it looks at:
a planned agent is never started, not even for `--version`. The next step is the sign-in, with the Model
and Effort that sessions you start from the page use (Settings has them under Sessions, next to Agent),
and what each way to use Claude Code turns off:

| You use | Works | Off in Bulbboard |
| --- | --- | --- |
| A Claude plan (Pro, Max, Team; `claude auth login` with claude.ai) | everything | nothing |
| A Console account (API key billing) | sessions, the board, tasks, reviews | plan usage, the pause at plan usage, continuing after a limit resets (Claude Code reports no plan limits for it) |
| A cloud provider (Amazon Bedrock, Google Vertex, Microsoft Foundry, set up in Claude Code) | the same | the same |

Bulbboard takes no key or token on the page and writes none to disk; signing in happens in a terminal
(the page opens `claude auth login` in one), and the account's e-mail is shown from `claude auth status`
each time, never stored. A key in `ANTHROPIC_API_KEY` or `ANTHROPIC_AUTH_TOKEN` where Bulbboard runs does
not reach the sessions it starts.

`bulbboard setup --agent claude` is the same as `bulbboard setup`. Any other agent (`--agent codex`) stops
at once with the sentence that it is planned, not supported yet, and changes nothing on disk.

Only looking? In a clone, `npm install && npm run demo` serves the page with made-up data at
http://127.0.0.1:4749, with no Claude Code needed.

## What setup changes

The setup guide's buttons, and `bulbboard setup --yes`, can:

| Change | Why | Skip with |
| --- | --- | --- |
| Create `~/.config/bulbboard/settings.json` with your repo folders and name (only if missing): `~/Developer` when it exists, else the usual places it finds. It warns when they lie in a folder macOS protects or iCloud syncs | So Repos shows your repos on first start | |
| Copy the `bulbboard-park-finding` skill to `~/.claude/skills` and add one line to `~/.claude/CLAUDE.md` | Sessions park findings instead of fixing them in the wrong branch | `--no-skill` |
| Copy the `bulbboard-council-review`, `bulbboard-council-analysis` and `bulbboard-backlog-cleanup` skills to `~/.claude/skills` (a step of its own, "Council skills") | Any session can ask for a council; the orchestrator cleans up the backlog when a plan item closes | `--no-skill` |
| Add two lines to `~/.claude/CLAUDE.md`: how to record a guardrail, and `@~/.config/bulbboard/guardrails.md` | New sessions start with the active guardrails | `--no-guardrails` |
| Set `statusLine` in `~/.claude/settings.json` to run `bin/statusline.mjs` with this install's `node`, only if you have none; one of your own is kept, and only the page's button wraps it ([below](#your-own-status-line)). A copy is kept as `settings.json.before-bulbboard` | Plan usage readings | `--no-statusline` |
| In a clone only: write `~/.local/bin/bulbboard`, a two-line `sh` script that runs the CLI with this install's `node` (an older link to the CLI is replaced) | `bulbboard` in your terminal (a clone has no other), whichever `node` is first on your `PATH` | `--no-cli` |
| Write `~/.config/bulbboard/runtime.json` with the kind of install, its `node`, its folder and the server's `PATH` (below) | The Mac app starts the server with them, and finds an install that moved | |
| Write a LaunchAgent (it starts that same `node` by its full path, with the server's `PATH`) and start it | Bulbboard runs from login | `--no-login` |
| Build the Bulbboard app into `~/Applications` with `swiftc` (about 20 seconds, nothing is downloaded). Skipped, with the advice, when there is no Swift compiler. `bulbboard app` does only this step | A window with the page and a lamp in the menu bar ([mac-app.md](mac-app.md)) | `--no-app` |

Every path setup writes outside the package is one that stays the same across updates: Homebrew's `opt`
folder, the npm prefix, or the clone. `bulbboard setup --remove` takes back only what it added (the Mac
app included); findings, settings and the token are kept.

## The server's PATH: Claude Code from the official installer

The login item and the Mac app start the server in a login shell, which does not read `.zshrc`. The
official Claude Code installer puts `~/.local/bin` on the `PATH` only there, so a login shell does not find
`claude`. Setup therefore records a `PATH` for the server: the folder of the `claude` your terminal finds,
the folder of `node`, then the rest of your terminal's `PATH`. The LaunchAgent and the Mac app start the
server with it. Before it writes anything, setup looks for `claude` as the LaunchAgent will (a login shell
with only `HOME` and that `PATH`) and, when it is not found, stops with the fix and changes nothing. `bulbboard selftest` runs the same
check, and Health says when the running server cannot find `claude`. Run setup in a terminal where
`command -v claude` prints a path; run it again after you move Claude Code.

## Node from nvm or fnm, or a moved clone

The login item and the Mac app start the server in a login shell, which does not read `.zshrc`, where nvm
and fnm put `node` on the `PATH`. So setup writes the full path of the node it ran with, and so does the
`bulbboard` command in `~/.local/bin`: an older default `node` first on your `PATH` does not run it. After an nvm or
fnm upgrade (the old path is gone), or after you move a clone, run `bulbboard setup --yes` again: it updates the
LaunchAgent, `statusLine`, the guardrail line in `CLAUDE.md`, the `bulbboard` link and
`runtime.json`, and only the lines Bulbboard wrote (a copy of `CLAUDE.md` and `settings.json` is kept the
first time). Until then the server log (`~/.config/bulbboard/server.log`) and the Mac app say which `node`
is missing and what to run.

## Opening the page

Without the login item, `bulbboard serve` (`npm start` in a clone) runs the server in the foreground. On a
first start (the setup guide never ran yet) it opens the page in your browser; after that, `bulbboard open` does.
`bulbboard setup --yes` ends by naming `bulbboard open` and, run in a terminal, opens the page itself the same way once the
server the login item started answers (it waits up to 30 seconds; not with `--dry-run`, `--no-login` or
without a terminal, as in a script or Homebrew's test). On the first visit the page shows the setup guide,
whatever view the link names, and the guided tour after it; so does an install from an earlier release
that has no `guide.json` yet, once. If a
Bulbboard already runs on the port (the login item, say), `bulbboard serve` prints its link and exits; if
something else holds the port, it says so and exits with an error.

Open the link Bulbboard prints in the terminal, `http://127.0.0.1:4747/#token=…`, or run
`bulbboard open`. Without a terminal (the login item, the Mac app) the link stays out of the log, and
`bulbboard url` prints it. The token lives in `~/.config/bulbboard/token`, so the link stays the
same across restarts. When Bulbboard opens the page itself (`bulbboard open`, a first start), it hands
`open.html`, a redirect page in the same folder, to the app that opens http links, so the token never
shows in a process's arguments, which other accounts on the machine can read with `ps`. `bulbboard open`
first checks that the listener on the port runs as you. `open.html` is deleted as soon as the page has
loaded through it (and after five minutes at the latest). If a link leaked, `bulbboard token rotate` (or
Settings › Help › Rotate the token) replaces the token without a restart: every earlier link stops working, open
terminals are disconnected, the CLI and the Mac app follow, and an open page needs the new link
(`bulbboard open`).

## Your own status line

Setup never changes a status line of your own on its own. In the setup guide, switching on **Plan usage and the pause**
keeps yours and adds the reading: `statusLine.command` becomes
`'<node>' '<bulbboard>/bin/statusline.mjs' --wrap '<your command>'`, so `bin/statusline.mjs` records the usage, runs
your command with the same input and prints what it prints, byte for byte (its exit code is the script's). Nothing
else in the entry (padding, `refreshInterval`, …) changes, and switching it off (or `bulbboard setup --remove`) puts your
command back exactly as it was. A copy of `settings.json` is kept as `settings.json.before-bulbboard`. Your status line
now runs through Bulbboard's install, so switch it off (or run `bulbboard setup --remove`) **before** you uninstall
Bulbboard; if you did not, [Uninstall](#uninstall) says how to put your command back by hand.

A status line that names a Bulbboard script that is gone (a Homebrew upgrade removed its old folder), or a `node` that
is gone (nvm or fnm after a change of version), shows as needing you; switching the same power on points it at this
install, and keeps your command when it was wrapped around one.

## The `bulbboard` command

A clone has no other `bulbboard` command, so setup writes a small script, `~/.local/bin/bulbboard` (the guide's **The
bulbboard command** switch). Homebrew and npm put `bulbboard` on your `PATH` themselves, so for them the power is not
offered and setup writes none: a copy in `~/.local/bin` comes first on `PATH`, hides the installed one (`brew install` warns that
it is "shadowed by commands in ~/.local/bin") and would run an older version. Where a script of Bulbboard's own is
there beside a Homebrew or npm install, setup and the guide's **Remove the old command** button take it away; one that is not
Bulbboard's is left alone.

Without the button, you can have your own status line pass its input to `bin/statusline.mjs` in the Bulbboard
folder; that script prints a short line (`Opus · context 33% · 5h 42% · week 12%`) you can use or ignore.

## Updating

The page offers each new release (the version beside Settings gets a dot) and **Update** does the work
for you; [updates.md](updates.md) says exactly what it runs and how to go back. By hand:

| Installed with | Update | Then |
| --- | --- | --- |
| Homebrew | `brew upgrade foxpixelhq/tap/bulbboard` | Bulbboard notices that its old folder is gone and restarts by itself |
| npm | `npm install -g bulbboard@latest` | the page says **Restart to update** |
| a clone | `git pull --ff-only && npm ci` on `main` | the page says **Restart to update** |

Setup does not need to run again after an update, with one exception: the skills it copied into
`~/.claude/skills`. When a release changes one, Health says so (**Skills out of date**) and
`bulbboard setup` replaces it: the setup guide it opens offers the new copy (`bulbboard setup --yes` in a script). Setup replaces only a copy it made and nobody edited since: a skill of that name it did not write, or a copy you edited, stays as it is, and setup says so. The other paths it
wrote stay the same. When a release changes the Mac app, the page shows **Rebuild the app**
(`bulbboard` and `bulbboard app` do the same). `bulbboard --version` says which version runs and how it was installed.
Turning off **Check for updates** in Settings stops the checks that run on their own; **Check now** still works.

## Uninstall

Background sessions belong to Claude Code, not to Bulbboard. Stop the ones you want gone on the page
first; uninstalling Bulbboard leaves them running.

Take back what setup added **before** you remove the package: `--remove` needs the files it installed to
recognise what is its own.

```sh
bulbboard setup --remove      # the login item, status line, skills, the lines in ~/.claude/CLAUDE.md,
                              # the command link and the Mac app; nothing else
brew uninstall bulbboard      # Homebrew
npm uninstall -g bulbboard    # npm
rm -rf ~/.config/bulbboard    # optional: settings, token, task board, decisions, guardrails, reviews, archive
```

For a clone, run `npm run setup -- --remove` in it, then delete the folder. Your repos, your Claude Code
settings outside the lines setup added, and your sessions' conversations are not touched. If you
removed the package first, the login item finds its files gone and stops without restarting; delete
`~/Library/LaunchAgents/com.bulbboard.server.plist` and the lines Bulbboard added to `~/.claude/CLAUDE.md` by hand,
and fix the `statusLine` entry in `~/.claude/settings.json`:

- If its `command` holds `--wrap '…'`, it runs a status line of your own: do not delete the entry. Set `command`
  to the text inside `--wrap '…'` (each `'\\''` in the file, a quote of your command, becomes a single `'`) and keep
  the rest of the entry. Without
  that your own status line stays blank, because the `node` and the script before `--wrap` are gone.
- Otherwise the entry is Bulbboard's alone: delete it.
