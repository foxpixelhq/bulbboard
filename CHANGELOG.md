# Changelog

What changed in each version of Bulbboard, newest first. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/). Each version is a tag `vX.Y.Z` on `main`; how to release
one and how the page updates to it is in [docs/updates.md](docs/updates.md).

## [Unreleased]

## [1.0.1] - 2026-12-01

The first version published to npm and Homebrew. It also works right after an install, which 1.0.0 (from source
only) did not always do.

### Added

- `bulbboard setup --help` and `bulbboard app --help` (and `-h`) print what they do.
- Setup notices a `~/.claude/findings` folder that another tool filled, says how many files it holds, and asks
  whether to adopt it or to use a folder of Bulbboard's own (`--yes` takes the own folder and says so;
  `--adopt-findings` adopts).

### Changed

- Works right after install: setup ends by opening the page once the server answers (in a terminal only, never
  with `--dry-run`), and the first visit shows the setup guide and then the tour.
- The `bulbboard` command in `~/.local/bin` runs the Node setup recorded, so an older default Node from nvm or
  fnm no longer stops it. The next `bulbboard setup` replaces the link it wrote before.
- The published package says `"os": ["darwin"]`: `npm install -g bulbboard` refuses another system, and the
  installed command stops there with a message (Linux is for CI and contributors working from a clone).
- A finding with the status `ticketed`, as other tools write it, counts as closed instead of being listed as invalid.
- The README, the install page and SECURITY.md say that Homebrew and npm come with 1.0.1, and the docs match the
  app: `start --task`, `anchor --protect`, the default of `waiting-on --for`.
- CI runs on clean macOS runners (page tests once, visual tests in shards); a pull request gets a fast gate on
  Ubuntu, and the full run is nightly, on a release tag and on demand.

### Fixed

- The server finds `claude` when Claude Code comes from the official installer (`~/.local/bin` on the PATH only
  in `.zshrc`): setup records the PATH the LaunchAgent needs, checks it, and stops with the fix when `claude`
  cannot be found. `bulbboard selftest`, Health and the setup guide say the same.
- A terminal that cannot start says why: `claude` missing from the PATH is said before anything starts, and a
  terminal that ends with an error at once is written to the server log, with its exit code on the tab.
- `bulbboard setup` without a terminal to confirm says it needs `--yes` and exits 2, where it ended silently.
- A worker's command that runs node by its full path (nodejs.org, nvm, fnm, asdf, a CI runner) is no longer
  refused as "a script Bulbboard cannot read".
- Setup no longer adds a second findings line to `~/.claude/CLAUDE.md` when it already has a rule about
  `/park-finding` or a findings inbox.
- `server.log` no longer grows without end: a start with a log over 5 MB keeps it as `server.log.1`. A rejection
  or an exception nothing caught ends the server with its reason and a time in the log.

### Security

- A request that carries the page's Origin counts as you only when its sender runs outside every Claude Code
  session; from inside a session it gets that session's own rights (a guardrail it adds waits for your approval,
  a decision it records waits for your Confirm).
- Only you make a repo guardrail global, with Make global on the page: `bulbboard guardrails promote` is refused
  and gone from the help.
- The background `npm outdated` asks the registry your own npm uses, not the `registry` a scanned repo's `.npmrc`
  names, and runs no install scripts. Before, such a `.npmrc` could send a token read from your environment to a
  host of its choice. Scoped registries and proxy settings in it are not covered yet.

## [1.0.0] - 2026-11-30

The first public release. Before it, Bulbboard was developed in a private repository through 227 releases, from
0.1.0 (2026-10-30) to 0.99.4 (2026-11-30); this file starts here.

### Added

- Everything [README.md](README.md) describes: the page of every Claude Code session on one machine, the
  orchestrator, council reviews and analyses, guardrails, the `bulbboard` command and the Mac app.
