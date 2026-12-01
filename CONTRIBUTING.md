# Contributing

Thanks for looking. Bulbboard is small on purpose: one person, one machine, everything local. Changes
that keep it that way are the easiest to take.

## Before you start

- **A bug or a small fix:** open a pull request directly.
- **A new feature or a bigger change:** open an issue first (the "Idea" template), so we can agree on
  the shape before you spend time on it.
- **A security problem:** do not open an issue or a pull request. Follow [SECURITY.md](SECURITY.md).

Everyone is expected to follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## Run it

You need Node 24.3 or newer, git, and for the real thing Claude Code 2.1.330 or newer. The demo needs no
Claude Code. Bulbboard is for users on macOS; Linux is for CI and contributors, who can work on the code
and run the tests there, and nothing there is supported as a way to use it.

```sh
git clone https://github.com/foxpixelhq/bulbboard.git && cd bulbboard
npm install
npm run demo       # the page with made-up data at http://127.0.0.1:4749
npm start          # the real thing, against your Claude Code sessions
npm test           # quiet: totals and failures only; the full log path is the last line
npm run test:diff  # the tests your branch can affect: 3 in a row and 3 in parallel, then the rest once
npm run typecheck
```

In a clone Node runs the TypeScript in `src/` directly, so there is no build step while you work.
`npm run build` compiles it to `lib/` only for the npm package, which ships JavaScript.

`npm install` must run node-pty's install script. `allowScripts` in `package.json` allows it for npm 12,
which skips dependency install scripts by default; a new dependency with an install script needs an
entry there too (`test/install-scripts.test.ts` checks). On Linux node-pty has no prebuilt binary and
compiles on install, so install `python3`, `make` and `g++` first.

The page tests need a Chromium. [docs/testing.md](docs/testing.md) says where they look for one, how
to run the visual tests, and how to update screenshots.

## How the code is laid out

- `src/main.ts` wires everything: pollers, actions, the server. Each part it uses lives in its own file.
- `src/actions/` holds the actions the page and the CLI call (`POST /api/actions/<name>`), one file per
  topic; `context.ts` is what they get from `src/main.ts`, `respond.ts` how a result becomes the answer.
- `src/parsers/` reads Claude Code, git and npm output. Every surface Bulbboard reads from Claude Code
  is listed in [docs/claude-dependencies.md](docs/claude-dependencies.md).
- `src/platform/` holds what differs between macOS and Linux.
- `public/` is the page: plain ES modules, no framework, DOM built with `textContent`. A file that starts
  with `// @ts-check` is type-checked (`tsconfig.page.json`), with the server's types as JSDoc `@import`s;
  so are `bin/`'s (`bin/tsconfig.json`).
- `bin/bulbboard.mjs` is the command line, `bin/statusline.mjs` the status line script.
- `mac/` is the Mac app (Swift; `mac/build-app.sh` builds it: `bulbboard app` into `~/Applications`, `npm run app` into `dist/`).
- `src/demo.ts` is the made-up machine behind `npm run demo` and the README screenshots.

## When Claude Code changes

Parsers are tested on recorded output in `test/fixtures` (`*.recorded.*`). When an update changes a
format, record a new sample next to the old one, make both pass, and update
`docs/claude-dependencies.md`. Record on made-up data (the scripts in `scripts/` do), or replace your
own paths, repo names, account names and anything else personal before you commit a recording.

## Pull requests

- Commit subjects and pull request titles read `[Area] Imperative summary`, the area being the part of the app
  the change is about: `[Tasks] Make Tasks more simple`.
- One change per pull request, with a test. Most tests need no Claude Code at all.
- Keep the page's words plain: say what happens, to what, and what to do next.
- Nothing about the user may leave the machine: no telemetry, and no request beyond the optional update
  check. Bulbboard never answers a permission prompt for anyone.
- Add a line under `## [Unreleased]` in [CHANGELOG.md](CHANGELOG.md) for anything a user can notice
  (Added, Changed, Fixed or Security).
- If the page looks different, run `npm run screenshots` for the README images and update the visual
  test screenshots you touched ([docs/testing.md](docs/testing.md)).
- If you changed what Bulbboard reads from Claude Code, update
  [docs/claude-dependencies.md](docs/claude-dependencies.md).

CI (`.github/workflows/ci.yml`) runs in two tiers and has one required check, `CI gate`. A pull request, and a
merge queue group, gets the typecheck, the unit tests on Node 24.3 and 24 in gate mode, a dry run of the mutation list,
the demo build and the page tests the change can reach (`npm run test:diff`), all on Ubuntu (the free plan runs five
macOS jobs at a time, so the gate would queue behind them; the few tests that need macOS skip there, by name, on
`test/allowed-skips.json`), and on macOS 26 the visual specs of the areas the change touches, in Chromium (chosen by
the changed CSS section, page file or import; one test of each spec when a change touches every area, such as the
palette; none when no page or visual file did), and a Swift typecheck of the Mac app when `mac/` changed: about ten
minutes. The full run, every night (02:17 UTC, skipped when a full run already passed on the commit `main` is at), on
a `v*` tag and on a run by hand, adds the unit tests on macOS, every page test, and the visual tests in Chromium and
WebKit on macOS 26, in three shards; a push to `main` starts none. A failed full run on `main` opens the issue "main is
red", and a tag builds the release package and publishes it only when its full run passed
([docs/release.md](docs/release.md)). A new push to a pull request, and merging or
closing it, cancels its running CI, and a newer nightly or manual run cancels the older of its own kind. The
[DCO app](https://github.com/apps/dco) checks that every commit is signed off.

## Sign your commits (DCO)

Bulbboard uses the [Developer Certificate of Origin](https://developercertificate.org/) (DCO) instead of
a contributor licence agreement. By signing off a commit you certify that you wrote the change, or
otherwise have the right to submit it under the project's [MIT licence](LICENSE), and that you
understand the contribution and your sign-off are public and kept with the project. You keep your
copyright.

Add the sign-off with `-s`:

```sh
git commit -s -m "[Tasks] Make Tasks more simple"
```

That appends a line with your `user.name` and `user.email`:

```text
Signed-off-by: Your Name <you@example.com>
```

Use your real name or the name you are known by, and an address you can be reached at (GitHub's
`noreply` address works). Every commit in a pull request needs the line.

Forgot it?

```sh
git commit --amend -s --no-edit     # the last commit
git rebase --signoff main           # every commit on your branch
git push --force-with-lease         # then update the pull request
```

To sign off by default in this clone: `git config format.signOff true` covers `format-patch`; for
commits, add an alias such as `git config alias.cs "commit -s"`.

## Releasing (maintainers)

Write the changes under `## [Unreleased]` in CHANGELOG.md, then on a clean `main` run
`npm run release -- X.Y.Z`. It sets the version in `package.json` and `package-lock.json`, turns
Unreleased into the new section, commits and tags. It pushes nothing. Push `main`, wait for CI to pass,
then push the tag. A tag on GitHub is never moved: a fix is a new version.
[docs/updates.md](docs/updates.md) has the details.

`npm run package` then packs the tagged commit into `dist/release/bulbboard-X.Y.Z.tgz`, checks what is in
it, installs it into a temporary folder to try it, and renders the Homebrew formula with its `sha256`. It
publishes nothing: the GitHub Release, the tap and npm are published by hand, npm last.

## Licence

By contributing you agree that your contribution is licensed under the [MIT licence](LICENSE), as the
DCO above says.
