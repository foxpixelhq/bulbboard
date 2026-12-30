# Testing

Bulbboard has two test suites that do not mix:

```sh
npm test              # node --test: parsers, server, CLI, page tests; then the Playwright page tests (test/e2e)
npm run typecheck     # tsc: src/test/scripts, test/visual, bin/ and the page files marked // @ts-check
npm run test:visual   # Playwright: the page in every state, in Chromium (WebKit one spec at a time, below)
```

`npm test` prints totals and failures only; the full log goes to a file it names at the end
(`--verbose` prints it all). [The unit and page tests](#the-unit-and-page-tests) below describe it; the rest
of this page is about `npm run test:visual`.

## The unit and page tests

```sh
npm test           # the unit tests, then the Playwright page tests
npm run test:unit     # the unit tests only, several files at once
npm run test:e2e      # the Playwright page tests only (test/e2e)
npm run test:diff     # the tests a branch can have changed (git diff + import graph): tier 1 3 in a row and 3 in parallel, tier 2 once
npm run typecheck
npm run test:visual   # Playwright: every state of the page, Chromium (WebKit one spec at a time, below)
npm run demo       # the page with made-up data (src/demo.ts), also the GitHub Pages site
npm run screenshots   # the README images, from the demo with headless Chrome
npm run test:package  # the real pack and smoke install of the package (below)
```

`npm run test:diff [--base main]` is what a worker runs instead of the whole suite. Tier 1, run 3 in a row and
3 in parallel (isolated temp folders and HOME, niced): the test files changed on the branch, the direct importers
of each changed file and the tests named after it, and the tests that read a changed file that is not TypeScript
by path (a test that names `'styles.css'` or `'allowed-skips.json'`, in its own text or in a `scripts/` file it
imports). When a test file is added or deleted, the tests that import `testFiles()` join tier 1. Tier 2, run
once: the other transitive importers, and, when a file under `public/` changed (nothing imports it; every page
loads it through `public/app.js`), every Playwright spec that tier 1 did not already take. It prints
both lists and the time of each tier; `-- --full` runs the whole suite once, which is the release gate's job.
Whenever any file changed (not when you name the files yourself), it adds two checks no import graph reaches and
the release gate runs: `test/work-traces.test.ts`, which reads the whole tree for names and paths that must not
be in it (in tier 1, so 3 in a row and 3 in parallel), and `node scripts/mutation-check.ts --dry --working-tree`
(once, in a process group of its own that is killed after 5 minutes, where a dry run takes seconds: every
mutation of `scripts/mutations*.ts` still applies to the files as they are now). A stale mutation
or a name left in a test fails the run there, not in the gate.

`node scripts/mutation-check.ts` refuses an `--only` that selects no mutation (exit 1, with the nearest ids) and
never runs `node --test` with no file. Each test run is a process group of its own: on the time limit, when the
run ends and when mutation-check itself ends (also on SIGINT, SIGTERM and SIGHUP) the whole group is killed, so
no mutant server outlives its run.

`bulbboard heavy-run` (the slots every session shares, [cli.md](cli.md#heavy-runs)) keeps the Mac awake while
its command runs (`caffeinate -i`, macOS), so an idle Mac does not sleep through a gate and time a test out, and
ends a command that runs past Heavy-run time limit (Settings, Limits, default 60 minutes) with its whole process
group, exit 124, so a hung run does not keep the next ones waiting.

### The Playwright page tests (test/e2e)

The page tests run in Playwright Test; they moved there from a home-made Chrome driver in four batches, and
`test/e2e/INVENTORY.md` maps every old file to its spec. `scripts/browser-tests.ts` is the one list of which
file is a unit test and which a Playwright spec (`test/e2e/**/*.spec.ts`), and `npm test`, `npm run test:diff`
and the mutation check all read it, so a page test cannot drop out of one of them. `scripts/e2e-run.ts` runs the specs with `test/e2e/playwright.config.ts` and prints node
--test's totals and failure list, so the gate (a failure, a skip not allowed, no test at all, a `test.only`)
and the mutation verdicts judge both runners alike. Without Playwright's Chromium (`npx playwright install
chromium`) it runs nothing and says so; a gate run then fails.

- **Layout.** `test/e2e/actions/<page>.ts`: one file per page of the app, every action a person can take on it
  at the top, that page's assertions at the bottom. `test/e2e/global.ts`: the same for what every page shares
  (opening the page, the rail, Settings, the status screen, the address bar, the requests the page sends).
  Specs call them: `team.open()`, `team.assertOffer()`. An action never asserts; it waits for the page to take
  what it did.
- **Harnesses** (`test/e2e/fixtures.ts`): `demoTest` (the demo build, a server per worker), `serverTest` (the
  real Bulbboard, one per worker: its own port, a temp `HOME` and `BULBBOARD_HOME` built from nothing, a fake
  `claude`, no update check) and `ownServerTest` (one for the test alone, when it changes what the others rely
  on, such as the token) and `inServerTest` (`createServer` from `src/server.ts` in the test's own process, on a
  fixture state: the test can stop it, start it again, hold one request or socket, and hand its port to another
  program, for the status screen and the page's proof of the server). Every test of an action or an authorisation rule runs on the real server and proves
  the effect there: the status the server answered, its own record (a file under `BULBBOARD_HOME`), and the
  page. Every test fails when the page asks any origin but its own server (another site, another worker's port) or for an update action.
  A demo test that needs a state of its own sets it with `test.use({ demoState })` or `app.demo.useState(state)`
  (`test/e2e/states.ts` builds the common ones); `app.demo.sent(action)` lists what the page sent, `reply` and
  `failNext` answer an action by hand, `failPath(path)` makes a request fail as a dead server does, `tweakState` edits
  the state inside the page, `untweak` takes the edits back and `pollNow` runs one poll. `test.use({ demoDelays: {
  '/api/state': 2000 } })` makes the demo answer a path late (a slow load). The page's clock is `page.clock`
  (`install`, `runFor`, `setFixedTime`), never a `?now=` in the address; the Mac's keys (⌘K, ⌘J) need
  `test.use({ userAgent: MAC_USER_AGENT })`. A test that opens a page again after it changed the state loads it
  from `about:blank` first: the same address with another hash is no new page.
  A real-server test that needs a store the server reads at start (the guardrails, a session list) sets it with
  `test.use({ homeFiles: { of: (home) => ({ '<path below HOME>': text }) } })`; the fake `claude` lists what
  `agents.json` in that home holds and logs `claude stop` and `claude rm` to `stopped.log` and `removed.log`; a folder
  with a `.git/HEAD` under `code/` is a repo the server finds. `test/e2e/server.ts` reads the server's
  own record (`storeOf`, `textOf`, `stopped`, `removed`) and the state it serves (`stateOf`, `liveSessions`).
- **Locators.** Find an element the way a person does: `getByRole` with its accessible name (link, button, tab,
  dialog, heading, textbox, combobox, checkbox, list, listitem, status, group …), `getByLabel` for a field. CSS is
  for what has no role and no name, and says so: an id or a `data-key` that names a thing the page draws by
  identity, a `summary` (Playwright has no role for it), a lamp's `data-state`, a container read cell by cell. A
  list line that is a button is found by its name (its title and the line under it), and what its name says is the
  assertion. A test that clicks or reads through a name proves the name too.
- **An action runs on the real server.** A test of anything the server records (a guardrail approved, a task
  moved, a session stopped, a setting saved) uses `ownServerTest` or `serverTest` and proves the effect in the
  three places it shows: the status the server answered, the server's own record (a file under `BULBBOARD_HOME`,
  what its fake `claude` was told), and the page. The demo is for what the page draws and does on its own; where
  an effect cannot be shown (Restart needs a session that outlived the Mac's login; Open starts a Terminal
  window), the test says so and checks the request the page sent.
- **Workers.** Half the cores, 1 to 4, or `PW_WORKERS`. No retries: a test that fails only sometimes is a bug.
- **WebKit** runs the tests tagged `@webkit`: with CI set, on a Mac only with `E2E_WEBKIT=1`, one browser at a time,
  through `bulbboard heavy-run --exclusive`. On a Mac outside GitHub Actions, `scripts/e2e-run.ts` refuses a run that
  would start WebKit unless it runs under a heavy run (so `CI=1 npm test` outside one fails, saying why). A run's
  scratch HOME exists before the run starts (`makeScratch` in `scripts/isolated-env.ts`): under a HOME that does not,
  Playwright's WebKit on macOS loses its GPU process at every start and then the page, and a test waits for good.
- **Sabotage.** Every assertion of a spec has a row in `scripts/mutations-page.ts` (the pilot) or
  `scripts/mutations-e2e-<batch>.ts` that breaks the product code
  it checks; `node scripts/mutation-check.ts --test test/e2e/<spec>.spec.ts` runs that spec's rows. A page is
  moved only when they are all killed, and the old file goes in the same change.

```sh
npm run test:e2e
node scripts/e2e-run.ts test/e2e/team.spec.ts --grep "rail"
E2E_WEBKIT=1 bulbboard heavy-run --exclusive -- node scripts/e2e-run.ts test/e2e/token.spec.ts
```

**Playwright MCP.** `.mcp.json` registers Microsoft's Playwright MCP server for a Claude Code session in this repo,
to look at the page while writing or mending a spec. `@playwright/mcp` is a devDependency at an exact version, so
`package-lock.json` pins its whole tree, and `.mcp.json` runs the binary `npm install` put in `node_modules`
(`npx --no`, which never downloads one). It opens the demo (`npm run demo`, http://127.0.0.1:4749) in a headless
Chrome with a profile kept in memory, may request only that origin, and writes what it saves to `test-results/mcp`
(git-ignored). It is a tool to look with: a spec is still written by hand to the rules above, and run with
`scripts/e2e-run.ts`. To move to a newer version, change the pin after reading its release notes; the pinned one is
at least two weeks old when set.

- `--allowed-origins` is a convenience, not a security boundary, and does not affect redirects: the package's README
  (`@playwright/mcp` 0.0.85, the copy in the package, as of 2026-11-24) says so of the option, and of the server as
  a whole: "Playwright MCP is **not** a security boundary".
- Claude Code asks you before it uses a server from a project's `.mcp.json` in an interactive session; one not yet
  approved is listed as "Pending approval (run `claude` to approve)", and "A cloned repository can't approve its own
  servers" (Claude Code's MCP documentation, "Connect Claude Code to tools via MCP", code.claude.com/docs/en/mcp, read
  2026-11-24; the page shows no date). The same page says runs that cannot show the prompt (`claude -p`, the Agent
  SDK) load project-scoped servers without asking.
- What the page shows is untrusted input to the agent that reads it through the server. The demo's state is
  made-up data written in this repo, but a session name, a task or a finding on the page is text someone else wrote,
  and the MCP documentation warns that "Servers that fetch external content can expose you to prompt injection risk".
  Point the server at the demo, not at your own Bulbboard with its token.

`npm run test:package` (test/package-smoke.check.ts) packs this checkout, runs the content check on the
tarball, installs it into a temp prefix and runs the installed command: `--version`, `selftest`, `serve`
with `GET /` = 200 on a free port, and `url`. It takes about 10 s with npm's cache warm, and longer when the
dependencies are downloaded. It is not part of `npm test`, because it installs from the registry and starts a
server, and it is not named `*.test.ts`, because a gate run fails a test that skips. The release gate can
run it after `npm test` (it is not one of its steps yet). What each check refuses (a `test/` file in the package, a size over its limit, a dependency
published a day ago, a `/Users/` path) is tested without a pack in `test/package-release.test.ts`.
`npm run package` is the same pack for a release: it checks the tree and the tag first (`-- --dev` skips that,
and says so), and leaves `dist/release/bulbboard-X.Y.Z.tgz`, its sha256 and `bulbboard.rb` for the Homebrew
formula. It prints the publish steps and runs none of them.

Parsers are tested on recorded CLI output in `test/fixtures` (`*.recorded.*`, Claude Code 2.1.314 to 2.1.331, the version in the file name when it is one made on a newer Claude Code,
npm 11.9) and on synthetic samples for states one machine could not show. The CLI is tested against a
fake server, the installer against a scratch home folder, the HTTP guard over real HTTP and WebSocket,
the page's proof of the server in Node and in Playwright (a page left open while another program
takes the port, `test/e2e/handshake.spec.ts`),
the list of page-only actions against the real action table in `src/main.ts`, and the worker brief
through the real `sessions.start` action, on a free port with a fake `claude`.

The page tests run on Playwright's own browsers (`npx playwright install chromium`, and `webkit` for the
`@webkit` tests); `scripts/e2e-run.ts` finds them in Playwright's cache. Without Chromium they are not run and the
run says so; with `CI` set (or `npm test -- --gate`) that fails the run, as does any skipped test: the release
gate runs `CI=1 npm test`. Page tests that are not about the poll open the demo with `?poll=manual`: it asks for
the state at the start, after an action and when it is shown again, never on a timer, so a test makes the next
poll happen instead of waiting 4 s for it, and no redraw lands between its clicks.

`npm test` is quiet: for each run the totals (`ℹ pass`, `ℹ fail`, ...) and every failure with its name and
message. The whole log (passing tests, console output, stack traces) goes to a file in the temp folder
whose path is the last line; `BULBBOARD_TEST_LOG=path` picks the path. `npm test -- --verbose` or
`BULBBOARD_TEST_VERBOSE=1` prints everything. Scripts that read the totals can grep `^ℹ (pass|fail)`.

A test makes its folders with `scratch(t, prefix)` from `test/helpers.ts` (removed after the test, or
when the file ends with `scratch(null, prefix)`), and starts the real server with `startBulbboard()`,
which takes another port when a parallel test file took the free one first. Each run gets a temp folder
of its own and names what a test left in it; in gate mode that fails the run. A test that is about time
(a poll interval, a wait before calm) runs on node:test's mock timers, not on real sleeps.

A server the tests start never notifies the Mac it runs on: `startBulbboard()` marks it a test home
(`BULBBOARD_TEST_HOME=1`), and such a server writes each notice it would show, one JSON line, to
`notifications.log` in its data folder instead of running osascript. A test about a notice reads that file
(`test/notify.test.ts`). The page tests also write `notifications: off` into their settings.

A test that is about a slow page (the server's proof arriving late) slows the page itself: in Chromium
`Emulation.setCPUThrottlingRate` through a CDP session pauses the page's thread ten times as long, so the Mac does
no extra work (`test/e2e/handshake.spec.ts`).

## A test checks the effect, everywhere it shows

A test asserts the observable effect of the change in every place it should show (a list, the board, counters,
CLI output, the stored file, an API response, a notification), not only that the action ran or that one place
changed. A test that adds a repo does not stop at "it was added": it checks that the repo appears in the list,
the board, the counters and the stored file. A test that performs the action and asserts none of its effects
cannot catch the bug; reviews call that a MUST, and a place the effect should reach but the test does not
check a SHOULD.

### Rules that keep the suite from growing by one test per change

These are the same in `AGENTS.md`, `reviewers/roles/qa-architect.md` and the worker brief (`src/testRules.ts`);
`test/test-rules.test.ts` checks it.

- A new case of an existing behaviour is a new row in that behaviour's table of cases (one test over a list), in the module's own test file, never a new test or a new *-edges file.
- A mutation gap is closed by a row or an assertion in the module's own test, never by a new file.
- A test that only pins copy text or a constant is not written, unless the text is a promise to the user (security, legal, a command the docs promise) or an interface something else parses.
- A regression test goes into the existing test of that behaviour, not into a new test.
- The effect of a change is checked in every place it shows, each at the lowest layer that can see it; the browser checks only what only the page shows.
- Unit is fast and isolated and may use its own temp folder; integration is a real server or HTTP, child processes or shared state; e2e is a browser.
- Each new or changed assertion is shown red once: break the code it checks, never the test, see it fail, restore the code, see it pass.

## What the visual tests check

The page is served without a server: `page.route` answers every request it makes (test/visual/harness.ts)
from the files in `public/` and `node_modules`, with the server's own security headers, build meta and
`/api/version`, and `/api/hello` with the real proof (`helloProof` from src/server.ts), so the page's
handshake and token gate run as they do against Bulbboard. `/api/state` answers with a fixture.

**Fixtures** (test/visual/fixtures.ts) start from the demo's machine (`demoMachine` in src/demo.ts)
and go through `buildState` like the server's state, typed on src/state.ts:

| State | What is in it |
| --- | --- |
| `empty` | nothing: no repos, sessions, terminals, findings, guardrails, reviews, servers; usage at 0 |
| `one` | one of everything: a repo, a session waiting for you, a terminal, a finding, a guardrail, a review |
| `typical` | the demo as it is (README screenshots, the GitHub Pages site) |
| `stress` | 60 repos, 301 sessions, 1000 findings, 40 MCP servers, 14 terminals, every kind of Calls for you, names and paths far too long, words with no spaces, billions of tokens, the stale-build bar |
| `stale` | typical, with the files on disk newer than the running server (the exchange lamp counts it) |
| `busy` | ten working sessions, a terminal printing, every kind of Calls for you in the Inbox (the CPU budget) |

**test/visual/states.spec.ts**: every state at 320, 768 and 1440 px, light and dark, each view (Repos,
Inbox, Activity, Health, Agents, and on a phone Terminal), opened from the views bar as a person does.
Agents keeps no screenshot here (test/visual/agents.spec.ts has them). In each:

- **Layout rules** (test/visual/rules.ts), hard assertions:
  - `page-scroll`: the page never scrolls sideways (`scrollWidth <= clientWidth`);
  - `cut-text`: text cut short ends in an ellipsis, and its whole text is in a `title` or the accessible
    name of the control it is in; no text runs past a box further up that clips it, or past the row,
    cell or section it belongs to (a row wider than its column, under the terminal dock beside it);
  - `outside`: no button, link, field, label, tab or pill sticks out of the box it belongs to, or off
    the screen;
  - `empty-frame`: a list, table or section with nothing in it says so in words, not an empty box.
- **Row counts** against the fixture: lamps on the board, the task line on the orchestrator's line in the Now strip, the task board in Tasks (a row in each of In progress, To do and Done (the newest five), a lamp for each running task and none for a session no task has, a grip for each task in To do, the counts under its heading, and no lists when it is empty), rows in Calls for you, Repos, the Inbox queue and
  its tab counts, Needs you, For your information, days in Tokens per day, bars in Tokens per repo, MCP servers, the Agents matrix,
  terminal tabs, and the empty view of each view (`public/empty.js`) exactly where the fixture leaves the view empty, its
  drawing hidden from assistive technology with its one lit lamp, its ink in line with its line; the empty state walks
  every view that has one (Roadmap, Agent notes and Team too). Lists are found by role and accessible name (`getByRole('list', { name: 'Repos' })`),
  never by class. A list the fixture has empty is still asked: no list, or its one row that says so,
  so a row the page should not have fails the count.
- **axe** (`@axe-core/playwright`, WCAG 2.0 to 2.2 A and AA): serious and critical violations fail.
- **No request off the page**: nothing is asked of any origin but Bulbboard's (Archivo comes from
  `public/`).
- **A screenshot** compared with the one in `test/visual/__screenshots__/darwin/<engine>/`, where the
  repo keeps one (`keptScreenshot` in test/visual/check.ts), so the screenshots stay small enough for
  git (under 15 MB):

  | | 320 px | 768 px | 1440 px |
  | --- | --- | --- | --- |
  | Chromium | the whole page, light and dark | none | the first screen, dark |
  | WebKit | none | none | the first screen, light |

  A stress page is seen by its first screen at 320 px and keeps none at 1440 px; reduced motion keeps
  none. What keeps no screenshot is still held to the layout rules, the row counts and axe, in both
  themes and both engines.

And with reduced motion: no animation runs on any view.

**test/visual/dialogs.spec.ts**: the Settings, Keep awake and Update dialogs, each open over the page in
the empty, typical and stress states at 320 and 1440 px, held to the layout rules and axe (no
screenshots).

**test/visual/failures.spec.ts**: Bulbboard not running, the page opened without its link, another
program on the port, the 503 page for unreadable page files, and the stale-build bar; at every width
and in both themes, with the layout rules, axe and the screenshots the repo keeps.

**test/visual/tour.spec.ts**: the guided tour, started from Settings as a person starts it, each of its nine
steps in the empty and typical states at 320 and 1440 px in both themes: the card whole on the screen,
Back, Next (Done on the last) and Skip on every step, the layout rules, axe, and the card's text against
the card at 4.5:1. The text is measured in the test itself because axe calls the contrast of text on a
clear modal dialog "incomplete" and never fails it. Focus stays on the card, and under reduced motion
nothing on the page animates and the ring moves with no transition. The behaviour (start, Next, Back,
Skip, Esc, once seen, again from Settings, a phone) is test/e2e/tour.spec.ts in `npm test`.

**test/visual/rules.spec.ts**: each check breaks on purpose and must report it, then pass once it is
undone: a box wider than the screen, a word cut without an ellipsis, a row wider than the column that
clips it, a row wider than its list item, an ellipsis with the whole text nowhere, a button wider than
its row, a section with only its heading, the token chart drawn empty (as it was before this suite), a
button without a name and a field without a label, a fixture with a repo the page does not show, and a
fixture with no MCP server while the page shows some (a row in a list that should be empty).

**test/visual/performance.spec.ts**: the CPU budget. The `busy` fixture with a terminal printing a
line every 50 ms, measured for three seconds shown and three seconds hidden. Hidden: no animation runs
and no lamp is painted or restyled. Shown: lamps animate only what the compositor animates alone
(opacity, transform), no lamp is painted, and in Chromium (traced) the page stays under 400 paints and
1500 ms on the main thread; in both engines under 1200 ms in its own callbacks and 450 animation-frame
callbacks. The numbers and what they were measured from are in the file. The same test with the old
box-shadow glow put back must break the budget, shown and hidden. It runs after every other test, one
engine and one test at a time (the `chromium-performance` and `webkit-performance` projects), so it
measures the page alone.

**test/visual/measure-status-cpu.ts**: not a test, a measurement (no `.spec.ts`, so `test:visual` does not run
it). The CPU of the status screen in WebKit and Chromium, for the screens that animate (`starting` the exchange,
`link` the board of unlit lamps, `error` the board of rose ones, `off`), from the CPU time of every process the browser started (`ps`,
the clock Activity Monitor reads), in steps of five seconds. Run it before and after a change to that screen,
one browser at a time and behind `nice`; it waits for a load average under 8 and says when it measured above:

```sh
nice -n 10 node test/visual/measure-status-cpu.ts --engine webkit --mood starting,link --seconds 30
nice -n 10 node test/visual/measure-status-cpu.ts --engine webkit --mood link --css '.status-lights i { animation: none }'  # what does this cost?
BULBBOARD_PUBLIC=/path/to/older/public node test/visual/measure-status-cpu.ts   # the page as it was, beside the one now
```

`--reduced` measures with prefers-reduced-motion. The file's header lists every option. The part of the
page that holds still under the status screen (test/visual/behaviour.spec.ts, "the status screen over the
page") came from it.

## Running it

```sh
npx playwright install chromium webkit    # once, the browsers of the pinned Playwright
nice -n 10 npm run test:visual            # every spec in Chromium, three browsers at a time
nice -n 10 npm run test:visual -- states --grep "typical state"
PW_WORKERS=1 nice -n 10 npm run test:visual   # one browser at a time, on a Mac in use
PW_WEBKIT=status.spec.ts nice -n 10 npm run test:visual -- --project webkit   # WebKit: one spec, one browser
nice -n 10 npm run test:visual:smoke      # one test, the main views at 1440 px, dark, Chromium: the local release gate's visual step
```

`npm run test:visual:smoke` is the cheap one the local release gate runs (docs/updates.md): the typical state at 1440 px in
the dark, the main views of it (`VIEWS` in test/visual/harness.ts plus Agents; not Team or Roadmap), each compared with its
screenshot where the repo keeps one (Agents has none here), in about 12 seconds. A page change that
moves a screenshot shows at the release that causes it, not at the next branch that touches that view.

It runs three browsers at a time, about five minutes on an Apple silicon Mac; `PW_WORKERS` sets another
number, and `nice -n 10` keeps it behind whatever else the Mac does.

**A calm Mac first.** Under a load average of 36-50 the suite failed without any change in the page (an axe
check that found nothing, screenshots past their 10 s), and passed at 5-8. So before a browser starts, the
run waits for the 1-minute load average to come down to the Mac's number of cores (`PW_MAX_LOAD` sets
another), for up to five minutes (`PW_LOAD_WAIT`, in seconds), and does not start when it stays higher
(test/visual/calm.ts). CI skips the wait.

**WebKit, one spec at a time.** A full run with WebKit, three browsers at a time, once took macOS's
WindowServer down (an IOSurface limit hit in a window capture, then 55 Playwright WebKit crashes) and
logged the person out. So outside CI WebKit runs only for the one spec `PW_WEBKIT` names (`status`,
`status.spec.ts` or `test/visual/status.spec.ts`; more than one, a pattern or a spec that is not there is
refused), and then one browser at a time. `PW_WEBKIT=performance.spec.ts` runs WebKit's CPU budget. CI
runs every spec in both engines, as before.

**CI runs the suite in shards** (the full run; a pull request gets the smoke test only). The `visual shard` jobs
(`visual shard 1/3`, `2/3`, `3/3`) are counted by `CI gate`, which fails unless every one passed. Each
shard is a runner of its own (`macos-26`) that runs Playwright's `--shard=<n>/3` of the tests, both engines, then
the performance projects' share as a second run on the same runner: `--no-deps` in both, because Playwright
splits a project and its dependencies only as one piece, so the order that `dependencies` gives on one computer
(the CPU budget runs after every other test, one engine and one test at a time) is the order of the two runs
(`--workers=1` for the second). A shard may have no performance test (`--pass-with-no-tests`).
test/visual-config.test.ts lists every shard and fails when a test is in none or in two. To run one shard by
hand, give `npm run test:visual` the two runs of `.github/workflows/ci.yml`, with `PW_WEBKIT` as above for WebKit
on your Mac. More shards: add a number to `shard` in the workflow; nothing else changes.

**No system permissions.** The tests need neither Screen Recording nor Accessibility nor any other
permission in System Settings, and nothing in them asks for one: every screenshot is taken by the
browser of its own page (`page.screenshot`), headless. At launch the browsers ask macOS whether screen
recording, the microphone and the camera are allowed (a check that shows no dialog; `tccd` logs it as
`preflight=yes`), and run the same when they are not. Leave them off.

What keeps it the same on every run: the page's clock is frozen (`page.clock.setFixedTime`, Wednesday
14 October 2026 09:30 UTC) in `en-US` and UTC; Archivo comes from `public/` like the rest of the page,
and any request off the page is aborted (and fails the test); the page gets its first `/api/state` and later polls are held
unanswered, so it stays as first drawn; a terminal socket draws its screen again after each resize, as
claude does, and the test waits until the terminals are quiet and their rows unchanged for five
frames; animations are stopped for screenshots, and `test/visual/screenshot.css` hides xterm's
scrollbar, which fades on its own clock. There are no fixed sleeps, except the three-second
measurement window of the CPU budget.

## Gate mode and allowed skips

`CI=1 npm test` (or `npm test -- --gate`) is gate mode, the run a release and CI rely on: it passes only when
every test ran. A skipped or todo test fails it, a run of no tests fails it, a test that leaves files in the
temp folder fails it, so does one that leaves a process running with a file of that folder in its command
line (any run ends such a process and names it), and without Playwright's Chromium the page tests fail instead of skipping.

CI runs it in two tiers (`.github/workflows/ci.yml`), both in gate mode (CI is set):

- **The pull request gate** (`pull_request`, and `merge_group` for a merge queue): the unit tests on Node 24.3.0
  and 24 (`npm run test:unit`, no browser installed), and on 24.3.0 the page tests the change can reach:
  `node scripts/test-diff.ts --base <base> --once --only e2e`, the files `npm run test:diff` chooses against the
  pull request's base (the queue's base commit for a group), each once, a skipped test failing the run. A change that
  reaches no page test runs none. Both on `ubuntu-latest`, so the gate starts at once: the organization is on GitHub's
  free plan, which runs 20 Ubuntu jobs at a time but only 5 macOS jobs (a full run of 7 Mac jobs once held all five and
  queued the next pull request's gate for a quarter of an hour). The tests that need macOS skip there, by name, on
  `test/allowed-skips.json` ([On Linux](#on-linux)). On a Mac: the visual specs of the areas the change touches, in
  Chromium, on two runners (`scripts/visual-select.ts`, below); WebKit and the CPU budget wait for the full run. And the
  Swift typecheck of the Mac app, when the change touches `mac/` (the job `which visual specs` says so: a change that
  leaves `mac/` alone starts no Mac for it).
- **The full run** (every night at 02:17 UTC, a `v*` tag, `workflow_dispatch`; a push to `main` starts none): the unit
  tests on both versions again, on macOS (the tests that skip on Ubuntu run here), the Swift typecheck, every page test in
  two shards on 24.3.0 (`npm run test:e2e -- --shard=<n>/2`), and the whole visual suite in three shards (below).
  test/visual-config.test.ts lists the shards of both and fails when a test is in none or in two. Seven Mac jobs
  against five runners: the run takes as long as that costs, and nothing waits for it but a tag. The nightly run and a
  tag's (`has main changed`) are skipped, and `CI gate` passes, when a full run already passed on that commit: a
  release starts the full run on `main` by hand first (`gh workflow run ci.yml --ref main`), and the tag then only
  builds the package. A failed nightly run opens the issue "main is red". GitHub turns scheduled workflows off after 60 days without a push
  to the repository: a push or a run by hand turns them on again.

The page tests run on the oldest Node because that is where a Node API newer than `engines` allows would show first; the
unit tests start the real server on both versions (`startBulbboard()` in test/helpers.ts). Playwright's own limit of the
page-test run is 15 minutes (`globalTimeout` in test/e2e/playwright.config.ts); `E2E_TIMEOUT_MINUTES` sets another, which
CI does for runners that are several times slower than a normal one.

The check the branch ruleset requires is one job, `CI gate`: it needs every job and passes when each job of the tier
that ran passed, so a job can be added, split or renamed without touching the ruleset. A failed full run on `main`
opens the issue "main is red" (a later failure adds a comment while it is open); a `v*` tag builds the release package
(`package.yml`), whose release job publishes it only after that full run passed ([release.md](release.md)).

**Which visual specs a pull request runs.** A change checks the area it changed and no other.
`node scripts/visual-select.ts --base <ref>` reads the changed files and says `none`, `some` (the specs named, every
test of them) or `representative`; the run takes it from the job `which visual specs`. Where each kind of change goes,
all of it in that script:

- **`public/styles.css`, by section.** The file is split in sections (`/* ---------- toolbar: ... ---------- */`), and
  the lines the diff changed decide: `CSS_AREAS` gives each section the specs of its area. A change inside one section
  runs those specs; a change in two, both areas. The rules before the first section, the sections every area draws
  (controls, narrow screens, the theme button) and a section nobody has listed are global.
- **Another page file (`public/`).** `SPEC_FILES` says for each spec the page files whose change runs it, and only
  those specs run. `public/demo.js` (the demo build) and `.d.ts` files run none.
- **A source file (`src/`), by imports.** The specs whose files reach it through the visual tests' own files (the
  fixtures, the harness, the checks), the way `npm run test:diff` reads imports, but not through other source files. A
  source file no visual file imports runs no visual spec (the engine); the ones the fixtures import (`state.ts`,
  `demo.ts`, `tasks.ts` and so on) reach every spec, so they are global.
- **A spec or a helper of the visual tests.** The specs that reach it; a helper every spec imports, such as the harness, is global.
- **Global** (`GLOBAL`): the palette (`palette.css`), the page shell and its helpers (`app.js`, `dom.js`, `brand.js`,
  `sections.js`), `index.html`, fonts, the icon, the screenshots, `screenshot.css`, `playwright.config.ts` and
  `package-lock.json`. It runs the representative set, one test of each spec in Chromium: the widest width in the dark
  theme where the spec has one (`representatives()`), plus every test of any spec the same change reached in its own
  area. A page file the table does not know is global too.
- **Nothing visual** (docs, the unit tests, scripts, the Mac app): no visual spec.

The CPU budget (`performance.spec.ts`), WebKit, every width and theme of the areas not touched run in the full run after
the merge, which also catches a mapping that missed. A new spec, page file or CSS section needs its entry in the tables;
test/visual-config.test.ts fails until it has one.

**Runs that no longer matter end by themselves.** The CI workflow has a concurrency group per pull request: a new push
cancels the older run of that pull request, and so does merging or closing it (the `closed` event starts a run whose
every job is skipped, and which cancels the running one). A tag, a merge queue group, the nightly run and a manual run
each have a group of their own (a newer nightly or manual run cancels the older of its own kind). `package.yml` does the same for its own pull request
runs.

The one exception is a skip that belongs to the OS, on the list in `test/allowed-skips.json`:

```json
[{ "name": "checks iCloud state only every 10 minutes", "os": "linux", "reason": "find -flags +dataless is macOS only" }]
```

- `name` is the test's own name, as `it('...')` has it (the reporter prints no suite and no file, so the name
  must be unique enough); `os` is `process.platform` (`darwin`, `linux`, `win32`); `reason` says why, for the
  next person to read.
- In gate mode a skip passes only when its name is on the list for the OS the run is on. Every other skip
  still fails the gate, and the same skip on another OS fails too. A todo test is never allowed.
- The gate prints what it let pass, by name: `# Gate: skips allowed on linux by test/allowed-skips.json: 4`
  and a line each with its reason, so a skip that goes unnoticed cannot hide in `ℹ skipped 4`.
- **On macOS the list is empty**: the gate there allows no skip at all. On Linux it holds the tests that
  need macOS, each with its reason: the real `osascript`, `find -flags +dataless`, an ACL set with `chmod +a`, the
  app for http links, heavy-run's file locks, the Mac app's build and socket. They run in the nightly full run on a Mac.
- test/test-script.test.ts holds the list to its rules: every entry has a name, an OS and a reason, none is
  listed twice, and every name is the name of exactly one test in the suite (rename a test, or add another with
  the same name, and that test fails: the gate matches by name alone, so a second test of that name would pass
  on a skip nobody allowed). A skip you add to a test is not allowed by default: add the entry in the same change, or the
  gate fails.
- Outside gate mode (`npm test`) skips pass as `ℹ skipped`, listed or not.

## On Linux

CI runs the pull request gate's unit tests and page tests on Ubuntu (`ubuntu-latest`), the whole suite and the
visual tests on macOS in the nightly full run, and the package job (`npm ci --ignore-scripts`, `npm pack`, the
installed command tried, `npm publish --dry-run`) on both; the demo site for GitHub Pages builds on Ubuntu. The release gate is local, on a Mac. This
is how to run the suite on Linux by hand, and what has not been run there.

```sh
sudo apt-get install zsh                   # the login item's shell, which a test runs
npm ci
npm run typecheck
npm test                                   # the unit tests, then the page tests; skips are not failures
CI=1 npm test                              # gate mode: the macOS-only skips are allowed, any other skip fails
npm run test:unit                          # only the tests that need no browser
npx playwright install --with-deps chromium webkit    # once, for npm run test:visual
```

- **Browsers for the page tests**: Playwright's own (`npx playwright install --with-deps chromium`); without
  them the page tests are not run and say `Playwright's Chromium is not installed`; with `CI` set they fail. CI's Linux
  page tests (`pages-diff`) install no browser: they run in Playwright's official image (tag = the version of
  `@playwright/test`), which adds only `make` and `g++` by apt for node-pty's build.
  The traces of its failed tests are the run's `page-test-traces` artifact, for 14 days.
- **Platform code runs on every OS.** The Linux, unknown-system and macOS branches of load, memory,
  notifications, iCloud, opening the page, start at login and the listener check are tested with the
  platform given (`'linux'`, `'win32'`, `'freebsd'`, `'darwin'`) and every command faked, so a Mac runs
  the Linux branches and a Linux machine runs the macOS ones. Tests of macOS output pin
  `'darwin'` (`os: 'darwin'` in the install context, a fourth argument of `openPage`, `evictedFiles` and
  `warnIfEvicted`) instead of asking the machine they run on.
- **Screenshots** are per OS: `test/visual/__screenshots__/<platform>/<engine>/`, and the repo has
  `darwin` only. On another OS each kept screenshot fails with `No screenshot baseline for linux: ...
  is missing` and what to run (`test/visual/baseline.ts`); the layout rules, row counts and axe still run
  and still fail on their own. Take a set with `npm run test:visual -- --update-snapshots`, look at it,
  and keep it out of the macOS one. Nobody has done that yet.
- **Still unchecked on a real Linux machine**: the whole suite (it was run on macOS with the platform
  and environment simulated, not on Linux); the process-group kill on Linux; the pty tests and
  the spawn-helper repair (`src/ptyHelper.ts`) there; the screenshots (no Linux set exists). Four tests skip off macOS
  for a stated reason (`macOS only`: the real `osascript`, `find -flags +dataless`, an ACL set with
  `chmod +a`, the app for http links); gate mode (`CI=1`) passes those four on Linux because they are on
  the [allowed skips](#gate-mode-and-allowed-skips), prints them by name, and fails any other skip.
- **Windows** has not been looked at: only macOS is supported today.

## When a screenshot differs

A failed comparison leaves the expected, actual and diff images in `test-results/visual/<test>/`,
with a trace of the test (`npx playwright show-trace`); in CI, the `visual-diffs-<shard>` artifact of the
`visual shard` job that failed, with the HTML reports. Look at the diff. When the page changed on purpose, update the
screenshots it changed, and only those:

```sh
npm run test:visual -- states --grep "typical state" --update-snapshots
git add test/visual/__screenshots__
```

Never update screenshots to make a failure go away without looking at the diff. The screenshots in the
repo are macOS's (`darwin`), one set per engine; a run on another OS writes its own set and compares
against nothing. They were taken on macOS 26, and CI runs on `macos-26` to match; a different minor
version may still draw text a pixel apart, which the `visual-diffs-<shard>` artifacts show.

## Exceptions

A layout problem or an axe violation that cannot be fixed in the change that finds it gets a named
exception: `KNOWN_LAYOUT` in test/visual/check.ts, `AXE_EXCEPTIONS` in test/visual/rules.ts. Each names
the rule, the element and why it stays, and points at the finding that tracks it. Nothing is switched
off as a whole. Today:

- `aria-required-children` on `#console-tabs`: the close buttons sit inside the tablist.
- `target-size` on a tab's close button: with more terminals than fit, the tab row scrolls sideways and
  the tab at its edge shows only part of its button.

The lamps' 3:1 against what is behind them (`npm test`, test/e2e/motion.spec.ts) has no exception: a Quiet
lamp (idle, on hold, a plan limit, stopped, no session) is an unlit face, the socket's own colours, in a mauve
ring that stands 3:1 from what is behind it in both themes (until 2026-11-19 it was almost the colour behind
it, with no ring, and nothing was asked of it). The same file holds that every lamp on the page has one of three looks and no
more, and that the word for its state stands beside it. Each surface that draws a mark (Health, the Inbox, the
setup steps, keep awake, the exchange lamp, the nav dots, the status and loading screens, the page that cannot
load, the team preview, the menu bar) has a test of its own that asserts the look and the word, in
test/*-page.test.ts, test/e2e/*.spec.ts, test/menubar.test.ts and test/icloud.test.ts. The places where a mark has no visible word
(the folded terminal dock, the nav dots, the exchange lamp under 620 px, the menu bar) are named in docs/features.md; there the word is in the control's name and title.

## Adding to the page

A component that holds data (a list, table, board, counter, label, tab, button or field) gets a place in
each fixture's four states (`empty`, `one`, `typical`, `stress`), an accessible name for its list or
table (`aria-labelledby` its heading), a row count in `checkCounts` (test/visual/check.ts), and new
screenshots. The design and QA seats of a review hold work to this (reviewers/roles/design-principal.md,
qa-architect.md).

## A copy of the screenshots

`BULBBOARD_SHOTS=<folder>` writes a screenshot of every state, view, width, theme and engine there
(the whole page; a stress page: its first screen), named `<engine>-<state>-<view>-<width>-<theme>.png`,
whether the repo keeps one or not: all of them in one place, to look through. A review of that folder
with the UX preset reads them:

```sh
BULBBOARD_SHOTS=/tmp/bulbboard-shots npm run test:visual -- states failures --project chromium
bulbboard review /tmp/bulbboard-shots --preset ux
```

A path review copies up to 2000 files and 50 MB (src/reviewExport.ts, COPY_LIMITS); one engine's
screenshots fit.

`BULBBOARD_PUBLIC=<folder>` serves the page from another copy of `public/`, to set a change beside
what was before it.

## Recorded fixtures

The parsers are tested on real output of `claude`, `git` and `npm`: the `*.recorded.*` files in
`test/fixtures/`. They are recorded by a script on made-up data, never copied from your own sessions, so
they can be recorded again whenever a Claude Code update changes a format:

```sh
node scripts/record-fixtures.ts                  # every step it can
node scripts/record-fixtures.ts --only git,npm   # steps: git, npm, mcp, untrusted, sessions
node scripts/record-fixtures.ts --keep           # leave the temporary home for a look afterwards
```

The files of the `sessions` step (`claude-agents.*.recorded.json`, `claude-bg-start.recorded.txt`,
`claude-logs.*.recorded.txt`) need a real Claude Code login to record. Until that step is run again they hold
made-up ids, names and replies in the shape it records; a run of it replaces them with fresh recordings, which
the tests read the same way. A fixture of that step never holds a real session id, path or reply:
`test/leak-gate.test.ts` fails on a session id of the machine it runs on.

- **Where it runs.** A new temporary home, `/tmp/sb-ada-*`, with three made-up repos (`storefront`,
  `payments-api`, `ada-labs`), bare remotes for two of them, two small stdio MCP servers and one that is
  not there. It refuses a home that is, holds, is inside or links into your own (`assertTempHome`), and
  passes the commands nothing of your shell but `PATH`. Your `~/.claude`, `~/.claude.json`,
  `~/.config/bulbboard` and repos are not read or written; the temporary home is deleted at the end.
- **Login.** Claude Code keeps its login in the macOS Keychain, which a temporary home cannot see. The
  `sessions` step takes a token from `CLAUDE_CODE_OAUTH_TOKEN` instead (run `claude setup-token` once in
  your own terminal; it prints a long-lived token and changes nothing else) and is skipped without one.
  The other steps make no model call and need no login. `ENABLE_CLAUDEAI_MCP_SERVERS=false` keeps the
  account's claude.ai connectors out of `claude mcp list`.
- **Real sessions** (the `sessions` step only): four, on haiku at low effort, named `fixture-ada-ready`,
  `fixture-ada-ask`, `fixture-ada-perm` and `fixture-ada-wait`, each with a one-line task; the longest
  runs `sleep 90`. The script stops and removes every one at the end, also when a step fails, on Ctrl-C
  and when the 15-minute limit passes, then stops the temporary home's own background service
  (`claude daemon stop --any` with that home, which has its own socket folder) and prints which sessions
  it started and whether each was removed.
- **What a screen must show.** A screen is written only when it reads as the test expects
  (`promptState`: the free field, the permission prompt; the long turn's screen goes to
  `suggestion`, `suggestion-tail` or `asked-tail` by which of the field's rules the replay still has).
  A fixture that does not come out that way is reported as skipped and the old one stays.
- **The one change made.** The temporary home becomes `/Users/ada` in every file (`normalise`). A file
  that still holds the temporary home or its random part, your home, your user name or a word from
  `test/private-words.local.txt` is not written. That file is git-ignored: list your private repo and
  project names in it (one per line) and the demo and reviewer-role tests check for them too.
- **Commits and dates are fixed** (author Ada Lovelace, 2026-01-05), so git ids come out the same on every
  run. Session ids, process ids, times and npm's `latest` versions change with each recording; the tests
  read those from the fixture instead of spelling them out.

## The review isolation check

`npm run check:review-isolation` is a live check, outside `npm test`: it starts one real review in a
temporary home and fails if a marker planted in `CLAUDE.md` or project memory shows up in what the
reviewer produced. Run it after each Claude Code update; it needs `CLAUDE_CODE_OAUTH_TOKEN` and uses a
little plan usage. How it works and what its answers mean:
[docs/review.md](review.md#check-the-isolation-after-a-claude-code-update). Its own tests
(`test/check-review-isolation.test.ts`) run it against a fake `claude`
(`test/fixtures/fake-review-claude.mjs`) that leaks and one that does not; they need no token. It
cleans up with the same function as the fixture recorder (`cleanUpHome`).
