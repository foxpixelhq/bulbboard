# Versions and updates

Bulbboard runs from a git clone (started by the login item `com.bulbboard.server`, by `npm start`, or
by the Mac app), or from a Homebrew or npm install (`bulbboard serve`). A version is a git tag `vX.Y.Z` on
`main`; `CHANGELOG.md` says what each version changed. The page shows the running version and updates it to
the latest version: a clone without a terminal, a Homebrew or npm install through a terminal tab it opens
([Homebrew and npm installs](#homebrew-and-npm-installs)). Everything from here to that section is a clone's.

## Updating

Each version is a tag `vX.Y.Z` on `main`, and [CHANGELOG.md](../CHANGELOG.md) says what it changed. The
page shows the version it runs beside Settings; a gold dot means a newer one is out. Click it (or open
Settings, Updates) to see what changed since yours and to update:

- Bulbboard looks for a newer release tag by fetching from your clone's `origin` (https, ssh or a
  local path) at most every six hours, and when you press **Check now**. Offline, or without access to
  the repo, it says so in a line and tries again later.
- **Update** saves the open terminal tabs, moves `main` forward to the release (a fast-forward, never a
  merge), runs `npm ci` only when the dependencies changed, and restarts Bulbboard. The page shows
  each step, reconnects, waits for the tabs to come back and reloads itself, signed in, once the new
  server proved it holds the token; otherwise it stays and says why.
- Background sessions keep running through all of it.
- It refuses, and says why, when the clone has uncommitted changes, is on another branch, `main` has
  commits the release does not have, or the release needs another Node. Only a release tag on
  `origin`'s `main` counts ([security model](security-model.md#updates)).
- The login item restarts by itself. Run with `npm start` or by the Mac app, Bulbboard updates its
  files and asks you to restart it. When a release changes `mac/`, the page shows **Rebuild the app**: it
  runs `bulbboard app` (swiftc, about 20 seconds, no network); quit the app and open it again afterwards.
- If the new version does not start, `npm run rollback` in the clone goes back to the one before (the
  update wrote down where it came from before it changed anything): the commit Bulbboard ran, even
  when a pull or a merge moved the clone on while it ran.

On a clone past its release the version reads like `1.0.0 + 53 commits` (`+ 1 commit` for one): 53 commits since
`v1.0.0`, not released yet. The chip in the toolbar (up to 619 px wide only its lamp and count), the panel, its
rows, the dialog and the menu bar say it so. The dialog lists what they change, from `## [Unreleased]` in CHANGELOG.md.

## A clone you update with git

Bulbboard reads its code once, when it starts. A pull, a merge, a release script or a switch of branch in the
clone it runs from changes the files on disk long before the server that runs them, and a page newer than
its server cannot draw the state it gets (on 2026-11-19 a release merged into the checkout of the login
item broke the page with *could not draw … s.guardrails.items*, and only a restart mended it). So the two
are kept apart:

- **The page of a clone or an npm install is the page it started with.** At start the server reads `index.html`,
  `public/*.js|css|svg` and the terminal library into memory and sends those copies until it restarts, whatever
  git (a clone) or `npm i -g` (npm replaces the package folder in place) does to the folder meanwhile: a changed
  file is not sent, a file the merge or the new package removed is still sent, and a file it added is not
  (`Not found`). A reload before the restart therefore gets a page that matches the server. A Homebrew install
  keeps each version in a folder of its own and reads the files at its saved path
  ([Homebrew and npm installs](#homebrew-and-npm-installs)). While you edit `public/` in the clone Bulbboard runs
  from, restart it to see the change (`npm run demo` reads the files again for each request).

The server also notices that the disk moved on, within a minute and at the next page request (it keeps the
version and commit it started with and looks at the clone's `HEAD` and `package.json`), and says so:

- The exchange lamp (the version chip in the toolbar) counts it, and its panel has a row: *Bulbboard on
  disk is newer than the one running (since 15:02)*, with both builds: `1.0.0 + 9 commits` is the release
  and the commits on top of it (`+ 1 commit` for one), the same label in the page, the menu bar and the log. It
  is not a call: Calls for you and the Inbox count are about your work, not about Bulbboard itself. No bar is
  drawn over the page.
- **Restart to update** saves the open terminal tabs and restarts the login item on the files on
  disk; the page follows the restart on the status screen, as it follows an update, and reloads. Run
  with `npm start` or by the Mac app, Bulbboard asks you to restart it yourself. With **Restart onto a newer
  build** on (the default), the login item also restarts by itself onto a newer build: see
  [when Bulbboard restarts by itself](#when-bulbboard-restarts-by-itself). A restart ends a terminal tab that runs something of its own
  (`claude auth login`, a trust prompt) and a session start that has not answered yet
  (`src/restartBlockers.ts`); when there is one, the server refuses the first click (`blocked`) and says what it would cut off, and the
  button becomes **Restart anyway**, which sends the click with `force`.
- **A page that still disagrees with its server** (an old page from before the restart, or a server that
  came back on older files) says it in one line with its button instead of *could not draw* and a Reload:
  a page newer than its server shows *This page is newer than the Bulbboard that serves it* with
  **Restart Bulbboard**, because a reload would bring the same page from the same server (two commits of one
  version are told apart by the server, which knows its disk is newer); a page older than
  its server (it restarted under the page) reloads itself when you are not using it, or shows *Bulbboard was
  updated* with **Reload**. The page asks `GET /api/version` (no token) which build the server runs, at its
  first state, after each restart it did not follow, and when it could not draw.
- When the server is so much older that the page cannot check it (it cannot prove it holds the token
  the way the page asks), the status screen says that Bulbboard is older than the page, names both
  versions where the server can tell its own (`GET /api/version`, no token), and how to restart it,
  instead of calling it a stranger. The page still sends it no token.

### When Bulbboard restarts by itself

The setting **Restart onto a newer build** (Settings, Updates; `autoRestart`, on by default for every kind of
install, own clones included) lets the server restart onto the files on disk without a click, the way it already
does after `brew upgrade` removed its folder (below). It restarts when all of these hold:

- **The disk is newer, not only different.** In a clone, the commit on disk has the running one in its history
  (`git merge-base --is-ancestor`: a pull, a merge, a release commit). Without git (an npm or Homebrew install
  replaced in place), the version in `package.json` is higher. Another branch, an older commit, a lower version or
  an order nobody can tell never restarts by itself; the row and **Restart to update** stay as they were.
- **The files have not changed for a minute.** Each look at the disk (every minute) that sees one of its files
  change (`HEAD`, the branch, `packed-refs`, `package.json`) starts the minute again, so a release that moves
  `HEAD` more than once, or a pull of several commits, ends first. The restart comes one or two minutes after the
  last change.
- **It runs as the login item.** Anywhere else a restart means "restart it yourself", so nothing is armed and the
  row stays as it is.
- **Nothing would be cut off** (`src/restartBlockers.ts`, the same list a click is checked against): a terminal
  that runs something of its own, a session start that has not answered, a queued start that is starting, a
  heavy run in the folder Bulbboard runs from (not in a worktree under it: `bulbboard heavy-run` writes who runs
  what where into its slot), `npm run release` in that folder (it leaves a mark in the clone's git folder while it
  runs), and, for this restart only, the Update window open on a page (its state poll says so). While it waits the
  row says for what, and it looks again every 5 seconds.
- **The build did not fail to start before.** Before it restarts, the server writes the build it goes to into
  `auto-restart.json` in the data folder. The next server to run checks it: the same build, and the record is
  forgotten; another build means that one did not start (the login item was put back on older files by hand, or a
  later commit fixed it). That build is then kept as failed: no restart by itself goes to it again, the row for
  newer files says why, and the first server after the failure shows *Bulbboard did not start on …* once.
  **Restart to update** still tries it when you click; a server that then runs it forgets it.
  This covers a build that starts but fails its own check, so that an older one runs again. A build that cannot
  start at all (a syntax error in a commit, a Node that is too old) is not seen by any server: the login item
  keeps retrying it, and you see it in `bulbboard serve` or the server's log. Bulbboard does not roll a clone back
  by itself; `npm run rollback` does it when you decide.

It restarts once per server, saves the tabs first, and logs why and onto which build (version and commit). Off,
nothing restarts by itself: the row and **Restart to update** are as before. **Trust:** this changes who decides
that new code runs. With the setting on, any commit that lands on the clone's checked-out history (a pull, a merge,
something another program commits there) runs with the server's rights (terminals, sessions) a minute or two
later, without a click; "newer" means only "descends from what runs", not "reviewed". **Restart to update** is a
page-only action (a session cannot call it); the restart by itself does not pass that gate, and only the server's
own look at the disk starts it. Who wrote a commit does not count: in a clone nearly every commit is a worker's, so
refusing those would switch the restart off for the people it is for. The protection is upstream, in how a commit
reaches the branch the folder Bulbboard runs from has checked out: a worker cannot move that branch by itself. A
worker's merge or push asks you (`src/outwardCommand.ts`), and a worker's edit or command that writes to Bulbboard's
install is refused (`src/workerSettings.ts`, protectedPlaces; its worktrees under `.claude/worktrees` are its own). So a
newer build on that branch got there through your own path: your merge, your release, your pull. That is the point of
the setting for a clone you own and pull from yourself. For a clone other people or programs can commit to, or when
you want to look at what came in first, turn it off.

## Versions

- `package.json` holds the version that runs. `CHANGELOG.md` (Keep a Changelog) has one section per
  version, `## [X.Y.Z] - YYYY-MM-DD`, with Added / Changed / Fixed / Security, written for the person
  who uses Bulbboard. Work not yet released goes under `## [Unreleased]`.
- `test/changelog.test.ts` fails when the version in `package.json` has no section; before the first public
  release, `Unreleased` stands for it.
- **A released section never changes.** Once `vX.Y.Z` is tagged, its `## [X.Y.Z]` section stays exactly
  as the tag's commit has it; new entries go under `Unreleased`. Merging a branch opened before a
  release can put the branch's entries into the released section without a conflict.
  An optional `bulbboard.changelogAfter` in `package.json` names a version whose release and older ones this
  file sums up in one paragraph: their tags are not compared. This repository's history starts at 1.0.0 and
  has none.
  `test/changelog.test.ts` compares every `## [X.Y.Z]` section
  with the one in its tag's commit, for each tag `vX.Y.Z` the clone has: its own (`refs/tags`) and
  origin's, as the server's update check last fetched them (`refs/bulbboard/origin-tags`, below). It
  names the first line that differs; `git show vX.Y.Z:CHANGELOG.md` shows the released text. A clone
  without tags has nothing to compare.
- `npm run release -- X.Y.Z` (scripts/release.ts) refuses unless the clone is on a clean `main`, or a clean
  checkout elsewhere (a worker's worktree, whose `main` is the main checkout's) exactly at the commit origin's
  `main` is at once fetched, so the release branch holds nothing but the release; the
  version is not lower than the current one, its tag does not exist (here or on origin), the branch
  `release-X.Y.Z` does not exist, and every released section is as
  its tag has it (the same check, with the same lines). For that check it first fetches origin's
  `main` and release tags with the update check's own fetch (below), so a tag only origin has counts
  too; your own `refs/tags` stay as they are. Without network or access, or with an origin over
  `git://`, `http://` or `ftp://` (not fetched from at all), it warns (`Warning: …`) and checks against
  the tags the clone has. It takes the `X.Y.Z` section,
  or turns a non-empty `Unreleased` into it, sets the version in `package.json` and
  `package-lock.json`, and commits `[Release] Bulbboard X.Y.Z` (signed off) on a new branch `release-X.Y.Z`,
  for a pull request: `main` takes no direct push. It makes no tag. It also sets
  `bulbboard.lastSecurityFix` in `package.json` to the newest version (up to this one) whose changelog
  section lists something under Security (an empty Security group does not count), and keeps the
  earlier value when this release has none; it leaves the field out when no release ever had one (this
  repository starts it at `1.0.0`, its first release, so an install of 1.0.0 is not behind any fix). The
  published manifest carries it, which is how a Homebrew or npm install, that reads no changelog before
  it updates, shows **Security** for an update, even one that skips versions. The server decides the
  mark for a clone as well (one rule, `hasSecurityGroup`, shared with this script) and sends the page
  one word; the page reads no changelog for it. It also writes it when
  the version is already in `package.json` but the field is missing or older. It pushes
  nothing, and prints the next steps in their order:
  1. the [local release gate](#the-local-release-gate) passes on that commit, before any push, whether
     or not CI also runs; if it fails, the release is undone as described there;
  2. `git push -u origin release-X.Y.Z` and a pull request of it into `main`;
  3. once it is merged, `git switch main && git pull --ff-only` (in a worktree: `git fetch origin main && git switch
     --detach origin/main`), then `npm run release -- X.Y.Z --tag`: it makes
     the annotated tag `vX.Y.Z` on the merge commit, and only when the checkout is exactly where origin's `main` is and
     `package.json` and `CHANGELOG.md` have the version. Then `git push origin vX.Y.Z` (an admin only). From this
     moment clones update to it, and CI publishes it: [docs/release.md](release.md) has what runs where.
- **A tag on origin is never moved or reused.** Once the release commit is on origin, a broken release
  is fixed by a new patch version. A tag deleted on origin stops being offered at the next fetch, and a
  moved one is followed (see below), but a clone that already updated stays where it is. A release that
  never left the clone is undone instead (below).

## The local release gate

The release gate is local. CI (`.github/workflows/ci.yml`) runs on this repository too, after the push; a
version goes out only after the same checks pass in the clone first, on the commit `npm run release` made,
and before any push:

```sh
npm ci                                    # the dependencies exactly as package-lock.json has them
npm run typecheck                         # the code and the visual tests
npx playwright install chromium webkit    # once per Playwright version in package-lock.json
CI=1 npm test                             # the unit tests, the page tests in Chrome, then in Playwright (WebKit one at a time); gate mode
node scripts/mutation-check.ts --dry      # every mutation of scripts/mutations*.ts still applies; no test runs
node scripts/build-demo.ts                # the demo site builds from the same state types
swiftc -typecheck -target "$(uname -m)-apple-macos13.0" mac/Bulbboard.swift   # the Mac app compiles for macOS 13, the oldest it promises
npm run test:visual                       # the page in Chromium (and WebKit with CI set), screenshots included
```

The local gate (not CI) runs `npm run test:visual:smoke` in place of the last step: one test of Chromium, the main views at
1440 px in the dark, screenshots included ([docs/testing.md](testing.md#running-it)). The whole visual suite stays a run by
hand for a change to the page.

Every step passes, none skipped; these are the steps of CI's full run (a pull request gets a lighter one, docs/testing.md). `CI=1` (or `npm test -- --gate`)
puts `npm test` in gate mode: a skipped or todo test fails the run instead of passing as `ℹ skipped`,
and without Chrome the page tests fail instead of being skipped, so the gate cannot pass on tests that
did not run. The one exception is a skip on the per-OS list in `test/allowed-skips.json` (empty on macOS;
on Linux the tests that need macOS), which the gate prints by name; see
[docs/testing.md](testing.md#gate-mode-and-allowed-skips). (How to run the suite on Linux is in
[docs/testing.md](testing.md#on-linux).) The screenshots in the repo were
taken on macOS 26, so `npm run test:visual` matches them only there (docs/testing.md). CI also runs
the unit tests and the page tests on Node 24.3.0, the oldest `engines` allows; locally they run on the Node you have.
On a `v*` tag `.github/workflows/package.yml` builds the release package and publishes it only after CI's full run of
that commit passed ([docs/release.md](release.md)).

### The test count

`npm test` prints, per run, the number of tests that ran and the change since the last release:
`# Test count: unit 3477 (+12 since v1.0.0)`, and the same for `page`. The last release's counts are the tracked
file `test/test-counts.json` (`{ version, unit, page }`). A whole `npm test` (both runs, no extra arguments, all
passing) also writes what it counted, with the tree it ran on (`git rev-parse HEAD^{tree}`), to `.cache/test-counts.json`
(not tracked). A run on a working tree with changes (changed or untracked files) writes nothing and says so.
`npm run release` copies that into `test/test-counts.json` in the release commit, but only when the run was on the
tree being released. The tree, not the commit, because a merge or a fresh clone makes another commit of the same
files; the release gate runs in a clean clone and the release is merged in the main checkout, and the tree is what
stays the same. So run `npm test` on a clean checkout of the files to release, then release. When there is no such
run, the release leaves the file as it was and prints why; update it by hand or run `npm test` and release again.
The numbers are for reading, not a gate: nothing fails on a change in the count.

**When a step fails**, push nothing. If nothing of the release reached origin's `main` (the release pull
request is not merged, and no tag was pushed), undo it in the clone and release the same version again once it
is fixed:

```sh
git switch main               # in a worktree: git fetch origin main && git switch --detach origin/main
git branch -D release-X.Y.Z   # the [Release] Bulbboard X.Y.Z commit; close its pull request if it has one
git tag -d vX.Y.Z             # only when npm run release -- X.Y.Z --tag made it and it was not pushed
```

`main` never had the release commit, so `Unreleased` is as it was there. Fix the cause on a branch, merge it into
`main`, run `npm run release -- X.Y.Z` and the gate again. Only when the release commit is already on origin's
`main` is the fix a new patch version, as for any broken release.

## Finding a newer version

At start the server reads only the release tags it already has. Five minutes later, and then every hour,
it checks again, fetching at most every 6 hours (the time is kept in `cache/updates.json`, so restarts do
not add fetches); **Check now** on the page fetches at once, at most once a minute. The fetch is

```sh
git fetch --prune --force --no-tags origin \
  '+refs/heads/main:refs/remotes/origin/main' '+refs/tags/v*:refs/bulbboard/origin-tags/v*'
```

so origin's release tags land in a namespace of their own, exactly as origin has them now (deleted and
moved tags included), and your own `refs/tags` are never touched. The rest is local git:

1. Tags in `refs/bulbboard/origin-tags` named exactly `vX.Y.Z` (no `v1.2`, `1.2.3`, `v1.2.3-rc.1`,
   `v01.2.3`), newest first.
2. A tag counts only if its commit is reachable from `origin/main` (`git merge-base --is-ancestor`)
   and its `package.json` says the same version. A tag pushed for a fork's commit does not count.
3. The newest such tag above the running version is the update. Its `CHANGELOG.md` (read with
   `git show`, never run) gives the sections after the running version, up to that one; its
   `engines.node` is checked against the Node that runs Bulbboard.
4. `git diff --name-only HEAD <tag>` says whether `package-lock.json` changes in more than the project's
   own version, which every release sets (so `npm ci` is needed), and whether `mac/` or the app's build
   script changes (so the Mac app has to be rebuilt).

No network, no access to the repo (credentials are missing, say), or no git clone at all:
the page says so in a line, with when the last check worked; nothing turns red. An `origin` over
`git://`, `http://` or `ftp://` (no authentication) is not fetched from at all, and the page says why.
git does not prompt (`GIT_TERMINAL_PROMPT=0`), and every command has a timeout.

## What Update does

The version beside Settings opens a dialog (Settings, Updates shows the same): the running version,
the newest, the changelog between them, what happens to sessions and the Mac app, **Update** and
**Check now**. `updates.check` is open to sessions; `updates.apply` is a page-only action. It
re-checks everything above and refuses, with the reason and what to do, when:

- the newest version is not the one the page showed (look again), or there is none;
- its `engines.node` does not include the Node that runs Bulbboard, or is a range Bulbboard cannot
  read (update Node first, or update by hand);
- the clone has uncommitted changes to tracked files (`git status --porcelain --untracked-files=no`);
- the clone is on another branch, or detached anywhere but at a release tag reachable from `origin/main`;
- on `main`, `main` has commits the tag does not have (local work, or a main ahead of the release):
  a fast-forward is impossible, and Bulbboard does not merge;
- `origin` is not over https, ssh or a local path;
- an update is already running.

Then, in order, each step shown on the page:

1. **Saving tabs**: the open terminal tabs are written to `tabs.json`, as on every change today.
2. **Switching**: first the way back goes to `~/.config/bulbboard/last-update.json` (written
   atomically: from, to, both commits, and the undo command) and to the server's log; without that
   record nothing changes. The server then freezes the page files it sends (below). Then, on `main`,
   `git merge --ff-only <commit>`; detached at a release tag, `git checkout --detach <commit>`. The
   commit is the one the check verified, not the tag name, so a tag moved since cannot slip in.
3. **Installing**, only when the dependencies in `package-lock.json` changed: `npm ci`. If it fails, the
   code goes back (`git reset --keep <old>` on main, `git checkout --detach <old>` otherwise), `npm ci`
   runs again for the old lock file, and Bulbboard keeps running the old version.
4. **Restarting**: when this server is the login item (`launchctl print gui/<uid>/com.bulbboard.server`
   names this process), `launchctl kickstart -k` from a detached process. Otherwise the page says how
   to restart: Ctrl+C where `npm start` runs and start it again, or quit and reopen the Mac app.
5. **Restoring tabs**: the new server reattaches the saved tabs once it has read the sessions, as after
   any restart. The page shows *Reconnecting*, then *Restoring tabs*, and reloads itself when the new
   server says the tabs are back. The page keeps the token only in memory, so the reload carries it in
   the address, and only after the new server proved it holds the token (`reloadSignedIn` in
   `public/app.js`); without that proof the page stays, its version shows *Not reloaded*, and the
   dialog says why. From the first step on, the page's status screen (`public/status.js`) covers it and
   shows the step in a sentence (*Updating to 1.0.1…*, *Restarting…*, *Reconnecting…*, *Restoring
   tabs…*), with the steps as a row of lamps; a restart left to you can wait with *Later*. The Mac app turns the reload into a fresh link with the token from the token file,
   after its `lsof` check.

**Why fast-forward main, not check out the tag:** this clone is also where branches are merged into
`main`; a detached HEAD there would make the next merge land on no branch. A fast-forward keeps `main`
where it was plus the release, and refuses instead of merging when they diverged. A clone someone put
on a tag by hand (`git checkout v1.0.0`) stays on tags.

**The page until the restart:** a clone's server sends only the page files it read when it started
(`index.html`, `public/*.js|css|svg` and the terminal library), from memory, and Update keeps it so ([A clone you
update with git](#a-clone-you-update-with-git)); a file the new version added is not sent at all. A reload before
the restart gets the old page, which matches the old server. If the switch or `npm ci` fails and the code goes
back, the server goes on sending the same copies.

## Going back

If the new version does not start (the login item restarts it, and it fails again), run in the clone:

```sh
npm run rollback
```

It reads `last-update.json`, checks that HEAD is still where the update left it and the clone is clean,
moves back (`git reset --keep <from>` on main, `git checkout --detach <from>` on a tag), runs `npm ci`
when the dependencies differ, removes the record and restarts the login item (or says to start
Bulbboard again). The page says the same after 90 seconds without an answer, and the undo command is
also in the server's log. `npm run rollback` is the new version's script; if that is what is broken, the
logged git command does the same by hand.

## Homebrew and npm installs

Homebrew and npm installs come with 1.0.1: 1.0.0 is a source release, so until 1.0.1 is published only a
clone exists, and the rest of this section applies from then on.

`bulbboard --version` and Health say how this copy was installed (`bulbboard 1.0.1 (Homebrew)`). The kind
decides where the newest version comes from and what **Update** does:

| Installed by | Newest version from | **Update** | After it | Going back |
|---|---|---|---|---|
| a clone | `git fetch` from `origin` (above) | fast-forward `main`, `npm ci` when needed (above) | restart as above | `npm run rollback` |
| Homebrew | the tap's formula on GitHub, then the npm registry for that version, every 6 hours | opens a terminal tab that runs `brew update && brew upgrade foxpixelhq/tap/bulbboard` | exit 0 and the new version on disk: tabs saved, Bulbboard restarts | brew keeps no older versions: the page says so, and names `npm i -g bulbboard@<previous>` |
| npm | the npm registry, every 6 hours | opens a terminal tab that runs `npm install -g bulbboard@X.Y.Z --no-fund --no-audit`, with the version the check verified | the same | `npm i -g bulbboard@<previous>`, in the window and in `last-update.json` |
| npx, or unknown | the npm registry | no button: the newest version and a link to its release | none | none |

- **Finding a newer version.** One request, `GET https://registry.npmjs.org/bulbboard/latest`, at most every
  6 hours (the time is in `cache/updates.json`, as for a clone), and when you press **Check now** (at most once
  a minute). Nothing in it names you: no `User-Agent`, no version of yours, no cookie
  ([security model](security-model.md#homebrew-and-npm-installs-a-second-host) says exactly what is sent and
  what is believed). The answer is an offer only when its version is a plain `X.Y.Z` higher than the one that
  runs, and its `engines.node` includes the Node that runs Bulbboard; otherwise the window says why, in a
  line ("2.0.0 needs Node >=26, and this one runs on Node 24.11.0"). When the new version asks for a newer Claude
  Code than the one installed (`bulbboard.claudeCode` in its package.json), the window warns and says
  `claude update`; it never stops the update.
- **A Homebrew install asks its tap, not npm's latest.** brew installs what the tap's formula names, and the tap
  gets a release some minutes after npm does (1.0.4: npm at 11:44 UTC, the tap at about 11:58), so a Homebrew install
  reads `Formula/bulbboard.rb` of `foxpixelhq/homebrew-tap` on GitHub (`raw.githubusercontent.com`, its `main`
  branch: what `brew update` fetches) and takes its version. Only when that is newer than the one that runs does it
  ask the registry, for that exact version (`GET https://registry.npmjs.org/bulbboard/X.Y.Z`), which Node it needs
  and whether it fixes a security problem. So the page offers a version only once brew can install it. A tap that
  is unreachable or answers something else is a quiet line, as the registry is; a formula without a plain version,
  or a version npm does not have, is the reason in the window. A cache written before (npm's latest) is forgotten
  at the first start, and the first check asks the tap at once.
- **Check for updates** (Settings, Updates) off stops the checks that run on their own, for a clone and for the
  registry alike; **Check now** still works. Offline, the window says so in a line and tries again later.
- **What changed** is the GitHub Release of the version: the window links to
  `releases/tag/vX.Y.Z`, built from the `repository` in this package's own package.json. After the update, the new
  version shows the sections between the old and the new one from its own `CHANGELOG.md`, which is in the
  package.
- **The window** shows the running and the newest version, `Installed by Homebrew (/opt/homebrew)` or
  `Installed by npm (/usr/local)`, the command **Update** will run, how to go back, and **Update to X.Y.Z**. The
  button opens the tab and the dock shows it: you see brew's or npm's own output, can stop it with Ctrl+C, and
  brew may ask what it likes without freezing the server. The command is fixed by the server: nothing the page
  sends can change it. With an npm prefix your user cannot write to, the button is off and the window gives
  `sudo npm i -g bulbboard@X.Y.Z` as text to run in your own terminal. The window is the same
  under Settings, Updates.
- **After the command.** Exit code 0 with the offered version on disk (the saved path, `opt/bulbboard` for
  Homebrew): the open terminal tabs are saved, the login item restarts Bulbboard, and the page follows it as it
  follows a clone's update and reloads. Exit code other than 0, or an old version still on disk, leaves
  everything as it was and says why in brew's or npm's own line from the tab (the last `Error:` or `Warning:`,
  `npm error`, else the last line) and what to do: for brew's "Warning: foxpixelhq/tap/bulbboard 1.0.3 already
  installed", *Homebrew does not have 1.0.4 yet* and to Check now in a while; otherwise to fix what it says or
  run the command in your own terminal. The tab keeps all the command printed. `brew update` runs first because
  Homebrew refreshes its taps only every `HOMEBREW_AUTO_UPDATE_SECS` (24 hours by default), so `brew upgrade` alone
  can miss a formula the tap has had for hours. Without the login item the page says to start `bulbboard serve` again.
- **`brew upgrade` in your own terminal.** The upgrade removes the Cellar this server runs from. Bulbboard
  notices within a minute, that `root` is gone while the saved path holds the new files, and restarts by
  itself after saving the tabs, once: without it new terminals cannot start and the page files answer 404.
  It does that only when the restart costs nothing. A restart ends the terminals that run something of their
  own (`claude` for a trust prompt, `claude auth login`: not saved with the tabs) and a session start that has
  not answered yet; while one of those exists the Update dialog says "Waiting: ..." and Bulbboard looks again
  every 5 seconds, restarting as soon as none is left. Tabs that attach to a background session lose nothing:
  the session keeps running under Claude Code's daemon and the tab is reattached. Text typed on the page stays
  too: the page reloads itself only when nothing is typed (the restart does not touch it). A half-typed line
  inside an attach tab is the one thing a restart cannot give back, and Bulbboard cannot see it. If
  the old Cellar stays (`HOMEBREW_NO_INSTALL_CLEANUP`) and the files on disk are newer, the panel says **Restart
  to update**, as for a clone. An `npm install -g` in your own terminal replaces the files in place: the lamp
  counts it. In both cases the restart by itself comes with **Restart onto a newer build** on, by the version in
  `package.json` ([when Bulbboard restarts by itself](#when-bulbboard-restarts-by-itself)).
- **What it brought.** When the page is back on the new version it shows an "Updated to X.Y.Z" toast once, whose What changed button opens a window with: the sections of the new package's own `CHANGELOG.md` from the old version to the new one (at most a dozen, shown as plain text) and a link to the GitHub Release; `last-update.json` remembers that it was shown (`noticeSeen`).
- **Going back.** The update writes `last-update.json` (from, to, `kind`, the command that goes back) before
  the tab opens; without that record nothing starts. `npm run rollback` in a package install says what the
  record says and changes nothing; the command is `npm i -g bulbboard@<previous>` (npm), or, for Homebrew,
  there is none through brew.

## Sessions during an update

Background sessions are Claude Code's own processes: they keep running through the update and the
restart (the modal says so). Terminal tabs close with the old server and reopen in the new one; a
terminal cannot be opened while `npm ci` replaces `node_modules`.

## Limits

- Only `main` and release tags; no downgrade from the page (that is `npm run rollback`), no branch, no
  pre-releases.
- The Mac app is not rebuilt by an update: when `mac/` changed, the modal says so, and once the files are
  new the page offers **Rebuild the app** (the app in `~/Applications` carries the SHA-256 of the
  `mac/Bulbboard.swift` it was built from, `BulbboardAppSource` in its `Info.plist`, and the server compares
  it with the file of the install). The button runs the same build as `bulbboard app`; only the page may press it.
- Without the login item someone has to restart Bulbboard; until then the page waits and asks for it.
- The server runs nothing of the new version before its restart except `npm ci`, which runs the new
  version's dependencies' install scripts (Bulbboard itself has no `postinstall`). Two scripts are not the
  server's: the `bulbboard` command and the status line (`bin/statusline.mjs`) run from the clone, so
  sessions use their new files as soon as they are switched, as after a `git pull`. See docs/security-model.md.
