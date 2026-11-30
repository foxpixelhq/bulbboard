# Page tests: from test/cdp.ts to Playwright

The map of the move of the page tests that drove Chrome through a home-made driver (`test/cdp.ts`) to Playwright
Test (`test/e2e`). It assigns every file to a harness, says what "effect proven" means on each, keeps the security
cases in view, and lists the batches. A batch was done only when the conditions under "Exit of a batch" held; the
old file went in the same change, never before. **The move is complete** (batch 4): no page test, script or test
imports `test/cdp.ts`, which is deleted with its own test and the `browser` group of `scripts/browser-tests.ts`;
`npm test`, `npm run test:diff`, the mutation check and the release gate run the page tests in Playwright only.

## Harnesses

All four come from one module, `test/e2e/fixtures.ts`. Every test, on any harness, fails when the page asks
for any origin but its own server (another site, or another worker's port here) or for an update action (`updates.check`, `apply`, `restart`, `rebuildApp`, which
fetch from origin and run code from it): those are aborted or stubbed and recorded.

| Harness | Fixture | What answers the page | Use it for | "Effect proven" means |
| --- | --- | --- | --- | --- |
| **D** demo build | `demoTest` | `scripts/build-demo.ts` served by `serveDemo` (one per worker); actions answered in the browser by `public/demo.js` | What the page draws and does on its own: layout, words, keys, navigation, motion | The page shows the result in every place it should (the section, the rail count, the Now strip, a toast) and the demo recorded the request the page sent. No HTTP status: there is no server. |
| **R** real server | `serverTest` (one Bulbboard per worker), `ownServerTest` (one per test, for a test that changes what the others rely on: the token) | `src/main.ts` on its own loopback port, a temp `HOME` and `BULBBOARD_HOME` built from nothing, a fake `claude` first on `PATH`, `checkForUpdates` off | **Every test of an action or an authorisation rule** (the council's ruling): the token, Host and Origin checks, stores | The response status (`waitForResponse`, e.g. 200) **and** the server's own record (a file under `BULBBOARD_HOME`, or `GET /api/state` with the token) **and** the page in every place it shows. A refusal: its status (401, 403, 409) and that nothing changed. |
| **R-in** real server code in this process | `inServerTest` (batch 4): `createServer` from `src/server.ts` in the test's process, a fixture `getState` (`inServer.state`), the real token, Host, Origin and `/api/hello` proof | The real HTTP layer with a state the test chooses. The test can `stop()` and `start()` it on the same port, `hold()` one request or socket (and `release()` or `cut()` it), run something once a request is answered (`onAnswered`), and `handOver()` the port to another program (`portTaker`, or `olderBulbboard()`: a server that sends the page but cannot prove itself) | What only a server the test controls can show: an impostor on the port, a server that goes and comes back, a proof that comes back late, an older build | As R, with the requests the server and the other program received (`inServer.asked`: path, token, Origin, and who answered) in place of a store. |
| **F** route fixtures | `test/visual/harness.ts` `openPage`, imported, never copied | `page.route` answers from `test/visual/fixtures.ts` | A state neither the demo nor a server reaches cheaply, drawing only | Only what the page shows and the request it sent (recorded by the route). Never for authorisation: nothing checks the token or the Host. |

A test that makes its own demo state (most D files below write `demo-state.json`) gets it through the demo
fixture: a `demoState` option answered for `demo-state.json` only, the rest from the build (`test.use({ demoState })`,
or `app.demo.useState(state)` inside a test). Added in batch 1. `app.demo` also records the actions the page sent
(`sent`), answers one by hand (`reply`, `failNext`), edits the state in the page (`tweakState`) and runs one poll
(`pollNow`); on a real server it throws, as there is nothing to answer for.

The Mac app: Playwright WebKit stands in for the engine of its WKWebView only. The `bulbboardApp` script message
handler (`mac/Bulbboard.swift`) stays a stand-in the test installs with `addInitScript` that records the
messages (as `app-settings-page.test.ts` does today). Notifications and the app's link policy are not testable
from a browser and stay with the Swift app.

WebKit runs the tests tagged `@webkit` (`test/e2e/playwright.config.ts`): in CI always, on a Mac only with
`E2E_WEBKIT=1`, one worker, through `bulbboard heavy-run --exclusive` (`scripts/e2e-run.ts` refuses WebKit on a Mac outside a heavy run). All three
tests of `token.spec.ts` are tagged. The rotation tests once failed in WebKit under `npm test` only (the Settings
button never settled for a click; the page on an old link sent no further `/api/hello`): the run's scratch HOME
did not exist, Playwright's WebKit build then lost its GPU process to WebKit's 3 s watchdog at every start, and
after the third WebKit ended the page's own process, which Playwright does not report. Not the page: the Mac app's
WKWebView has a home and the system's WebKit. The runners now make the scratch HOME first
(`scripts/isolated-env.ts` makeScratch).

## Security cases (Origin, Host, token)

| Case | Where it is tested now | Lowest layer | In Playwright |
| --- | --- | --- | --- |
| A foreign Host header is refused (`src/server.ts` "Unexpected Host header") | `test/server.test.ts`, `scripts/mutations-server.ts` | HTTP (node) | stays a node test; e2e `baseURL` is exactly `http://127.0.0.1:<port>` |
| `/api/hello` refuses another site and another Host | `handshake.test.ts` (the node part) | HTTP (node) | stays a node test; the file was split in batch 4 |
| A page action from a foreign Origin is refused (`pageOnly` actions) | `test/server.test.ts`, `test/decisions-server.test.ts` | HTTP (node) | stays; R specs check the page's own requests carry its Origin |
| The token leaves the address bar at once | was `token-address-page.test.ts` | browser | **moved**: `token.spec.ts` (R) |
| Settings rotates only after the in-page confirmation, from the page's Origin, with the page token | was `token-rotation-page.test.ts` | browser + server | **moved**: `token.spec.ts` (R, own server) |
| A page on an old link sends the old token nowhere | was `token-rotation-page.test.ts` | browser + server | **moved**: `token.spec.ts` (R, own server) |
| The token goes only to a server that proved it holds it; nothing to a program that took the port | was `handshake.test.ts` (browser part) | browser + server the test controls | **moved**: `handshake.spec.ts` (R-in), three tests of their own: on a page ten times slower, a proof that came back late, and a program on the port while the page stays open |
| No token in any browser store; a reload asks for the link again | was `handshake.test.ts`, `launch.test.ts` (the redirect page) | browser | **moved**: `handshake.spec.ts` (R-in), a test of its own from the redirect page through the reload |
| Text from a session or a skill is drawn as text, never as HTML (`HOSTILE`) | `agents-page.test.ts` | browser | batch 3, kept on D (drawing) |
| The page loads nothing from another origin | every test, through the fixture guard | browser | **every e2e test** (fixtures.ts `guard`) |

## The files

When the move began, 38 files imported `launch` from `./cdp.ts` (scripts/browser-tests.ts, group `browser`), 543
`it(` calls, of which `cdp.test.ts` (the driver's own 30) and the node-only parts of `handshake.test.ts` and
`launch.test.ts` were not page tests. Today none does. "Tests" counts the `it(` calls in the file. "Page" is the actions file the spec uses
(`test/e2e/actions/<page>.ts`; global: `test/e2e/global.ts`).

| File | Tests | Page | Today | In Playwright | Real server for | Batch |
| --- | ---: | --- | --- | --- | --- | --- |
| team-page.test.ts | 4 | team | demo | D (3) + R, own server (1) | Hide Team offers: the save answers 200 and settings.json holds it | **0, done** |
| token-address-page.test.ts | 1 | global | in-process server | R | the token in the link | **0, done** |
| token-rotation-page.test.ts | 2 | settings | in-process server | R (own server) | the rotation, its ticket, the old token refused | **0, done** |
| guardrail-count-page.test.ts | 2 | inbox | demo | D + R (own server) | approve: the status, guardrails.json, guardrails.md (the file every session imports), the state and the page | **1, done** |
| module-needs-page.test.ts | 1 | inbox | demo | D + state | none | **1, done** |
| sections-page.test.ts | 4 | global | demo | D | none | **1, done** |
| preferred-language-page.test.ts | 2 | settings | demo | D + state | the save (1 test) | **1, done** |
| law-research-page.test.ts | 4 | health | demo | D + state | none | **1, done** |
| guide-login-page.test.ts | 3 | guide | demo | D + state | none | **1, done** |
| tokens-page.test.ts | 5 | tasks | demo | D + state | none | **1, done** |
| lamp-surfaces-page.test.ts | 9 | global (lamps) | demo | D + state | none | **1, done** |
| work-page.test.ts | 9 | repos | demo | D + state | none | **1, done** |
| now-page.test.ts | 11 | global (Now strip) | demo | D + state | none | **1, done** |
| app-page.test.ts | 11 | repos, activity, inbox | demo | D + R (own server) | make global, take back, retire: the status, guardrails.json, guardrails.md, the state and the page | **1, done** |
| orch-board-page.test.ts | 10 | tasks | demo | D + R (own server) | Stop: the status, `claude stop` run (a fake claude lists the orchestrator and logs it), the band and the board; Restart and Open by their request alone | **1, done** |
| work-pace-page.test.ts | 6 | settings | demo | D + state | the level saved (settings store) | **1, done** |
| rail-page.test.ts | 27 | global (rail) | demo | D (9, with the Mac's user agent) | none: the dock and the rail are the page's own (localStorage) | **2, done** |
| palette-page.test.ts | 14 | global (palette) | demo | D (3) + R, own server (2) | Stop from the palette and from the orchestrator line's ⋯ menu: the status, `claude stop`, the state and the palette | **2, done** |
| tour-page.test.ts | 21 | guide | demo | D (4) + R, own server (1) | the tour seen: the status of `guide.tour`, `guide.json`, the state and no new tour | **2, done** |
| page.test.ts | 48 | repos, now, inbox, activity, health | demo | D (20) + R, own server (3) | Remove (`claude rm`), Hide this repo, findings read and closed | **2, done** |
| page-motion.test.ts | 14 | global | demo | D, Chromium only (CDP trace through `newCDPSession`) | none | **2, done** |
| demo-load.test.ts | 7 | global | demo | D, Chromium only (load trace); the head of the built page in a node test | none | **2, done** |
| exchange-lamp-page.test.ts | 39 | global (exchange lamp) | demo | D (9) + R (1) | Refresh: 202, the sessions read again | **2, done** |
| guide-agent-page.test.ts | 16 | guide | demo | D (3) + R, own server (1) | Continue (the agent), Model and Effort (`settings.json`), Open the dashboard (`guide.json` finished): the status, the store, the state and the page | **3, done** |
| decisions-page.test.ts | 25 | decisions | demo | D (5) + R, own server (4) | Confirm, Confirm reading (removed since: a decision from the chat is confirmed at once), Confirm all and Undo, the correction form, Retire and Restore, Pin and Unpin, Clear unpinned and Undo: the status, `decisions.json`, the state and the page | **3, done** |
| inbox-bulk-page.test.ts | 8 | inbox | demo | D (1) + R, own server (3) | Accept all, Clear all and Undo for findings and guardrails: the status, the findings files, `guardrails.json`, the counts and the lists | **3, done** |
| guardrails-form-page.test.ts | 2 | inbox | demo | R, own server (1) | Add a guardrail for one repo and for all: the status, `guardrails.json`, the state and the list | **3, done** |
| tasks-page.test.ts | 24 | tasks | demo | D (4) + R, own server (4) | New task, Edit (and the server's refusal), Up and Down, Accept and Drop a proposal, Clear finished, Acknowledge, Accept the spec, Add to plan: the status, `worklist.json`, the state and the board | **3, done** |
| roadmap-page.test.ts | 12 | roadmap | demo | D (3) + R, own server (2) | New idea, Up and Down, a move to a column, Move to plan (and the plan full: 400): the status, `ideas.json`, `worklist.json`, the state and the board | **3, done** |
| restart-page.test.ts | 4 | repos | demo | R, own server (2) | Restart of a worker and of the orchestrator that outlived a logout: the status, `claude stop`, the resume of the same conversation, the state and the page | **3, done** |
| agents-page.test.ts | 36 | agents | demo | D (7, HOSTILE text in its own) + R, own server (3) | Delete and Undo (the file and its archive), Turn off and on a shipped skill (`settings.json`, the folder), Hide and Show (`hidden-agents.json`); refusals 403/404 and nothing moved | **3, done** |
| keep-awake-page.test.ts | 9 | global (keep awake) | demo | D (3) + R, own server (1) | the keepAwake setting: the status, `settings.json`, the state and the real `caffeinate` (`-w` on the server) | **3, done** |
| app-settings-page.test.ts | 11 | settings | demo | D (4, the bridge a stand-in from `addInitScript`) + R, own server (1) | Start at login off and on: the status and the LaunchAgent file, `launchctl` never asked to load or unload | **3, done** |
| updates-page.test.ts | 27 | updates | demo | D (8) + R, own server (1); the update actions stay guarded | the version the server runs, from its clone; never an update action (the fixture guard) | **3, done** |
| status-page.test.ts | 21 | status (status screen, exchange) | in-process server | R-in: `status-screen.spec.ts` (9) | the server going and coming back | **4, done** |
| handshake.test.ts | 36 (17 in a browser) | handshake | in-process server + node | R-in for the browser part: `handshake.spec.ts` (7); the node part stays in `handshake.test.ts` (19) | the proof, impostors on the port, rotation and terminals | **4, done** |
| launch.test.ts | 29 (1 in a browser) | handshake | in-process server + node | R-in for the browser case (the first test of `handshake.spec.ts`); the rest stays a node test (28) | opening the page | **4, done** |
| cdp.test.ts | 30 | none | the driver itself | deleted with `test/cdp.ts` | none | **4, done** |

Also tied to `test/cdp.ts`, not page tests, changed in batch 4: `chrome-gate.test.ts` now checks that a gate run of
`scripts/e2e-run.ts` without Playwright's Chromium fails and one outside the gate runs nothing and says so;
`config-isolation.test.ts` lost its `chromeEnv` case (the function went with the driver); `test-script.test.ts` and
`mutation-check.test.ts` know two groups, `unit` and `e2e`.

## Where each old file went

The whole map: each old file and the specs (and node tests) that hold its tests now. 38 files and 543 tests at the
start; 180 Playwright tests in 25 specs at the end of the move, 160 once the journeys that walked the same flow
were merged (the merged ones say so in a comment on the test). The per-test log of the move is not kept in the
repository.

| Old file (tests) | Batch | Now in |
| --- | ---: | --- |
| team-page (4) | 0 | `team.spec.ts` |
| token-address-page (1) | 0 | `token.spec.ts` |
| token-rotation-page (2) | 0 | `token.spec.ts` |
| guardrail-count-page (2) | 1 | `inbox.spec.ts` |
| module-needs-page (1) | 1 | `inbox.spec.ts` |
| sections-page (4) | 1 | `sections.spec.ts` |
| preferred-language-page (2) | 1 | `settings.spec.ts` |
| law-research-page (4) | 1 | `test/law-research.test.ts`, `health.spec.ts` |
| guide-login-page (3) | 1 | `guide.spec.ts` |
| tokens-page (5) | 1 | `tasks.spec.ts` |
| lamp-surfaces-page (9) | 1 | `lamps.spec.ts` |
| work-page (9) | 1 | `repos.spec.ts` |
| now-page (11) | 1 | `now.spec.ts` |
| orch-board-page (10) | 1 | `tasks.spec.ts` |
| work-pace-page (6) | 1 | `settings.spec.ts` |
| app-page (11) | 1 | `repos.spec.ts`, `activity.spec.ts`, `inbox.spec.ts` |
| rail-page (27) | 2 | `rail.spec.ts` |
| palette-page (14) | 2 | `palette.spec.ts` |
| tour-page (21) | 2 | `tour.spec.ts` |
| page-motion (14) | 2 | `motion.spec.ts` |
| demo-load (7) | 2 | `test/build-demo-shots.test.ts`, `demo-load.spec.ts` |
| exchange-lamp-page (39) | 2 | `exchange.spec.ts` |
| page (48) | 2 | `now.spec.ts`, `repos.spec.ts`, `activity.spec.ts`, `inbox.spec.ts`, `health.spec.ts` |
| guide-agent-page (16) | 3 | `guide.spec.ts` |
| decisions-page (25) | 3 | `decisions.spec.ts` |
| inbox-bulk-page (8) | 3 | `inbox.spec.ts` |
| guardrails-form-page (2) | 3 | `inbox.spec.ts` |
| tasks-page (24) | 3 | `tasks.spec.ts` |
| roadmap-page (12) | 3 | `roadmap.spec.ts` |
| restart-page (4) | 3 | `repos.spec.ts` |
| agents-page (36) | 3 | `agents.spec.ts` |
| keep-awake-page (9) | 3 | `awake.spec.ts` |
| app-settings-page (11) | 3 | `settings.spec.ts` |
| updates-page (27) | 3 | `updates.spec.ts` |
| status-page (21) | 4 | `status-screen.spec.ts`, `test/exchange.test.ts` |
| handshake, its browser part (17) | 4 | `handshake.spec.ts` |
| launch, its browser case (1) | 4 | `handshake.spec.ts` |
| cdp (30, the driver's own) | 4 | deleted with `test/cdp.ts` (it tested the driver) |

## Exit of a batch

1. Every mutation in `scripts/mutations-*.ts` that names an old file of the batch names its spec instead and is
   killed by it: `node scripts/mutation-check.ts --test test/e2e/<spec>.spec.ts`.
2. Every assertion of the new specs is shown red once: a mutation row that breaks the product code it checks
   (the rows in `scripts/mutations-page.ts` for the pilot), never the test.
3. 3 runs in a row and 3 in parallel green (`npm run test:diff`), through `bulbboard heavy-run`.
4. The old files of the batch are deleted in the same change; `test/mutation-check.test.ts` fails while a
   mutation names a file that is gone or one npm test does not run.

Each batch recorded its results outside the repository: the `--test` table of each spec and the six runs.

## Size

The audit of the suite (November 2026) counted 455 page tests and proposed 150 to 200 in the browser. A move is not one spec per old
`it(`: an old test that only checks what the server or a module decides goes down to a node test of that module,
and several old tests of one page flow become one spec test that checks the effect everywhere. The pilot moved
7 tests to 7 (they were already one flow each); the large demo files (page, exchange-lamp, agents, rail) are
where most of the reduction is.
