# Changelog

What changed in each version of Bulbboard, newest first. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/). Each version is a tag `vX.Y.Z` on `main`; how to release
one is in [docs/release.md](docs/release.md), and how the page updates to it in [docs/updates.md](docs/updates.md).

## [Unreleased]

### Fixed

- macOS names Bulbboard's background item **Bulbboard** in Login Items, not zsh. A login item written before is updated the
  next time the server starts.
- A session kept for unpushed commits that are all on your local default branch no longer says removing it would lose
  work: it says the commits are on that branch, and to push it before removing the session (not in a worktree with a
  submodule).
- Repos' Background sessions no longer draws all its tiles and lamps again once a minute: "started 40 min ago" now keeps
  up in place, so a poll in the next minute leaves the lamps (and a click on a tile) alone.

### Added

- Agent notes opens on **Waiting for you**: the guardrails to approve and the reviews with an open MUST, each a tile with one
  named action (Approve, Open review). Findings, the guardrails in force, reviews and analyses are in tabs with counts, and the
  repo filter works in every tab.
- Approve several guardrails at once (Select all, **Approve N**) and mark every finished review without an open MUST as read
  (**Mark N as read**), each with Undo. Only the page can do either; a session is refused.
- The archive of removed sessions' files has limits: **Archive size limit** (2 GB, oldest go first) and **Keep archived files
  for** (30 days) in Settings. Nothing is deleted from it until you give an OK of its own, which says how many folders and how
  much space would go. That OK deletes at most what it showed. A prune that fails shows in Health.

### Changed

- Every empty view (Tasks, Roadmap, Inbox, Agent notes and the rest) now has its drawing and its line centred in the middle of
  the view, not at its left edge.
- The current tab of Agents and Agent notes is underlined in a darker gold on the light theme, so the mark reads on paper.
- A removed session's files are archived without `node_modules` folders and Node downloads, and at most 200 MB of them,
  smallest first. What is left out is said in `server.log`, and on the page in the answer to the first cleanup's OK.

### Fixed

- A copy to the session archive that fails partway (a full disk) no longer leaves a partial folder behind on every try.

## [1.0.9] - 2026-12-05

1.0.9 is the first published release with the [1.0.8] changes below: 1.0.8 was tagged but never published.

### Fixed

- In Safari, Trust (and Cancel) on a folder near the bottom of Health › Folder trust no longer moves the page up:
  the question opens in the folder's tile and the page stays where it was, as in Chrome.
- The ⋯ menu in a task's details stays open when the page under the details scrolls; in Safari, Enter on ⋯ could
  open it and close it again at once. A scroll that moves a ⋯ away still closes its menu.

## [1.0.8] - 2026-12-05

### Added

- Design work now goes to its own design agent. It shows you mockups at desktop and phone width before anything is
  built, holds the work to Bulbboard's design system (docs/design-system.md), and a design review comes before you
  see the result. Settings has its model, effort, skills and design system file. You can also start one yourself
  with `bulbboard start --role design-principal`.

### Changed

- Health is now tiles in every section. The top shows only what you can act on, with the button that fixes it where
  Bulbboard can (Set up findings, Trust the reviews folder). What works is lit gold, MCP servers sit in two groups you
  can open or close (Not connected, Connected), and a server you have not signed in to stays calm: no tile at the
  top and not counted.
- A failure has its own lamp, a still rose disc cut by a bar, and "What the lamps mean" lists it.
- Background sessions, with Reload plugins and Stop all, moved from Health to the top of Repos, and show only while
  one runs or waits.
- Tasks shows only tasks and starts empty: a session that has no task is no longer a card, a count or a repo chip
  there. Start still offers it, and Add to plan is gone.
- Every empty view (Tasks, Inbox, Agent notes, Roadmap, Decisions, Activity, Repos, Agents, Team) shows a small
  drawing and one line instead of "Nothing planned." and empty counters, filters or charts. Repos with no repo has
  Add repo folders…, and Team shows its drawing instead of a blurred preview.
- The design review reads your product's design system first and counts a departure from it as a finding.

### Fixed

