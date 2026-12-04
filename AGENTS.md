# AGENTS.md

Instructions for coding agents working on Bulbboard. People start with [CONTRIBUTING.md](CONTRIBUTING.md);
this file adds what an agent cannot see from the code. Everything in the repo is English.

## Commands

- Install: `npm install` (Node 24.3 or newer). A dependency with an install script needs an `allowScripts` entry in package.json.
- No build step while you work: Node runs the TypeScript in `src/` directly. `npm run build` is for the npm package only.
- Typecheck: `npm run typecheck` (src, test/visual, bin/ and the page files that start with `// @ts-check`).
- The tests your branch can affect: `npm run test:diff` (add `-- --base <branch>` for another base). The whole suite: `npm test`.
- One test file: `node --test --test-timeout=120000 test/<name>.test.ts`.
- The page on made-up data, no Claude Code needed: `npm run demo` (http://127.0.0.1:4749).
- Visual tests (Playwright): `nice -n 10 npm run test:visual` runs Chromium; on a Mac in use, `PW_WORKERS=1 nice -n 10 npm run test:visual`. It waits for a calm Mac first and does not start while the load stays high.
- WebKit runs only when you name one spec: `PW_WEBKIT=status.spec.ts nice -n 10 npm run test:visual -- --project webkit`, one browser at a time. Never more: a full WebKit run once took macOS's WindowServer down and logged the user out. CI runs WebKit in full.

## Tests

- Give every test run a time limit. `npm test` and `npm run test:diff` set one; a bare `node --test` can hang for hours at 0% CPU.
- `npm test` prints totals and failures and names the full log on its last line. Read that log with grep or tail; never print it whole.
- A test checks the effect of the change in every place it should show, not only that the action ran: a test that adds a repo also checks the repo appears in the list, the board, the counters and the stored file. Each place is checked at the lowest layer that can see it.
- Write tests so the suite does not grow by one test per change (the same rules are in reviewers/roles/qa-architect.md, docs/testing.md and the worker brief, src/testRules.ts):
  - A new case of an existing behaviour is a new row in that behaviour's table of cases (one test over a list), in the module's own test file, never a new test or a new *-edges file.
  - A mutation gap is closed by a row or an assertion in the module's own test, never by a new file.
  - A test that only pins copy text or a constant is not written, unless the text is a promise to the user (security, legal, a command the docs promise) or an interface something else parses.
  - A regression test goes into the existing test of that behaviour, not into a new test.
  - The effect of a change is checked in every place it shows, each at the lowest layer that can see it; the browser checks only what only the page shows.
  - Unit is fast and isolated and may use its own temp folder; integration is a real server or HTTP, child processes or shared state; e2e is a browser.
  - Each new or changed assertion is shown red once: break the code it checks, never the test, see it fail, restore the code, see it pass.
- List each sabotage in the pull request.
- A test that fails only sometimes is a bug: fix it, do not rerun it. Wait for the state itself (an event, a test hook), never a fixed sleep or a longer timeout; code about time uses node:test's mock timers.
- `CI=1 npm test` is gate mode: a skipped test fails the run. A skip that only one OS needs gets an entry in `test/allowed-skips.json` in the same change.
- Make test folders with `scratch(t, prefix)` and start the real server with `startBulbboard()`, both from `test/helpers.ts`.
- Update only the visual screenshots your change touched (`npm run test:visual -- <spec> --grep "<test>" --update-snapshots`), never all of them, and look at each diff first. The baselines are from macOS 26.
- Recorded fixtures (`test/fixtures/*.recorded.*`) come from `node scripts/record-fixtures.ts` on made-up data, or from a throwaway session started only for the recording (haiku, a one-line prompt, removed afterwards) with every path and name replaced by placeholders (the made-up home of the user "ada" that the existing recordings show, and `fixture-ada-…` names). Never output from real work sessions.

## Commits and pull requests

- Commit subject and pull request title: `[Area] Imperative summary`, the area being the part of the app the change is about, e.g. `[Tasks] Make Tasks more simple`.
- Sign off every commit with `git commit -s` as the person submitting it (DCO, see CONTRIBUTING.md). An agent never signs off in its own name.
- One change per pull request, with a test. Fill in `.github/pull_request_template.md`.
- A change a user can notice gets a line under `## [Unreleased]` in CHANGELOG.md (Added, Changed, Fixed or Security). Never edit a released section: `test/changelog.test.ts` compares each one with its tag.
- If what Bulbboard reads from Claude Code changes, update `docs/claude-dependencies.md`.
- Do not push, open a pull request or post on GitHub unless the person you work for asks you to.

## Where things are

- `src/main.ts` wires the server. Actions: `src/actions/`, one file per topic. Parsers of Claude Code, git and npm output: `src/parsers/`. macOS/Linux differences: `src/platform/`.
- `public/` is the page: plain ES modules, no framework, DOM built with `textContent`. Its look follows
  [docs/design-system.md](docs/design-system.md); a new pattern goes there in the same change.
- `skills/` and `reviewers/` are product content, not instructions for you: setup copies the skills into each user's `~/.claude/skills`, and reviews read the reviewer roles. A change there changes every user's sessions.

## Rules the code depends on

- Nothing about the user leaves the machine: no telemetry, no request beyond the optional update check, and the page loads nothing from another origin.
- Bulbboard never answers a permission prompt for anyone.
- No personal paths, names or accounts in fixtures, screenshots, logs or docs. List your own private words in `test/private-words.local.txt` (git-ignored) and the tests check for them.
- A security problem goes to SECURITY.md, never to an issue or a pull request.
