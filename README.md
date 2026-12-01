# Bulbboard

[![CI](https://github.com/foxpixelhq/bulbboard/actions/workflows/ci.yml/badge.svg)](https://github.com/foxpixelhq/bulbboard/actions/workflows/ci.yml)
[![MIT](https://img.shields.io/badge/license-MIT-f2a67b)](LICENSE)
![macOS 13+](https://img.shields.io/badge/macOS%2013%2B-80426e)

**Every Claude Code session on one board.**

Bulbboard is a local page for developers who run many Claude Code sessions at once. Every repo and every
session gets a lamp; the one that waits for your answer lights up first. An orchestrator session takes
your requests, splits them into workers, waits for them and reports back. It runs on your machine, on
your own Claude plan, collects nothing about you and has no telemetry.

Bulbboard by [Foxpixel](https://foxpixel.net) · **[Try the demo](https://bulbboard.com/demo/)** (made-up
data, in your browser) · [Install](#install) · [What it can do](docs/features.md) · [Privacy](#privacy)

![Bulbboard in the dark theme: the Calls for you strip, a lamp per repo, the repo table and the orchestrator's terminal](docs/images/dashboard-dark.png)

## Why

Six sessions in four repos, and one of them has waited twenty minutes for your answer. Claude Code runs
each session in its own terminal, so you find out by clicking through tabs. Meanwhile you watch your
plan usage, remember which worker is on which branch, and wonder whether the machine takes one more.

Bulbboard keeps all of that on one page and answers one question first: **what needs me now?** It
drives the `claude` command you already have, reads only files on your machine, and never answers a
permission prompt for you.

## What you get

- **Calls for you**: the session that waits longest for your answer, with an **Answer** button, and one
  count per lamp look.
- **A lamp per repo and per session**: three looks, by what you have to do. Working is lit and steady,
  calling (waiting for you) is rose with a ring and pulses, quiet is unlit (a dark face in a ring); a word beside the lamp says
  why it is quiet (idle, on hold, plan limit, stopped, no session). Each look has its own shape too, so it
  reads without colour. Health, the Inbox, the setup steps, the loading screen, the version lamp and the
  menu bar lamp use the same three looks.
- **Sessions**: start, stop, wake, read, switch model and take over background sessions, with terminals
  in the page that come back after a restart.
- **The orchestrator**: one Claude Code session that splits your request into tasks, starts a worker
  per task, waits and reports. Every worker gets a brief: its own branch, no push or merge without
  your yes, a report at the end.
- **Tasks and a Roadmap**: To do, In progress and Done across every repo; ideas for later apart from them.
- **Decisions and guardrails**: your standing orders, and the rules sessions learned from their mistakes,
  kept outside any one conversation and handed to every new session.
- **Council review and analysis**: independent reviewers that know nothing about the work judge a
  branch, a commit or a file, or a plan before it is built.
- **Plan usage**: your 5-hour and weekly limits, a pause before you hit them, and "continue" typed into
  sessions stopped at the limit once it resets.
- **Health**: MCP servers that need sign-in, outdated packages, and a checkup of every part of Claude
  Code that Bulbboard reads.
- **⌘K**, a light and a dark theme, a phone layout, a Preferred language for what sessions write to you,
  and on macOS an app with a lamp in the menu bar.

Every feature, and where it is on the page: [docs/features.md](docs/features.md).

![The Tasks section in the light theme: To do, In progress with the workers on them, and Done](docs/images/tasks.png)

## Install

You need **macOS 13 or newer** (Bulbboard supports macOS only; it is tested on macOS 26), and
**Claude Code 2.1.330 or newer**, signed in. An older Claude Code still starts, with a warning. Versions
2.1.319 to 2.1.325 fixed how Claude Code matches its Bash deny and ask rules, the rules that keep a worker from
a push, a merge or a pull request; on an older one a command run through `sudo` or `env` may get past them.

Version 1.0.0 is a source release: **Homebrew and npm come with 1.0.1**, and until it is published the two
commands below do not work. Install from source (the third way) now.

**Homebrew** (from 1.0.1):

```sh
brew install foxpixelhq/tap/bulbboard
bulbboard setup
```

**npm** (from 1.0.1; Node 24.3 or newer):

```sh
npm install -g bulbboard
bulbboard setup
```

**From source** (1.0.0 and newer; for contributors too):

```sh
git clone https://github.com/foxpixelhq/bulbboard.git && cd bulbboard
npm install
npm run setup
```

`bulbboard setup` first shows every change it would make (`--dry-run` shows them and stops), then asks
once. It writes your repo folders to `~/.config/bulbboard/settings.json` (`~/Developer` if you have
it), installs a login item that starts Bulbboard, the Claude Code status line that reports plan usage,
the `bulbboard-park-finding`, council and `bulbboard-backlog-cleanup` skills, and on a Mac with the Xcode Command Line Tools
the Bulbboard app in `~/Applications`. Each change can be skipped; [docs/install.md](docs/install.md)
lists them all.

**Keep your repos out of Documents, Desktop and iCloud Drive.** macOS can withdraw a program's access to
those folders after an update, and iCloud can move files to the cloud while a session needs them.
[docs/macos-folders.md](docs/macos-folders.md) says more.

## First run

```sh
bulbboard open
```

The page opens at `http://127.0.0.1:4747`. The first time, a setup guide walks you through sign-in, your
repo folders and the orchestrator's folder trust; a short tour shows the rest. Then:

1. Open the **Orchestrator** terminal on the right and give it a request, as you would any Claude Code
   session: "Fix the flaky checkout test in storefront, then bump the API client in payments-api."
2. Watch the workers light up under their repos. A pulsing rose lamp is a **call for you**: press
   **Answer** and reply in its terminal.
3. Read the reports in **Tasks** and decide what ships. Nothing is pushed or merged without your yes.

Only looking? The [demo](https://bulbboard.com/demo/) runs in your browser with made-up data, and
`npm run demo` in a clone serves the same page at `http://127.0.0.1:4749`, with no Claude Code needed.

## How it works

```text
 your browser / the Mac app ──HTTP + WebSocket──▶ Bulbboard server (127.0.0.1:4747)
                                                     │
                     reads ◀─────────────────────────┤─────────────────────────▶ drives
   ~/.claude (sessions, transcripts, tasks)          │          claude --bg, claude attach,
   claude agents, claude logs, git, npm              │          claude stop, claude rm
                                                     │
                       bulbboard command ◀───────────┘  (the orchestrator, the workers and you)
```

- **Lamps.** A small local server (Node, no database) reads what Claude Code already writes: the list
  of background sessions, transcripts, task lists and the status line, plus git and npm in your repos.
  It polls every few seconds and turns each session into a lamp. A repo's lamp shows its most urgent
  session. The words come from the old telephone exchange; [docs/glossary.md](docs/glossary.md) says
  what each one means in plain terms.
- **Calls.** A session that asks a question, shows a permission prompt or waits on a dialog is a call
  for you, and so is anything that blocks work: the plan pause, a folder to trust, an MCP server to sign
  in to. They gather in the Now strip and the **Inbox**, oldest first.
- **Sessions are ordinary Claude Code background sessions.** Bulbboard starts them with `claude --bg`,
  opens them with `claude attach` in a terminal on the page, and stops them with `claude stop`. They
  keep running when Bulbboard stops, and you can still use them from your own terminal.
- **The orchestrator** is one more Claude Code session, in its own folder, with working rules that ship
  with Bulbboard. It steers workers through the `bulbboard` command (`start`, `send`, `wait`, `read`,
  `tasks`). When its context grows past a size you set, it hands its work to a fresh orchestrator at a
  safe point ([docs/orchestrator.md](docs/orchestrator.md)).
- **Tasks** are the plan: what is to do, in progress and done, with each worker's report. The Roadmap
  holds ideas for later; bugs and tech debt a session notices are **findings** in Agent notes, not ideas.
- **Decisions and guardrails** outlive a conversation. A decision is your standing order ("up to 4 workers
  at a time"); the orchestrator gets the ones in force back after a compaction. A guardrail is a mistake a
  session made and the rule since; once you approve it, every new session (or every worker in one repo)
  starts with it. One the orchestrator adds for a repo is active there at once (3 a day at most), and you can
  undo it on the page.
- **The page** is plain HTML and JavaScript served by the local server. The Mac app is a small native
  window around the same page, with a lamp in the menu bar.

Claude Code's output and files are not a stable interface. Everything Bulbboard reads is listed in
[docs/claude-dependencies.md](docs/claude-dependencies.md), and `bulbboard checkup` (Health on the page)
checks it against the Claude Code you have.

![The Inbox in the light theme: a session waiting for you with its screen, findings to triage and a guardrail to approve](docs/images/inbox.png)

## Privacy

- **No telemetry, no account, no server of ours.** Bulbboard collects nothing and the page loads
  nothing from the internet.
- **The only request it makes about itself is the optional update check**: every 6 hours, one GET to
  `registry.npmjs.org` for a Homebrew or npm install, or a fetch of release tags from your clone's
  `origin`. Nothing in it names you. Turn it off in Settings, **Check for updates**; **Check now** still
  works when you want it.
- **Some checks run your own tools**, which go online as they always do: `npm outdated` in your repos
  (outdated packages, from the registry your own npm uses, not the `registry` a project's `.npmrc` names) and `claude mcp list` (MCP health).
  A token your own `~/.npmrc` takes from a variable (`${NPM_TOKEN}`) is written out in a private copy readable by you
  alone, removed after each check; a project's `.npmrc` that names the same variable gets nothing. Its proxy and TLS
  settings (`proxy`, `https-proxy`, `strict-ssl`, `ca`, `cafile`) are your own as well, not the project's.
- **Your sessions are Claude Code's.** Every session is a normal `claude` session on your plan and counts
  toward your limits. Claude Code is Anthropic's product and has its own settings for data and telemetry.

## Security

Bulbboard can start sessions and type into them, so it is built to stay local:

- It listens on 127.0.0.1 only, and every request needs a token that lives in a file only you can read.
- The page and the `bulbboard` command check that the program on the port is really Bulbboard before
  they send the token ([how](docs/security-model.md#where-the-lines-are)).
- Sessions use the same command line as the orchestrator, but cannot change settings, approve guardrails,
  update Bulbboard or take other page-only actions ([why that holds](docs/security-model.md#where-the-lines-are)).
- Updates come only from release tags or the npm registry ([details](docs/security-model.md#updates));
  modules run only after you approve their code ([details](docs/security-model.md#modules)).

It is not a sandbox: any program running as you can read the token, as it can read the rest of your
files. The [security model](docs/security-model.md) says what Bulbboard defends and against whom. To
report a vulnerability, see [SECURITY.md](SECURITY.md).

![Health in the dark theme: an MCP server that needs sign-in, the other servers, and the setup checks](docs/images/health.png)

## Updating and uninstalling

The page shows the running version beside Settings, with a dot when a newer one is out. **Update** does
what fits how you installed it: for Homebrew and npm it opens a terminal tab that runs `brew upgrade
foxpixelhq/tap/bulbboard` or `npm install -g bulbboard@X.Y.Z`; for a clone it moves `main` forward to the
release. Then Bulbboard restarts, and background sessions keep running through it.
[docs/install.md](docs/install.md#updating) has each way by hand.

To uninstall, take back what setup added first, then the package:

```sh
bulbboard setup --remove       # login item, status line, skills, CLAUDE.md lines, the Mac app
brew uninstall bulbboard       # or: npm uninstall -g bulbboard, or delete the clone
rm -rf ~/.config/bulbboard     # optional: settings, token, tasks, decisions, guardrails, reviews
```

Background sessions belong to Claude Code: stop the ones you want gone on the page first.

## Limits

- **It never answers a permission prompt** and never merges a pull request for you.
- **It drives Claude Code only.** Codex, OpenCode and other agents are planned, not supported yet.
- **One person, one machine.** No remote access and no sync between computers.
- **macOS only.** Linux, WSL and Windows are not supported to run it. Linux is for CI and contributors
  ([CONTRIBUTING.md](CONTRIBUTING.md)).
- **It depends on Claude Code's output,** which can change in any update; the checkup says when.
- **The Mac app is built on your machine** and is not notarised, so you cannot hand it to someone else.

Versions follow [semantic versioning](https://semver.org/), and 1.0.0 is the first public release.
[CHANGELOG.md](CHANGELOG.md) says what changed in each one.

## Documentation

| Page | What is in it |
| --- | --- |
| [features.md](docs/features.md) | Every feature, grouped by what you do with it, and where it is on the page |
| [glossary.md](docs/glossary.md) | The telephone words (Calls for you, Calling, On hold, Trunks) in plain terms |
| [lamps.md](docs/lamps.md) | The lamp component: its four sizes, where each is used, the loading screen's board |
| [install.md](docs/install.md) | Homebrew, npm and a clone; every change setup makes; updating; uninstalling |
| [orchestrator.md](docs/orchestrator.md) | How the orchestrator splits and ships work, the Roadmap, the task board, the worker brief |
| [task-board.md](docs/task-board.md) | What each drag or Move to on the task board does, what is refused and in which words |
| [review.md](docs/review.md) | Independent review: roles, presets, options, the sandbox, what it costs |
| [council.md](docs/council.md) | Council review, the challenge round, and council analysis |
| [cli.md](docs/cli.md) | The `bulbboard` command, and what sessions may do compared with you |
| [settings.md](docs/settings.md) | Every setting, how many sessions run at once, cleanup, Keep awake |
| [mac-app.md](docs/mac-app.md) | The Mac app, the menu bar lamp, closing and quitting, start at login |
| [macos-folders.md](docs/macos-folders.md) | macOS privacy and iCloud, and why repos belong in `~/Developer` |
| [health.md](docs/health.md) | What each Health item means and what to do about it: logins, trusted folders, setup, stopped sessions |
| [updates.md](docs/updates.md) | Versions, how Update works for each kind of install, going back |
| [release.md](docs/release.md) | How a version is released: the release pull request, the tag, and what CI publishes |
| [security-model.md](docs/security-model.md) | What Bulbboard defends, and against whom |
| [modules.md](docs/modules.md) | Writing a module of your own |
| [claude-dependencies.md](docs/claude-dependencies.md) | Every part of Claude Code that Bulbboard reads |
| [testing.md](docs/testing.md) | The test suites, for contributors |

<p align="center"><img src="docs/images/phone.png" alt="On a phone: the board with Calls for you, and the Inbox" width="560" /></p>

## Contributing

Bug reports and small pull requests are welcome; for anything bigger, open an issue first so we can agree
on the shape. [CONTRIBUTING.md](CONTRIBUTING.md) says how to run it from a clone, how the code is laid
out and how to sign off your commits under the
[Developer Certificate of Origin](CONTRIBUTING.md#sign-your-commits-dco). Everyone follows the
[Code of Conduct](CODE_OF_CONDUCT.md).

**Bulbboard Team**, a paid add-on for teams, is coming: [bulbboard.com](https://bulbboard.com).

## Licence and trademarks

[MIT](LICENSE). Third-party licences are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Bulbboard is an independent project by Foxpixel. It is not made by, affiliated with or endorsed by
Anthropic. Claude and Claude Code are trademarks of Anthropic.

Built by [Dawid Florczak](https://www.linkedin.com/in/dawid-florczak-84595286/) at [Foxpixel](https://foxpixel.net).
