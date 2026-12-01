# Changelog

What changed in each version of Bulbboard, newest first. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/). Each version is a tag `vX.Y.Z` on `main`; how to release
one and how the page updates to it is in [docs/updates.md](docs/updates.md).

## [Unreleased]

### Fixed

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

## [1.0.0] - 2026-11-30

The first public release. Before it, Bulbboard was developed in a private repository through 227 releases, from
0.1.0 (2026-10-30) to 0.99.4 (2026-11-30); this file starts here.

### Added

- Everything [README.md](README.md) describes: the page of every Claude Code session on one machine, the
  orchestrator, council reviews and analyses, guardrails, the `bulbboard` command and the Mac app.