- A plain yes of a few words ("tak oba", "ok wdrażaj", "pasuje", "Tag 1.0.7 tak") now confirms a decision. A reply
  with "ale", "tylko", "jeśli", "nie" or a question mark still waits for your click.

## [1.0.7] - 2026-12-04

### Added

- Plan usage with a status line of your own: switching on Plan usage in the setup guide keeps your status line and adds
  the reading. Your status line keeps printing exactly what it printed (Bulbboard runs your command with the same input
  and passes its output on unchanged), and its `refreshInterval` and every other field stay.
  Switching it off puts your command back as it was. Before, the guide asked you to edit the line by hand.

### Changed

- While Bulbboard's server starts, the Mac app's window shows the page's own loading screen, the world map of the
  exchange with "One moment, please…", instead of the plain "Starting Bulbboard…" text. It comes from the installed
  package's own files (no network, no server needed), gives way to the page as soon as the server answers, follows
  reduced motion, and shows "not running" and "did not start" in the same screen. Rebuild the app (`bulbboard app`) to get it.
- The guide's fifth step is called **Bulbboard powers** (it was "Connect to Claude Code", which read like signing in
  again). Each power is a switch with one sentence of what it gives you, beside its lamp and word: on is set up,
  switching off takes the change back (it replaces Undo). The guide no longer shows the change behind "Show the
  change", any file path or command, or the footer about the change log; those details are in the docs.
- No step of the setup guide draws a folder path or a shell command any more: a folder is named by its last part
  (Developer, not its path), and where a command was shown the step says in one short sentence what is missing or
  what happens. In the guide a check that is fine (Claude Code, git, signed in) is lit gold like a done item. The
  guide shows no "Type a path instead" field (Settings has it, one button away when the folder window cannot open),
  no text set as code and no variable names.
- Every step of the guide ends the same way: Back on the left (not on the first step) and one filled button on the
  right, Continue, which is always enabled and saves what the step asks; on the last step it is Open the dashboard.
  Before, steps ended with Next, Skip this step or a button of their own in different places.
- Plan usage that needs you has a button that clears it ("Add the reading to my status line", "Point it at this
  install") in place of an off switch; once done, its switch is on and takes the change back. The sidebar says Plan
  usage's state in the guide's words (to do, needs you). A button or a reason in a power sits under its sentence, so
  every power's text keeps the same width.
- The guide's list of steps keeps each step on one line; the step you are on is marked by its bar, not by "now".
- On a phone, Calls for you shows the whole call and its repo and task, wrapped, instead of cutting them off.
- On a Homebrew or npm install the `bulbboard` command is no longer a power and setup writes no `~/.local/bin/bulbboard`:
  they put `bulbboard` on your PATH, and a copy in `~/.local/bin` hid it (brew warned that it is shadowed). A clone keeps it.

### Fixed

- A status line that points at a Bulbboard script that no longer exists (Homebrew removed the old folder on an
  upgrade), or at a `node` that no longer exists (nvm or fnm after a change of version), is no longer shown as plan
  usage "set up". It needs you; switching Plan usage on points it at this install.
- Plan usage says the same in the sidebar, the Setup chip and the setup guide when an old reading is left after the
  status line was removed: the sidebar no longer shows that old reading as the current usage.
- The uninstall steps in docs/install.md say how to put back a status line of your own that Bulbboard wraps, instead
  of deleting it.
- Setup and the guide remove a `bulbboard` command of Bulbboard's own that sits in `~/.local/bin` beside a Homebrew or
  npm install, so `bulbboard` always runs the installed version. A file of that name that is not Bulbboard's stays.

## [1.0.6] - 2026-12-03

### Changed

- The setup guide's Findings step names its two choices "Start with an empty Inbox" and "Use my existing findings",
  each with one line on what happens to your files and the Inbox, and says what a finding is. Settings (Findings
  folder) and the docs use the same words. What each choice does is unchanged.
- The setup guide shows every step and every item with a lamp and its word: lit gold is set up (done), unlit is to
  do, rose needs you (something broken, or only you can finish it). Sign in without Claude Code or a login is to do,
  the normal next step on a new Mac. An item that is done says so once, no longer three times.
- The Inbox lists every call that waits for you as a row (who waits, since when, and its Answer in the panel beside
  it), the oldest included, so the number on the Inbox is never a count with nothing under it. Before, the only call
  was left to "shown above, in Calls for you".
- Health › Claude Code says "Works with Claude Code <version>" first and then only what needs you, each with what
  to do; the full checkup is behind Details, with the review-isolation hint for those who run a clone. A Claude Code newer than the `claude --help` Bulbboard recorded is
  "not checked", no longer a wall of question marks.

### Fixed

- The release job's wait for CI finds the tag's own run while it runs and after it ended, even when GitHub's
  filtered run lists do not show it yet; 1.0.5 gave up after 15 minutes on a run that was in progress.
- Plan usage said different things in the guide ("done"), step 5 ("to do"), the Setup chip and the sidebar
  ("set up") when you keep a status line of your own. They now agree: your own status line that does not feed
  Bulbboard needs you; Bulbboard's own status line before its first reading says it waits for the next reply of any
  Claude Code session, and is not a step left.

## [1.0.5] - 2026-12-02

### Added

- The setup guide asks, in a step of its own, whether to adopt findings another tool left in `~/.claude/findings`
  (the Inbox then shows them) or to keep a folder of Bulbboard's own. It shows only when that folder holds files
  Bulbboard did not create; until you pick, Bulbboard reads its own folder, so the Inbox lists none of them, and
  the question stays after a restart.
- The setup guide's new step The app and start at login builds the Mac app (in a browser; in the app it says the
  app is built already; on a Mac without the Command Line Tools it says how to get them) and sets start at login,
  each with its own button, the change shown first, and Undo. Connect to Claude Code also offers the trust for Bulbboard's own folders, so the guide covers every change of
  `bulbboard setup`.
