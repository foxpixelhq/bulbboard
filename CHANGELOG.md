# Changelog

What changed in each version of Bulbboard, newest first. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/). Each version is a tag `vX.Y.Z` on `main`; how to release
one and how the page updates to it is in [docs/updates.md](docs/updates.md).

## [Unreleased]

### Added

- `bulbboard setup --help` and `bulbboard app --help` (and `-h`) print what they do.
- `server.log` no longer grows without end: a start with a log over 5 MB, and a server that runs on, checking every
  6 hours, keeps it as `server.log.1` (private, like the log) and begins a new one. A rejection or an exception
  nothing caught ends the server with its reason and a time in the log; a rejection that is not an Error is
  named by its type and a short summary, not by its values.
- Setup notices a `~/.claude/findings` folder that another tool filled, says how many files it holds, and asks
  whether to adopt it or to use a folder of Bulbboard's own (`--yes` takes the own folder and says so;
  `--adopt-findings` adopts). A finding with the status `ticketed`, as other tools write it, is read and counts
  as closed instead of being listed as invalid.

### Changed

- The README, the install page and SECURITY.md say that Homebrew and npm come with 1.0.1 (1.0.0 is installed
  from source), and docs/cli.md names `start --task`, `anchor --protect` and the default of `waiting-on --for`.
  Tests now check every `--flag` of `bulbboard help` against the docs and the images the README embeds in HTML.
- Setup ends by opening the page once the server it started answers (only in a terminal; never with `--dry-run`,
  or when the server did not start) and names `bulbboard open`. The first visit to the page shows the setup
  guide and then the tour, also after `bulbboard setup` and whatever view the link names. An install from
  before this release that never saved the guide's progress shows the guide once after the update.
- The published package says `"os": ["darwin"]`, so `npm install -g bulbboard` refuses another system, and the
  installed `bulbboard` command stops there with a message too (Linux is for CI and contributors, who work from
  a clone, which is neither refused by npm nor stopped).
- The `bulbboard` command in `~/.local/bin` is a two-line script that runs the Node setup recorded, so an older
  default Node from nvm or fnm no longer stops it. The next `bulbboard setup` replaces the link it wrote before.

### Fixed

- Setup no longer adds a second findings line to `~/.claude/CLAUDE.md` when it already has a rule about
  `/park-finding` or a findings inbox: yours is kept, and setup says so.
- The server finds `claude` when Claude Code comes from the official installer (`~/.local/bin` on the PATH only
  in `.zshrc`): setup records the PATH the server needs for the LaunchAgent and the Mac app, checks `claude`
  the way the LaunchAgent will see it, and stops with the fix, before changing anything, when it cannot.
  `bulbboard selftest` runs the same check, and Health and the setup guide's Sign in step say when the server
  cannot find `claude`, with the same fix.
- A terminal that cannot start says why: `claude` missing from the server's PATH is said before anything starts,
  with the fix; a terminal that ends with an error at once is written to the server log, and the tab shows
  its exit code.
- `bulbboard setup` without a terminal to confirm says it needs `--yes` and exits 2, where it ended silently.
- A worker's command that runs node by its full path, as the worker brief asks when `bulbboard` is not found,
  is no longer refused as "a script Bulbboard cannot read" when node comes from nodejs.org, nvm, fnm, asdf or
  a CI runner: those are compiled programs of about 100 MB, past the size read as a script, and now run as
  themselves (Homebrew's node, a small one, already did).

### Security

- A request that carries the page's Origin counts as you only when its sender runs outside every Claude Code
  session, for every action, not only the page-only ones: from inside a session it gets that session's own
  rights (a guardrail it adds waits for your approval, a decision it records waits for your Confirm).
- Only you make a repo guardrail global, with Make global on the page: the orchestrator no longer promotes one
  (`bulbboard guardrails promote` is refused and gone from the help); it asks with `--global`, as any session does.
- The background `npm outdated` asks the registry your own npm uses outside any repo (found once per start, a private
  one included; the log says when it could not be read), not the `registry` that the `.npmrc` of a scanned repo
  names, and runs no install scripts and no git program of the repo's choosing. It runs with a small environment
  of its own (PATH, HOME and its settings), so a repo's `.npmrc` cannot send a variable of the server's, such as a
  token from your shell profile, to a host of its choice, through a scoped registry or any other way. A private
  registry whose token your own `~/.npmrc` takes from an environment variable (`${NPM_TOKEN}`) shows an npm error
  in Repos instead of results; a literal token in `~/.npmrc` works. Proxy settings in a scanned repo's `.npmrc`
  are not covered yet.

## [1.0.0] - 2026-11-30

The first public release. Before it, Bulbboard was developed in a private repository through 227 releases, from
0.1.0 (2026-10-30) to 0.99.4 (2026-11-30); this file starts here.

### Added

- Everything [README.md](README.md) describes: the page of every Claude Code session on one machine, the
  orchestrator, council reviews and analyses, guardrails, the `bulbboard` command and the Mac app.