- Add folder opens the system's folder window: Choose folder… in the guide and under Settings › Repo folders,
  the app's own window in the Mac app and macOS's in a browser. It says when a folder was chosen, the window was
  cancelled or could not open; typing the path stays under "Type a path instead".
- Settings › Merge pull requests when CI is green (off by default): the orchestrator may turn on GitHub's
  auto-merge for your own pull request with `bulbboard auto-merge`, once a milestone gate the orchestrator or you
  started reviewed its head commit with no MUST, bound to that commit, so GitHub merges it when CI is green. The
  command refuses a fork's or another author's pull request, a draft, a base branch that requires no status check,
  and one that changes `.github/`, `scripts/`, a `package.json`, `package-lock.json`, `tsconfig*.json` or
  `CODEOWNERS`. A pull request behind main gets main merged in; new commits from `bulbboard push-branch` turn
  auto-merge off until a gate saw them. Each step is logged (`bulbboard auto-merge --list`), and turning the setting
  off turns auto-merge off where Bulbboard turned it on.

### Changed

- The setup guide opens on the first step not done, not on Choose your agent, and the Setup chip counts its new
  steps. Every button of a change list names its item for screen readers, and the guide points to Undo or
  `bulbboard setup --remove` instead of `npm run setup -- --remove`.

- A worker's shell command that Bulbboard could not check (it could not run, or not finish in 4 s) no longer
  asks you: it goes back to the worker, which runs it again in a moment and stops and reports after 3 refusals
  in a row. The worker brief says the same.
- `bulbboard sync-main` fetches the default branch from origin and merges it as origin has it now, not the
  local one, which is often behind once work is merged on GitHub. It fetches as the update check does (no
  password prompt, no program from the repo's git config, never over `git://`, `http://` or `ftp://`), and a
  fetch that fails merges nothing.
- `npm run release` prepares the release branch in a worker's worktree too, when it is clean and exactly at
  origin's `main`; before, it ran only on `main` in the main checkout.
- Two commands install Bulbboard: `brew install foxpixelhq/tap/bulbboard`, then `bulbboard`. `bulbboard` alone (and
  `bulbboard open`) asks nothing: on a Mac it builds the Bulbboard app when it is missing or was built from an older
  source (one line, "Building the Bulbboard app, about 20 s…", or "Updating…"), opens it, and only brings it to the
  front when it is current; the app starts the server as its own child, with no login item until you turn on Start
  at login in the setup guide. Without the Xcode Command Line Tools, from npx or on Linux the server starts in the
  background and the page opens in your browser. `bulbboard setup` alone does the same and no longer asks anything
  (the findings folder question moves to the setup guide); `--yes`, `--dry-run` and `--remove` stay for scripts
  and uninstalling. README, docs/install.md and Homebrew's message after the install show the two commands.

### Fixed

- A Homebrew install offers a new version only once Homebrew has it: it reads the version from the tap's formula
  on GitHub, not from npm, which gets a release some minutes earlier. Its Update runs `brew update` before
  `brew upgrade`, so brew sees the new formula, and an update that did not work says why in brew's own words
  ("Homebrew does not have 1.0.4 yet") and what to do.
- The release job waits up to 15 minutes for npm to show a published version, instead of 2.5, and says plainly
  when npm staged it for approval on npmjs.com. The tap's formula test waits for the server instead of a fixed
  3 seconds.
- A git config key such as `push.followTags` named in a `perl` or `python3` argument no longer counts as a
  `git push` and asks you; `perl -e 'system("git push")'` still asks.
- Whether the Mac app can be built is told by `xcode-select -p` and the files it names, never by running macOS's
  stand-in `/usr/bin/swiftc`, which opened the system's install dialog on a Mac without the command line tools.

### Security

- `gh release create`, `edit`, `delete`, `upload` and `delete-asset`, `gh workflow run`, `enable` and
  `disable`, and `gh run rerun`, typed by a worker, now ask you: they start or change a release (a re-run of a
  tag's run runs its release job again). A push of a tag asks as "git push of a tag"; the push setting never
  covers it.

## [1.0.4] - 2026-12-02

A change of Claude Code's configuration no longer holds workers unless you turn that on, and the orchestrator's
guardrails with your own words from the chat are active at once.

### Changed

- A change of Claude Code's configuration no longer holds worker starts, wakes or resumes: there is no I have
  seen it to press. Health lists the last 10 changes on a quiet tile, each with what changed in each file (lines
  gone and new, secrets hidden) under What changed, and `server.log` keeps every one, each acknowledgement too; a
  check that could not run shows there and on Health. Settings › Hold worker starts after a change to Claude
  Code's configuration until I look (off by default) brings the hold and I have seen it back. With it on, what
  Claude Code changes by itself still holds nothing: a model switch (`model`, `modelSettings`), the account's
  skill sync updating a skill it had (`skills/synced/`; a new synced skill still waits for you) and an update of a
  plugin from the official marketplace pass, and the last 10 that passed show on another quiet Health tile. Right
  after the update a file that changed before Bulbboard kept a copy of it can still hold once, saying that no
  earlier copy was kept. Also with it on, the orchestrator can acknowledge a change with your yes in the chat to
  its message that named each file of it (`bulbboard config ack --reply --shown`), checked as a decision's reply
  is, the message written after the change last changed; your yes vouches for the files, and what changed in them
  is on Health.
- A guardrail the orchestrator records with your own words from the chat (`bulbboard guardrail ... --quote`) is
  active at once, a global one too, and `--global` with them makes a repo one global: nothing waits for Approve on
  the page. Your words become its rule and none of the orchestrator's own text is kept, also when they approve a
  guardrail a session proposed before; the page shows them beside it. Words that are not yours are checked and
  refused as for a decision. A worker's block of its repo's guardrails says where you approved them: on the page,
  in the chat, or both.

### Security

- Workers are no longer held after a change to Claude Code's configuration unless you turn Hold worker starts on in
  Settings, also if you used Bulbboard before: a program a worker runs can change what later workers load, and you
  see it on Health afterwards. This is an accepted risk, described in
  [docs/security-model.md](docs/security-model.md) ("The accepted risk of that default").

## [1.0.3] - 2026-12-02

Workers can push their own branch and open a pull request without a prompt (opt-in), the config guard stops holding
workers for changes Claude Code makes by itself, and npm releases now come from GitHub Actions with provenance.

### Added

- Settings › Push and open pull requests without asking (off by default): a worker pushes its own branch and
  opens or updates its pull request with `bulbboard push-branch`, without a prompt. Never the default branch,
  never forced, only to origin as it was at the worker's start, on github.com; merging stays with you, and `git push` or `gh pr` typed by a worker still ask.
  It needs the GitHub CLI logged in to github.com: Settings, Health and the command say when it is not.

### Changed

- The config guard no longer holds workers for what Claude Code changes by itself: a model switch (`model`,
  `modelSettings`), the account's skill sync updating a skill it had (`skills/synced/`; a new synced skill
  still waits for you) and an update of a plugin from the official
  marketplace. Any other change still holds them, and Health now shows what changed in each file (lines gone and
  new, secrets hidden) under What changed, not only that something did. The last 10 changes that passed show on
  a quiet Health tile, with their time and what changed, counted nowhere. Right after the update a file that
  changed before Bulbboard kept a copy of it can still hold once, saying that no earlier copy was kept.

### Security

- A release is published to npm by GitHub Actions alone, from the tag's own workflow, with npm's trusted publishing:
  no npm token exists anywhere, and the package carries a provenance statement that ties it to the commit and the
  workflow run that built it (`npm audit signatures` checks it). It goes out only for a `v*` tag on `main` that only
  an admin can push, after CI's full run of that commit passed, and only after the GitHub Release with the same
  tarball (the same sha256 that the Homebrew formula checks): the one `npm pack` made, whose checksums are written
  before the trial install runs anything from the registry.

## [1.0.2] - 2026-12-01

A private registry whose npm token comes from an environment variable works in Repos again, and the background
`npm outdated` no longer takes its proxy or TLS settings from a scanned repo.

### Fixed

- A private registry whose token your own `~/.npmrc` (or global npmrc) takes from an environment variable
  (`//npm.example.com/:_authToken=${NPM_TOKEN}`) works in Repos again, where 1.0.1 showed an npm error. Bulbboard
  writes each `${NAME}` of your own npm config that its environment sets into a private copy (readable by you alone,
  removed after each check, also when npm fails or times out) and gives npm that copy, still in its small environment:
  a scanned repo's `.npmrc` that names `${NPM_TOKEN}` still gets nothing, whatever registry or scope it points at. A
  value written out is never logged and is hidden in npm's error messages. A copy still in use when the server stops
  or restarts is removed as it stops, and one left behind by a server that was killed during a check at the next start.

### Security

- The background `npm outdated` takes its proxy and TLS settings (`proxy`, `https-proxy`, `noproxy`, `strict-ssl`,
  `ca`, `cafile`) from your own npm config, or npm's defaults when you set none, never from a scanned repo's `.npmrc`:
  a repo cannot send npm's requests (your token included) through a proxy of its choice, turn certificate checks off
  or trust a certificate of its own. Your proxy is passed on npm's command line, not in its environment. Still up to a
  repo's `.npmrc`: the registry of its own scoped packages (asked without your tokens), a `noproxy` when you set none
  (it can only turn a proxy off) and settings that send nothing, such as timeouts. A proxy or extra certificates set
  only in environment variables (`HTTPS_PROXY`, `NODE_EXTRA_CA_CERTS`) are not used, as in 1.0.1.

## [1.0.1] - 2026-12-01

The first version published to npm and Homebrew. It also works right after an install, which 1.0.0 (from source
only) did not always do.

### Added

- `bulbboard setup --help` and `bulbboard app --help` (and `-h`) print what they do.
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
  `/park-finding` or a findings inbox: yours is kept, and setup says so.
- `server.log` no longer grows without end: a start with a log over 5 MB, and a server that runs on, checking every
  6 hours, keeps it as `server.log.1` (private, like the log) and begins a new one. A rejection or an exception
  nothing caught ends the server with its reason and a time in the log; a rejection that is not an Error is
  named by its type and a short summary, not by its values.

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
